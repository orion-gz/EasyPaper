"""Tests for Source-Only reading mode in parse pipeline, uploads, web import, and library payloads."""

import asyncio
import time

import fitz
import pytest

from services.web_import import FetchResult


def _make_pdf_bytes(text: str = "This paper proposes a new method for neural machine translation across languages. " * 6) -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _await_upload(test_client, response):
    assert response.status_code == 202, response.text
    session_id = response.json()["session_id"]
    for _ in range(200):
        status = test_client.get(f"/api/upload/{session_id}/status")
        assert status.status_code == 200, status.text
        body = status.json()
        if body["status"] == "succeeded":
            return body["result"]
        assert body["status"] not in {"failed", "partial_failed", "cancelled"}, body
        time.sleep(0.01)
    raise AssertionError("upload parsing did not finish")


def test_source_only_suppresses_auto_translation_and_runs_graph_and_primer(isolated_dirs, monkeypatch):
    from routers import primer
    from services import knowledge_graph, paper2code, parse_job, translation_job
    from services.document_tasks import create_task

    db = isolated_dirs["db"]
    db.db_upsert_language_settings("testuser", "ja", "auto", "ja", "source_only")

    pdf_path = isolated_dirs["library_dir"] / "so-doc" / "document.pdf"
    pdf_path.parent.mkdir(parents=True)
    pdf_path.write_bytes(_make_pdf_bytes())

    db.db_save_document(
        "so-doc", "testuser", "paper.pdf", str(pdf_path), 2, {"title": "Source Only Paper"},
        document_mode="research", document_type="research_paper",
        classification_status="confirmed",
        source_language="auto", detected_source_language="en",
        preferred_target_language=None,
    )
    create_task("so-doc", "parse", {
        "username": "testuser", "translation_mode": "auto",
        "source_lang": "auto", "style": "academic",
    }, status="succeeded")

    translate_calls = []
    primer_calls = []
    graph_calls = []
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: translate_calls.append((a, k)))
    monkeypatch.setattr(primer, "_ensure_generation_started", lambda *a, **k: primer_calls.append((a, k)))
    monkeypatch.setattr(knowledge_graph, "schedule_initial_graph_sync", lambda *a, **k: graph_calls.append((a, k)))
    monkeypatch.setattr(paper2code, "start_eligibility_task", lambda *a, **k: None)

    pages = [
        {"page_num": 1, "text": "English research abstract."},
        {"page_num": 2, "text": "Experiments and results."},
    ]
    sessions = {
        "so-doc": {
            "pdf_path": str(pdf_path),
            "filename": "paper.pdf",
            "pages": pages,
            "total_pages": 2,
            "metadata": {"title": "Source Only Paper"},
            "username": "testuser",
            "document_mode": "research",
            "document_type": "research_paper",
            "classification_status": "confirmed",
            "source_language": "auto",
            "detected_source_language": "en",
            "preferred_target_language": None,
        }
    }

    parse_job.start_processing_after_classification("so-doc", sessions)

    assert translate_calls == []
    assert sessions["so-doc"]["translation_skipped_reason"] == "source_only_mode"
    assert sessions["so-doc"]["effective_reading_mode"] == "source_only"
    assert sessions["so-doc"]["reading_mode_override"] is None
    assert len(primer_calls) == 1
    assert primer_calls[0][0][0] == "so-doc"
    assert primer_calls[0][0][1] == "ja"
    assert primer_calls[0][0][2] == "en"
    assert len(graph_calls) == 1
    assert graph_calls[0][0] == ("so-doc", pages, "Source Only Paper")


