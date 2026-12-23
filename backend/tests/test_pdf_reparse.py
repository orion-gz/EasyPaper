import json
import os
import subprocess
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

import fitz
import pytest


def _make_document(isolated_dirs, doc_id="reparse-doc"):
    library_dir = Path(isolated_dirs["library_dir"])
    doc_dir = library_dir / doc_id
    doc_dir.mkdir(parents=True)
    pdf_path = doc_dir / "document.pdf"
    pdf = fitz.open()
    page = pdf.new_page()
    page.insert_text((72, 72), "Original document text for parser diagnostics.")
    pdf.save(pdf_path)
    pdf.close()
    isolated_dirs["db"].db_save_document(
        doc_id, "testuser", "paper.pdf", str(pdf_path), 1,
        {"title": "Paper", "bibliography": {"old": True}},
        parser_engine="pymupdf", parser_version="test-old",
    )
    return pdf_path


def _insert_preview(isolated_dirs, doc_id, staging_path, source_revision=1, status="succeeded"):
    from services.pdf_diagnostics import pdf_fingerprint

    task_id = "preview-" + doc_id
    now = datetime.now(timezone.utc).isoformat()
    document = isolated_dirs["db"].db_get_document(doc_id)
    source_fingerprint = pdf_fingerprint(document["pdf_path"])
    with isolated_dirs["db"].get_db() as conn:
        conn.execute(
            """INSERT INTO reparse_previews
               (id, doc_id, candidate_engine, status, source_revision, source_pdf_fingerprint,
                staging_path, current_report, candidate_report, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (task_id, doc_id, "pdfplumber", status, source_revision, source_fingerprint,
             str(staging_path), "{}", "{}", now, now),
        )
        conn.commit()
    return task_id


def test_diagnostics_report_real_metrics_without_fake_ocr_confidence():
    from services.pdf_diagnostics import diagnose_pages

    pages = [
        {"page_num": 1, "text": "", "blocks": [], "parser_engine": "pymupdf"},
        {
            "page_num": 2,
            "text": "Repeated line\nRepeated line\nBad \ufffd text",
            "blocks": [{"bbox": [0, 0, 10, 10], "text": "x"}],
            "parser_engine": "pymupdf",
        },
    ]
    report = diagnose_pages(pages, [{"page": 2, "label": "Table 1"}], "pymupdf", "1.0")
    assert report["problem_pages"] == [1, 2]
    assert report["pages"][0]["empty_text"] is True
    assert report["pages"][1]["repeated_line_count"] == 1
    assert report["pages"][1]["table_count"] == 1
    assert report["pages"][1]["ocr_confidence"] is None


def test_pages_cache_invalidates_parser_engine_and_version(isolated_dirs, tmp_path):
    from services.cache import get_cached_pages, save_pages_cache

    pdf_path = tmp_path / "cache.pdf"
    pdf_path.write_bytes(b"%PDF cache identity")
    pages = [{"page_num": 1, "text": "cached", "parser_engine": "pymupdf"}]
    save_pages_cache("cache-doc", str(pdf_path), pages, "pymupdf", "1.0")
    assert get_cached_pages("cache-doc", str(pdf_path), "pymupdf", "1.0") == pages
    assert get_cached_pages("cache-doc", str(pdf_path), "pdfplumber", "1.0") is None
    assert get_cached_pages("cache-doc", str(pdf_path), "pymupdf", "2.0") is None


@pytest.mark.asyncio
async def test_apply_reparse_increments_revision_and_preserves_user_data(isolated_dirs, monkeypatch):
    from routers import upload
    from services import reparse
    from services.pdf_diagnostics import diagnose_pages, pdf_fingerprint

    pdf_path = _make_document(isolated_dirs)
    monkeypatch.setattr(reparse, "LIBRARY_DIR", str(isolated_dirs["library_dir"]))
    old_pages = [{"page_num": 1, "text": "Original text", "parser_engine": "pymupdf"}]
    new_pages = [{"page_num": 1, "text": "Improved candidate text", "parser_engine": "pdfplumber",
                  "blocks": [{"bbox": [0, 0, 100, 20], "text": "Improved candidate text", "type": 0}]}]
    new_pages[0]["layout"] = {"rule_version": "1", "needs_review": False}
    report = diagnose_pages(new_pages, [], "pdfplumber", "test-new")
    staging_path = isolated_dirs["library_dir"] / "candidate.json"
    staging_path.write_text(json.dumps({
        "pdf_fingerprint": pdf_fingerprint(str(pdf_path)),
        "parser_engine": "pdfplumber",
        "parser_version": "test-new",
        "pages": new_pages,
        "images": [{"page": 1, "label": "Figure 1"}],
        "diagnostics": report,
    }), encoding="utf-8")
    task_id = _insert_preview(isolated_dirs, "reparse-doc", staging_path)

    db = isolated_dirs["db"]
    db.db_save_translation("reparse-doc", 1, "old translation", "ko")
    db.db_save_page_insight("reparse-doc", 1, "summary", "old summary", "ko")
    db.db_save_chat_message("reparse-doc", "user", "question")
    db.db_save_chat_message("reparse-doc", "assistant", "old answer")
    db.db_put_annotations("reparse-doc", {"page_1": [{"id": "a1"}]})
    db.db_put_memos("reparse-doc", {"page_1": [{"id": "m1"}]})
    sessions = {
        "reparse-doc": {
            "pdf_path": str(pdf_path), "pages": old_pages, "total_pages": 1,
            "metadata": {"title": "Paper", "bibliography": {"old": True}},
            "username": "testuser",
        }
    }
    monkeypatch.setattr(upload, "sessions", sessions)

    result = await reparse.apply_preview("reparse-doc", task_id, sessions)

    assert result["content_revision"] == 2
    doc = db.db_get_document("reparse-doc")
    assert doc["content_revision"] == 2
    assert doc["parser_engine"] == "pdfplumber"
    assert "bibliography" not in doc["metadata"]
    assert doc["metadata"]["layout_rule_version"] == "1"
    assert sessions["reparse-doc"]["pages"] == new_pages
    assert db.db_get_translation("reparse-doc", 1, "ko", fallback=False) is None
    assert db.db_get_translation("reparse-doc", 1, "ko", fallback=False, content_revision=1) == "old translation"
    assert db.db_get_page_insight("reparse-doc", 1, "summary", "ko") is None
    assert db.db_get_annotations("reparse-doc")["data"]["page_1"][0]["id"] == "a1"
    assert db.db_get_memos("reparse-doc")["data"]["page_1"][0]["id"] == "m1"
    history = db.db_get_chat_history("reparse-doc", include_revision=True)
    assert history[-1]["stale"] is True
    assert reparse.get_diagnostics("reparse-doc")["parser_engine"] == "pdfplumber"
    with db.get_db() as conn:
        fts = conn.execute(
            "SELECT content FROM document_chunks_fts WHERE doc_id = ?", ("reparse-doc",)
        ).fetchall()
        preview_status = conn.execute(
            "SELECT status FROM reparse_previews WHERE id = ?", (task_id,)
        ).fetchone()["status"]
    assert any("Improved candidate text" in row["content"] for row in fts)
    assert preview_status == "applied"


@pytest.mark.asyncio
async def test_apply_revision_conflict_keeps_existing_content(isolated_dirs, monkeypatch):
    from services import reparse
    from services.pdf_diagnostics import diagnose_pages, pdf_fingerprint

    pdf_path = _make_document(isolated_dirs, "conflict-doc")
    pages = [{"page_num": 1, "text": "candidate", "parser_engine": "pdfplumber"}]
    staging_path = isolated_dirs["library_dir"] / "conflict.json"
    staging_path.write_text(json.dumps({
        "pdf_fingerprint": pdf_fingerprint(str(pdf_path)),
        "parser_engine": "pdfplumber", "parser_version": "2",
        "pages": pages, "images": [],
        "diagnostics": diagnose_pages(pages, [], "pdfplumber", "2"),
    }), encoding="utf-8")
    task_id = _insert_preview(isolated_dirs, "conflict-doc", staging_path)
    with isolated_dirs["db"].get_db() as conn:
        conn.execute("UPDATE documents SET content_revision = 2 WHERE id = ?", ("conflict-doc",))
        conn.commit()

    sessions = {"conflict-doc": {"pages": [{"page_num": 1, "text": "still current"}]}}
    cancelled = []
    monkeypatch.setattr(reparse, "_cancel_derived_tasks", lambda doc_id: cancelled.append(doc_id))
    with pytest.raises(RuntimeError, match="content_revision_conflict"):
        await reparse.apply_preview("conflict-doc", task_id, sessions)
    assert sessions["conflict-doc"]["pages"][0]["text"] == "still current"
    assert isolated_dirs["db"].db_get_document("conflict-doc")["parser_engine"] == "pymupdf"
    assert cancelled == []


@pytest.mark.asyncio
async def test_apply_rejects_pdf_changed_after_preview_started(isolated_dirs, monkeypatch):
    from services import reparse
    from services.pdf_diagnostics import diagnose_pages, pdf_fingerprint

    pdf_path = _make_document(isolated_dirs, "pdf-conflict")
    original_fingerprint = pdf_fingerprint(str(pdf_path))
    pages = [{"page_num": 1, "text": "candidate", "parser_engine": "pdfplumber"}]
    staging_path = isolated_dirs["library_dir"] / "pdf-conflict.json"
    staging_path.write_text(json.dumps({
        "pdf_fingerprint": original_fingerprint,
        "parser_engine": "pdfplumber", "parser_version": "2",
        "pages": pages, "images": [],
        "diagnostics": diagnose_pages(pages, [], "pdfplumber", "2"),
    }), encoding="utf-8")
    task_id = _insert_preview(isolated_dirs, "pdf-conflict", staging_path)
    pdf_path.write_bytes(pdf_path.read_bytes() + b"\n% replaced after preview")
    cancelled = []
    monkeypatch.setattr(reparse, "_cancel_derived_tasks", lambda doc_id: cancelled.append(doc_id))

    with pytest.raises(RuntimeError, match="pdf_revision_conflict"):
        await reparse.apply_preview("pdf-conflict", task_id, {})
    assert isolated_dirs["db"].db_get_document("pdf-conflict")["content_revision"] == 1
    assert cancelled == []


@pytest.mark.asyncio
async def test_candidate_worker_failure_does_not_change_document(isolated_dirs, monkeypatch):
    from services import reparse

    pdf_path = _make_document(isolated_dirs, "worker-fail")
    output_path = isolated_dirs["library_dir"] / "worker-fail.json"
    task_id = _insert_preview(
        isolated_dirs, "worker-fail", output_path, status="queued",
    )

    async def fail_subprocess(*_args, **_kwargs):
        raise FileNotFoundError("parser executable missing")

    monkeypatch.setattr(reparse.asyncio, "create_subprocess_exec", fail_subprocess)
    await reparse._run_preview(task_id, str(pdf_path))

    assert reparse.get_preview(task_id)["status"] == "failed"
    doc = isolated_dirs["db"].db_get_document("worker-fail")
    assert doc["content_revision"] == 1
    assert doc["parser_engine"] == "pymupdf"


def test_mineru_preview_uses_isolated_parser_venv(monkeypatch, tmp_path):
    from services import reparse
    import venv_manager

    mineru_venv = tmp_path / "mineru-venv"
    python_path = mineru_venv / "bin" / "python"
    python_path.parent.mkdir(parents=True)
    python_path.write_text("", encoding="utf-8")
    monkeypatch.setattr(venv_manager, "MINERU_VENV", str(mineru_venv))
    monkeypatch.setattr(venv_manager, "is_packaged_desktop", lambda: False)

    command, _env = reparse._worker_command("mineru", "/tmp/source.pdf", "/tmp/result.json")
    assert command[0] == str(python_path)
    assert command[-2:] == ["--output", "/tmp/result.json"]


def test_parser_worker_writes_complete_staging_payload(tmp_path):
    pdf_path = tmp_path / "worker.pdf"
    pdf = fitz.open()
    page = pdf.new_page()
    page.insert_text((72, 72), "Worker extraction text")
    pdf.save(pdf_path)
    pdf.close()
    output_path = tmp_path / "result.json"
    backend_dir = Path(__file__).resolve().parents[1]

    result = subprocess.run(
        [sys.executable, str(backend_dir / "parser_worker.py"), "--pdf", str(pdf_path),
         "--engine", "pymupdf", "--output", str(output_path)],
        cwd=backend_dir, capture_output=True, text=True, timeout=30, check=False,
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads(output_path.read_text(encoding="utf-8"))
    assert payload["parser_engine"] == "pymupdf"
    assert payload["pdf_fingerprint"]
    assert payload["pages"][0]["blocks"]
    assert payload["diagnostics"]["page_count"] == 1


def test_existing_database_migrates_revision_uniques(tmp_path, monkeypatch):
    from services import db

    database = tmp_path / "legacy.db"
    conn = sqlite3.connect(database)
    conn.executescript("""
        CREATE TABLE users (username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE documents (id TEXT PRIMARY KEY, username TEXT NOT NULL, filename TEXT NOT NULL, pdf_path TEXT NOT NULL, total_pages INTEGER NOT NULL, metadata TEXT, created_at TEXT NOT NULL);
        CREATE TABLE translations (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, page_num INTEGER NOT NULL, suffix TEXT NOT NULL, translation TEXT NOT NULL, saved_at TEXT NOT NULL, UNIQUE(doc_id,page_num,suffix));
        CREATE TABLE page_insights (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, page_num INTEGER NOT NULL, kind TEXT NOT NULL, suffix TEXT NOT NULL, content TEXT NOT NULL, saved_at TEXT NOT NULL, UNIQUE(doc_id,page_num,kind,suffix));
        CREATE TABLE chats (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
        INSERT INTO documents VALUES ('legacy','admin','paper.pdf','/x.pdf',1,'{}','2026-01-01');
        INSERT INTO translations(doc_id,page_num,suffix,translation,saved_at) VALUES ('legacy',1,'ko','old','2026-01-01');
        INSERT INTO page_insights(doc_id,page_num,kind,suffix,content,saved_at) VALUES ('legacy',1,'summary','ko','old','2026-01-01');
    """)
    conn.commit(); conn.close()
    monkeypatch.setattr(db, "DB_PATH", str(database))

    db.init_db()
    with db.get_db() as migrated:
        migrated.execute("INSERT INTO translations(doc_id,page_num,suffix,content_revision,translation,saved_at) VALUES ('legacy',1,'ko',2,'new','2026-01-02')")
        migrated.execute("INSERT INTO page_insights(doc_id,page_num,kind,suffix,content_revision,content,saved_at) VALUES ('legacy',1,'summary','ko',2,'new','2026-01-02')")
        migrated.commit()
        assert migrated.execute("SELECT COUNT(*) FROM translations WHERE doc_id='legacy'").fetchone()[0] == 2
        assert migrated.execute("SELECT COUNT(*) FROM page_insights WHERE doc_id='legacy'").fetchone()[0] == 2


def test_document_cache_clear_removes_memory_session(test_client, isolated_dirs):
    from routers.upload import sessions

    _make_document(isolated_dirs, "clear-memory")
    sessions["clear-memory"] = {"username": "testuser", "pages": [{"page_num": 1, "text": "stale"}]}
    response = test_client.post("/api/library/clear-memory/clear-cache")
    assert response.status_code == 200
    assert "clear-memory" not in sessions



def _candidate_staging_payload(isolated_dirs, doc_id: str, pdf_path: Path):
    from services.pdf_diagnostics import diagnose_pages, pdf_fingerprint

    pages = [{
        "page_num": 1,
        "text": "Verified candidate text",
        "parser_engine": "pdfplumber",
    }]
    images = [{"page": 1, "label": "Figure 1"}]
    staging_path = isolated_dirs["library_dir"] / f"{doc_id}-candidate.json"
    staging_path.write_text(json.dumps({
        "pdf_fingerprint": pdf_fingerprint(str(pdf_path)),
        "parser_engine": "pdfplumber",
        "parser_version": "test-new",
        "pages": pages,
        "images": images,
        "diagnostics": diagnose_pages(
            pages, images, "pdfplumber", "test-new",
        ),
    }), encoding="utf-8")
    return staging_path, pages, images


def test_parser_cache_revision_activates_only_after_document_switch(isolated_dirs):
    from services.cache import (
        clear_document_cache, get_cached_images, get_cached_pages,
        save_images_cache, save_pages_cache, stage_parser_revision_caches,
    )

    doc_id = "revision-cache"
    pdf_path = _make_document(isolated_dirs, doc_id)
    old_pages = [{"page_num": 1, "text": "old", "parser_engine": "pymupdf"}]
    old_images = [{"page": 1, "label": "Old Figure"}]
    new_pages = [{"page_num": 1, "text": "new", "parser_engine": "pdfplumber"}]
    new_images = [{"page": 1, "label": "New Figure"}]
    save_pages_cache(
        doc_id, str(pdf_path), old_pages, "pymupdf", "test-old",
        content_revision=1, strict=True,
    )
    save_images_cache(
        doc_id, str(pdf_path), old_images, "pymupdf", "test-old",
        content_revision=1, strict=True,
    )
    stage_parser_revision_caches(
        doc_id, str(pdf_path), new_pages, new_images,
        "pdfplumber", "test-new", 2,
    )

    assert get_cached_pages(doc_id, str(pdf_path)) == old_pages
    assert get_cached_images(doc_id, str(pdf_path)) == old_images

    with isolated_dirs["db"].get_db() as conn:
        conn.execute(
            """UPDATE documents SET content_revision = 2,
               parser_engine = 'pdfplumber', parser_version = 'test-new'
               WHERE id = ?""",
            (doc_id,),
        )
        conn.commit()

    assert get_cached_pages(doc_id, str(pdf_path)) == new_pages
    assert get_cached_images(doc_id, str(pdf_path)) == new_images
    assert clear_document_cache(doc_id)[0] == 4
    assert get_cached_pages(
        doc_id, str(pdf_path), "pdfplumber", "test-new", content_revision=2,
    ) is None


@pytest.mark.asyncio
async def test_reparse_cache_staging_failure_preserves_active_state(
    isolated_dirs, monkeypatch,
):
    from services import cache, reparse
    from services.document_tasks import create_task, get_task, update_task

    doc_id = "cache-stage-failure"
    pdf_path = _make_document(isolated_dirs, doc_id)
    staging_path, _pages, _images = _candidate_staging_payload(
        isolated_dirs, doc_id, pdf_path,
    )
    preview_id = _insert_preview(isolated_dirs, doc_id, staging_path)
    task = create_task(doc_id, "summary", {}, [1])
    update_task(task["id"], status="running")
    sessions = {
        doc_id: {
            "pages": [{"page_num": 1, "text": "active old text"}],
            "username": "testuser",
        },
    }
    cancelled = []
    monkeypatch.setattr(
        cache, "stage_parser_revision_caches",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(OSError("disk full")),
    )
    monkeypatch.setattr(
        reparse, "_cancel_derived_tasks", lambda value: cancelled.append(value),
    )

    with pytest.raises(RuntimeError, match="reparse_cache_staging_failed"):
        await reparse.apply_preview(doc_id, preview_id, sessions)

    document = isolated_dirs["db"].db_get_document(doc_id)
    assert document["content_revision"] == 1
    assert document["parser_engine"] == "pymupdf"
    assert sessions[doc_id]["pages"][0]["text"] == "active old text"
    assert get_task(task["id"])["status"] == "running"
    assert cancelled == []


@pytest.mark.asyncio
async def test_reparse_transaction_conflict_restores_cancelled_tasks(
    isolated_dirs, monkeypatch,
):
    from services import cache, reparse
    from services.document_tasks import (
        create_task, get_task, request_cancel, update_task,
    )
    import services.document_tasks as document_tasks
    import services.translation_job as translation_job

    doc_id = "transaction-conflict"
    pdf_path = _make_document(isolated_dirs, doc_id)
    staging_path, _pages, _images = _candidate_staging_payload(
        isolated_dirs, doc_id, pdf_path,
    )
    preview_id = _insert_preview(isolated_dirs, doc_id, staging_path)
    task = create_task(doc_id, "summary", {}, [1])
    update_task(task["id"], status="running")
    sessions = {
        doc_id: {
            "pages": [{"page_num": 1, "text": "active old text"}],
            "username": "testuser",
        },
    }

    def cancel_then_conflict(value):
        assert value == doc_id
        request_cancel(task["id"])
        with isolated_dirs["db"].get_db() as conn:
            conn.execute(
                "UPDATE documents SET content_revision = 2 WHERE id = ?",
                (doc_id,),
            )
            conn.commit()

    monkeypatch.setattr(reparse, "_cancel_derived_tasks", cancel_then_conflict)
    monkeypatch.setattr(
        translation_job, "resume_incomplete_jobs", lambda _sessions: None,
    )
    monkeypatch.setattr(
        document_tasks, "recover_document_tasks", lambda _sessions: None,
    )

    with pytest.raises(RuntimeError, match="content_revision_conflict"):
        await reparse.apply_preview(doc_id, preview_id, sessions)

    restored = get_task(task["id"])
    assert restored["status"] == "running"
    assert restored["cancel_requested"] is False
    assert restored["pages"][0]["status"] == "queued"
    assert sessions[doc_id]["pages"][0]["text"] == "active old text"
    assert cache.get_cached_pages(
        doc_id, str(pdf_path), "pdfplumber", "test-new", content_revision=2,
    ) is None



@pytest.mark.asyncio
async def test_reparse_cancel_failure_restores_tasks_and_discards_stage(
    isolated_dirs, monkeypatch,
):
    from services import cache, reparse
    from services.document_tasks import (
        create_task, get_task, request_cancel, update_task,
    )
    import services.document_tasks as document_tasks
    import services.translation_job as translation_job

    doc_id = "cancel-failure"
    pdf_path = _make_document(isolated_dirs, doc_id)
    staging_path, _pages, _images = _candidate_staging_payload(
        isolated_dirs, doc_id, pdf_path,
    )
    preview_id = _insert_preview(isolated_dirs, doc_id, staging_path)
    task = create_task(doc_id, "summary", {}, [1])
    update_task(task["id"], status="running")
    sessions = {
        doc_id: {
            "pages": [{"page_num": 1, "text": "active old text"}],
            "username": "testuser",
        },
    }

    def partial_cancel_then_fail(_doc_id):
        request_cancel(task["id"])
        raise RuntimeError("worker cancellation failed")

    monkeypatch.setattr(reparse, "_cancel_derived_tasks", partial_cancel_then_fail)
    monkeypatch.setattr(
        translation_job, "resume_incomplete_jobs", lambda _sessions: None,
    )
    monkeypatch.setattr(
        document_tasks, "recover_document_tasks", lambda _sessions: None,
    )

    with pytest.raises(RuntimeError, match="worker cancellation failed"):
        await reparse.apply_preview(doc_id, preview_id, sessions)

    restored = get_task(task["id"])
    assert restored["status"] == "running"
    assert restored["cancel_requested"] is False
    assert isolated_dirs["db"].db_get_document(doc_id)["content_revision"] == 1
    assert cache.get_cached_pages(
        doc_id, str(pdf_path), "pdfplumber", "test-new", content_revision=2,
    ) is None


@pytest.mark.asyncio
async def test_reparse_cleanup_failure_does_not_mask_committed_apply(
    isolated_dirs, monkeypatch,
):
    from services import cache, reparse

    doc_id = "cleanup-failure"
    pdf_path = _make_document(isolated_dirs, doc_id)
    staging_path, pages, _images = _candidate_staging_payload(
        isolated_dirs, doc_id, pdf_path,
    )
    preview_id = _insert_preview(isolated_dirs, doc_id, staging_path)
    sessions = {
        doc_id: {
            "pages": [{"page_num": 1, "text": "active old text"}],
            "username": "testuser",
        },
    }
    monkeypatch.setattr(reparse, "_cancel_derived_tasks", lambda _doc_id: None)
    monkeypatch.setattr(
        cache, "clear_derived_session_cache",
        lambda _doc_id: (_ for _ in ()).throw(OSError("cleanup failed")),
    )

    result = await reparse.apply_preview(doc_id, preview_id, sessions)

    assert result["status"] == "applied"
    assert result["content_revision"] == 2
    assert isolated_dirs["db"].db_get_document(doc_id)["content_revision"] == 2
    assert sessions[doc_id]["pages"] == pages


@pytest.mark.parametrize("engine", ["marker", "mineru"])
def test_cache_reset_adopts_settings_for_text_and_all_regions(
    test_client, isolated_dirs, monkeypatch, engine,
):
    import config
    from routers.upload import ensure_session, sessions
    from services import reparse
    from services.cache import save_pages_cache, save_images_cache

    doc_id = "reset-engine-" + engine
    pdf_path = _make_document(isolated_dirs, doc_id)
    save_pages_cache(doc_id, str(pdf_path), [{"page_num": 1, "text": "old"}])
    save_images_cache(doc_id, str(pdf_path), [{"page": 1, "label": "old"}])
    monkeypatch.setattr(config, "PDF_PARSER_ENGINE", engine)
    calls = []
    regions = [
        {"page": 1, "label": label, "left": 10, "top": 10, "width": 20, "height": 20}
        for label in ("Figure 1", "Table 1", "Equation 1")
    ]

    def parse(path, selected, **kwargs):
        calls.append((selected, kwargs.get("text_only", False)))
        return {
            "parser_engine": selected,
            "parser_version": isolated_dirs["db"].db_get_document(doc_id)["parser_version"],
            "pages": [{"page_num": 1, "text": "New parser text", "blocks": [], "parser_engine": selected}],
            "images": [] if kwargs.get("text_only") else regions,
        }

    monkeypatch.setattr(reparse, "parse_document_isolated", parse)
    sessions[doc_id] = {"username": "testuser", "pages": []}
    try:
        assert test_client.post(f"/api/library/{doc_id}/clear-cache").status_code == 200
        assert doc_id not in sessions
        assert isolated_dirs["db"].db_get_document(doc_id)["parser_engine"] == engine
        assert ensure_session(doc_id)
        assert sessions[doc_id]["pages"][0]["parser_engine"] == engine
        response = test_client.get(f"/api/library/{doc_id}/images")
        assert response.status_code == 200
        assert response.json()["images"] == regions
        assert calls == [(engine, True), (engine, False)]

        # Images may be requested before text/session restoration.
        assert test_client.post(f"/api/library/{doc_id}/clear-cache").status_code == 200
        response = test_client.get(f"/api/library/{doc_id}/images")
        assert response.status_code == 200
        assert response.json()["images"] == regions
        assert calls == [(engine, True), (engine, False), (engine, False)]
        assert ensure_session(doc_id)
        assert calls == [(engine, True), (engine, False), (engine, False)]
    finally:
        sessions.pop(doc_id, None)


def test_cache_reset_preserves_web_parser(test_client, isolated_dirs, monkeypatch):
    import config

    doc_id = "web-reset"
    _make_document(isolated_dirs, doc_id)
    with isolated_dirs["db"].get_db() as conn:
        conn.execute(
            "UPDATE documents SET content_kind = 'html_article', parser_engine = 'readability' WHERE id = ?",
            (doc_id,),
        )
        conn.commit()
    monkeypatch.setattr(config, "PDF_PARSER_ENGINE", "marker")
    assert test_client.post(f"/api/library/{doc_id}/clear-cache").status_code == 200
    assert isolated_dirs["db"].db_get_document(doc_id)["parser_engine"] == "readability"


@pytest.mark.parametrize("engine", ["marker", "mineru"])
def test_concurrent_document_parse_shares_worker_and_retries_after_clear(
    isolated_dirs, monkeypatch, engine,
):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from services import reparse
    from services.cache import clear_document_cache

    doc_id = "concurrent-" + engine
    path = _make_document(isolated_dirs, doc_id)
    doc = isolated_dirs["db"].db_get_document(doc_id)
    doc.update(parser_engine=engine, parser_version="test")
    calls = []
    payload = {"pages": [{"page_num": 1, "text": "shared",
                          "blocks": [{"text": "shared", "bbox": [100, 100, 500, 200], "type": 0}]}],
               "images": [], "parser_engine": engine, "parser_version": "test"}

    def parse(*args, **kwargs):
        calls.append(engine)
        return payload

    monkeypatch.setattr(reparse, "parse_document_isolated", parse)
    ready = Barrier(3)

    def request():
        ready.wait(timeout=5)
        return reparse.load_document_parse(doc_id, doc, str(path))

    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = [pool.submit(request) for _ in range(2)]
        ready.wait(timeout=5)
        for request in requests:
            assert request.result(timeout=5)["pages"] == payload["pages"]
    assert calls == [engine]
    clear_document_cache(doc_id)
    reparse.load_document_parse(doc_id, doc, str(path))
    assert calls == [engine, engine]


def test_failed_shared_parse_can_be_retried(isolated_dirs, monkeypatch):
    from services import reparse

    doc_id = "retry-shared"
    path = _make_document(isolated_dirs, doc_id)
    doc = isolated_dirs["db"].db_get_document(doc_id)
    doc.update(parser_engine="marker", parser_version="test")
    calls = []

    def parse(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("worker failed")
        return {"pages": [], "images": [], "parser_version": "test"}

    monkeypatch.setattr(reparse, "parse_document_isolated", parse)
    with pytest.raises(RuntimeError, match="worker failed"):
        reparse.load_document_parse(doc_id, doc, str(path))
    assert reparse.load_document_parse(doc_id, doc, str(path))["images"] == []
    assert len(calls) == 2


_KOREAN = "본 논문에서는 번역 품질을 높이는 새로운 학습 방법을 제안한다."
_ENGLISH = "This paper proposes a training method that improves translation quality."


@pytest.fixture
def mineru_worker(monkeypatch, tmp_path):
    """Pretend the MinerU environment is installed so a worker command can be built."""
    import venv_manager
    monkeypatch.setattr(venv_manager, "MINERU_VENV", str(tmp_path / "venv"))
    monkeypatch.setattr(venv_manager, "is_venv_available", lambda _path: True)
    monkeypatch.setattr(venv_manager, "is_packaged_desktop", lambda: False)
    monkeypatch.delenv("EASYPAPER_MINERU_LANGUAGE", raising=False)


def _text_pdf(path, lines):
    with fitz.open() as doc:
        page = doc.new_page()
        for index, line in enumerate(lines):
            page.insert_text((40, 60 + index * 20), line, fontname="korea", fontsize=10)
        doc.save(path)
    return str(path)


@pytest.mark.parametrize("lines,source_language,expected", [
    ([_KOREAN] * 10, "auto", "korean"),
    ([_KOREAN] * 10 + [_ENGLISH] * 5, "auto", "korean"),  # English abstract and references
    ([_ENGLISH] * 10 + ["홍길동, 서울대학교"], "auto", "en"),
    ([], "auto", "auto"),     # a scan says nothing about its language: the worker reads a few lines of it
    (["Downloaded from www.example.org on 3 May 2021"], "auto", "auto"),  # a stamp on a scanned page
    (["서울대학교 중앙도서관에서 내려받은 문서입니다. 무단으로 배포하지 마십시오. 이용 약관을 확인하십시오."], "auto", "korean"),
    ([], "ko", "korean"),     # unless the reader chose it
    ([], "zh-Hant", "chinese_cht"),
    ([], "de", "latin"),
    ([_KOREAN] * 10, "en", "en"),
])
def test_mineru_worker_reads_the_document_language(mineru_worker, tmp_path, lines, source_language, expected):
    from services import reparse
    path = _text_pdf(tmp_path / "source.pdf", lines)
    _command, env = reparse._worker_command("mineru", path, "/out.json", source_language)
    assert env["EASYPAPER_MINERU_LANGUAGE"] == expected


def test_mineru_uses_the_language_chosen_for_its_worker(monkeypatch, tmp_path):
    import sys
    import types
    from services import pdf_parser
    seen = []

    def do_parse(output_dir, p_lang_list, **_kwargs):
        seen.append(p_lang_list)
        target = os.path.join(output_dir, "doc", "auto")
        os.makedirs(target)
        with open(os.path.join(target, "doc_content_list.json"), "w", encoding="utf-8") as handle:
            json.dump([], handle)

    monkeypatch.setitem(sys.modules, "mineru", types.ModuleType("mineru"))
    monkeypatch.setitem(sys.modules, "mineru.cli", types.ModuleType("mineru.cli"))
    monkeypatch.setitem(sys.modules, "mineru.cli.common", types.SimpleNamespace(do_parse=do_parse))
    monkeypatch.setitem(sys.modules, "services.ocr_language", types.SimpleNamespace(scan_model=lambda _path: "th"))
    for name, language in (("a.pdf", "korean"), ("b.pdf", None), ("c.pdf", "auto")):
        path = _text_pdf(tmp_path / name, [_ENGLISH])
        if language:
            monkeypatch.setenv("EASYPAPER_MINERU_LANGUAGE", language)
        else:
            monkeypatch.delenv("EASYPAPER_MINERU_LANGUAGE")
        pdf_parser._run_mineru(path)
    assert seen == [["korean"], ["en"], ["th"]]


@pytest.mark.asyncio
async def test_every_mineru_run_knows_the_language_the_reader_chose(isolated_dirs, monkeypatch):
    from services import image_window, parse_job, reparse
    from services.document_tasks import create_task
    path = _make_document(isolated_dirs, "chosen")
    with isolated_dirs["db"].get_db() as conn:
        conn.execute("UPDATE documents SET source_language = 'ko', parser_engine = 'mineru' WHERE id = 'chosen'")
        conn.commit()
    doc = isolated_dirs["db"].db_get_document("chosen")
    chosen = []

    def command(engine, pdf_path, output_path, source_language="auto"):
        chosen.append(source_language)
        raise RuntimeError("stop before starting the worker")

    monkeypatch.setattr(reparse, "_worker_command", command)
    monkeypatch.setattr(image_window, "_worker_command", command)

    with pytest.raises(RuntimeError, match="stop before"):
        reparse.load_document_parse("chosen", doc, str(path))
    task_id = _insert_preview(isolated_dirs, "chosen", isolated_dirs["library_dir"] / "chosen.json", status="queued")
    await reparse._run_preview(task_id, str(path))
    job = image_window.schedule_precise_window_job(
        "chosen", "identity", "mineru", str(path), [1], cache_dir=str(isolated_dirs["library_dir"]),
        source_language=doc["source_language"])
    job.thread.join(10)

    upload = isolated_dirs["upload_dir"] / "chosen-upload"
    upload.mkdir()
    (upload / "document.pdf").write_bytes(path.read_bytes())
    task = create_task("chosen-upload", "parse", {
        "parser_engine": "mineru", "filename": "new.pdf", "username": "testuser", "document_mode": "general",
        "source_lang": "ko"})
    with pytest.raises(RuntimeError, match="stop before"):
        await parse_job.execute_parse_task(task["id"], {}, upload_root=str(isolated_dirs["upload_dir"]),
                                           metadata_reader=lambda _: {})
    assert chosen == ["ko"] * 4
