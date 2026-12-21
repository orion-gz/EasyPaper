"""Opt-in live or dry-run evaluation harness for multilingual academic translation.

Runs compact English academic fixture excerpts across target languages (default:
ja, zh-Hans, zh-Hant, hi), verifies structural translation invariants ([S0] tag
alignment, LaTeX $ delimiter balance, literal/unit integrity, and sentence-split
roundtrip), and optionally runs a second judge prompt requesting a structured
Korean editor review so maintainers can audit languages they do not read natively.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.chunker import parse_tagged_translation, split_into_sentences, tag_source_text
from services.generation_errors import GenerationError
from services.languages import language_name, normalize_document_language
from services.translation_quality import (
    TranslationIntegrityError,
    check_translation_integrity,
    validate_translation_integrity,
)

DEFAULT_LANGS = ("ja", "zh-Hans", "zh-Hant", "hi")

FIXTURE_EXCERPTS: tuple[dict[str, str], ...] = (
    {
        "id": "ml_math_citations",
        "domain": "Machine Learning (Math + Citations)",
        "text": (
            "Transformer architectures compute scaled dot-product attention as "
            "$\\text{Attention}(Q, K, V) = \\text{softmax}(QK^\\top / \\sqrt{d_k})V$ "
            "(Vaswani et al., 2017). Across WMT14 English-to-German benchmarks, "
            "this formulation achieves a BLEU score of 28.4 while reducing training cost by 35%."
        ),
    },
    {
        "id": "biomedicine_units",
        "domain": "Biomedicine (Units + Measurements)",
        "text": (
            "Serum samples were centrifuged for 15 s and stored at -80 °C prior to RNA extraction. "
            "Treated cohorts exhibited a 42.5% reduction in tumor volume while median response latency "
            "dropped to 120 ms."
        ),
    },
    {
        "id": "systems_code_commands",
        "domain": "Systems (Code + Commands + Paths + URLs)",
        "text": (
            "To reproduce the profiling trace, run `python benchmark.py --threads 8` and inspect "
            "`/var/log/scheduler/trace.json` for tail latency spikes under 16 GB memory limits. "
            "Reference scripts and traces are archived at https://example.org/sysbench/v2.1."
        ),
    },
    {
        "id": "mixed_academic_prose",
        "domain": "Mixed Academic Prose (Register + Terminology)",
        "text": (
            "Although cross-lingual retrieval improves recall by 18.2% on low-resource corpora, "
            "accuracy degrades when domain-specific algorithms and network terminology are "
            "inconsistently translated. Future studies should evaluate robustness across non-Latin "
            "scripts and noisy OCR transcripts."
        ),
    },
)

_SENTENCE_TAG_RE = re.compile(r"\[[sS](\d+)(?::([A-Za-z]+))?\]")
_CODE_SPAN_RE = re.compile(r"```[\s\S]*?```|`[^`\n]+`")


def _extract_source_sentences(source: str) -> tuple[str, list[str], list[int]]:
    """Return ``(plain_source, src_sentences, expected_indices)`` for raw or tagged source."""
    raw = (source or "").strip()
    if not raw:
        return "", [], []

    matches = list(_SENTENCE_TAG_RE.finditer(raw))
    if not matches:
        _, src_sentences = tag_source_text(raw)
        return raw, src_sentences, list(range(len(src_sentences)))

    src_sentences: list[str] = []
    expected_indices: list[int] = []
    for idx, match in enumerate(matches):
        start = match.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(raw)
        segment = raw[start:end].strip()
        src_sentences.append(segment)
        expected_indices.append(int(match.group(1)))
    plain_source = _SENTENCE_TAG_RE.sub("", raw)
    plain_source = re.sub(r" +", " ", plain_source).strip()
    return plain_source, src_sentences, expected_indices


def _check_latex_balance(text: str) -> tuple[bool, list[str]]:
    """Verify balanced unescaped ``$`` and ``$$`` math delimiters outside code spans."""
    stripped = _CODE_SPAN_RE.sub("", text or "")
    issues: list[str] = []
    mode: str | None = None
    i = 0
    length = len(stripped)

    while i < length:
        if stripped[i] == "\\":
            # Skip escaped character (e.g., \$ or \\)
            i += 2
            continue
        if stripped[i] == "$":
            is_double = i + 1 < length and stripped[i + 1] == "$"
            token = "$$" if is_double else "$"
            if mode is None:
                mode = token
            elif mode == token:
                mode = None
            else:
                issues.append(f"Mismatched LaTeX delimiter: opened '{mode}', saw '{token}' at offset {i}")
                mode = None
            i += 2 if is_double else 1
            continue
        i += 1

    if mode is not None:
        issues.append(f"Unclosed LaTeX delimiter '{mode}'")
    return (not issues), issues


def check_translation_invariants(source: str, tagged_output: str, target_lang: str) -> dict[str, Any]:
    """Pure invariant verifier for tagged multilingual translation output.

    Checks:
      1. ``[S0]``..``[S{N-1}]`` alignment markers present, ordered, unique, and non-empty.
      2. Balanced ``$...$`` / ``$$...$$`` LaTeX delimiters.
      3. Protected literal/numeric integrity via ``check_translation_integrity``.
      4. Sentence-split roundtrip via ``split_into_sentences``.
    """
    plain_source, src_sentences, expected_indices = _extract_source_sentences(source)
    output = (tagged_output or "").strip()

    tag_matches = list(_SENTENCE_TAG_RE.finditer(output))
    found_indices = [int(m.group(1)) for m in tag_matches]

    expected_set = set(expected_indices)
    found_set = set(found_indices)
    missing_indices = [idx for idx in expected_indices if idx not in found_set]
    extra_indices = sorted(found_set - expected_set)

    seen: set[int] = set()
    duplicate_indices: list[int] = []
    for idx in found_indices:
        if idx in seen and idx not in duplicate_indices:
            duplicate_indices.append(idx)
        seen.add(idx)

    in_order = found_indices == expected_indices
    cleaned_translation, aligned = parse_tagged_translation(output, src_sentences)
    empty_aligned = [
        expected_indices[i]
        for i, pair in enumerate(aligned)
        if i < len(expected_indices) and not (pair.get("trans") or "").strip()
    ]

    tags_ok = (
        bool(output)
        and not missing_indices
        and not extra_indices
        and not duplicate_indices
        and in_order
        and not empty_aligned
    )

    latex_ok, latex_issues = _check_latex_balance(cleaned_translation)

    integrity_ok = True
    integrity_error: str | None = None
    integrity_missing: list[str] = []
    integrity_warnings: list[dict[str, Any]] = []
    try:
        integrity_warnings = check_translation_integrity(
            plain_source,
            cleaned_translation,
            style="academic",
            ignore_math=False,
            ignore_table=False,
            ignore_refs=False,
        )
    except TranslationIntegrityError as exc:
        integrity_ok = False
        integrity_error = str(exc)
        integrity_missing = validate_translation_integrity(plain_source, cleaned_translation)["missing"]
    except GenerationError as exc:
        integrity_ok = False
        integrity_error = str(exc)

    roundtrip_sentences = split_into_sentences(cleaned_translation)
    roundtrip_ok = (not src_sentences) or len(roundtrip_sentences) > 0

    errors: list[str] = []
    if not output:
        errors.append("Translation output is empty.")
    if missing_indices:
        errors.append("Missing sentence markers: " + ", ".join(f"[S{i}]" for i in missing_indices))
    if extra_indices:
        errors.append("Unexpected sentence markers: " + ", ".join(f"[S{i}]" for i in extra_indices))
    if duplicate_indices:
        errors.append("Duplicate sentence markers: " + ", ".join(f"[S{i}]" for i in duplicate_indices))
    if not missing_indices and not extra_indices and not duplicate_indices and not in_order:
        errors.append("Sentence markers are out of order.")
    if empty_aligned:
        errors.append("Empty translated segments for markers: " + ", ".join(f"[S{i}]" for i in empty_aligned))
    for issue in latex_issues:
        errors.append(f"LaTeX balance error: {issue}")
    if not integrity_ok:
        errors.append(f"Translation integrity failure: {integrity_error}")
    if not roundtrip_ok:
        errors.append("Sentence-split roundtrip yielded 0 sentences for non-empty source.")

    return {
        "passed": len(errors) == 0,
        "target_lang": target_lang,
        "errors": errors,
        "warnings": integrity_warnings,
        "tags": {
            "ok": tags_ok,
            "expected": [f"[S{i}]" for i in expected_indices],
            "found": [f"[S{i}]" for i in found_indices],
            "missing": [f"[S{i}]" for i in missing_indices],
            "extra": [f"[S{i}]" for i in extra_indices],
            "duplicate": [f"[S{i}]" for i in duplicate_indices],
            "in_order": in_order,
        },
        "latex": {
            "ok": latex_ok,
            "issues": latex_issues,
        },
        "integrity": {
            "ok": integrity_ok,
            "error": integrity_error,
            "missing": integrity_missing,
            "warnings": integrity_warnings,
        },
        "sentence_roundtrip": {
            "source_count": len(src_sentences),
            "translation_count": len(roundtrip_sentences),
            "matches": len(roundtrip_sentences) == len(src_sentences),
        },
        "cleaned_translation": cleaned_translation,
    }


def build_judge_prompt(
    source: str,
    translation: str,
    target_lang: str,
    fixture_id: str = "",
) -> tuple[str, str]:
    """Build ``(system_prompt, user_message)`` requesting a structured Korean editor review."""
    target_name = language_name(target_lang)
    system_prompt = (
        "당신은 다국어 학술 번역 품질을 검수하는 전문 편집자입니다. "
        "한국어 모국어 관리자가 비한국어 학술 번역 품질을 객관적으로 검토할 수 있도록 "
        "모든 평가와 해설을 명확한 한국어로 작성하세요. "
        "다음 4개 항목을 순서대로 간결하게 보고하세요:\n"
        "1. 자연스러움 (1-5점): 목표 언어 학술 독자에게 자연스러운지 평가\n"
        "2. 학술 문체 일관성 (1-5점): 일본어 だ・である調 일관성, 번체자 대만/홍콩 학술 용어, "
        "힌디어/벵골어 STEM 용어 및 아라비아 숫자 유지 등 언어별 문체 준수 여부\n"
        "3. 전문 용어·수치·수식 충실도 (1-5점): 원문의 기술 용어, 인용, 단위, 코드, 경로, LaTeX 보존 여부\n"
        "4. 오역·누락·개선 제안: 문제가 있는 구절은 원문/번역문 인용과 한국어 뜻풀이를 함께 제시 "
        "(문제가 없으면 '특이사항 없음' 기재)"
    )
    label = f" ({fixture_id})" if fixture_id else ""
    user_message = (
        f"[검수 대상{label}]\n"
        f"- 원문 언어: English (en)\n"
        f"- 목표 언어: {target_name} ({target_lang})\n\n"
        f"[Source (English)]\n{source}\n\n"
        f"[Translation ({target_lang})]\n{translation}\n"
    )
    return system_prompt, user_message


def _safe_provider_value(getter, fallback: str | None) -> str | None:
    """Resolve provider/model metadata without crashing under Lab Mode."""
    try:
        return getter()
    except RuntimeError:
        return fallback


async def evaluate(
    langs: list[str],
    *,
    style: str = "academic",
    judge: bool = False,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Run dry-run prompt checks or live translation + optional Korean judge reviews."""
    with contextlib.redirect_stdout(sys.stderr):
        import config
        from services.document_policy import build_translation_policy
        from services.llm_client import (
            _LANGUAGE_SPECIFIC_RULES,
            build_translation_prompt,
            stream_chat,
            stream_translation,
        )

    policy_rules = build_translation_policy("research", "research_paper")
    results: list[dict[str, Any]] = []

    for lang in langs:
        for excerpt in FIXTURE_EXCERPTS:
            tagged_source, src_sentences = tag_source_text(excerpt["text"])
            prompt = build_translation_prompt(
                tagged_source,
                "en",
                lang,
                style,
                policy_rules,
                ignore_math=False,
                ignore_table=False,
                ignore_refs=False,
                doc_title=excerpt["domain"],
                template=config.DEFAULT_PROMPT_TEMPLATE.strip() if dry_run else None,
            )
            expected_rule = _LANGUAGE_SPECIFIC_RULES.get(lang)
            rule_expected = bool(expected_rule and (lang != "ja" or style == "academic"))
            rule_injected = bool(expected_rule and expected_rule in prompt)

            if dry_run:
                entry: dict[str, Any] = {
                    "lang": lang,
                    "fixture_id": excerpt["id"],
                    "domain": excerpt["domain"],
                    "sentence_count": len(src_sentences),
                    "prompt_chars": len(prompt),
                    "language_rule_expected": rule_expected,
                    "language_rule_injected": rule_injected,
                    "passed": (rule_injected == rule_expected),
                }
                if judge:
                    judge_sys, judge_user = build_judge_prompt(
                        excerpt["text"], "(dry-run placeholder)", lang, fixture_id=excerpt["id"]
                    )
                    entry["judge_prompt_chars"] = len(judge_sys) + len(judge_user)
                results.append(entry)
                continue

            started = time.monotonic()
            chunks: list[str] = []
            async for token in stream_translation(
                tagged_source,
                target_lang=lang,
                source_lang="en",
                style=style,
                ignore_math=False,
                ignore_table=False,
                ignore_refs=False,
                doc_title=excerpt["domain"],
                document_mode="research",
                document_type="research_paper",
            ):
                chunks.append(token)
            raw_output = "".join(chunks)
            elapsed = round(time.monotonic() - started, 2)

            invariants = check_translation_invariants(excerpt["text"], raw_output, lang)
            entry = {
                "lang": lang,
                "fixture_id": excerpt["id"],
                "domain": excerpt["domain"],
                "elapsed_seconds": elapsed,
                "language_rule_expected": rule_expected,
                "language_rule_injected": rule_injected,
                "passed": invariants["passed"],
                "invariants": invariants,
                "raw_output": raw_output,
            }

            if judge:
                judge_sys, judge_user = build_judge_prompt(
                    excerpt["text"],
                    invariants["cleaned_translation"] or raw_output,
                    lang,
                    fixture_id=excerpt["id"],
                )
                judge_chunks: list[str] = []
                async for token in stream_chat(
                    judge_sys,
                    [{"role": "user", "content": judge_user}],
                ):
                    judge_chunks.append(token)
                entry["judge_review_ko"] = "".join(judge_chunks).strip()

            results.append(entry)

    failed_count = sum(1 for item in results if not item["passed"])
    if dry_run:
        translation_provider = None
        translation_model = None
        judge_provider = None
        judge_model = None
    else:
        translation_provider = _safe_provider_value(config.get_trans_provider, config.TRANS_PROVIDER)
        translation_model = _safe_provider_value(config.get_trans_model, config.TRANS_MODEL)
        judge_provider = _safe_provider_value(config.get_chat_provider, config.CHAT_PROVIDER) if judge else None
        judge_model = _safe_provider_value(config.get_chat_model, config.CHAT_MODEL) if judge else None

    return {
        "dry_run": dry_run,
        "langs": langs,
        "style": style,
        "judge": judge,
        "translation_provider": translation_provider,
        "translation_model": translation_model,
        "judge_provider": judge_provider,
        "judge_model": judge_model,
        "total": len(results),
        "passed": len(results) - failed_count,
        "failed": failed_count,
        "results": results,
    }