def test_same_language_keeps_same_source_and_target_reason(isolated_dirs, monkeypatch):
    from routers import primer
    from services import knowledge_graph, paper2code, parse_job, translation_job
    from services.document_tasks import create_task

    db = isolated_dirs["db"]
    db.db_upsert_language_settings("testuser", "en", "auto", "en", "source_only")

    pdf_path = isolated_dirs["library_dir"] / "same-lang" / "document.pdf"
    pdf_path.parent.mkdir(parents=True)
    pdf_path.write_bytes(_make_pdf_bytes())

    db.db_save_document(
        "same-lang", "testuser", "english.pdf", str(pdf_path), 1, {"title": "English Paper"},
        document_mode="research", document_type="research_paper",
        classification_status="confirmed",
        source_language="auto", detected_source_language="en",
        preferred_target_language=None,
    )
    create_task("same-lang", "parse", {"username": "testuser", "translation_mode": "auto"}, status="succeeded")

    translate_calls = []
    primer_calls = []
    graph_calls = []
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: translate_calls.append((a, k)))
    monkeypatch.setattr(primer, "_ensure_generation_started", lambda *a, **k: primer_calls.append((a, k)))
    monkeypatch.setattr(knowledge_graph, "schedule_initial_graph_sync", lambda *a, **k: graph_calls.append((a, k)))
    monkeypatch.setattr(paper2code, "start_eligibility_task", lambda *a, **k: None)

    sessions = {
        "same-lang": {
            "pdf_path": str(pdf_path),
            "filename": "english.pdf",
            "pages": [{"page_num": 1, "text": "English text."}],
            "total_pages": 1,
            "metadata": {"title": "English Paper"},
            "username": "testuser",
            "source_language": "auto",
            "detected_source_language": "en",
            "preferred_target_language": None,
        }
    }

    parse_job.start_processing_after_classification("same-lang", sessions)

    assert translate_calls == []
    assert sessions["same-lang"]["translation_skipped_reason"] == "same_source_and_target_language"
    assert sessions["same-lang"]["effective_reading_mode"] == "source_only"
    assert len(primer_calls) == 1
    assert primer_calls[0][0][1] == "en"
    assert len(graph_calls) == 1


