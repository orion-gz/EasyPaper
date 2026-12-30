"""Candidate parser previews and atomic content-revision application."""
from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
import weakref
import uuid
from datetime import datetime, timezone
from typing import Any

from config import LIBRARY_DIR
from services.db import get_db
from services.pdf_diagnostics import diagnose_pages, parser_identity, pdf_fingerprint

_ALLOWED_ENGINES = {"pymupdf", "pdfplumber", "marker", "mineru"}
_preview_workers: dict[str, asyncio.Task] = {}
_apply_locks: dict[str, asyncio.Lock] = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _decode_json(value: str | None) -> dict | None:
    if not value:
        return None
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return None


def _preview_row(task_id: str) -> dict | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM reparse_previews WHERE id = ?", (task_id,)).fetchone()
    if not row:
        return None
    result = dict(row)
    result["current_report"] = _decode_json(result.get("current_report"))
    result["candidate_report"] = _decode_json(result.get("candidate_report"))
    result.pop("staging_path", None)
    return result


def get_preview(task_id: str) -> dict | None:
    return _preview_row(task_id)


def get_diagnostics(doc_id: str, revision: int | None = None) -> dict | None:
    with get_db() as conn:
        if revision is None:
            row = conn.execute(
                """SELECT p.report FROM parsing_diagnostics p JOIN documents d ON d.id = p.doc_id
                   WHERE p.doc_id = ? AND p.content_revision = d.content_revision""",
                (doc_id,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT report FROM parsing_diagnostics WHERE doc_id = ? AND content_revision = ?",
                (doc_id, int(revision)),
            ).fetchone()
    return _decode_json(row["report"]) if row else None



def save_diagnostics(doc_id: str, revision: int, report: dict) -> None:
    with get_db() as conn:
        conn.execute(
            """INSERT OR REPLACE INTO parsing_diagnostics
               (doc_id, content_revision, parser_engine, parser_version, report, created_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (
                doc_id, int(revision), report.get("parser_engine") or "unknown",
                report.get("parser_version"), json.dumps(report, ensure_ascii=False), _now(),
            ),
        )
        conn.commit()


def _staging_path(doc_id: str, task_id: str) -> str:
    return os.path.join(LIBRARY_DIR, doc_id, "reparse_previews", f"{task_id}.json")


# MinerU reads scans and table cells with one text model per language group. Its default model only
# knows English and, in newer versions, Chinese and Japanese. Languages not listed use "latin".
_MINERU_LANGUAGES = {
    "en": "en", "he": "en", "bn": "en", "ko": "korean", "ja": "japan", "zh-Hans": "ch", "zh-Hant": "chinese_cht",
    "ru": "east_slavic", "uk": "east_slavic", "bg": "cyrillic", "sr": "cyrillic",
    "el": "el", "ar": "arabic", "hi": "devanagari", "th": "th",
}


def _mineru_language(pdf_path: str, source_language: str | None) -> str:
    """The reader's choice, else the script of the PDF's own text. "auto" has the worker look at a scan's pages."""
    if source_language not in {None, "", "auto", "mul", "und"}:
        return _MINERU_LANGUAGES.get(source_language, "latin")
    import fitz
    from services.ocr_language import text_model
    from services.pdf_readable import readable
    try:
        with fitz.open(pdf_path) as doc:
            pages = [readable(doc[index]).get_text() for index in range(min(len(doc), 20))]
    except Exception:  # the worker reports an unreadable file
        return "en"
    text = "".join(pages)
    model = text_model(text)
    # A download notice stamped on each scanned page is in English whatever the paper is in.
    return "auto" if model == "en" and sum(char.isalpha() for char in text) < 100 * len(pages) else model


def _worker_command(
    engine: str, pdf_path: str, output_path: str, source_language: str | None = "auto",
) -> tuple[list[str], dict[str, str]]:
    import venv_manager

    env = dict(os.environ)
    env["PYTHONNOUSERSITE"] = "1"
    python_executable = sys.executable
    if not venv_manager.is_packaged_desktop():
        target_venv = venv_manager.required_venv_for_engine(engine)
        if venv_manager.is_venv_available(target_venv):
            python_executable = venv_manager.venv_python(target_venv)
        elif engine in {"marker", "mineru"}:
            raise RuntimeError(f"{engine} parser unavailable: install its managed environment first")
    elif engine != "pymupdf":
        if engine in {"marker", "mineru"} and not venv_manager.is_parser_installed(engine):
            raise RuntimeError(f"{engine} parser unavailable: install its managed packages first")
        package_dir = venv_manager.parser_packages_dir(engine)
        existing = env.get("PYTHONPATH")
        env["PYTHONPATH"] = package_dir if not existing else os.pathsep.join((package_dir, existing))
    if engine == "mineru":
        env["EASYPAPER_MINERU_LANGUAGE"] = _mineru_language(pdf_path, source_language)

    backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    command = [
        python_executable,
        "--easypaper-parser-worker" if venv_manager.is_packaged_desktop()
        else os.path.join(backend_dir, "parser_worker.py"),
        "--pdf", pdf_path,
        "--engine", engine,
        "--output", output_path,
    ]
    return command, env



# Hold a strong reference throughout each request; unused locks disappear.
_document_parse_locks = weakref.WeakValueDictionary()
_document_parse_locks_guard = threading.Lock()


def document_parse_lock(doc_id: str):
    with _document_parse_locks_guard:
        lock = _document_parse_locks.get(doc_id)
        if lock is None:
            lock = threading.Lock()
            _document_parse_locks[doc_id] = lock
        return lock


async def reset_document_parser_cache(doc_id: str, engine: str, version: str, sessions: dict) -> tuple[int, int]:
    """Adopt the selected engine; retain derived results only for the same engine."""
    from services.document_workers import quiesce_document
    from services.cache import clear_document_cache, clear_derived_session_cache
    from services.pdf_parser import clear_parser_memory_cache

    def reset():
        with document_parse_lock(doc_id):
            with get_db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
                if not row:
                    return (0, 0)
                changed = row["content_kind"] == "pdf" and (row["parser_engine"] or "pymupdf") != engine
                if changed:
                    metadata = _decode_json(row["metadata"]) or {}
                    for key in ("bibliography", "references", "reference_list"):
                        metadata.pop(key, None)
                    conn.execute(
                        """UPDATE documents SET parser_engine = ?, parser_version = ?,
                           content_revision = content_revision + 1, metadata = ?,
                           detected_source_language = 'und', source_language_confidence = NULL
                           WHERE id = ?""",
                        (engine, version, json.dumps(metadata, ensure_ascii=False), doc_id),
                    )
                    conn.execute("DELETE FROM document_chunks_fts WHERE doc_id = ?", (doc_id,))
                # Read from the page text, so it has to follow the text that is extracted next.
                conn.execute("DELETE FROM page_insights WHERE doc_id = ? AND kind = 'reference_list'", (doc_id,))
                conn.commit()
            result = clear_document_cache(doc_id)
            if changed:
                clear_derived_session_cache(doc_id)
                from services.easy_english import cache_path
                import shutil
                shutil.rmtree(cache_path(doc_id, "unused").parent, ignore_errors=True)
                # CLI 대화에 남은 이전 본문으로 답하지 않게 새 대화로 시작한다(DB 채팅 기록은 유지).
                from services.library import reset_cli_session
                from services.llm_client import translation_session_id
                with get_db() as conn:
                    conversation_keys = [r[0] for r in conn.execute(
                        "SELECT session_key FROM conversations WHERE target = ? AND legacy = 0 AND session_key LIKE ?",
                        (doc_id, f"{doc_id}/conv/%"))]
                for key in (doc_id, translation_session_id(doc_id), f"{doc_id}/paper2code", *conversation_keys):
                    reset_cli_session(key)
            clear_parser_memory_cache()
            return result

    async with quiesce_document(doc_id):
        result = await asyncio.to_thread(reset)
        sessions.pop(doc_id, None)
        return result


def _source_language_option(engine: str, source_language: str | None) -> dict[str, str]:
    """Extra argument for ``parse_document_isolated`` when the reader chose the document's language."""
    return {"source_language": source_language} if engine == "mineru" and source_language not in {None, "", "auto"} else {}


def load_document_parse(doc_id: str, doc: dict, pdf_path: str, *, text_only=False) -> dict:
    """Share one extraction and both disk caches between text and region requests."""
    from services.cache import (
        get_cached_pages, get_cached_images, save_pages_cache, save_images_cache,
    )

    lock = document_parse_lock(doc_id)
    with lock:
        from services.db import db_get_document
        current = db_get_document(doc_id)
        if current and int(current.get("content_revision") or 1) != int(doc.get("content_revision") or 1):
            raise RuntimeError("content_revision_conflict: reopen the document")
        engine = doc.get("parser_engine") or "pymupdf"
        version = (current.get("parser_version") if current and current.get("parser_engine") == engine
                   else doc.get("parser_version"))
        revision = int(doc.get("content_revision") or 1)
        pages = get_cached_pages(doc_id, pdf_path, engine, version, revision)
        images = None if text_only else get_cached_images(doc_id, pdf_path, engine, version, revision)
        if pages is not None and (text_only or images is not None):
            return {"pages": pages, "images": images,
                    "parser_engine": engine, "parser_version": version}
        payload = parse_document_isolated(
            pdf_path, engine, **({"text_only": True} if text_only else {}),
            **_source_language_option(engine, doc.get("source_language")),
        )
        actual_version = payload["parser_version"]
        with get_db() as conn:
            conn.execute(
                "UPDATE documents SET parser_version = ? WHERE id = ? AND parser_engine = ? AND content_revision = ?",
                (actual_version, doc_id, engine, revision),
            )
            conn.commit()
        version = actual_version
        doc["parser_version"] = actual_version
        # Persist both products before releasing the lock, including when the
        # first caller only needs regions. Waiting callers recheck these caches.
        save_pages_cache(doc_id, pdf_path, payload["pages"], engine, version,
                         content_revision=revision, strict=True)
        if not text_only or payload.get("images") or payload.get("images_extracted"):
            save_images_cache(doc_id, pdf_path, payload.get("images") or [], engine, version,
                              content_revision=revision, strict=True)
        return payload


def load_document_pages(doc_id: str, doc: dict, pdf_path: str) -> list[dict]:
    """Use the same managed engine for every consumer, including background jobs."""
    if doc.get("parser_engine") in {"marker", "mineru"}:
        return load_document_parse(doc_id, doc, pdf_path, text_only=True)["pages"]
    from services.cache import get_cached_pages, save_pages_cache
    engine = doc.get("parser_engine") or "pymupdf"
    version = doc.get("parser_version")
    revision = int(doc.get("content_revision") or 1)
    pages = get_cached_pages(doc_id, pdf_path, engine, version, revision)
    if pages is None:
        if doc.get("content_kind") == "html_article":
            from services.web_import import pages_from_manifest
            pages = pages_from_manifest(pdf_path)
        else:
            from services.pdf_parser import extract_pages
            pages = extract_pages(pdf_path, engine)
        save_pages_cache(doc_id, pdf_path, pages, engine, version, revision, strict=True)
    return pages


def validate_parser_runtime(engine: str) -> dict:
    """Validate imports, model initialization and extraction in the managed worker."""
    import tempfile
    import fitz
    with tempfile.TemporaryDirectory(prefix="easypaper-parser-check-") as directory:
        path = os.path.join(directory, "check.pdf")
        with fitz.open() as document:
            page = document.new_page()
            page.insert_text((72, 72), "EasyPaper parser validation. This document must be readable.")
            document.save(path)
        payload = parse_document_isolated(path, engine)
    if not any(str(page.get("text") or "").strip() for page in payload["pages"]):
        raise RuntimeError(f"{engine} parser validation returned no text")
    return payload


def parse_document_isolated(pdf_path: str, engine: str, *, text_only=False,
                            source_language: str = "auto") -> dict:
    """Run an applied advanced parser in its managed environment without changing globals."""
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory(prefix="easypaper-parser-") as temp_dir:
        output_path = os.path.join(temp_dir, "result.json")
        command, env = _worker_command(engine, pdf_path, output_path, source_language)
        if text_only:
            command.append("--text-only")
        result = subprocess.run(
            command,
            cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=1800,
            check=False,
        )
        if result.returncode != 0:
            message = result.stderr.decode("utf-8", errors="replace")[-1000:]
            raise RuntimeError(message or "isolated parser failed")
        with open(output_path, "r", encoding="utf-8") as handle:
            payload = json.load(handle)
    if (
        payload.get("parser_engine") != engine
        or not isinstance(payload.get("pages"), list) or not payload["pages"]
        or any(page.get("parser_engine") != engine for page in payload["pages"])
        or not isinstance(payload.get("images"), list)
        or not payload.get("parser_version")
    ):
        raise RuntimeError("isolated parser returned invalid output")
    return payload


async def _run_preview(task_id: str, pdf_path: str) -> None:
    with get_db() as conn:
        row = conn.execute(
            """SELECT p.*, d.source_language FROM reparse_previews p LEFT JOIN documents d ON d.id = p.doc_id
               WHERE p.id = ?""", (task_id,)).fetchone()
        if not row:
            return
        preview = dict(row)
        conn.execute(
            "UPDATE reparse_previews SET status = 'running', updated_at = ? WHERE id = ?",
            (_now(), task_id),
        )
        conn.commit()

    output_path = preview["staging_path"]
    process = None
    try:
        command, env = await asyncio.to_thread(
            _worker_command, preview["candidate_engine"], pdf_path, output_path, preview["source_language"])
        process = await asyncio.create_subprocess_exec(
            *command,
            cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            stdin=asyncio.subprocess.DEVNULL,
        )
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=1800)
        if process.returncode != 0:
            message = stderr.decode("utf-8", errors="replace")[-1000:]
            raise RuntimeError(message or stdout.decode("utf-8", errors="replace")[-1000:])
        with open(output_path, "r", encoding="utf-8") as handle:
            payload = json.load(handle)
        report = payload.get("diagnostics")
        if not isinstance(report, dict):
            raise ValueError("candidate diagnostics missing")
        with get_db() as conn:
            conn.execute(
                """UPDATE reparse_previews
                   SET status = 'succeeded', candidate_report = ?, last_error_code = NULL, updated_at = ?
                   WHERE id = ?""",
                (json.dumps(report, ensure_ascii=False), _now(), task_id),
            )
            conn.commit()
        _notify_preview_status(preview, task_id, "succeeded")
    except asyncio.CancelledError:
        if process is not None and process.returncode is None:
            process.kill()
            await process.wait()
        from services.document_tasks import is_shutting_down
        if is_shutting_down():
            raise
        with get_db() as conn:
            conn.execute(
                "UPDATE reparse_previews SET status = 'cancelled', updated_at = ? WHERE id = ?",
                (_now(), task_id),
            )
            conn.commit()
        _notify_preview_status(preview, task_id, "cancelled")
        raise
    except Exception as exc:
        if process is not None and process.returncode is None:
            process.kill()
            await process.wait()
        code = "parser_unavailable" if "unavailable" in str(exc).lower() or "no such file" in str(exc).lower() else "reparse_failed"
        with get_db() as conn:
            conn.execute(
                """UPDATE reparse_previews
                   SET status = 'failed', last_error_code = ?, updated_at = ? WHERE id = ?""",
                (code, _now(), task_id),
            )
            conn.commit()
        _notify_preview_status(preview, task_id, "failed", error_code=code)
    finally:
        if _preview_workers.get(task_id) is asyncio.current_task():
            _preview_workers.pop(task_id, None)


def _notify_preview_status(preview: dict, task_id: str, status: str, *, error_code: str | None = None) -> None:
    try:
        from services.db import db_get_document
        from services.background_jobs import publish_external_job
        doc = db_get_document(preview["doc_id"])
        if not doc or doc.get("is_deleted") or not doc.get("username"):
            return
        meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
        title = meta.get("title") or doc.get("filename") or ""
        publish_external_job(
            str(doc["username"]),
            job_id=f"reparse:{task_id}",
            kind="reparse_preview",
            status=status,
            doc_id=preview["doc_id"],
            title=str(title),
            meta={"preview_id": task_id, "engine": preview.get("candidate_engine")},
            error={"code": error_code} if error_code else None,
        )
    except Exception:
        pass



def recover_reparse_previews() -> None:
    """Resume queued/running candidate parser workers after a server restart."""
    from services.library import get_pdf_path
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, doc_id FROM reparse_previews WHERE status IN ('queued','running') ORDER BY created_at"
        ).fetchall()
    for row in rows:
        if row["id"] in _preview_workers:
            continue
        pdf_path = get_pdf_path(row["doc_id"])
        if not pdf_path:
            with get_db() as conn:
                conn.execute(
                    """UPDATE reparse_previews SET status = 'failed',
                       last_error_code = 'pdf_not_found', updated_at = ? WHERE id = ?""",
                    (_now(), row["id"]),
                )
                conn.commit()
            continue
        task = asyncio.create_task(_run_preview(row["id"], pdf_path))
        _preview_workers[row["id"]] = task


