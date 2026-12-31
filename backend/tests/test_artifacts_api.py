"""Integration tests for /api/artifacts REST router and Chat/Brief auto-archive hooks."""
import asyncio
import json
from contextlib import contextmanager
from unittest.mock import patch

import pytest

import routers.chat as chat_module
from main import app
from services import brief_visual
from services.auth import get_current_user
from tests.test_grounded_screen_context import _events


def _sandbox_surface(
    title="Attention Flow",
    html="<div class='ep-card'><h3>Core idea</h3><p>Key result on EEG signals.</p></div>",
    caption="Summary view",
):
    return {
        "version": "1.0",
        "surfaceId": "s-test",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "SandboxVisual",
                "title": title,
                "html": html,
                "css": ".ep-card { padding: 8px; }",
                "js": "",
                "height": 320,
                "caption": caption,
            }
        ],
        "dataModel": {},
    }


def _a2ui_surface(title="Key Metric", text="Accuracy reached 94.2% on benchmark A."):
    return {
        "version": "1.0",
        "surfaceId": "s-a2ui",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "Card",
                "title": title,
                "children": ["t1"],
            },
            {
                "id": "t1",
                "type": "Text",
                "text": text,
                "variant": "body",
            },
        ],
        "dataModel": {},
    }


INLINE_A2UI = json.dumps({
    "rootId": "root",
    "components": [
        {"id": "root", "type": "Card", "title": "Inline Summary", "children": ["t1"]},
        {"id": "t1", "type": "Text", "text": "Key finding from the paper.", "variant": "body"},
    ],
})

BRIEF_GOOD_1 = """<visual title="Attention Mechanism" height="400">
<div class="ep-card"><h3>Attention replaces recurrence</h3><p>The encoder feeds the decoder directly.</p>
<button type="button" class="ep-cite" data-ep-page="1">p. 1</button></div>
</visual>"""

BRIEF_GOOD_2 = """<visual title="Revised Attention Diagram" height="420">
<div class="ep-card"><h3>Scaled dot-product attention</h3><p>Queries match keys to weight values.</p>
<button type="button" class="ep-cite" data-ep-page="2">p. 2</button></div>
</visual>"""


@contextmanager
def _as_user(username: str):
    prev = app.dependency_overrides.get(get_current_user)
    app.dependency_overrides[get_current_user] = lambda: username
    try:
        yield
    finally:
        if prev is not None:
            app.dependency_overrides[get_current_user] = prev
        else:
            app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture(autouse=True)
def _cleanup_state():
    yield
    brief_visual._failed.clear()
    for key in list(chat_module.sessions.keys()):
        if key.startswith("artapi-doc-"):
            del chat_module.sessions[key]


def _seed_doc(
    isolated_dirs,
    doc_id: str,
    username: str = "testuser",
    title: str = "Sample Paper",
    document_mode: str = "research",
    processing_policy: str = "inherit",
    total_pages: int = 3,
    is_deleted: bool = False,
):
    db = isolated_dirs["db"]
    metadata = {"title": title}
    db.db_save_document(
        doc_id,
        username,
        f"{doc_id}.pdf",
        f"/x/{doc_id}.pdf",
        total_pages,
        metadata,
        document_mode=document_mode,
        processing_policy=processing_policy,
    )
    if is_deleted:
        db.db_soft_delete_document(doc_id)
    chat_module.sessions[doc_id] = {
        "pdf_path": f"/x/{doc_id}.pdf",
        "filename": f"{doc_id}.pdf",
        "pages": [
            {"page_num": 1, "text": "Problem and core idea."},
            {"page_num": 2, "text": "Method and architecture."},
            {"page_num": 3, "text": "Quantitative results."},
        ],
        "total_pages": total_pages,
        "metadata": metadata,
        "from_library": True,
        "username": username,
        "document_mode": document_mode,
        "document_type": "research_paper",
        "processing_policy": processing_policy,
    }
    return db.db_get_document(doc_id)


def _fake_inline_a2ui_stream(monkeypatch, text="Here is the visual."):
    async def fake(_system_prompt, _history_messages, **_kw):
        yield f"{text}\n<a2ui>{INLINE_A2UI}</a2ui>"

    monkeypatch.setattr(chat_module, "stream_chat", fake)