@pytest.mark.asyncio
async def test_brand_new_user_without_language_settings_never_raises_value_error(isolated_dirs, monkeypatch):
    from routers import primer, upload
    from services import knowledge_graph, paper2code, parse_job, pdf_parser, translation_job
    from services.document_tasks import create_task

    db = isolated_dirs["db"]
    # Brand-new user has NO row in user_language_settings (target_language=None, ui_locale=None)
    assert db.db_get_language_settings("brandnew")["target_language"] is None

    pdf_path = isolated_dirs["library_dir"] / "new-user-en" / "document.pdf"
    pdf_path.parent.mkdir(parents=True)
    pdf_path.write_bytes(_make_pdf_bytes())

    # 1) Direct start_processing_after_classification with preferred_target_language=None
    db.db_save_document(
        "new-user-en", "brandnew", "en.pdf", str(pdf_path), 1, {"title": "New User EN"},
        document_mode="research", document_type="research_paper",
        classification_status="confirmed",
        source_language="auto", detected_source_language="en",
        preferred_target_language=None,
    )
    create_task("new-user-en", "parse", {"username": "brandnew", "translation_mode": "auto"}, status="succeeded")

    translate_calls = []
    primer_calls = []
    graph_calls = []
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: translate_calls.append((a, k)))
    monkeypatch.setattr(primer, "_ensure_generation_started", lambda *a, **k: primer_calls.append((a, k)))
    monkeypatch.setattr(knowledge_graph, "schedule_initial_graph_sync", lambda *a, **k: graph_calls.append((a, k)))
    monkeypatch.setattr(paper2code, "start_eligibility_task", lambda *a, **k: None)

    sessions = {
        "new-user-en": {
            "pdf_path": str(pdf_path),
            "filename": "en.pdf",
            "pages": [{"page_num": 1, "text": "English paper body."}],
            "total_pages": 1,
            "metadata": {"title": "New User EN"},
            "username": "brandnew",
            "source_language": "auto",
            "detected_source_language": "en",
            "preferred_target_language": None,
        }
    }
    parse_job.start_processing_after_classification("new-user-en", sessions)
    assert translate_calls == []
    assert sessions["new-user-en"]["translation_skipped_reason"] == "same_source_and_target_language"
    assert primer_calls[0][0][1] == "en"
    assert len(graph_calls) == 1

    # 2) Non-English paper for brand-new user resolves target to "en" (not "ko") and starts translation
    db.db_save_document(
        "new-user-fr", "brandnew", "fr.pdf", str(pdf_path), 1, {"title": "New User FR"},
        document_mode="research", document_type="research_paper",
        classification_status="confirmed",
        source_language="auto", detected_source_language="fr",
        preferred_target_language=None,
    )
    create_task("new-user-fr", "parse", {"username": "brandnew", "translation_mode": "auto"}, status="succeeded")
    sessions["new-user-fr"] = {
        "pdf_path": str(pdf_path),
        "filename": "fr.pdf",
        "pages": [{"page_num": 1, "text": "Texte en français."}],
        "total_pages": 1,
        "metadata": {"title": "New User FR"},
        "username": "brandnew",
        "source_language": "auto",
        "detected_source_language": "fr",
        "preferred_target_language": None,
    }
    parse_job.start_processing_after_classification("new-user-fr", sessions)
    assert len(translate_calls) == 1
    assert translate_calls[0][1]["target_lang"] == "en"
    assert translate_calls[0][1]["source_lang"] == "fr"

    # 3) finalize_deferred_document also resolves target without raising ValueError or defaulting to "ko"
    deferred_pdf = isolated_dirs["library_dir"] / "new-user-def" / "document.pdf"
    deferred_pdf.parent.mkdir(parents=True)
    deferred_pdf.write_bytes(_make_pdf_bytes())
    db.db_save_document(
        "new-user-def", "brandnew", "def.pdf", str(deferred_pdf), 1,
        {"title": "Deferred", parse_job.EXTRACTION_DEFERRED: True},
        document_mode="research", document_type="research_paper",
        classification_status="confirmed",
        source_language="auto", detected_source_language="und",
        preferred_target_language=None,
    )
    monkeypatch.setattr(upload, "sessions", {
        "new-user-def": {
            "pdf_path": str(deferred_pdf),
            "filename": "def.pdf",
            "pages": [{"page_num": 1, "text": "This paper proposes a new method for neural machine translation across languages. " * 6}],
            "total_pages": 1,
            "metadata": {"title": "Deferred", parse_job.EXTRACTION_DEFERRED: True},
            "username": "brandnew",
            "source_language": "auto",
            "detected_source_language": "und",
            "preferred_target_language": None,
            "parser_engine": "pymupdf",
            "parser_version": "1",
        }
    })
    monkeypatch.setattr(pdf_parser, "extract_pdf_images", lambda *_a, **_k: [])
    await parse_job.finalize_deferred_document("new-user-def")
    assert upload.sessions["new-user-def"]["detected_source_language"] == "en"
    assert upload.sessions["new-user-def"]["translation_skipped_reason"] == "same_source_and_target_language"