def create_preview(doc: dict, pages: list[dict], pdf_path: str, engine: str,
                   current_images: list[dict] | None = None) -> dict:
    normalized = (engine or "").strip().lower()
    if normalized not in _ALLOWED_ENGINES:
        raise ValueError("unsupported parser engine")
    task_id = str(uuid.uuid4())
    current_engine = doc.get("parser_engine") or next(
        (page.get("parser_engine") for page in pages if page.get("parser_engine")), "pymupdf"
    )
    current_version = doc.get("parser_version") or parser_identity(current_engine)[1]
    current_report = diagnose_pages(pages, current_images or [], current_engine, current_version)
    output_path = _staging_path(doc["id"], task_id)
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    now = _now()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO reparse_previews
               (id, doc_id, candidate_engine, status, source_revision, source_pdf_fingerprint, staging_path,
                current_report, created_at, updated_at)
               VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)""",
            (
                task_id, doc["id"], normalized, int(doc.get("content_revision") or 1),
                pdf_fingerprint(pdf_path), output_path,
                json.dumps(current_report, ensure_ascii=False), now, now,
            ),
        )
        conn.commit()
    task = asyncio.create_task(_run_preview(task_id, pdf_path))
    _preview_workers[task_id] = task
    return _preview_row(task_id)


def _preview_with_path(task_id: str) -> dict | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM reparse_previews WHERE id = ?", (task_id,)).fetchone()
    return dict(row) if row else None


def preview_impact(doc_id: str, source_revision: int) -> dict[str, Any]:
    with get_db() as conn:
        translations = conn.execute(
            "SELECT COUNT(*) AS count FROM translations WHERE doc_id = ? AND content_revision = ?",
            (doc_id, source_revision),
        ).fetchone()["count"]
        insights = conn.execute(
            "SELECT COUNT(*) AS count FROM page_insights WHERE doc_id = ? AND content_revision = ?",
            (doc_id, source_revision),
        ).fetchone()["count"]
        tasks = conn.execute(
            """SELECT COUNT(*) AS count FROM document_tasks
               WHERE doc_id = ? AND status IN ('queued','running','retry_wait')""",
            (doc_id,),
        ).fetchone()["count"]
    return {
        "translations_to_regenerate": int(translations),
        "insights_to_regenerate": int(insights),
        "running_tasks_to_cancel": int(tasks),
        "preserved": ["memos", "annotations", "chat_history"],
    }


def _cancel_derived_tasks(doc_id: str) -> None:
    from services.document_tasks import recoverable_tasks, request_cancel
    for task in recoverable_tasks():
        if task["doc_id"] == doc_id and task["kind"] != "parse":
            request_cancel(task["id"])
    from services.translation_job import cancel_job
    from services.insight_job import cancel_insight_job
    cancel_job(doc_id)
    cancel_insight_job(doc_id, "keywords")
    cancel_insight_job(doc_id, "summary")
    try:
        from routers.primer import cancel_primer_generation
        cancel_primer_generation(doc_id)
    except ImportError:
        pass


def _snapshot_derived_tasks(doc_id: str) -> list[dict]:
    """Capture recoverable task/page state before quiescing derived workers."""
    from services.document_tasks import recoverable_tasks
    return [
        task for task in recoverable_tasks()
        if task["doc_id"] == doc_id and task["kind"] != "parse"
    ]


async def _restore_derived_tasks(task_snapshots: list[dict], sessions: dict) -> None:
    """Restore and resume work when the revision transaction did not commit."""
    if not task_snapshots:
        return

    # Let CancelledError handlers finish first so they cannot overwrite restoration.
    await asyncio.sleep(0)
    with get_db() as conn:
        for task in task_snapshots:
            conn.execute(
                """UPDATE document_tasks
                   SET status = ?, attempt_count = ?, last_error_code = ?,
                       next_retry_at = ?, cancel_requested = ?, updated_at = ?
                   WHERE id = ?""",
                (
                    task["status"], int(task["attempt_count"]),
                    task.get("last_error_code"), task.get("next_retry_at"),
                    1 if task.get("cancel_requested") else 0,
                    task["updated_at"], task["id"],
                ),
            )
            for page in task["pages"]:
                conn.execute(
                    """UPDATE document_task_pages
                       SET status = ?, attempt_count = ?, last_error_code = ?,
                           next_retry_at = ?, updated_at = ?
                       WHERE task_id = ? AND page_num = ?""",
                    (
                        page["status"], int(page["attempt_count"]),
                        page.get("last_error_code"), page.get("next_retry_at"),
                        page["updated_at"], task["id"], int(page["page_num"]),
                    ),
                )
        conn.commit()

    from services.translation_job import resume_incomplete_jobs
    resume_incomplete_jobs(sessions)
    from services.document_tasks import recover_document_tasks
    recover_document_tasks(sessions)


async def apply_preview(doc_id: str, task_id: str, sessions: dict) -> dict:
    lock = _apply_locks.setdefault(doc_id, asyncio.Lock())
    async with lock:
        preview = _preview_with_path(task_id)
        if not preview or preview["doc_id"] != doc_id:
            raise KeyError("preview not found")
        if preview["status"] != "succeeded":
            raise ValueError("preview not ready")
        with open(preview["staging_path"], "r", encoding="utf-8") as handle:
            payload = json.load(handle)


        if (
            payload.get("parser_engine") != preview["candidate_engine"]
            or not isinstance(payload.get("pages"), list)
            or not isinstance(payload.get("diagnostics"), dict)
        ):
            raise RuntimeError("invalid_staging_result")

        from services.library import get_pdf_path
        pdf_path = get_pdf_path(doc_id)
        candidate_fingerprint = payload.get("pdf_fingerprint")
        source_fingerprint = preview.get("source_pdf_fingerprint")
        if (
            not pdf_path
            or not source_fingerprint
            or candidate_fingerprint != source_fingerprint
            or candidate_fingerprint != pdf_fingerprint(pdf_path)
        ):
            raise RuntimeError("pdf_revision_conflict")

        with get_db() as conn:
            revision_row = conn.execute(
                "SELECT content_revision FROM documents WHERE id = ?", (doc_id,)
            ).fetchone()
        if (
            not revision_row
            or int(revision_row["content_revision"]) != int(preview["source_revision"])
        ):
            raise RuntimeError("content_revision_conflict")

        pages = payload["pages"]
        images = payload.get("images") or []
        report = payload["diagnostics"]
        engine = payload["parser_engine"]
        version = payload["parser_version"]
        new_revision = int(preview["source_revision"]) + 1
        from services.languages import detect_document_language
        detection = detect_document_language(pages)
        from services.context_retrieval import chunk_pages
        chunks = chunk_pages(pages)

        impact = preview_impact(doc_id, int(preview["source_revision"]))
        task_snapshots = _snapshot_derived_tasks(doc_id)

        # Write and verify revision-addressed caches while the current document still
        # points at the previous revision. A staging failure has no active-state effect.
        from services.cache import clear_parser_revision_cache, stage_parser_revision_caches
        try:
            stage_parser_revision_caches(
                doc_id, pdf_path, pages, images, engine, version, new_revision,
            )
        except Exception as exc:
            raise RuntimeError("reparse_cache_staging_failed") from exc

        try:
            _cancel_derived_tasks(doc_id)
        except Exception:
            clear_parser_revision_cache(doc_id, new_revision)
            await _restore_derived_tasks(task_snapshots, sessions)
            raise
        now = _now()

        try:
            with get_db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                doc = conn.execute(
                    "SELECT content_revision, metadata FROM documents WHERE id = ?", (doc_id,)
                ).fetchone()
                if not doc or int(doc["content_revision"]) != int(preview["source_revision"]):
                    conn.rollback()
                    raise RuntimeError("content_revision_conflict")
                if new_revision != int(doc["content_revision"]) + 1:
                    conn.rollback()
                    raise RuntimeError("content_revision_conflict")
                try:
                    metadata = json.loads(doc["metadata"]) if doc["metadata"] else {}
                except (TypeError, json.JSONDecodeError):
                    metadata = {}
                if pages and pages[0].get("layout"):
                    metadata["layout_rule_version"] = pages[0]["layout"]["rule_version"]
                for key in ("bibliography", "references", "reference_list"):
                    metadata.pop(key, None)
                conn.execute(
                    """UPDATE documents
                       SET total_pages = ?, metadata = ?, content_revision = ?,
                           parser_engine = ?, parser_version = ?,
                           detected_source_language = ?, source_language_confidence = ?
                       WHERE id = ?""",
                    (
                        len(pages), json.dumps(metadata, ensure_ascii=False), new_revision,
                        engine, version, str(detection["language"]), float(detection["confidence"]), doc_id,
                    ),
                )
                conn.execute(
                    """INSERT INTO parsing_diagnostics
                       (doc_id, content_revision, parser_engine, parser_version, report, created_at)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (doc_id, new_revision, engine, version, json.dumps(report, ensure_ascii=False), now),
                )
                conn.execute(
                    "UPDATE reparse_previews SET status = 'applied', updated_at = ? WHERE id = ?",
                    (now, task_id),
                )
                conn.execute("DELETE FROM document_chunks_fts WHERE doc_id = ?", (doc_id,))
                conn.executemany(
                    "INSERT INTO document_chunks_fts(doc_id,page_num,ordinal,section,content) VALUES(?,?,?,?,?)",
                    [(doc_id, chunk["page_num"], chunk["ordinal"], chunk["section"], chunk["content"])
                     for chunk in chunks],
                )
                conn.commit()

        except Exception as apply_exc:
            clear_parser_revision_cache(doc_id, new_revision)
            try:
                await _restore_derived_tasks(task_snapshots, sessions)
            except Exception as restore_exc:
                apply_exc.add_note(f"derived task restoration failed: {restore_exc}")
            raise

        # DB activation is authoritative. Cleanup failures must not turn a committed
        # revision into an error response; inactive files are safe to remove later.
        try:
            from services.cache import clear_derived_session_cache, clear_stale_parser_caches
            clear_derived_session_cache(doc_id)
            clear_stale_parser_caches(doc_id, new_revision)
            from services.easy_english import cache_path, cancel_document
            cancel_document(doc_id)
            import shutil
            shutil.rmtree(cache_path(doc_id, "unused").parent, ignore_errors=True)
            from services.pdf_parser import clear_parser_memory_cache
            clear_parser_memory_cache()
        except Exception:
            pass
        indexed_chunks = len(chunks)

        existing = sessions.get(doc_id, {})
        sessions[doc_id] = {
            **existing,
            "pdf_path": pdf_path,
            "pages": pages,
            "total_pages": len(pages),
            "metadata": metadata,
            "detected_source_language": str(detection["language"]),
            "source_language_confidence": float(detection["confidence"]),
            "content_revision": new_revision,
            "parser_engine": engine,
            "parser_version": version,
        }
        return {
            "status": "applied",
            "content_revision": new_revision,
            "parser_engine": engine,
            "parser_version": version,
            "total_pages": len(pages),
            "indexed_chunks": indexed_chunks,
            "stale_results": impact,
        }
