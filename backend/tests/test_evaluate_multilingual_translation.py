"""Tests for backend/scripts/evaluate_multilingual_translation.py."""

import json
import os
import sqlite3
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


def test_fixture_excerpts_and_dry_run_cli(tmp_path):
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

    eval_db = tmp_path / "eval.db"
    repo_db = BACKEND_DIR / "easypaper.db"
    repo_db_existed_before = repo_db.exists()
    env = {
        **os.environ,
        "DB_PATH": str(eval_db),
        "EASYPAPER_CONFIG_DIR": str(tmp_path),
    }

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
        env=env,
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
    assert payload["translation_provider"] is None
    assert payload["translation_model"] is None
    assert payload["judge_provider"] is None
    assert payload["judge_model"] is None
    assert len(payload["results"]) == 4 * 4
    assert not eval_db.exists()
    if not repo_db_existed_before:
        assert not repo_db.exists()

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
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert md_proc.returncode == 0, md_proc.stderr
    assert "# Multilingual Academic Translation Evaluation (Dry-Run)" in md_proc.stdout
    assert "| `ja` |" in md_proc.stdout
    assert "| `hi` |" in md_proc.stdout
    assert "8/8 passed" in md_proc.stdout
    assert not eval_db.exists()
    if not repo_db_existed_before:
        assert not repo_db.exists()


def test_dry_run_cli_does_not_crash_when_lab_mode_enabled(tmp_path):
    lab_db = tmp_path / "lab_enabled.db"
    with sqlite3.connect(lab_db) as conn:
        conn.execute("CREATE TABLE lab_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL)")
        conn.execute("INSERT INTO lab_settings (id, enabled) VALUES (1, 1)")
        conn.commit()

    env = {
        **os.environ,
        "DB_PATH": str(lab_db),
        "EASYPAPER_CONFIG_DIR": str(tmp_path),
    }
    script_path = SCRIPTS_DIR / "evaluate_multilingual_translation.py"
    proc = subprocess.run(
        [
            sys.executable,
            str(script_path),
            "--langs",
            "ja",
            "--judge",
            "--dry-run",
            "--format",
            "json",
        ],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout)
    assert payload["dry_run"] is True
    assert payload["failed"] == 0


def test_live_mode_provider_metadata_handles_lab_mode_runtime_error(monkeypatch):
    import asyncio
    import config
    import services.llm_client as llm_client
    import evaluate_multilingual_translation as emt

    def raise_lab_error():
        raise RuntimeError("Lab inference requires an explicit user identity.")

    monkeypatch.setattr(config, "get_trans_provider", raise_lab_error)
    monkeypatch.setattr(config, "get_trans_model", raise_lab_error)
    monkeypatch.setattr(config, "get_chat_provider", raise_lab_error)
    monkeypatch.setattr(config, "get_chat_model", raise_lab_error)

    async def fake_stream_translation(*args, **kwargs):
        yield "[S0] First sentence 50 ms. [S1] Second sentence."

    async def fake_stream_chat(*args, **kwargs):
        yield "1. 자연스러움: 5점"

    monkeypatch.setattr(llm_client, "stream_translation", fake_stream_translation)
    monkeypatch.setattr(llm_client, "stream_chat", fake_stream_chat)
    monkeypatch.setattr(
        emt,
        "FIXTURE_EXCERPTS",
        ({"id": "mini", "domain": "Mini", "text": "First sentence 50 ms. Second sentence."},),
    )

    report = asyncio.run(emt.evaluate(["ja"], judge=True, dry_run=False))
    assert report["passed"] == 1
    assert report["translation_provider"] == config.TRANS_PROVIDER
    assert report["translation_model"] == config.TRANS_MODEL
    assert report["judge_provider"] == config.CHAT_PROVIDER
    assert report["judge_model"] == config.CHAT_MODEL