@pytest.mark.asyncio
async def test_pending_classification_defers_both_translation_and_graph_sync(test_client, isolated_dirs, monkeypatch):
    from routers import primer, upload
    from services import document_classification, knowledge_graph, paper2code, parse_job, pdf_parser, translation_job
    from services.document_tasks import create_task

    db = isolated_dirs["db"]
    db.db_upsert_language_settings("testuser", "ja", "auto", "ja", "source_only")

    doc_id = "pending-later-doc"
    pdf_path = isolated_dirs["library_dir"] / doc_id / "document.pdf"
    pdf_path.parent.mkdir(parents=True)
    pdf_path.write_bytes(_make_pdf_bytes())

    db.db_save_document(
        doc_id, "testuser", "later.pdf", str(pdf_path), 1,
        {"title": "Later Paper", parse_job.EXTRACTION_DEFERRED: True},
        document_mode="research", document_type="research_paper",
        classification_status="pending",
        source_language="auto", detected_source_language="und",
        preferred_target_language=None,
    )
    create_task(doc_id, "parse", {
        "username": "testuser", "translation_mode": "auto",
        "classification_method": "ai", "source_lang": "auto",
    }, status="succeeded")

    pages = [{"page_num": 1, "text": "This paper presents a rigorous benchmark for multilingual research reading. " * 6}]
    monkeypatch.setattr(upload, "sessions", {
        doc_id: {
            "pdf_path": str(pdf_path),
            "filename": "later.pdf",
            "pages": pages,
            "total_pages": 1,
            "metadata": {"title": "Later Paper", parse_job.EXTRACTION_DEFERRED: True},
            "username": "testuser",
            "document_mode": "research",
            "document_type": "research_paper",
            "classification_status": "pending",
            "source_language": "auto",
            "detected_source_language": "und",
            "preferred_target_language": None,
            "parser_engine": "pymupdf",
            "parser_version": "1",
        }
    })

    classify_calls = []
    translate_calls = []
    primer_calls = []
    graph_calls = []
    monkeypatch.setattr(pdf_parser, "extract_pdf_images", lambda *_a, **_k: [])
    monkeypatch.setattr(document_classification, "start_classification_task", lambda *a, **k: classify_calls.append(a))
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: translate_calls.append((a, k)))
    monkeypatch.setattr(primer, "_ensure_generation_started", lambda *a, **k: primer_calls.append((a, k)))
    monkeypatch.setattr(knowledge_graph, "schedule_initial_graph_sync", lambda *a, **k: graph_calls.append((a, k)))
    monkeypatch.setattr(paper2code, "start_eligibility_task", lambda *a, **k: None)

    # 1) Finalizing deferred extraction while classification is pending starts classification only
    await parse_job.finalize_deferred_document(doc_id)
    assert len(classify_calls) == 1
    assert translate_calls == []
    assert primer_calls == []
    assert graph_calls == []

    # 2) Direct call while still pending (postponed with Later) must return early
    parse_job.start_processing_after_classification(doc_id, upload.sessions)
    assert translate_calls == []
    assert primer_calls == []
    assert graph_calls == []

    # 3) Confirming classification triggers primer (in ja) + graph sync, while STILL suppressing translation
    confirm = test_client.post(f"/api/library/{doc_id}/classification/confirm", json={
        "document_mode": "research",
        "document_type": "research_paper",
    })
    assert confirm.status_code == 200, confirm.text
    assert translate_calls == []
    assert upload.sessions[doc_id]["translation_skipped_reason"] == "source_only_mode"
    assert len(primer_calls) == 1
    assert primer_calls[0][0][1] == "ja"
    assert len(graph_calls) == 1


def test_doc_override_controls_auto_translation_precedence(isolated_dirs, monkeypatch):
    from routers import primer
    from services import knowledge_graph, paper2code, parse_job, translation_job
    from services.document_tasks import create_task

    db = isolated_dirs["db"]
    db.db_upsert_language_settings("testuser", "ja", "auto", "ja", "source_only")

    pdf_path = isolated_dirs["library_dir"] / "override-bi" / "document.pdf"
    pdf_path.parent.mkdir(parents=True)
    pdf_path.write_bytes(_make_pdf_bytes())

    db.db_save_document(
        "override-bi", "testuser", "bi.pdf", str(pdf_path), 1,
        {"title": "Override Bilingual", "reading_mode": "bilingual"},
        document_mode="research", document_type="research_paper",
        classification_status="confirmed",
        source_language="auto", detected_source_language="en",
        preferred_target_language="ja",
    )
    create_task("override-bi", "parse", {"username": "testuser", "translation_mode": "auto"}, status="succeeded")

    translate_calls = []
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: translate_calls.append((a, k)))
    monkeypatch.setattr(primer, "_ensure_generation_started", lambda *a, **k: None)
    monkeypatch.setattr(knowledge_graph, "schedule_initial_graph_sync", lambda *a, **k: None)
    monkeypatch.setattr(paper2code, "start_eligibility_task", lambda *a, **k: None)

    sessions = {
        "override-bi": {
            "pdf_path": str(pdf_path),
            "filename": "bi.pdf",
            "pages": [{"page_num": 1, "text": "English text."}],
            "total_pages": 1,
            "metadata": {"title": "Override Bilingual", "reading_mode": "bilingual"},
            "username": "testuser",
            "source_language": "auto",
            "detected_source_language": "en",
            "preferred_target_language": "ja",
        }
    }
    parse_job.start_processing_after_classification("override-bi", sessions)
    assert len(translate_calls) == 1
    assert translate_calls[0][1]["target_lang"] == "ja"
    assert sessions["override-bi"]["translation_skipped_reason"] is None
    assert sessions["override-bi"]["effective_reading_mode"] == "bilingual"
    assert sessions["override-bi"]["reading_mode_override"] == "bilingual"