def format_markdown_summary(report: dict[str, Any]) -> str:
    """Render an evaluation report as a concise Markdown summary."""
    mode = "Dry-Run" if report["dry_run"] else "Live"
    lines = [
        f"# Multilingual Academic Translation Evaluation ({mode})",
        "",
        f"- Languages: `{', '.join(report['langs'])}`",
        f"- Style: `{report['style']}`",
        f"- Result: **{report['passed']}/{report['total']} passed** ({report['failed']} failed)",
        "",
        "| Lang | Fixture | Status | Details |",
        "| --- | --- | --- | --- |",
    ]
    for item in report["results"]:
        status = "PASS" if item["passed"] else "FAIL"
        if report["dry_run"]:
            detail = (
                f"{item['sentence_count']} sents, {item['prompt_chars']} chars, "
                f"lang_rule={'yes' if item['language_rule_injected'] else 'no'}"
            )
        else:
            inv = item["invariants"]
            if inv["errors"]:
                detail = "; ".join(inv["errors"])
            elif inv["warnings"]:
                detail = "warnings: " + ", ".join(w.get("code", "warning") for w in inv["warnings"])
            else:
                detail = f"{item['elapsed_seconds']}s, tags/latex/integrity OK"
        lines.append(f"| `{item['lang']}` | `{item['fixture_id']}` | {status} | {detail} |")

    if not report["dry_run"] and report["judge"]:
        lines.append("")
        lines.append("## Korean Editor Critiques")
        for item in report["results"]:
            if item.get("judge_review_ko"):
                lines.append("")
                lines.append(f"### `{item['lang']}` — `{item['fixture_id']}`")
                lines.append(item["judge_review_ko"])

    return "\n".join(lines) + "\n"