def test_crud_and_ownership_isolation(test_client, isolated_dirs):
    _seed_doc(isolated_dirs, "artapi-doc-a1", username="alice", title="Alice Paper 1")
    _seed_doc(isolated_dirs, "artapi-doc-a2", username="alice", title="Alice Paper 2")

    with _as_user("alice"):
        r1 = test_client.post(
            "/api/artifacts",
            json={
                "title": "Alice Sandbox",
                "caption": "Interactive view",
                "doc_ids": ["artapi-doc-a1"],
                "document_mode": "research",
                "payload": _sandbox_surface(),
            },
        )
        assert r1.status_code == 201, r1.text
        art1 = r1.json()["artifact"]
        assert art1["title"] == "Alice Sandbox"
        assert art1["artifact_kind"] == "sandbox_visual"
        assert art1["doc_ids"] == ["artapi-doc-a1"]
        assert "payload" in art1

        r2 = test_client.post(
            "/api/artifacts",
            json={
                "title": "Alice Card",
                "doc_ids": ["artapi-doc-a2"],
                "document_mode": "research",
                "payload": _a2ui_surface(),
            },
        )
        assert r2.status_code == 201, r2.text
        art2 = r2.json()["artifact"]
        assert art2["artifact_kind"] == "a2ui"

        listed = test_client.get("/api/artifacts")
        assert listed.status_code == 200
        body = listed.json()
        assert {item["id"] for item in body["artifacts"]} == {art1["id"], art2["id"]}
        assert all("payload" not in item for item in body["artifacts"])
        assert set(body["papers"].keys()) == {"artapi-doc-a1", "artapi-doc-a2"}

        filtered = test_client.get("/api/artifacts", params={"include_payload": "1", "doc_id": "artapi-doc-a1"})
        assert filtered.status_code == 200
        f_items = filtered.json()["artifacts"]
        assert [item["id"] for item in f_items] == [art1["id"]]
        assert f_items[0]["payload"]["rootId"] == "root"

        fetched = test_client.get(f"/api/artifacts/{art1['id']}")
        assert fetched.status_code == 200
        assert fetched.json()["artifact"]["payload"]["components"][0]["type"] == "SandboxVisual"

        patched = test_client.patch(
            f"/api/artifacts/{art1['id']}",
            json={"title": "Renamed Sandbox", "caption": "Updated caption", "pinned": True},
        )
        assert patched.status_code == 200
        p_art = patched.json()["artifact"]
        assert p_art["title"] == "Renamed Sandbox"
        assert p_art["caption"] == "Updated caption"
        assert p_art["pin_order"] is not None

    with _as_user("bob"):
        assert test_client.get("/api/artifacts").json()["artifacts"] == []
        assert test_client.get(f"/api/artifacts/{art1['id']}").status_code == 404
        assert test_client.patch(f"/api/artifacts/{art1['id']}", json={"title": "Stolen"}).status_code == 404
        assert test_client.delete(f"/api/artifacts/{art1['id']}").status_code == 404

    with _as_user("alice"):
        deleted = test_client.delete(f"/api/artifacts/{art1['id']}")
        assert deleted.status_code == 200
        assert deleted.json() == {"status": "deleted"}
        assert test_client.get(f"/api/artifacts/{art1['id']}").status_code == 404
        assert test_client.delete(f"/api/artifacts/{art1['id']}").status_code == 404