def test_explicit_translate_still_returns_409_for_same_language(test_client, isolated_dirs, monkeypatch):
    import routers.jobs as jobs_router
    import routers.translate as translate_router

    session = {
        "pages": [{"page_num": 1, "text": "English research paper content."}],
        "total_pages": 1,
        "document_mode": "research",
        "document_type": "research_paper",
        "classification_status": "confirmed",
        "processing_policy": "inherit",
        "source_language": "auto",
        "detected_source_language": "en",
        "username": "testuser",
        "metadata": {},
    }
    monkeypatch.setattr(translate_router, "require_session_owner", lambda *_: session)
    monkeypatch.setattr(jobs_router, "require_session_owner", lambda *_: session)

    res = test_client.get("/api/translate/en-doc/1?target_lang=en")
    assert res.status_code == 409
    assert res.json()["code"] == "same_source_and_target_language"

    restart = test_client.post("/api/jobs/en-doc/restart", json={
        "target_lang": "en", "source_lang": "auto",
    })
    assert restart.status_code == 409
    assert restart.json()["code"] == "same_source_and_target_language"


def test_upload_and_library_payloads_expose_effective_reading_mode(test_client, isolated_dirs, monkeypatch):
    from routers import upload as upload_router
    from routers import web_import as web_import_router
    from services import translation_job

    db = isolated_dirs["db"]
    monkeypatch.setattr(upload_router, "UPLOAD_DIR", str(isolated_dirs["upload_dir"]))
    monkeypatch.setattr(upload_router, "MAX_FILE_SIZE_MB", 50)
    monkeypatch.setattr(upload_router, "sessions", {})
    monkeypatch.setattr(web_import_router, "LIBRARY_DIR", str(isolated_dirs["library_dir"]))
    monkeypatch.setattr(web_import_router, "UPLOAD_DIR", str(isolated_dirs["upload_dir"]))

    # User default is Source-Only with target_language=ja
    pref = test_client.put("/api/settings/language", json={
        "ui_locale": "ja",
        "default_source_language": "auto",
        "target_language": "ja",
        "default_reading_mode": "source_only",
    })
    assert pref.status_code == 200

    # Seed two documents: one inheriting user default, one overriding to bilingual
    pdf_a = isolated_dirs["library_dir"] / "doc-inherit" / "document.pdf"
    pdf_a.parent.mkdir(parents=True)
    pdf_a.write_bytes(_make_pdf_bytes())
    db.db_save_document(
        "doc-inherit", "testuser", "inherit.pdf", str(pdf_a), 1, {"title": "Inherit"},
        source_language="auto", detected_source_language="en", preferred_target_language="ja",
    )

    pdf_b = isolated_dirs["library_dir"] / "doc-bi" / "document.pdf"
    pdf_b.parent.mkdir(parents=True)
    pdf_b.write_bytes(_make_pdf_bytes())
    db.db_save_document(
        "doc-bi", "testuser", "bi.pdf", str(pdf_b), 1,
        {"title": "Force Bilingual", "reading_mode": "bilingual"},
        source_language="auto", detected_source_language="en", preferred_target_language="ja",
    )

    # 1) GET /api/library exposes both fields matching resolve_reading_mode
    lib_res = test_client.get("/api/library")
    assert lib_res.status_code == 200
    by_id = {d["id"]: d for d in lib_res.json()["documents"]}
    assert by_id["doc-inherit"]["reading_mode_override"] is None
    assert by_id["doc-inherit"]["effective_reading_mode"] == "source_only"
    assert by_id["doc-bi"]["reading_mode_override"] == "bilingual"
    assert by_id["doc-bi"]["effective_reading_mode"] == "bilingual"

    # 2) Session restore (GET /api/session/{doc_id}) exposes both fields
    sess_res = test_client.get("/api/session/doc-inherit")
    assert sess_res.status_code == 200
    assert sess_res.json()["reading_mode_override"] is None
    assert sess_res.json()["effective_reading_mode"] == "source_only"
    assert upload_router.sessions["doc-inherit"]["reading_mode_override"] is None
    assert upload_router.sessions["doc-inherit"]["effective_reading_mode"] == "source_only"

    sess_bi = test_client.get("/api/session/doc-bi")
    assert sess_bi.status_code == 200
    assert sess_bi.json()["reading_mode_override"] == "bilingual"
    assert sess_bi.json()["effective_reading_mode"] == "bilingual"

    # 3) GET /api/library/{doc_id} and GET /api/library/search expose both fields
    doc_res = test_client.get("/api/library/doc-inherit")
    assert doc_res.status_code == 200
    assert doc_res.json()["reading_mode_override"] is None
    assert doc_res.json()["effective_reading_mode"] == "source_only"

    search_res = test_client.get("/api/library/search?q=Inherit")
    assert search_res.status_code == 200
    assert search_res.json()["documents"][0]["reading_mode_override"] is None
    assert search_res.json()["documents"][0]["effective_reading_mode"] == "source_only"

    # 4) Upload status payload exposes both fields
    up_res = test_client.post(
        "/api/upload?translation_mode=scroll&target_lang=ja",
        files={"file": ("uploaded.pdf", _make_pdf_bytes(), "application/pdf")},
    )
    up_body = _await_upload(test_client, up_res)
    assert up_body["reading_mode_override"] is None
    assert up_body["effective_reading_mode"] == "source_only"

    # 5) Web article import suppresses auto-translation under Source-Only and returns both fields
    article_html = (
        "<!doctype html><html><head><title>Web Source Only</title></head>"
        "<body><article><h1>Web Source Only</h1><p>"
        + "Readable English technical article for testing source-only reading mode. " * 20
        + "</p></article></body></html>"
    ).encode()
    web_starts = []
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: web_starts.append((a, k)))
    monkeypatch.setattr(
        web_import_router, "fetch_url",
        lambda url: FetchResult("web_article", url, "text/html", {}, content=article_html),
    )
    imp_res = test_client.post("/api/import-url", json={
        "url": "https://example.test/source-only-article",
        "target_lang": "ja",
        "translation_mode": "auto",
    })
    assert imp_res.status_code == 200, imp_res.text
    imp_body = imp_res.json()
    assert web_starts == []
    assert imp_body["reading_mode_override"] is None
    assert imp_body["effective_reading_mode"] == "source_only"
    assert imp_body["translation_skipped_reason"] == "source_only_mode"

    # 6) Remote PDF web import also suppresses auto-translation and exposes reading mode fields
    from routers import primer
    from services import knowledge_graph, paper2code

    remote_pdf = isolated_dirs["upload_dir"] / "remote_source.pdf"
    remote_pdf.write_bytes(_make_pdf_bytes())
    remote_primer = []
    remote_graph = []
    monkeypatch.setattr(primer, "_ensure_generation_started", lambda *a, **k: remote_primer.append((a, k)))
    monkeypatch.setattr(knowledge_graph, "schedule_initial_graph_sync", lambda *a, **k: remote_graph.append((a, k)))
    monkeypatch.setattr(paper2code, "start_eligibility_task", lambda *a, **k: None)
    monkeypatch.setattr(
        web_import_router, "fetch_url",
        lambda url: FetchResult("remote_pdf", url, "application/pdf", {}, temp_path=str(remote_pdf)),
    )
    pdf_imp = test_client.post("/api/import-url", json={
        "url": "https://example.test/source-only.pdf",
        "target_lang": "ja",
        "translation_mode": "auto",
    })
    assert pdf_imp.status_code == 200, pdf_imp.text
    pdf_body = pdf_imp.json()
    assert web_starts == []
    assert pdf_body["reading_mode_override"] is None
    assert pdf_body["effective_reading_mode"] == "source_only"
    assert pdf_body["translation_skipped_reason"] == "source_only_mode"
    assert len(remote_primer) == 1
    assert remote_primer[0][0][1] == "ja"
    assert len(remote_graph) == 1

    # 7) Switching user default back to bilingual dynamically updates GET /api/session and GET /api/library
    pref_bi = test_client.put("/api/settings/language", json={
        "ui_locale": "ja",
        "default_source_language": "auto",
        "target_language": "ja",
        "default_reading_mode": "bilingual",
    })
    assert pref_bi.status_code == 200
    assert test_client.get("/api/session/doc-inherit").json()["effective_reading_mode"] == "bilingual"
    assert test_client.get("/api/library/doc-inherit").json()["effective_reading_mode"] == "bilingual"


