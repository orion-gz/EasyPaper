import asyncio
import json
import sys
from pathlib import Path

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from services import background_jobs


@pytest.fixture(autouse=True)
def _clean_background_jobs():
    background_jobs.reset_for_tests()
    yield
    background_jobs.reset_for_tests()


def test_detached_sse_survives_client_disconnect_and_replays():
    async def _run():
        committed = False
        release = asyncio.Event()

        async def producer():
            nonlocal committed
            yield 'event: answer\ndata: {"delta": "hello "}\n\n'
            await release.wait()
            yield 'event: answer\ndata: {"delta": "world"}\n\n'
            committed = True
            yield 'event: done\ndata: {"answer_message_id": 42}\n\n'

        job = background_jobs.start_detached_sse(
            "alice",
            "chat",
            producer,
            doc_id="doc-1",
            title="Test Paper",
            meta={"conversation_id": "conv-1"},
        )

        # Client 1 connects, reads only the first frame, and disconnects abruptly
        resp1 = background_jobs.stream_job_response(job)
        it1 = resp1.body_iterator.__aiter__()
        first = await anext(it1)
        assert "hello " in first
        await resp1.body_iterator.aclose()

        # Worker is STILL alive after client disconnect
        assert job.status == "running"
        assert job.task is not None and not job.task.done()

        # Allow worker to finish
        release.set()
        await asyncio.wait_for(job.done_event.wait(), timeout=2.0)
        assert committed is True
        assert job.status == "succeeded"

        # Client 2 replays all buffered frames from seq 0
        resp2 = background_jobs.stream_job_response(job, after=0)
        replayed = [chunk async for chunk in resp2.body_iterator]
        assert len(replayed) == 3
        assert "hello " in replayed[0]
        assert "world" in replayed[1]
        assert '"answer_message_id": 42' in replayed[2]

        # Another user cannot access alice's job
        assert background_jobs.get_job(job.id, "bob") is None
        assert background_jobs.get_job(job.id, "alice") is job

    asyncio.run(_run())


def test_detached_sse_dedupe_joins_existing_worker():
    async def _run():
        started = 0
        release = asyncio.Event()

        async def producer():
            nonlocal started
            started += 1
            yield 'data: {"content": "chunk", "done": false}\n\n'
            await release.wait()
            yield 'data: {"content": "", "done": true}\n\n'

        job1 = background_jobs.start_detached_sse(
            "alice", "translate_page", producer, doc_id="d1", dedupe_key="t:d1:1",
        )
        job2 = background_jobs.start_detached_sse(
            "alice", "translate_page", producer, doc_id="d1", dedupe_key="t:d1:1",
        )
        assert job1 is job2
        release.set()
        await asyncio.wait_for(job1.done_event.wait(), timeout=2.0)
        assert started == 1

    asyncio.run(_run())


def test_detached_sse_explicit_cancel_and_user_event_stream():
    async def _run():
        events_stream = background_jobs.subscribe_user_events("alice")
        it = events_stream.__aiter__()
        snapshot = await anext(it)
        assert snapshot.startswith("event: snapshot")

        started = asyncio.Event()
        closed = False

        async def producer():
            nonlocal closed
            started.set()
            try:
                yield 'event: status\ndata: {"stage": "running"}\n\n'
                await asyncio.sleep(60)
            finally:
                closed = True

        job = background_jobs.start_detached_sse("alice", "writing", producer, meta={"tool": "evidence"})
        start_evt = await asyncio.wait_for(anext(it), timeout=2.0)
        assert '"status": "running"' in start_evt

        await asyncio.wait_for(started.wait(), timeout=2.0)
        cancelled = await background_jobs.cancel_job(job.id, "alice")
        assert cancelled is not None
        assert cancelled["status"] == "cancelled"
        assert closed is True

        cancel_evt = await asyncio.wait_for(anext(it), timeout=2.0)
        assert '"status": "cancelled"' in cancel_evt
        await events_stream.aclose()

    asyncio.run(_run())