def test_create_artifact_validation_and_doc_ownership(test_client, isolated_dirs):
    _seed_doc(isolated_dirs, "artapi-doc-local", username="alice", processing_policy="local_only")
    _seed_doc(isolated_dirs, "artapi-doc-bob", username="bob", title="Bob Private Paper")
    _seed_doc(isolated_dirs, "artapi-doc-deleted", username="alice", is_deleted=True)

    with _as_user("alice"):
        # SandboxVisual linked to local_only doc -> 400
        local_res = test_client.post(
            "/api/artifacts",
            json={"doc_ids": ["artapi-doc-local"], "payload": _sandbox_surface()},
        )
        assert local_res.status_code == 400

        # Unsafe HTML -> 400
        unsafe_res = test_client.post(
            "/api/artifacts",
            json={"payload": _sandbox_surface(html="<iframe src='https://evil.test'></iframe><p>bad</p>")},
        )
        assert unsafe_res.status_code == 400

        # Whitespace-padded " SandboxVisual " type must not bypass unsafe HTML or local_only checks
        padded_unsafe = _sandbox_surface(html="<iframe src='https://evil.test'></iframe><p>bad</p>")
        padded_unsafe["components"][0]["type"] = " SandboxVisual "
        assert test_client.post("/api/artifacts", json={"payload": padded_unsafe}).status_code == 400

        padded_local = _sandbox_surface()
        padded_local["components"][0]["type"] = " SandboxVisual "
        assert test_client.post(
            "/api/artifacts",
            json={"doc_ids": ["artapi-doc-local"], "payload": padded_local},
        ).status_code == 400

        # Invalid payload -> 400
        invalid_res = test_client.post(
            "/api/artifacts",
            json={"payload": {"rootId": "root", "components": []}},
        )
        assert invalid_res.status_code == 400

        # Nonexistent doc_id -> 404
        missing_doc_res = test_client.post(
            "/api/artifacts",
            json={"doc_ids": ["does-not-exist"], "payload": _a2ui_surface()},
        )
        assert missing_doc_res.status_code == 404

        # Foreign user's doc_id -> 404
        foreign_doc_res = test_client.post(
            "/api/artifacts",
            json={"doc_ids": ["artapi-doc-bob"], "payload": _a2ui_surface()},
        )
        assert foreign_doc_res.status_code == 404

        # Soft-deleted doc_id -> 404
        deleted_doc_res = test_client.post(
            "/api/artifacts",
            json={"doc_ids": ["artapi-doc-deleted"], "payload": _a2ui_surface()},
        )
        assert deleted_doc_res.status_code == 404

        # Whitespace-only title on PATCH -> 400
        created = test_client.post("/api/artifacts", json={"payload": _a2ui_surface()}).json()["artifact"]
        blank_patch = test_client.patch(f"/api/artifacts/{created['id']}", json={"title": "   "})
        assert blank_patch.status_code == 400


def test_pin_order_persists_across_list(test_client, isolated_dirs):
    ids = []
    with _as_user("alice"):
        for idx in range(3):
            res = test_client.post("/api/artifacts", json={"title": f"Art {idx}", "payload": _a2ui_surface(title=f"Art {idx}")})
            assert res.status_code == 201
            art_id = res.json()["artifact"]["id"]
            assert test_client.patch(f"/api/artifacts/{art_id}", json={"pinned": True}).status_code == 200
            ids.append(art_id)

        custom_order = [ids[2], ids[0], ids[1]]
        reorder = test_client.put("/api/artifacts/pin-order", json={"artifact_ids": custom_order})
        assert reorder.status_code == 200
        assert reorder.json() == {"status": "ok"}

        listed = test_client.get("/api/artifacts", params={"pinned": "1"}).json()["artifacts"]
        assert [item["id"] for item in listed] == custom_order

    with _as_user("bob"):
        test_client.put("/api/artifacts/pin-order", json={"artifact_ids": list(reversed(custom_order))})

    with _as_user("alice"):
        listed_after = test_client.get("/api/artifacts", params={"pinned": "1"}).json()["artifacts"]
        assert [item["id"] for item in listed_after] == custom_order


def test_document_chat_stream_archives_artifact_and_emits_artifact_id(test_client, isolated_dirs, monkeypatch):
    _seed_doc(isolated_dirs, "artapi-doc-chat", username="testuser", title="EEGNet Paper")
    _fake_inline_a2ui_stream(monkeypatch)

    res = test_client.post(
        "/api/chat/stream",
        json={
            "session_id": "artapi-doc-chat",
            "new_conversation": True,
            "enable_ui": True,
            "messages": [{"role": "user", "content": "Summarize the key finding visually."}],
        },
    )
    assert res.status_code == 200, res.text
    events = _events(res)
    a2ui_events = [payload for name, payload in events if name == "a2ui"]
    assert len(a2ui_events) == 1
    artifact_id = a2ui_events[0].get("artifactId")
    assert artifact_id

    done_payload = next(payload for name, payload in events if name == "done")
    answer_id = done_payload["answer_message_id"]
    assert answer_id is not None

    with isolated_dirs["db"].get_db() as conn:
        row = conn.execute("SELECT ui_payload FROM chats WHERE id = ?", (answer_id,)).fetchone()
    assert row and json.loads(row["ui_payload"])["artifactId"] == artifact_id

    listed = test_client.get("/api/artifacts").json()["artifacts"]
    assert len(listed) == 1
    art = listed[0]
    assert art["id"] == artifact_id
    assert art["source_kind"] == "chat_document"
    assert art["source_message_id"] == answer_id
    assert art["doc_ids"] == ["artapi-doc-chat"]
    assert art["source_conversation_exists"] is True