def test_upload_and_import_url_omitted_target_lang_resolves_via_user_settings_or_en(
    isolated_dirs, test_client, monkeypatch,
):
    from routers import web_import as web_import_router
    from services import translation_job
    from services.web_import import FetchResult

    db = isolated_dirs["db"]
    monkeypatch.setattr(web_import_router, "LIBRARY_DIR", str(isolated_dirs["library_dir"]))
    monkeypatch.setattr(web_import_router, "UPLOAD_DIR", str(isolated_dirs["upload_dir"]))
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: None)

    article_html = (
        "<!doctype html><html><head><title>Default Target Article</title></head>"
        "<body><article><h1>Default Target Article</h1><p>"
        + "Readable English technical article for testing default target language resolution. " * 20
        + "</p></article></body></html>"
    ).encode()
    monkeypatch.setattr(
        web_import_router, "fetch_url",
        lambda url: FetchResult("web_article", url, "text/html", {}, content=article_html),
    )

    # 1. Brand-new user (no user_language_settings row): omitted target_lang -> "en" (not "ko")
    assert db.db_get_language_settings("testuser")["target_language"] is None
    up_en = test_client.post(
        "/api/upload?translation_mode=manual",
        files={"file": ("newuser.pdf", _make_pdf_bytes(), "application/pdf")},
    )
    up_en_body = _await_upload(test_client, up_en)
    assert up_en_body["preferred_target_language"] == "en"

    imp_en = test_client.post("/api/import-url", json={
        "url": "https://example.test/omitted-target-en",
        "translation_mode": "manual",
    })
    assert imp_en.status_code == 200, imp_en.text
    assert imp_en.json()["preferred_target_language"] == "en"

    # 2. User with saved target_language="ja": omitted target_lang -> "ja"
    db.db_upsert_language_settings("testuser", "en", "auto", "ja", "bilingual")
    up_ja = test_client.post(
        "/api/upload?translation_mode=manual",
        files={"file": ("jauser.pdf", _make_pdf_bytes(), "application/pdf")},
    )
    up_ja_body = _await_upload(test_client, up_ja)
    assert up_ja_body["preferred_target_language"] == "ja"

    imp_ja = test_client.post("/api/import-url", json={
        "url": "https://example.test/omitted-target-ja",
        "translation_mode": "manual",
    })
    assert imp_ja.status_code == 200, imp_ja.text
    assert imp_ja.json()["preferred_target_language"] == "ja"

    # 3. Explicit invalid target_lang still returns 400
    bad_up = test_client.post(
        "/api/upload?target_lang=xx",
        files={"file": ("bad.pdf", _make_pdf_bytes(), "application/pdf")},
    )
    assert bad_up.status_code == 400
    assert bad_up.json()["code"] == "unsupported_target_language"

    bad_imp = test_client.post("/api/import-url", json={
        "url": "https://example.test/bad-target",
        "target_lang": "xx",
    })
    assert bad_imp.status_code == 400
    assert bad_imp.json()["code"] == "unsupported_target_language"