def test_run_detached_coroutine_survives_caller_cancel():
    async def _run():
        events_stream = background_jobs.subscribe_user_events("alice")
        it = events_stream.__aiter__()
        await anext(it)  # initial snapshot

        release = asyncio.Event()
        completed = False

        async def slow_work(_job):
            nonlocal completed
            await release.wait()
            completed = True
            return {"imported": 3}

        caller = asyncio.create_task(
            background_jobs.run_detached_coroutine(
                "alice",
                "zotero_sync",
                slow_work,
                title="Zotero",
                on_success=lambda res, job: job.meta.update(res),
            )
        )
        # Wait for running event
        running_frame = await asyncio.wait_for(anext(it), timeout=2.0)
        assert '"kind": "zotero_sync"' in running_frame
        assert '"status": "running"' in running_frame

        # Simulate HTTP client disconnect cancelling the caller
        caller.cancel()
        with pytest.raises(asyncio.CancelledError):
            await caller

        # Background coroutine still completes!
        release.set()
        done_frame = await asyncio.wait_for(anext(it), timeout=2.0)
        assert completed is True
        _, payload = background_jobs.parse_sse_frame(done_frame)
        assert payload is not None
        assert payload["job"]["status"] == "succeeded"
        assert payload["job"]["meta"]["imported"] == 3
        await events_stream.aclose()

    asyncio.run(_run())


def test_sync_gate_blocks_active_background_job_but_allows_passive_event_stream(monkeypatch):
    from services.sync_gate import SyncGate, SyncBusy

    async def _run():
        gate = SyncGate()
        release = asyncio.Event()

        async def producer():
            yield 'event: answer\ndata: {"delta": "x"}\n\n'
            await release.wait()
            yield 'event: done\ndata: {}\n\n'

        job = background_jobs.start_detached_sse("alice", "chat", producer)
        assert background_jobs.has_active_jobs("alice") is True

        with pytest.raises(SyncBusy) as exc_info:
            async with gate.exclusive("alice"):
                pass
        assert exc_info.value.status_code == 409

        release.set()
        await asyncio.wait_for(job.done_event.wait(), timeout=2.0)
        assert background_jobs.has_active_jobs("alice") is False

        # Passive event stream subscriber stays open and does NOT increment gate.requests
        events_stream = background_jobs.subscribe_user_events("alice")
        it = events_stream.__aiter__()
        await anext(it)
        assert gate.requests.get("alice", 0) == 0
        await events_stream.aclose()

    asyncio.run(_run())


def test_document_task_transition_emits_once_and_notifies_user(tmp_path, monkeypatch):
    from services import db, document_tasks

    db_path = tmp_path / "bg_tasks.db"
    monkeypatch.setattr(db, "DB_PATH", str(db_path))
    db.init_db()
    db.db_save_document("doc-bg-1", "alice", "paper.pdf", str(tmp_path / "paper.pdf"), 2, {"title": "Attention"})

    async def _run():
        events_stream = background_jobs.subscribe_user_events("alice")
        it = events_stream.__aiter__()
        await anext(it)  # snapshot

        task = document_tasks.create_task("doc-bg-1", "translate", {"target_lang": "ko"}, page_numbers=[1, 2])
        document_tasks.update_task(task["id"], status="running")
        run_frame = await asyncio.wait_for(anext(it), timeout=2.0)
        _, run_payload = background_jobs.parse_sse_frame(run_frame)
        assert run_payload["job"]["kind"] == "translate"
        assert run_payload["job"]["status"] == "running"
        assert run_payload["job"]["title"] == "Attention"

        document_tasks.update_page(task["id"], 1, "succeeded")
        document_tasks.update_page(task["id"], 2, "succeeded")
        document_tasks.finish_from_pages(task["id"])

        done_frame = await asyncio.wait_for(anext(it), timeout=2.0)
        _, done_payload = background_jobs.parse_sse_frame(done_frame)
        assert done_payload["job"]["status"] == "succeeded"
        assert done_payload["job"]["meta"]["completed_pages"] == 2
        assert done_payload["job"]["meta"]["total_pages"] == 2

        # Repeated update with same terminal status must not re-emit
        document_tasks.update_task(task["id"], status="succeeded")
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(anext(it), timeout=0.1)

        await events_stream.aclose()

    asyncio.run(_run())