def _parse_langs(raw: str) -> list[str]:
    langs: list[str] = []
    for token in (raw or "").split(","):
        token = token.strip()
        if not token:
            continue
        langs.append(normalize_document_language(token))
    if not langs:
        raise ValueError("At least one target language must be specified.")
    return langs


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--langs",
        default=",".join(DEFAULT_LANGS),
        help="Comma-separated target BCP 47 language codes (default: ja,zh-Hans,zh-Hant,hi)",
    )
    parser.add_argument(
        "--style",
        default="academic",
        choices=("academic", "literal", "summary"),
        help="Translation style passed to build_translation_prompt (default: academic)",
    )
    parser.add_argument(
        "--judge",
        action="store_true",
        help="Run a second judge LLM call requesting a structured Korean editor critique",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Build prompts and verify language rules without making live LLM calls",
    )
    parser.add_argument(
        "--format",
        default="markdown",
        choices=("markdown", "json"),
        help="Stdout report format (default: markdown)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional path to save the formatted report",
    )
    args = parser.parse_args(argv)

    try:
        langs = _parse_langs(args.langs)
    except ValueError as exc:
        parser.error(str(exc))

    report = asyncio.run(
        evaluate(langs, style=args.style, judge=args.judge, dry_run=args.dry_run)
    )
    rendered = (
        json.dumps(report, ensure_ascii=False, indent=2) + "\n"
        if args.format == "json"
        else format_markdown_summary(report)
    )
    sys.stdout.write(rendered)
    if args.output:
        args.output.write_text(rendered, encoding="utf-8")
    return 1 if report["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
