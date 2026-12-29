import routers.jobs as jobs_module
import routers.upload as upload_module


def _session(page_count=5):
    return {
        "pages": [{"page_num": page, "text": f"page {page}"} for page in range(1, page_count + 1)],
        "username": "testuser",
        "total_pages": page_count,
        "source_language": "en",
        "detected_source_language": "en",
    }


def test_restart_job_accepts_explicit_page_scope(test_client, monkeypatch):
    session_id = "scope-explicit"
    upload_module.sessions[session_id] = _session()
    captured = {}

    def fake_start_job(*args, **kwargs):
        captured.update(kwargs)
        return {"status": "running", "target_pages": kwargs["page_numbers"]}

    monkeypatch.setattr(jobs_module, "start_job", fake_start_job)
    try:
        response = test_client.post(
            f"/api/jobs/{session_id}/restart",
            json={"page_numbers": [2, 3, 4]},
        )
    finally:
        upload_module.sessions.pop(session_id, None)

    assert response.status_code == 200
    assert captured["page_numbers"] == [2, 3, 4]


def test_restart_job_resumes_previous_page_scope(test_client, monkeypatch):
    session_id = "scope-resume"
    upload_module.sessions[session_id] = _session()
    captured = {}

    monkeypatch.setattr(
        jobs_module, "get_job_status",
        lambda _session_id: {"status": "cancelled", "target_pages": [3, 4, 5]},
    )

    def fake_start_job(*args, **kwargs):
        captured.update(kwargs)
        return {"status": "running", "target_pages": kwargs["page_numbers"]}

    monkeypatch.setattr(jobs_module, "start_job", fake_start_job)
    try:
        response = test_client.post(
            f"/api/jobs/{session_id}/restart",
            json={"resume_scope": True},
        )
    finally:
        upload_module.sessions.pop(session_id, None)

    assert response.status_code == 200
    assert captured["page_numbers"] == [3, 4, 5]


def test_start_job_persists_only_requested_pages(monkeypatch):
    from services import translation_job

    saved = {}

    class DummyTask:
        def cancel(self):
            return None

    def fake_create_task(coro):
        coro.close()
        return DummyTask()

    monkeypatch.setattr(translation_job, "_load_job", lambda _session_id: None)
    monkeypatch.setattr(translation_job, "_save_job", lambda _session_id, job: saved.update(job))
    monkeypatch.setattr(translation_job.asyncio, "create_task", fake_create_task)
    translation_job._running_tasks.clear()

    pages = [{"page_num": page, "text": str(page)} for page in range(1, 6)]
    job = translation_job.start_job("scope-service", pages, page_numbers=[2, 4, 99])

    assert job["target_pages"] == [2, 4]
    assert job["total_pages"] == 2
    assert saved["target_pages"] == [2, 4]
    translation_job._running_tasks.clear()


async def _nothing(*_args, **_kwargs):
    return None


async def _run_pages(monkeypatch, answers, on_page=lambda document, page: None, **options):
    """Run a whole job with the model replaced; returns the job and the pages that were saved."""
    from services import translation_job

    document = {"id": "job-doc", "filename": "a.pdf", "document_mode": "research", "document_type": "research_paper", "is_deleted": 0}
    saved, asked = {}, []

    async def translate(text, page_num, **kwargs):
        asked.append(page_num)
        on_page(document, page_num)
        return answers(page_num, asked.count(page_num))

    monkeypatch.setattr(translation_job, "_translate_page", translate)
    monkeypatch.setattr(translation_job, "get_document", lambda *_a, **_k: document)
    monkeypatch.setattr(translation_job, "get_trans_provider", lambda *_a: "none")
    monkeypatch.setattr(translation_job, "get_translation_full", lambda *_a, **_k: {})
    monkeypatch.setattr(translation_job, "get_translation", lambda _doc, page, *_a, **_k: saved.get(page))
    monkeypatch.setattr(translation_job, "save_translation", lambda _doc, page, payload, _suffix: saved.update({page: payload}))
    for name in ("_save_page_md", "_save_job", "_build_full_md"):
        monkeypatch.setattr(translation_job, name, lambda *_a, **_k: None)
    monkeypatch.setattr("services.paper_tags.classify_and_store_paper_tags", _nothing)
    monkeypatch.setattr("services.knowledge_graph.sync_document_for_graph", _nothing)
    pages = [{"page_num": page, "text": f"The text of page {page}."} for page in (1, 2, 3)]
    job = {"status": "running", "options": options, "completed_pages": [], "failed_pages": []}
    await translation_job._run_job("job-doc", pages, job)
    return job, saved, asked


async def test_a_job_stops_when_its_document_is_moved_to_the_trash(monkeypatch):
    def trash(document, page):
        document["is_deleted"] = 1

    job, saved, asked = await _run_pages(monkeypatch, lambda *_: "번역", on_page=trash)

    assert asked == [1]
    assert job["status"] == "cancelled"
    assert list(saved) == [1]


async def test_an_empty_answer_is_asked_again_and_never_saved_as_a_translation(monkeypatch):
    # Page 1 recovers on the second try, page 2 never answers.
    answers = lambda page, attempt: "" if page == 2 or (page == 1 and attempt == 1) else "번역"  # noqa: E731
    job, saved, asked = await _run_pages(monkeypatch, answers, ignore_table=False)

    assert asked == [1, 1, 2, 2, 3]
    assert job["failed_pages"] == [2]
    assert sorted(saved) == [1, 3]


async def test_an_empty_answer_is_accepted_when_tables_are_left_out(monkeypatch):
    # A page that is only a table has nothing left to translate.
    job, saved, _ = await _run_pages(monkeypatch, lambda page, _: "" if page == 2 else "번역", ignore_table=True)

    assert job["failed_pages"] == []
    assert sorted(saved) == [1, 2, 3]