def test_graph_and_compare_chat_streams_archive_artifacts(test_client, isolated_dirs, monkeypatch):
    _seed_doc(isolated_dirs, "artapi-doc-g1", username="testuser", title="Paper One")
    _seed_doc(isolated_dirs, "artapi-doc-g2", username="testuser", title="Paper Two")
    _fake_inline_a2ui_stream(monkeypatch)

    graph_res = test_client.post(
        "/api/chat/graph/stream",
        json={
            "primary_doc_id": "artapi-doc-g1",
            "related_doc_ids": ["artapi-doc-g2"],
            "enable_ui": True,
            "messages": [{"role": "user", "content": "Show how these papers relate."}],
        },
    )
    assert graph_res.status_code == 200, graph_res.text
    graph_events = _events(graph_res)
    graph_a2ui = next(payload for name, payload in graph_events if name == "a2ui")
    assert graph_a2ui.get("artifactId")

    cmp_res = test_client.post(
        "/api/chat/compare/stream",
        json={
            "doc_ids": ["artapi-doc-g2", "artapi-doc-g1"],
            "enable_ui": True,
            "new_conversation": True,
            "messages": [{"role": "user", "content": "Compare these two papers."}],
        },
    )
    assert cmp_res.status_code == 200, cmp_res.text
    cmp_events = _events(cmp_res)
    cmp_a2ui = next(payload for name, payload in cmp_events if name == "a2ui")
    assert cmp_a2ui.get("artifactId")

    listed = {item["id"]: item for item in test_client.get("/api/artifacts").json()["artifacts"]}
    g_art = listed[graph_a2ui["artifactId"]]
    assert g_art["source_kind"] == "chat_graph"
    assert g_art["doc_ids"] == ["artapi-doc-g1", "artapi-doc-g2"]

    c_art = listed[cmp_a2ui["artifactId"]]
    assert c_art["source_kind"] == "chat_compare"
    assert c_art["doc_ids"] == ["artapi-doc-g1", "artapi-doc-g2"]


@pytest.mark.asyncio
async def test_brief_visual_archives_artifact_and_redraw_preserves_history(test_client, isolated_dirs):
    paper = _seed_doc(isolated_dirs, "artapi-doc-brief", username="testuser", title="Attention Paper")
    pages = [
        {"page_num": 1, "text": "Problem and core idea."},
        {"page_num": 2, "text": "Scaled dot-product attention."},
        {"page_num": 3, "text": "Results."},
    ]
    answers = [BRIEF_GOOD_1, BRIEF_GOOD_2, BRIEF_GOOD_2]

    async def fake_stream(_system, _messages, **_kw):
        yield answers.pop(0)

    async def finish():
        while brief_visual._running:
            await asyncio.gather(*brief_visual._running.values(), return_exceptions=True)
            await asyncio.sleep(0)

    with patch("services.library.get_pdf_path", return_value="/fake.pdf"), \
         patch("services.reparse.load_document_pages", return_value=pages), \
         patch("services.llm_client.stream_chat", new=fake_stream):
        assert brief_visual.get_state(paper, "ko") == {"status": "none", "visual": None}

        assert brief_visual.start(paper, "ko")["status"] == "pending"
        await finish()
        first_state = brief_visual.get_state(paper, "ko")
        assert first_state["status"] == "ready"
        first_id = first_state.get("artifact_id")
        assert first_id

        # Force redraw with a new visual creates a second archived artifact without losing the first.
        assert brief_visual.start(paper, "ko", force=True)["status"] == "pending"
        await finish()
        second_state = brief_visual.get_state(paper, "ko")
        assert second_state["status"] == "ready"
        second_id = second_state.get("artifact_id")
        assert second_id and second_id != first_id

        # Force redraw with identical visual reuses the latest artifact instead of duplicating.
        assert brief_visual.start(paper, "ko", force=True)["status"] == "pending"
        await finish()
        third_state = brief_visual.get_state(paper, "ko")
        assert third_state["artifact_id"] == second_id

    listed = test_client.get("/api/artifacts", params={"doc_id": "artapi-doc-brief"}).json()["artifacts"]
    assert {item["id"] for item in listed} == {first_id, second_id}
    assert all(item["source_kind"] == "brief" for item in listed)


