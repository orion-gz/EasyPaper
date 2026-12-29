"""Grounded page/paragraph retrieval for document chat.

SQLite FTS5 supplies lexical recall; deterministic page proximity, explicit page
references and section adjacency provide the re-ranking layer. No document text
is sent to telemetry or external embedding services.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from typing import Iterable, Sequence

from services.document_outline import Section

_PAGE_RE = re.compile(
    r"(?:\b(?:page|pages|pp?\.?)|페이지|पृष्ठ|पेज)\s*(\d+)(?:\s*[-–~]\s*(\d+))?"
    r"|(?:第\s*)?(\d+)(?:\s*[-–~〜]\s*(\d+))?\s*(?:[页頁]|ページ|페이지)",
    re.I,
)
_CITATION_RE = re.compile(r"\[(p|pp)\.(\d+)(?:\s*[-–]\s*(\d+))?\]", re.I)
_STOP = {"the", "and", "for", "that", "with", "this", "from", "what", "which", "문서", "페이지", "내용", "대한"}
_LEGACY_TARGET_LABELS = {
    "ko": "한국어",
    "en": "영어",
    "ja": "일본어",
    "zh-hans": "중국어",
}
_SPECIAL_LANG_CODES = frozenset({"", "auto", "mul", "und"})
_LANGUAGE_SCRIPT_GROUPS: dict[str, frozenset[str]] = {
    "ja": frozenset({"han", "hiragana", "katakana"}),
    "zh-hans": frozenset({"han"}),
    "zh-hant": frozenset({"han"}),
    "ko": frozenset({"hangul"}),
    "hi": frozenset({"devanagari"}),
    "bn": frozenset({"bengali"}),
    "ar": frozenset({"arabic"}),
    "he": frozenset({"hebrew"}),
    "th": frozenset({"thai"}),
    "ru": frozenset({"cyrillic"}),
    "uk": frozenset({"cyrillic"}),
    "bg": frozenset({"cyrillic"}),
    "sr": frozenset({"cyrillic", "latin"}),
    "el": frozenset({"greek"}),
}
_SCRIPT_TO_DEFAULT_LANG: dict[str, str] = {
    "latin": "en",
    "hangul": "ko",
    "devanagari": "hi",
    "bengali": "bn",
    "arabic": "ar",
    "hebrew": "he",
    "cyrillic": "ru",
    "greek": "el",
    "thai": "th",
}
_PDF_PUNCTUATION = str.maketrans({
    "‘": "'", "’": "'", "‚": "'", "‛": "'",
    "“": '"', "”": '"', "„": '"', "‟": '"',
    "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "―": "-",
})
_IGNORED_PDF_CHARS = {"\u00ad", "\u200b", "\u200c", "\u200d", "\ufeff"}


@dataclass(frozen=True)
class ContextResult:
    text: str
    evidence_pages: frozenset[int]
    retrieval_count: int
    strategy: str
    evidence: tuple[dict, ...] = ()
    # Pages of the requested sections whose text did not fit the budget.
    omitted_pages: frozenset[int] = frozenset()


_SPACELESS_SCRIPTS = frozenset({"han", "hiragana", "katakana", "thai"})


def _is_spaceless_char(ch: str) -> bool:
    return _char_script_group(ch) in _SPACELESS_SCRIPTS


def has_spaceless_script(text: str) -> bool:
    return any(_is_spaceless_char(ch) for ch in text or "")


def tokenize_multilingual(text: str) -> list[str]:
    """Tokenize spaced scripts as word runs (len >= 2) and spaceless CJK/Thai runs as 2-grams."""
    if not text:
        return []
    normalized = unicodedata.normalize("NFKC", str(text))
    tokens: list[str] = []
    spaced_buf: list[str] = []
    spaceless_buf: list[str] = []

    def flush_spaced() -> None:
        if len(spaced_buf) >= 2:
            tokens.append("".join(spaced_buf).casefold())
        spaced_buf.clear()

    def flush_spaceless() -> None:
        if len(spaceless_buf) >= 2:
            run = "".join(spaceless_buf)
            tokens.extend(run[i:i + 2] for i in range(len(run) - 1))
        spaceless_buf.clear()

    for ch in normalized:
        cat = unicodedata.category(ch)
        if ch != "_" and cat[0] not in ("L", "M", "N"):
            flush_spaced()
            flush_spaceless()
            continue
        if _is_spaceless_char(ch):
            flush_spaced()
            spaceless_buf.append(ch)
        else:
            flush_spaceless()
            spaced_buf.append(ch)
    flush_spaced()
    flush_spaceless()
    return tokens


def _tokens(text: str) -> list[str]:
    return [t for t in tokenize_multilingual(text or "") if t not in _STOP]


def _normalized_pdf_text(text: str) -> tuple[str, list[int], list[int]]:
    """Normalize common PDF extractor differences while retaining source offsets."""
    normalized: list[str] = []
    starts: list[int] = []
    ends: list[int] = []
    index = 0
    while index < len(text):
        char = text[index]
        if char in _IGNORED_PDF_CHARS:
            index += 1
            continue

        # One extractor may preserve a line-end hyphen while another joins the
        # word. Only dehyphenate when an actual line break follows the hyphen.
        if char in "-‐‑‒–—―":
            next_index = index + 1
            while next_index < len(text) and text[next_index].isspace():
                next_index += 1
            separator = text[index + 1:next_index]
            if ("\n" in separator or "\r" in separator) and next_index < len(text):
                if index > 0 and text[index - 1].isalnum() and text[next_index].isalnum():
                    index = next_index
                    continue

        transformed = unicodedata.normalize("NFKC", char).translate(_PDF_PUNCTUATION)
        for output_char in transformed:
            if output_char in _IGNORED_PDF_CHARS or unicodedata.category(output_char) == "Cf":
                continue
            if output_char.isspace():
                if normalized and normalized[-1] != " ":
                    normalized.append(" ")
                    starts.append(index)
                    ends.append(index + 1)
                elif normalized:
                    ends[-1] = index + 1
                continue
            normalized.append(output_char)
            starts.append(index)
            ends.append(index + 1)
        index += 1

    while normalized and normalized[-1] == " ":
        normalized.pop()
        starts.pop()
        ends.pop()
    return "".join(normalized), starts, ends


def _normalized_source_match(source: str, selection: str) -> str | None:
    normalized_source, starts, ends = _normalized_pdf_text(source)
    normalized_selection, _, _ = _normalized_pdf_text(selection)
    if not normalized_selection:
        return None

    match_start = normalized_source.find(normalized_selection)
    match_length = len(normalized_selection)

    # PDF.js can visually insert spacing between adjacent spans that is absent
    # from cloneContents().textContent (or vice versa). For a meaningful-length
    # selection, retry without whitespace while still returning server text.
    if match_start < 0:
        def compact_match(ignore_punctuation: bool = False) -> tuple[int, int] | None:
            def retained(char: str) -> bool:
                if char.isspace():
                    return False
                return not (ignore_punctuation and unicodedata.category(char).startswith("P"))

            source_chars: list[str] = []
            source_indexes: list[int] = []
            for normalized_index, char in enumerate(normalized_source):
                if retained(char):
                    source_chars.append(char)
                    source_indexes.append(normalized_index)
            selection_chars = [char for char in normalized_selection if retained(char)]
            if len(selection_chars) < 8:
                return None
            compact_start = "".join(source_chars).find("".join(selection_chars))
            if compact_start < 0:
                return None
            compact_end = compact_start + len(selection_chars) - 1
            source_start = source_indexes[compact_start]
            source_end = source_indexes[compact_end] + 1
            if ignore_punctuation:
                if unicodedata.category(normalized_selection[0]).startswith("P"):
                    while source_start > 0 and unicodedata.category(normalized_source[source_start - 1]).startswith("P"):
                        source_start -= 1
                if unicodedata.category(normalized_selection[-1]).startswith("P"):
                    while source_end < len(normalized_source) and unicodedata.category(normalized_source[source_end]).startswith("P"):
                        source_end += 1
            return source_start, source_end

        compact_bounds = compact_match()
        # PyMuPDF and PDF.js do not always agree on whether punctuation at a
        # text-span boundary is part of the extracted text. Ignore punctuation
        # only after the stricter whitespace-insensitive match fails. Symbols
        # (for example mathematical operators) remain significant.
        if compact_bounds is None:
            compact_bounds = compact_match(ignore_punctuation=True)
        if compact_bounds is None:
            return None
        match_start, match_end = compact_bounds
    else:
        match_end = match_start + match_length

    return source[starts[match_start]:ends[match_end - 1]]


def _section_name(text: str, fallback: str) -> str:
    for line in (text or "").splitlines()[:8]:
        clean = line.strip().strip("#")
        if 3 <= len(clean) <= 120 and (line.lstrip().startswith("#") or re.match(r"^(?:\d+(?:\.\d+)*|chapter|section|장|절)\b", clean, re.I)):
            return clean
    return fallback


def chunk_pages(pages: Iterable[dict], max_chars: int = 1800) -> list[dict]:
    chunks = []
    current_section = ""
    for page in pages:
        page_num = int(page.get("page_num") or 0)
        text = (page.get("text") or "").strip()
        if not text or page_num < 1:
            continue
        current_section = _section_name(text, current_section or f"Page {page_num}")
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
        if not paragraphs:
            paragraphs = [text]
        bucket = ""
        ordinal = 0
        for paragraph in paragraphs:
            parts = [paragraph[i:i + max_chars] for i in range(0, len(paragraph), max_chars)]
            for part in parts:
                if bucket and len(bucket) + len(part) + 2 > max_chars:
                    chunks.append({"page_num": page_num, "ordinal": ordinal, "section": current_section, "content": bucket})
                    ordinal += 1
                    bucket = ""
                bucket = f"{bucket}\n\n{part}".strip()
        if bucket:
            chunks.append({"page_num": page_num, "ordinal": ordinal, "section": current_section, "content": bucket})
    return chunks


def section_chunks(pages: Sequence[dict], chunks: Sequence[dict], section: Section) -> list[dict]:
    """Chunks that hold any text of the section, in reading order."""
    texts = {int(page.get("page_num") or 0): str(page.get("text") or "") for page in pages}
    result = []
    position, page_num = 0, None
    for chunk in chunks:
        page = int(chunk["page_num"])
        if not section.start_page <= page <= section.end_page:
            continue
        text = texts.get(page, "")
        if page != page_num:
            page_num, position = page, 0
        first_line = str(chunk["content"]).split("\n", 1)[0]
        found = text.find(first_line, position)
        start = found if found >= 0 else position
        end = position = start + len(first_line)
        end = max(end, start + len(chunk["content"]))
        if page == section.start_page and end <= section.start or page == section.end_page and start >= section.end:
            continue
        result.append(chunk)
    return result


def page_coverage(doc_id: str, pages: Sequence[dict], revision: int, evidence_ids: Iterable[str]) -> tuple[list[int], list[int]]:
    """(pages whose whole text is in the evidence, pages of which only a part is)."""
    ids = set(evidence_ids)
    held: dict[int, list[bool]] = {}
    pages_by_num = {int(page.get("page_num") or 0): page for page in pages}
    for chunk in chunk_pages(pages):
        page = int(chunk["page_num"])
        held.setdefault(page, []).append(
            _chunk_evidence(doc_id, revision, chunk, pages_by_num[page])["evidence_id"] in ids)
    return [page for page, parts in held.items() if all(parts)], [
        page for page, parts in held.items() if any(parts) and not all(parts)]


def index_document_chunks(doc_id: str, pages: list[dict]) -> int:
    from services.db import get_db
    chunks = chunk_pages(pages)
    with get_db() as conn:
        try:
            conn.execute("DELETE FROM document_chunks_fts WHERE doc_id = ?", (doc_id,))
            conn.executemany(
                "INSERT INTO document_chunks_fts(doc_id,page_num,ordinal,section,content) VALUES(?,?,?,?,?)",
                [(doc_id, c["page_num"], c["ordinal"], c["section"], c["content"]) for c in chunks],
            )
            conn.commit()
        except Exception:
            return 0
    return len(chunks)


def _requested_pages(question: str, total_pages: int) -> set[int]:
    result = set()
    for match in _PAGE_RE.finditer(question or ""):
        start = match.group(1) or match.group(3)
        end = match.group(2) or match.group(4) or start
        a, b = int(start), int(end)
        if a > b:
            a, b = b, a
        result.update(range(max(1, a), min(total_pages, b) + 1))
    return result


def fts_expression(query: str, extra_terms: Sequence[str] = (), limit: int = 12) -> str:
    """OR expression for document_chunks_fts, or "" when nothing is searchable."""
    extra_tokens = [t for term in extra_terms for t in _tokens(term)]
    query_tokens = _tokens(query)
    # Prioritize expanded keywords and spaced tokens so the term cap
    # never drops source-language terms behind CJK bigrams.
    terms = list(dict.fromkeys(
        extra_tokens
        + [t for t in query_tokens if not any(_is_spaceless_char(c) for c in t)]
        + query_tokens
    ))[:limit]
    return " OR ".join(f'"{term.replace(chr(34), "")}"' for term in terms)


def _fts_rows(doc_id: str, query: str, extra_terms: Sequence[str] = ()) -> list[dict]:
    expression = fts_expression(query, extra_terms)
    if not expression:
        return []
    from services.db import get_db
    try:
        with get_db() as conn:
            rows = conn.execute(
                """SELECT page_num, ordinal, section, content, bm25(document_chunks_fts) AS rank
                   FROM document_chunks_fts WHERE document_chunks_fts MATCH ? AND doc_id = ?
                   ORDER BY rank LIMIT 30""",
                (expression, doc_id),
            ).fetchall()
        return [dict(row) for row in rows]
    except Exception:
        return []


def _extract_translation_body(raw: object) -> str:
    """Safely extract text from translations.translation JSON wrappers or legacy strings."""
    if not raw:
        return ""
    text = str(raw).strip()
    if not text:
        return ""
    if text.startswith("{") or text.startswith("["):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict):
                value = parsed.get("translation")
                return value.strip() if isinstance(value, str) else ""
            return parsed.strip() if isinstance(parsed, str) else ""
        except (TypeError, ValueError):
            if text.startswith("{"):
                if re.match(r'^\{\s*"translation"\s*:\s*"', text):
                    from services.db import extract_translation_text
                    return extract_translation_text(text)
                return ""
    return text


def _suffix_matches_target_lang(suffix: str, target_lang: str) -> bool:
    clean_suffix = (suffix or "").strip().lower()
    clean_target = (target_lang or "").strip().lower()
    if not clean_suffix or not clean_target:
        return False
    targets = [clean_target]
    legacy = _LEGACY_TARGET_LABELS.get(clean_target)
    if legacy:
        targets.append(legacy.lower())
    for tag in targets:
        if (
            clean_suffix == tag
            or clean_suffix.startswith(f"{tag}_")
            or clean_suffix.endswith(f"_{tag}")
            or f"_{tag}_" in clean_suffix
        ):
            return True
    return False


def _translated_page_rows(
    doc_id: str,
    query: str,
    target_lang: str | None,
    all_chunks: list[dict],
    content_revision: int = 1,
) -> list[dict]:
    """Score cached translations and map matching page numbers back to verbatim source chunks."""
    query_terms = set(_tokens(query))
    if not query_terms or not all_chunks:
        return []
    from services.db import get_db
    try:
        with get_db() as conn:
            db_rows = conn.execute(
                """SELECT page_num, suffix, translation, saved_at
                   FROM translations
                   WHERE doc_id = ? AND content_revision = ?
                   ORDER BY saved_at DESC""",
                (doc_id, int(content_revision)),
            ).fetchall()
    except Exception:
        return []
    if not db_rows:
        return []

    if target_lang:
        candidate_rows = [r for r in db_rows if _suffix_matches_target_lang(r["suffix"], target_lang)]
        if not candidate_rows:
            candidate_rows = [r for r in db_rows if not (r["suffix"] or "").strip()]
    else:
        candidate_rows = list(db_rows)
    if not candidate_rows:
        return []

    page_scores: dict[int, int] = {}
    for row in candidate_rows:
        page_num = int(row["page_num"] or 0)
        if page_num < 1:
            continue
        body = _extract_translation_body(row["translation"])
        if not body:
            continue
        overlap = len(query_terms.intersection(_tokens(body)))
        if overlap > page_scores.get(page_num, 0):
            page_scores[page_num] = overlap
    if not page_scores:
        return []

    top_pages = sorted(page_scores.items(), key=lambda item: (item[1], -item[0]), reverse=True)[:6]
    score_by_page = dict(top_pages)
    return [
        {**chunk, "rank": -float(score_by_page[int(chunk["page_num"])])}
        for chunk in all_chunks
        if int(chunk["page_num"]) in score_by_page
    ]


def _char_script_group(ch: str) -> str | None:
    if unicodedata.category(ch)[0] not in ("L", "M", "N"):
        return None
    cp = ord(ch)
    if 0x0041 <= cp <= 0x024F or 0x1E00 <= cp <= 0x1EFF:
        return "latin"
    if 0x4E00 <= cp <= 0x9FFF or 0x3400 <= cp <= 0x4DBF or 0xF900 <= cp <= 0xFAFF or 0x20000 <= cp <= 0x2A6DF:
        return "han"
    if 0x3040 <= cp <= 0x309F:
        return "hiragana"
    if 0x30A0 <= cp <= 0x30FF or 0x31F0 <= cp <= 0x31FF or 0xFF65 <= cp <= 0xFF9F:
        return "katakana"
    if 0xAC00 <= cp <= 0xD7AF or 0x1100 <= cp <= 0x11FF or 0x3130 <= cp <= 0x318F:
        return "hangul"
    if 0x0900 <= cp <= 0x097F:
        return "devanagari"
    if 0x0980 <= cp <= 0x09FF:
        return "bengali"
    if 0x0600 <= cp <= 0x06FF or 0x0750 <= cp <= 0x077F or 0x08A0 <= cp <= 0x08FF:
        return "arabic"
    if 0x0590 <= cp <= 0x05FF:
        return "hebrew"
    if 0x0400 <= cp <= 0x052F:
        return "cyrillic"
    if 0x0370 <= cp <= 0x03FF:
        return "greek"
    if 0x0E00 <= cp <= 0x0E7F:
        return "thai"
    return None


def _script_counts(text: str) -> dict[str, int]:
    counts: dict[str, int] = {}
    for ch in text or "":
        if unicodedata.category(ch)[0] != "L":
            continue
        group = _char_script_group(ch)
        if group:
            counts[group] = counts.get(group, 0) + 1
    return counts


def _scripts_for_language(lang_code: str) -> frozenset[str]:
    lowered = (lang_code or "").strip().lower()
    if not lowered or lowered in _SPECIAL_LANG_CODES:
        return frozenset()
    return _LANGUAGE_SCRIPT_GROUPS.get(lowered, frozenset({"latin"}))


def _resolve_doc_source_lang(doc: dict | None, pages: Sequence[dict] = ()) -> str | None:
    if doc:
        for field in ("detected_source_language", "source_language"):
            candidate = str(doc.get(field) or "").strip()
            if candidate and candidate.lower() not in _SPECIAL_LANG_CODES:
                return candidate
    sample = "\n".join(str(p.get("text") or "")[:600] for p in list(pages)[:4])[:2000]
    counts = _script_counts(sample)
    total = sum(counts.values())
    if total < 10:
        return None
    if counts.get("hiragana", 0) + counts.get("katakana", 0) >= 5:
        return "ja"
    top_group, top_count = max(counts.items(), key=lambda item: item[1])
    if top_count / total >= 0.6:
        return _SCRIPT_TO_DEFAULT_LANG.get(top_group)
    return None


def _query_differs_from_source(question: str, doc: dict | None, pages: Sequence[dict] = ()) -> bool:
    source_lang = _resolve_doc_source_lang(doc, pages)
    if not source_lang:
        return False
    allowed = _scripts_for_language(source_lang)
    if not allowed:
        return False
    terms = _tokens(question)
    if not terms:
        return False
    q_scripts = set(_script_counts(" ".join(terms)).keys())
    return bool(q_scripts - allowed)


def _load_doc_safe(doc_id: str) -> dict | None:
    if not doc_id:
        return None
    try:
        from services.db import db_get_document
        return db_get_document(doc_id)
    except Exception:
        return None


def should_expand_query(
    question: str,
    context_result: ContextResult,
    *,
    doc: dict | None = None,
    pages: Sequence[dict] = (),
) -> tuple[bool, str]:
    """Return (should_expand, source_lang) when lexical hits are sparse and query script differs."""
    if context_result.retrieval_count >= 2:
        return False, ""
    if not _tokens(question):
        return False, ""
    total_pages = max((int(p.get("page_num") or 0) for p in pages), default=0)
    if _requested_pages(question, total_pages):
        return False, ""
    chunks = chunk_pages(pages)
    if len(chunks) <= 1:
        return False, ""
    if len(pages) <= 1 and len(context_result.evidence) >= len(chunks):
        return False, ""
    source_lang = _resolve_doc_source_lang(doc, pages)
    if not source_lang:
        return False, ""
    if not _query_differs_from_source(question, {"detected_source_language": source_lang}, pages):
        return False, ""
    return True, source_lang


def _parse_expanded_keywords(raw: str) -> list[str]:
    cleaned = re.sub(r"^(?:keywords?|search\s+terms?)\s*[:：]\s*", "", (raw or "").strip(), flags=re.I)
    parts = re.split(r"[,，、;\n]+", cleaned)
    keywords: list[str] = []
    seen: set[str] = set()
    for part in parts:
        term = re.sub(r"^(?:\d+[.)]\s*|[-*•]\s*)", "", part.strip())
        term = term.strip("`'\"“”‘’[]().")
        if len(term) < 2 and not any(_is_spaceless_char(ch) for ch in term):
            continue
        if not term:
            continue
        key = term.casefold()
        if key not in seen:
            seen.add(key)
            keywords.append(term)
        if len(keywords) >= 8:
            break
    return keywords


async def expand_query_keywords(
    question: str,
    source_lang: str,
    *,
    doc: dict | None = None,
    session_id: str | None = None,
    extra_instruction: str = "",
) -> list[str]:
    """Translate cross-lingual query concepts into 0-8 source-language search keywords."""
    clean_question = (question or "").strip()
    if not clean_question:
        return []
    from services.languages import SPECIAL_SOURCE_LANGUAGE_CODES, language_name
    if not source_lang or source_lang.lower() in SPECIAL_SOURCE_LANGUAGE_CODES:
        return []
    try:
        target_lang_name = language_name(source_lang)
    except (KeyError, ValueError):
        return []

    effective_doc = doc if doc is not None else (_load_doc_safe(session_id or "") or {"processing_policy": "inherit"})
    from config import get_chat_provider
    from services import llm_client, processing_policy

    try:
        processing_policy.ensure_processing_allowed(effective_doc, "chat")
    except Exception:
        return []
    if processing_policy.has_local_only([effective_doc]) and not processing_policy.provider_is_local(get_chat_provider()):
        return []

    prompt = (
        f"Translate the key concepts in this query into 3 to 8 concise comma-separated search keywords "
        f"in {target_lang_name}. Return keywords only.{extra_instruction}\n\nQuery: {clean_question[:400]}"
    )
    ephemeral_id = llm_client.ephemeral_session_id(session_id or "_query_expansion")

    async def _collect() -> str:
        chunks: list[str] = []
        async for token in llm_client.stream_chat(
            "You extract concise document search keywords.",
            [{"role": "user", "content": prompt}],
            session_id=ephemeral_id,
            usage_label="query_expansion",
            effort_override="low",
        ):
            if token:
                chunks.append(token)
                if sum(len(chunk) for chunk in chunks) > 512:
                    break
        return "".join(chunks)

    try:
        raw = await asyncio.wait_for(_collect(), timeout=8.0)
    except Exception:
        return []
    return _parse_expanded_keywords(raw)


def _chunk_evidence(doc_id: str, revision: int, chunk: dict, page: dict) -> dict:
    content = str(chunk.get("content") or "").strip()
    page_text = str(page.get("text") or "")
    char_start = page_text.find(content)
    if char_start < 0:
        probe = content[:120]
        char_start = page_text.find(probe) if probe else -1
    char_end = char_start + len(content) if char_start >= 0 else None
    occurrence = 1
    if char_start >= 0 and content:
        occurrence = page_text[:char_start].count(content) + 1
    bbox = None
    for block in page.get("blocks") or []:
        block_text = str(block.get("text") or "") if isinstance(block, dict) else ""
        if content[:80] and content[:80] in block_text:
            bbox = block.get("bbox")
            break
    chunk_page_num = chunk.get("page_num")
    chunk_ordinal = chunk.get("ordinal")
    identity = f"{doc_id}:{revision}:{chunk_page_num}:{chunk_ordinal}:{char_start}:{content}"
    evidence_id = "ev_" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:20]
    return {
        "evidence_id": evidence_id,
        "content_revision": int(revision),
        "page_num": int(chunk.get("page_num") or 0),
        "section": str(chunk.get("section") or ""),
        "quote": content,
        "char_start": char_start if char_start >= 0 else None,
        "char_end": char_end,
        "occurrence": occurrence,
        "bbox": bbox,
    }


def resolve_page_selected_text(
    pages: list[dict], page_num: int, selected_text: str | None,
) -> str | None:
    """Return the canonical source substring only when it exists on the page."""
    selection = (selected_text or "").strip()
    if not selection:
        return None
    page = next(
        (item for item in pages if int(item.get("page_num") or 0) == int(page_num)),
        None,
    )
    if page is None:
        return None
    source = str(page.get("text") or "")
    exact_start = source.find(selection)
    if exact_start >= 0:
        return source[exact_start:exact_start + len(selection)]

    # Browser text selection and PDF extraction commonly disagree only on line
    # breaks or repeated spaces. Match those boundaries flexibly, but return the
    # original server-side substring rather than any client-provided characters.
    parts = re.split(r"\s+", selection)
    if not parts:
        return None
    match = re.search(r"\s+".join(re.escape(part) for part in parts), source)
    if match:
        return match.group(0)
    return _normalized_source_match(source, selection)


def format_evidence_block(item: dict) -> str:
    """One citable evidence block, as the model sees it."""
    return (
        f"[E:{item['evidence_id']}] Page {item['page_num'] or '?'} · {item['section'] or 'Document'}\n"
        f"{item['quote']}"
    )


def restore_evidence(doc_id: str, pages: list[dict], revision: int, answer: str,
                     evidence: tuple[dict, ...] | list[dict], earlier: dict) -> list[dict]:
    """Rebuild evidence a resumed CLI session saw in earlier turns and the answer
    cites again. IDs are deterministic, so recomputing the cited pages' chunks finds
    them; ids from an older content revision or a past text selection stay missing."""
    known = {item["evidence_id"] for item in evidence}
    wanted = {eid: earlier[eid] for eid in _EVIDENCE_CITATION_RE.findall(answer or "")
              if eid not in known and eid in earlier}
    if not wanted:
        return []
    want_pages = set(wanted.values())
    pages_by_num = {int(page.get("page_num") or 0): page for page in pages}
    restored = []
    for chunk in chunk_pages(pages):
        if chunk["page_num"] in want_pages:
            item = _chunk_evidence(doc_id, revision, chunk, pages_by_num.get(chunk["page_num"], {}))
            if item["evidence_id"] in wanted:
                restored.append(item)
    return restored


def _merge_ranked_rows(rows_by_key: dict[tuple[int, int], dict], new_rows: Iterable[dict]) -> None:
    for row in new_rows:
        key = (int(row["page_num"]), int(row.get("ordinal") or 0))
        existing = rows_by_key.get(key)
        if existing is None:
            rows_by_key[key] = row
        else:
            rows_by_key[key] = {
                **existing,
                "rank": float(existing.get("rank") or 0.0) + float(row.get("rank") or 0.0),
            }


def retrieve_context(doc_id: str, pages: list[dict], question: str, current_page: int | None = None,
                     selected_text: str | None = None, budget: int = 40000, max_chunks: int = 14,
                     content_revision: int = 1, doc: dict | None = None,
                     extra_query_terms: Sequence[str] = (), target_lang: str | None = None,
                     sections: Sequence[Section] = ()) -> ContextResult:
    """`sections` are the ones the question names (document_outline.sections_in_question): all of their
    text goes first, then the page on screen, then what the search finds."""
    all_chunks = chunk_pages(pages)
    total_pages = max((int(p.get("page_num") or 0) for p in pages), default=0)
    from services.document_policy import feature_enabled
    fts_enabled = feature_enabled("document_fts")
    extra_tokens = [t for term in extra_query_terms for t in _tokens(term)]
    has_spaceless = any(
        _is_spaceless_char(ch)
        for ch in (question or "") + " " + " ".join(extra_query_terms or ())
    )
    fts_rows = _fts_rows(doc_id, question, extra_terms=extra_tokens) if fts_enabled else []
    if fts_enabled and not fts_rows and all_chunks:
        index_document_chunks(doc_id, pages)
        fts_rows = _fts_rows(doc_id, question, extra_terms=extra_tokens)

    rows_by_key: dict[tuple[int, int], dict] = {}
    _merge_ranked_rows(rows_by_key, fts_rows)

    if not rows_by_key or has_spaceless:
        query_terms = set(_tokens(question)) | set(extra_tokens)
        if query_terms:
            lexical_rows = [
                {**chunk, "rank": -float(overlap)}
                for chunk in all_chunks
                if (overlap := len(query_terms.intersection(_tokens(chunk["content"]))))
            ]
            _merge_ranked_rows(rows_by_key, lexical_rows)

    used_translated_pages = False
    resolved_doc = doc
    has_non_ascii_query = any(ord(ch) > 127 for ch in (question or ""))
    if not rows_by_key or len(rows_by_key) < 2 or has_spaceless or has_non_ascii_query:
        if resolved_doc is None and (not rows_by_key or has_non_ascii_query):
            resolved_doc = _load_doc_safe(doc_id)
        doc_source_lang = _resolve_doc_source_lang(resolved_doc, pages)
        effective_target_lang = target_lang or (resolved_doc or {}).get("preferred_target_language")
        if effective_target_lang and doc_source_lang and effective_target_lang.lower() == doc_source_lang.lower():
            effective_target_lang = None
        if not rows_by_key or _query_differs_from_source(question, resolved_doc, pages):
            translated_rows = _translated_page_rows(
                doc_id, question, effective_target_lang, all_chunks, content_revision=content_revision,
            )
            if translated_rows:
                used_translated_pages = True
                _merge_ranked_rows(rows_by_key, translated_rows)

    rows = list(rows_by_key.values())
    retrieval_count = len(rows)
    used_query_expansion = bool(extra_tokens) and retrieval_count > 0

    requested = _requested_pages(question, total_pages)
    page_priority = set(requested)
    if current_page and 1 <= current_page <= total_pages:
        page_priority.add(current_page)

    def score(row: dict) -> tuple[float, int, int]:
        page = int(row["page_num"])
        lexical = -float(row.get("rank") or 0.0)
        explicit = 100.0 if page in requested else 0.0
        proximity = 0.0 if not current_page else max(0.0, 24.0 - abs(page - current_page) * 6.0)
        return (lexical + explicit + proximity, -page, -int(row.get("ordinal") or 0))

    ranked = sorted(rows, key=score, reverse=True)
    by_key = {(int(c["page_num"]), int(c["ordinal"])): c for c in all_chunks}
    selected = []
    seen = set()

    def key_of(chunk: dict) -> tuple[int, int]:
        return int(chunk["page_num"]), int(chunk.get("ordinal") or 0)

    for section in sections:
        for c in section_chunks(pages, all_chunks, section):
            if key_of(c) not in seen:
                selected.append(c); seen.add(key_of(c))
    in_sections = set(seen)

    # Always retain explicit/current page evidence, even when query terms are sparse.
    for c in all_chunks:
        if int(c["page_num"]) in page_priority:
            key = (int(c["page_num"]), int(c["ordinal"]))
            if key not in seen:
                selected.append(c); seen.add(key)
    for row in ranked:
        key = (int(row["page_num"]), int(row.get("ordinal") or 0))
        if key not in seen:
            selected.append(by_key.get(key, row)); seen.add(key)
        # Extend within the same section by one adjacent paragraph.
        neighbor = by_key.get((key[0], key[1] + 1))
        if neighbor and neighbor.get("section") == row.get("section"):
            nkey = (key[0], key[1] + 1)
            if nkey not in seen:
                selected.append(neighbor); seen.add(nkey)
        if len(selected) >= max_chunks:
            break
    if not selected:
        selected = all_chunks[:min(4, max_chunks)]

    blocks = []
    evidence_items = []
    omitted_pages = set()
    pages_by_num = {int(page.get("page_num") or 0): page for page in pages}
    if selected_text:
        page_num = current_page if current_page and current_page > 0 else 0
        selected_chunk = {
            "page_num": page_num, "ordinal": -1,
            "section": "Selected text", "content": selected_text.strip(),
        }
        selected_evidence = _chunk_evidence(
            doc_id, content_revision, selected_chunk, pages_by_num.get(page_num, {}),
        )
        evidence_items.append(selected_evidence)
        blocks.append(format_evidence_block(selected_evidence))
    for row in selected:
        page_num = int(row["page_num"])
        evidence_item = _chunk_evidence(
            doc_id, content_revision, row, pages_by_num.get(page_num, {}),
        )
        block_text = format_evidence_block(evidence_item)
        if sum(len(item) + 2 for item in blocks) + len(block_text) > budget:
            if key_of(row) in in_sections:
                omitted_pages.add(page_num)
            continue
        blocks.append(block_text)
        evidence_items.append(evidence_item)
    strategy_parts = ["fts5" if fts_enabled else "lexical"]
    if used_translated_pages:
        strategy_parts.append("translated-page")
    if used_query_expansion:
        strategy_parts.append("query-expansion")
    strategy_parts.extend(["page-proximity", "section"])
    strategy = "+".join(strategy_parts)
    evidence_pages = frozenset(item["page_num"] for item in evidence_items if item["page_num"] > 0)
    return ContextResult(
        "\n\n".join(blocks), evidence_pages, retrieval_count, strategy, tuple(evidence_items), frozenset(omitted_pages),
    )


def validate_page_citations(answer: str, evidence_pages: set[int] | frozenset[int]) -> tuple[str, list[str]]:
    invalid = []
    def replace(match: re.Match) -> str:
        start, end = int(match.group(2)), int(match.group(3) or match.group(2))
        cited = set(range(min(start, end), max(start, end) + 1))
        if cited and cited.issubset(evidence_pages):
            return match.group(0)
        invalid.append(match.group(0))
        return "[unverified page citation removed]"
    return _CITATION_RE.sub(replace, answer or ""), invalid


_EVIDENCE_CITATION_RE = re.compile(r"\[E:([A-Za-z0-9_-]+)\]")
# 첨자(x_1, W^2)와 이름 속 숫자(BM25, GPT-4)는 수치 주장이 아니다.
_NUMBER_RE = re.compile(r"(?<![A-Za-z0-9_^-])\d+(?:[.,]\d+)?%?")
# 코드 블록, 제목 줄, 목록 번호("1. ")는 주장이 아니라 서식이다.
_NON_CLAIM_RE = re.compile(r"```.*?```|^[ \t]*#[^\n]*|^[ \t]*(?:[-*+]|\d+[.)])[ \t]+", re.S | re.M)
# 문장부호 뒤에 붙은 인용("... BM25. [E:x]")은 앞 문장의 인용이다.
_TRAILING_CITATION_RE = re.compile(r"([.!?。！？।॥؟۔])((?:\s*\[E:[A-Za-z0-9_-]+\])+)")


def validate_evidence_citations(answer: str, evidence: tuple[dict, ...] | list[dict]) -> tuple[str, list[dict], dict]:
    """Allow only supplied evidence IDs and expose page citations to the UI."""
    by_id = {item["evidence_id"]: item for item in evidence}
    cited_ids = []
    invalid_ids = []
    citation_links = {}
    length_delta = 0

    def replace(match: re.Match) -> str:
        nonlocal length_delta
        evidence_id = match.group(1)
        item = by_id.get(evidence_id)
        if item is None:
            invalid_ids.append(evidence_id)
            replacement = "[unverified citation removed]"
            length_delta += len(replacement) - len(match.group())
            return replacement
        cited_ids.append(evidence_id)
        page_num = item["page_num"]
        replacement = f"[p.{page_num}]"
        citation_links[match.start() + length_delta] = evidence_id
        length_delta += len(replacement) - len(match.group())
        return replacement

    displayed = _EVIDENCE_CITATION_RE.sub(replace, answer or "")
    cited = [by_id[evidence_id] for evidence_id in dict.fromkeys(cited_ids)]
    # 수치는 문장마다 인용해야 하지만, 충분성은 문단(줄) 단위로 본다 - 문단 끝 인용 하나가 그 문단을 덮는다.
    claims_text = _TRAILING_CITATION_RE.sub(r"\2\1", _NON_CLAIM_RE.sub("", answer or ""))
    lines = [line.strip() for line in claims_text.splitlines() if line.strip()]
    sentences = [part.strip() for line in lines for part in re.split(r"(?<=[.!?])\s+|(?<=[。！？।॥؟۔])\s*", line) if part.strip()]
    numeric_without_citation = [
        sentence[:240] for sentence in sentences
        if _NUMBER_RE.search(sentence) and not _EVIDENCE_CITATION_RE.search(sentence)
    ]
    claim_lines = [line for line in lines if len(line) >= 24]
    claim_count = len(claim_lines)
    cited_lines = sum(1 for line in claim_lines if _EVIDENCE_CITATION_RE.search(line))
    insufficient = claim_count >= 3 and cited_lines * 2 < claim_count
    risks = []
    if invalid_ids:
        risks.append("invalid_evidence_id")
    if numeric_without_citation:
        risks.append("uncited_numeric_claim")
    if insufficient:
        risks.append("insufficient_citation_coverage")
    verification = {
        "status": "risk" if risks else "verified_structure",
        "risks": risks,
        "invalid_evidence_ids": list(dict.fromkeys(invalid_ids)),
        "uncited_numeric_claims": numeric_without_citation,
        "claim_count": claim_count,
        "citation_links": citation_links,
        "citation_count": len(set(cited_ids)),
    }
    return displayed, cited, verification