def test_background_jobs_api_and_whiteboard_disconnect_survival(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from routers import background_jobs as bg_router
    from routers import whiteboards as wb_router
    from services import db
    from services.auth import get_current_user

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "bg_api.db"))
    db.init_db()

    app = FastAPI()
    app.include_router(bg_router.router, prefix="/api")
    app.include_router(wb_router.router, prefix="/api")
    app.dependency_overrides[get_current_user] = lambda: "alice"

    emitted_all = False

    async def fake_auto_build(*args, **kwargs):
        nonlocal emitted_all
        yield {"type": "stage", "message": "Starting"}
        yield {"type": "command", "command": {"op": "add_note", "title": "Synthesis"}}
        emitted_all = True
        yield {"type": "done", "summary": {"zones": 1, "papers": 2, "notes": 1, "connectors": 1}}

    monkeypatch.setattr(wb_router, "stream_whiteboard_auto_build", fake_auto_build)
    monkeypatch.setattr(wb_router, "resolve_output_language", lambda **kw: "ko")

    client = TestClient(app)
    with client.stream("POST", "/api/whiteboards/ai-auto-build", json={"prompt": "test", "board_id": "b1", "board_title": "My Board"}) as resp:
        assert resp.status_code == 200
        job_id = resp.headers.get("X-Background-Job-Id")
        assert job_id
        lines = [line for line in resp.iter_lines() if line.startswith("data:")]
        assert any('"type": "done"' in line for line in lines)

    assert emitted_all is True

    listing = client.get("/api/background-jobs")
    assert listing.status_code == 200
    jobs = listing.json()["jobs"]
    matched = [j for j in jobs if j["id"] == job_id]
    assert len(matched) == 1
    assert matched[0]["kind"] == "whiteboard_auto_build"
    assert matched[0]["status"] == "succeeded"
    assert matched[0]["title"] == "My Board"
    assert matched[0]["meta"]["board_id"] == "b1"
    assert matched[0]["meta"]["summary"]["notes"] == 1

    # Replay via GET /api/background-jobs/{job_id}/events
    replay = client.get(f"/api/background-jobs/{job_id}/events")
    assert replay.status_code == 200
    assert '"op": "add_note"' in replay.text
    assert '"type": "done"' in replay.text


def test_chat_detached_response_saves_answer_and_updates_meta():
    from routers import chat as chat_router

    async def _run():
        saved = []
        release = asyncio.Event()

        async def gen():
            yield chat_router._sse("conversation", {"id": "conv-99", "kind": "document", "target": "doc-9", "title": "My Q"})
            yield chat_router._sse("answer", {"delta": "Part 1 "})
            await release.wait()
            saved.append("Part 1 Part 2")
            yield chat_router._sse("answer", {"delta": "Part 2"})
            yield chat_router._sse("done", {"answer_message_id": 77})

        resp = chat_router._detached_chat_response(
            "alice",
            gen,
            doc_id="doc-9",
            title="Paper Nine",
            meta={"chat_kind": "document", "target": "doc-9"},
        )
        job_id = resp.headers["X-Background-Job-Id"]
        it = resp.body_iterator.__aiter__()
        first = await anext(it)
        assert "conv-99" in first
        await resp.body_iterator.aclose()  # Client disconnects immediately

        release.set()
        job = background_jobs.get_job(job_id, "alice")
        assert job is not None
        await asyncio.wait_for(job.done_event.wait(), timeout=2.0)
        assert saved == ["Part 1 Part 2"]
        assert job.status == "succeeded"
        assert job.meta["conversation_id"] == "conv-99"
        assert job.meta["answer_message_id"] == 77

    asyncio.run(_run())


def test_writing_stream_runs_detached_and_replays(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from routers import background_jobs as bg_router
    from routers import writing as writing_router
    from services import db
    from services.auth import get_current_user

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "bg_writing.db"))
    db.init_db()

    app = FastAPI()
    app.include_router(bg_router.router, prefix="/api")
    app.include_router(writing_router.router, prefix="/api")
    app.dependency_overrides[get_current_user] = lambda: "alice"

    async def fake_evidence(claim, papers, lang):
        yield "status", {"stage": "search"}
        yield "candidates", {"items": [{"id": "c1", "doc_id": "d1", "title": "P1", "passages": []}], "terms": ["t1"]}
        yield "done", {}

    monkeypatch.setattr(writing_router.writing_assist, "find_evidence", fake_evidence)
    monkeypatch.setattr(writing_router, "_library_papers", lambda u: [])
    monkeypatch.setattr(writing_router, "resolve_output_language", lambda **kw: "ko")

    client = TestClient(app)
    with client.stream("POST", "/api/writing/evidence", json={"claim": "Transformers scale well"}) as resp:
        assert resp.status_code == 200
        job_id = resp.headers.get("X-Background-Job-Id")
        assert job_id
        body = "".join(resp.iter_text())
        assert "event: candidates" in body
        assert "event: done" in body

    replay = client.get(f"/api/background-jobs/{job_id}/events")
    assert replay.status_code == 200
    assert "event: candidates" in replay.text
    assert "event: done" in replay.text