def test_create_artifact_rejects_spoofed_source_kind_and_ignores_unverified_source_refs(test_client, isolated_dirs):
    from services.artifacts import archive_chat_artifact
    from services.conversations import create_conversation

    _seed_doc(isolated_dirs, "artapi-doc-spoof", username="alice", title="Alice Paper")
    conv = create_conversation("alice", "document", "artapi-doc-spoof", "Alice Chat")
    msg_id = isolated_dirs["db"].db_save_chat_message(
        "artapi-doc-spoof", "assistant", "Original chat message", conversation_id=conv["id"]
    )

    with _as_user("alice"):
        spoofed_kind = test_client.post(
            "/api/artifacts",
            json={"source_kind": "brief", "payload": _a2ui_surface()},
        )
        assert spoofed_kind.status_code == 422

        bad_mode = test_client.get("/api/artifacts", params={"document_mode": "typo"})
        assert bad_mode.status_code == 422

        manual = test_client.post(
            "/api/artifacts",
            json={
                "source_kind": "manual",
                "source_conversation_id": "foreign-conv",
                "source_message_id": msg_id,
                "doc_ids": ["artapi-doc-spoof"],
                "payload": _a2ui_surface(title="Manual Note"),
            },
        )
        assert manual.status_code == 201, manual.text
        m_art = manual.json()["artifact"]
        assert m_art["source_kind"] == "manual"
        assert m_art["source_conversation_id"] is None
        assert m_art["source_message_id"] is None

    chat_art = archive_chat_artifact(
        "alice",
        _a2ui_surface(title="Chat Visual"),
        source_kind="chat_document",
        conversation_id=conv["id"],
        message_id=msg_id,
        doc_ids=["artapi-doc-spoof"],
        document_mode="research",
    )
    assert chat_art["id"] != m_art["id"]
    assert chat_art["source_kind"] == "chat_document"
    assert chat_art["source_message_id"] == msg_id

    with _as_user("alice"):
        listed = {item["id"]: item for item in test_client.get("/api/artifacts").json()["artifacts"]}
        assert set(listed) == {m_art["id"], chat_art["id"]}
        assert listed[m_art["id"]]["title"] == "Manual Note"


def test_whiteboard_chat_stream_does_not_mislabel_as_chat_graph(test_client, isolated_dirs, monkeypatch):
    _seed_doc(isolated_dirs, "artapi-doc-wb", username="testuser", title="WB Paper")
    board = isolated_dirs["db"].db_create_whiteboard(
        "wb-test-1",
        "testuser",
        "Research Board",
        json.dumps({"x": 0, "y": 0, "zoom": 1}),
        json.dumps({"nodes": [{"id": "n1", "type": "paper", "docId": "artapi-doc-wb"}], "edges": []}),
    )
    _fake_inline_a2ui_stream(monkeypatch)

    wb_res = test_client.post(
        "/api/chat/graph/stream",
        json={
            "kind": "whiteboard",
            "board_id": board["id"],
            "primary_doc_id": "artapi-doc-wb",
            "enable_ui": True,
            "messages": [{"role": "user", "content": "Summarize this board."}],
        },
    )
    assert wb_res.status_code == 200, wb_res.text
    # Whiteboard currently exits early with _sse_answer and enabled_skills=[]; verify nothing is mislabeled as chat_graph.
    listed = test_client.get("/api/artifacts").json()["artifacts"]
    assert all(item["source_kind"] != "chat_graph" for item in listed)
    assert listed == []
