"""Tests for backend/scripts/evaluate_multilingual_translation.py."""

import json
import subprocess
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = BACKEND_DIR / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


def test_check_translation_invariants_passes_aligned_balanced_output():
    from evaluate_multilingual_translation import check_translation_invariants

    source = (
        "Scaled attention computes $f(x) = x^2 + \\alpha$ in 50 ms. "
        "See https://example.org/paper for code `run_eval.py`."
    )
    tagged_output = (
        "[S0] スケール付きアテンションは $f(x) = x^2 + \\alpha$ を 50 ms で計算する。\n"
        "[S1] コード `run_eval.py` については https://example.org/paper を参照されたい。"
    )

    result = check_translation_invariants(source, tagged_output, "ja")
    assert result["passed"] is True
    assert result["errors"] == []
    assert result["tags"]["ok"] is True
    assert result["tags"]["missing"] == []
    assert result["latex"]["ok"] is True
    assert result["integrity"]["ok"] is True
    assert result["sentence_roundtrip"]["source_count"] == 2
    assert result["sentence_roundtrip"]["translation_count"] == 2


def test_check_translation_invariants_flags_missing_tag():
    from evaluate_multilingual_translation import check_translation_invariants

    source = "First sentence reports 12% gain. Second sentence confirms stability."
    tagged_output = "[S0] 第一文は12%の向上を報告する。第二文は安定性を確認する。"

    result = check_translation_invariants(source, tagged_output, "ja")
    assert result["passed"] is False
    assert result["tags"]["ok"] is False
    assert "[S1]" in result["tags"]["missing"]
    assert any("[S1]" in err for err in result["errors"])


def test_check_translation_invariants_flags_unbalanced_latex():
    from evaluate_multilingual_translation import check_translation_invariants

    source = "The objective minimizes $L(\\theta) = \\sum_i x_i$. Convergence holds."
    tagged_output = "[S0] 目的関数は $L(\\theta) = \\sum_i x_i を最小化する。 [S1] 収束が成り立つ。"

    result = check_translation_invariants(source, tagged_output, "ja")
    assert result["passed"] is False
    assert result["latex"]["ok"] is False
    assert result["latex"]["issues"]
    assert any("LaTeX" in err or "$" in err for err in result["errors"])


def test_check_translation_invariants_flags_integrity_failure():
    from evaluate_multilingual_translation import check_translation_invariants

    source = (
        "Run `python train.py --epochs 10` on https://example.org/repo. "
        "Peak latency stays below 45 ms."
    )
    # Drops the URL and alters numeric latency value
    tagged_output = "[S0] `python train.py --epochs 10` を実行する。 [S1] 最大遅延は 99 ms 未満に留まる。"

    result = check_translation_invariants(source, tagged_output, "ja")
    assert result["passed"] is False
    assert result["integrity"]["ok"] is False
    assert result["integrity"]["missing"]
    assert any("integrity" in err.lower() for err in result["errors"])


def test_check_translation_invariants_allows_localized_unit_with_warning():
    from evaluate_multilingual_translation import check_translation_invariants

    source = "Latency dropped to 50 ms. Memory stayed at 16 GB."
    tagged_output = "[S0] 延迟降至 50 毫秒。 [S1] 内存保持在 16 吉字节。"

    result = check_translation_invariants(source, tagged_output, "zh-Hans")
    assert result["passed"] is True
    assert result["integrity"]["ok"] is True
    assert any(w.get("code") == "translation_unit_localized_warning" for w in result["warnings"])


def test_fixture_excerpts_and_dry_run_cli():
    from evaluate_multilingual_translation import FIXTURE_EXCERPTS, build_judge_prompt

    assert len(FIXTURE_EXCERPTS) == 4
    ids = {item["id"] for item in FIXTURE_EXCERPTS}
    assert len(ids) == 4

    judge_sys, judge_user = build_judge_prompt(
        "Sample source.", "サンプル訳文。", "ja", fixture_id="ml_math"
    )
    assert "한국어" in judge_sys or "Korean" in judge_sys
    assert "Sample source." in judge_user
    assert "サンプル訳文。" in judge_user

    script_path = SCRIPTS_DIR / "evaluate_multilingual_translation.py"
    proc = subprocess.run(
        [
            sys.executable,
            str(script_path),
            "--langs",
            "ja,zh-Hans,zh-Hant,hi",
            "--judge",
            "--dry-run",
            "--format",
            "json",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout)
    assert payload["dry_run"] is True
    assert payload["langs"] == ["ja", "zh-Hans", "zh-Hant", "hi"]
    assert payload["judge"] is True
    assert payload["failed"] == 0
    assert len(payload["results"]) == 4 * 4

    # Verify Markdown stdout summary format as well
    md_proc = subprocess.run(
        [
            sys.executable,
            str(script_path),
            "--langs",
            "ja,hi",
            "--dry-run",
            "--format",
            "markdown",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert md_proc.returncode == 0, md_proc.stderr
    assert "# Multilingual Academic Translation Evaluation (Dry-Run)" in md_proc.stdout
    assert "| `ja` |" in md_proc.stdout
    assert "| `hi` |" in md_proc.stdout
    assert "8/8 passed" in md_proc.stdout
