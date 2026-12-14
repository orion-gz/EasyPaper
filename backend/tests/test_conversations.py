import pytest

import routers.chat as chat_router
from tests.test_grounded_screen_context import _chat_document, _events, grounded_doc  # noqa: F401
from tests.test_per_turn_context import _fake_cli


def _doc(isolated_dirs, doc_id="d1", username="testuser"):
    isolated_dirs["db"].db_save_document(
        doc_id, username, "paper.pdf", str(isolated_dirs["library_dir"] / f"{doc_id}.pdf"), 1, {"title": "Paper"},
    )


def test_legacy_conversation_id_is_deterministic():
    from services.conversations import legacy_conversation_id
    assert legacy_conversation_id("doc-1") == legacy_conversation_id("doc-1")
    assert legacy_conversation_id("doc-1") != legacy_conversation_id("doc-2")
    assert legacy_conversation_id("doc-1").startswith("legacy_") and len(legacy_conversation_id("doc-1")) == 31


def test_conversation_title_strips_quote_payload_and_trims():
    from services.conversations import conversation_title
    assert conversation_title('[인용된 본문 내용 (Page 2, chars 1-9)]:\n"abc"\n\n[질문]:\n  what   is this ') == "what is this"
    assert conversation_title("[인용된 이미지 (Page 3)|qimg_1]\n\n질문:\n표 설명") == "표 설명"
    assert conversation_title("x" * 80) == "x" * 60 + "…"


def test_legacy_history_stays_separate_from_new_conversations(isolated_dirs):
    db = isolated_dirs["db"]
    _doc(isolated_dirs)
    db.db_save_chat_message("d1", "user", "old question")
    db.db_save_chat_message("d1", "assistant", "old answer")
    from services.conversations import create_conversation, list_conversations, conversation_messages, legacy_conversation_id
    new = create_conversation("testuser", "document", "d1", "fresh")
    db.db_save_chat_message("d1", "user", "new question", conversation_id=new["id"])
    rows = list_conversations("testuser", kind="document", target="d1")
    assert sorted(r["id"] for r in rows) == sorted([new["id"], legacy_conversation_id("d1")])
    legacy = next(r for r in rows if r["legacy"])
    assert legacy["title"] == "old question" and legacy["session_key"] == "d1"
    assert [m["content"] for m in conversation_messages(legacy)] == ["old question", "old answer"]
    assert [m["content"] for m in conversation_messages(new)] == ["new question"]
    assert new["session_key"] == f"d1/conv/{new['id']}"
    assert [m["content"] for m in db.db_get_chat_history("d1")] == ["old question", "old answer"]
    list_conversations("testuser")  # second ensure is a no-op
    assert len(list_conversations("testuser", kind="document", target="d1")) == 2


def test_list_hides_other_users_and_soft_deleted_documents(isolated_dirs):
    db = isolated_dirs["db"]
    _doc(isolated_dirs)
    _doc(isolated_dirs, "d2", "otheruser")
    db.db_save_chat_message("d2", "user", "theirs")
    from services.conversations import create_conversation, list_conversations, get_conversation
    mine = create_conversation("testuser", "document", "d1", "mine")
    assert [r["id"] for r in list_conversations("testuser")] == [mine["id"]]
    db.db_soft_delete_document("d1")
    assert list_conversations("testuser") == [] and get_conversation(mine["id"], "testuser") is None


def test_duplicate_guard_is_scoped_to_conversation(isolated_dirs):
    db = isolated_dirs["db"]
    _doc(isolated_dirs)
    from services.conversations import create_conversation
    new = create_conversation("testuser", "document", "d1", "fresh")
    assert db.db_save_chat_message("d1", "user", "same") is not None
    assert db.db_save_chat_message("d1", "user", "same", conversation_id=new["id"]) is not None
    assert db.db_save_chat_message("d1", "user", "same", conversation_id=new["id"]) is None


def test_delete_conversation_removes_messages_and_resets_cli(isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    resets = []
    monkeypatch.setattr("services.library.reset_cli_session", resets.append)
    _doc(isolated_dirs)
    db.db_save_chat_message("d1", "user", "old question")
    from services.conversations import create_conversation, delete_conversation, conversation_messages
    new = create_conversation("testuser", "document", "d1", "fresh")
    db.db_save_chat_message("d1", "user", "new question", conversation_id=new["id"])
    assert delete_conversation(new["id"], "otheruser") is False
    assert delete_conversation(new["id"], "testuser") is True
    assert conversation_messages(new) == [] and resets == [new["session_key"]]
    assert [m["content"] for m in db.db_get_chat_history("d1")] == ["old question"]
    assert delete_conversation(new["id"], "testuser") is False


def test_deleting_legacy_conversation_does_not_come_back(isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    monkeypatch.setattr("services.library.reset_cli_session", lambda key: None)
    _doc(isolated_dirs)
    db.db_save_chat_message("d1", "user", "old question")
    from services.conversations import delete_conversation, list_conversations, legacy_conversation_id
    assert delete_conversation(legacy_conversation_id("d1"), "testuser") is True
    assert list_conversations("testuser") == [] and db.db_get_chat_history("d1") == []


def test_deleting_document_drops_its_conversations(isolated_dirs):
    db = isolated_dirs["db"]
    _doc(isolated_dirs)
    from services.conversations import create_conversation, list_conversations
    create_conversation("testuser", "document", "d1", "fresh")
    db.db_delete_document("d1")
    assert list_conversations("testuser", target="d1") == []
    with db.get_db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM conversations").fetchone()[0] == 0


def test_permanent_delete_removes_paper2code_conversation_messages(isolated_dirs):
    db = isolated_dirs["db"]
    _doc(isolated_dirs)
    from services.conversations import create_conversation
    c = create_conversation("testuser", "paper2code", "d1", "q")
    db.db_save_paper2code_chat("d1", "user", "q", conversation_id=c["id"])
    db.db_delete_document("d1")
    assert db.db_list_paper2code_chats("d1", conversation_id=c["id"]) == []
    with db.get_db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM conversations").fetchone()[0] == 0


def test_conversation_endpoints_list_read_delete(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    monkeypatch.setattr("services.library.reset_cli_session", lambda key: None)
    _doc(isolated_dirs)
    db.db_save_chat_message("d1", "user", "old question")
    from services.conversations import create_conversation
    new_id = create_conversation("testuser", "document", "d1", "fresh")["id"]
    db.db_save_chat_message("d1", "user", "new question", conversation_id=new_id)
    listed = test_client.get("/api/conversations", params={"kind": "document", "target": "d1"}).json()["conversations"]
    assert {c["legacy"] for c in listed} == {0, 1}
    assert all("session_key" not in c and "username" not in c for c in listed)
    assert all(c["last_message_at"] for c in listed)
    assert {c["target_label"] for c in listed} == {"Paper"}
    body = test_client.get(f"/api/conversations/{new_id}/messages").json()
    assert body["conversation"]["id"] == new_id and "session_key" not in body["conversation"]
    assert [m["content"] for m in body["messages"]] == ["new question"]
    assert test_client.delete(f"/api/conversations/{new_id}").json() == {"status": "deleted"}
    missing = test_client.get(f"/api/conversations/{new_id}/messages")
    assert missing.status_code == 404 and missing.json()["detail"]["code"] == "conversation_not_found"


def test_conversations_of_other_users_are_invisible(test_client, isolated_dirs):
    _doc(isolated_dirs, "d2", "otheruser")
    from services.conversations import create_conversation
    other_id = create_conversation("otheruser", "document", "d2", "theirs")["id"]
    assert test_client.get("/api/conversations").json()["conversations"] == []
    assert test_client.get(f"/api/conversations/{other_id}/messages").status_code == 404
    assert test_client.delete(f"/api/conversations/{other_id}").status_code == 404


def _ask(test_client, question="What does Figure 1 show?", **body):
    return test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": question}], **body})


def _fake_stream(monkeypatch):
    seen = []

    async def fake_stream(system_prompt, messages, session_id=None, turn_evidence=(), **kw):
        seen.append(session_id)
        yield "Answer [E:" + turn_evidence[0]["evidence_id"] + "]."
    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    return seen


def test_new_conversation_streams_with_its_own_cli_key(test_client, grounded_doc, monkeypatch):
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True))
    assert events[0][0] == "conversation" and events[1][0] == "context"
    conv = events[0][1]
    assert conv["title"] == "What does Figure 1 show?" and conv["kind"] == "document" and conv["target"] == "grounded-doc"
    assert seen == [f"grounded-doc/conv/{conv['id']}"]
    msgs = test_client.get(f"/api/conversations/{conv['id']}/messages").json()["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant"] and msgs[1]["evidence"]
    from services.db import db_get_chat_history
    assert db_get_chat_history("grounded-doc") == []  # legacy untouched

    _events(_ask(test_client, "And table 2?", conversation_id=conv["id"]))
    assert seen[-1] == f"grounded-doc/conv/{conv['id']}"
    msgs = test_client.get(f"/api/conversations/{conv['id']}/messages").json()["messages"]
    assert [m["content"] for m in msgs][2] == "And table 2?"


def test_legacy_request_keeps_document_key(test_client, grounded_doc, monkeypatch):
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client))
    assert events[0][0] == "context" and seen == ["grounded-doc"]
    from services.db import db_get_chat_history
    assert len(db_get_chat_history("grounded-doc")) == 2


def test_new_conversation_has_its_own_evidence_ledger(test_client, grounded_doc, monkeypatch):
    prompts = _fake_cli(monkeypatch)
    monkeypatch.setattr("config.get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr("config.get_chat_model", lambda: "sonnet")
    first = _events(_ask(test_client, new_conversation=True))
    _events(_ask(test_client, conversation_id=first[0][1]["id"]))
    assert "Also relevant, supplied earlier" in prompts[1][0]
    _events(_ask(test_client, new_conversation=True))
    turn_block_seen_by_b = prompts[2][0]
    assert "Also relevant, supplied earlier" not in turn_block_seen_by_b
    assert "Figure 1 shows the grounded accuracy result." in turn_block_seen_by_b


def test_queued_event_when_claude_code_is_busy(test_client, grounded_doc, monkeypatch):
    monkeypatch.setattr("config.get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr(chat_router, "claude_code_busy", lambda: True)
    _fake_stream(monkeypatch)
    names = [name for name, _ in _events(_ask(test_client))]
    assert names.index("queued") == names.index("context") + 1
    monkeypatch.setattr(chat_router, "claude_code_busy", lambda: False)
    assert "queued" not in [name for name, _ in _events(_ask(test_client, "again?"))]


def test_claude_code_busy_reflects_the_global_call_lock():
    import asyncio
    from services.llm_client import _get_claude_code_call_lock, claude_code_busy

    async def run():
        assert claude_code_busy() is False
        async with _get_claude_code_call_lock():
            assert claude_code_busy() is True
    asyncio.run(run())


def test_stream_rejects_conversation_of_other_target(test_client, grounded_doc, isolated_dirs, monkeypatch):
    _fake_stream(monkeypatch)
    _doc(isolated_dirs, "other-doc")
    from services.conversations import create_conversation
    other_id = create_conversation("testuser", "document", "other-doc", "x")["id"]
    r = _ask(test_client, conversation_id=other_id)
    assert r.status_code == 400 and r.json()["detail"]["code"] == "conversation_target_mismatch"


def test_stream_rejects_unknown_conversation(test_client, grounded_doc, monkeypatch):
    _fake_stream(monkeypatch)
    r = _ask(test_client, conversation_id="nope")
    assert r.status_code == 404 and r.json()["detail"]["code"] == "conversation_not_found"


def test_stream_rejects_conversation_of_deleted_document(test_client, grounded_doc, isolated_dirs, monkeypatch):
    _fake_stream(monkeypatch)
    from services.conversations import create_conversation
    conv_id = create_conversation("testuser", "document", "grounded-doc", "x")["id"]
    isolated_dirs["db"].db_delete_document("grounded-doc")
    _chat_document(isolated_dirs)  # paper re-added under the same id; the conversation is gone
    r = _ask(test_client, conversation_id=conv_id)
    assert r.status_code == 404 and r.json()["detail"]["code"] == "conversation_not_found"


def test_question_search_result_carries_conversation(isolated_dirs):
    from services.workspace_search import search_workspace
    from services.conversations import create_conversation, legacy_conversation_id
    db = isolated_dirs["db"]
    _doc(isolated_dirs)
    db.db_save_chat_message("d1", "user", "legacy attention?")
    new_id = create_conversation("testuser", "document", "d1", "x")["id"]
    first = db.db_save_chat_message("d1", "user", "first attention?", conversation_id=new_id)
    second = db.db_save_chat_message("d1", "user", "second attention?", conversation_id=new_id)
    hits = {hit["text"]: hit for hit in search_workspace("testuser", "attention", "research") if hit["kind"] == "question"}
    assert hits["second attention?"]["conversation_id"] == new_id and hits["second attention?"]["message_id"] == second
    assert hits["second attention?"]["question"] == 1 and hits["first attention?"]["message_id"] == first
    assert hits["legacy attention?"]["conversation_id"] == legacy_conversation_id("d1")
    assert hits["legacy attention?"]["question"] == 0


def test_catchup_recap_reads_the_conversation_history(isolated_dirs):
    from services import conversations, llm_client
    _doc(isolated_dirs)
    db = isolated_dirs["db"]
    db.db_save_chat_message("d1", "user", "legacy question")
    conv = conversations.create_conversation("testuser", "document", "d1", "first")
    db.db_save_chat_message("d1", "user", "conversation question", conversation_id=conv["id"])
    db.db_save_chat_message("d1", "assistant", "conversation answer", conversation_id=conv["id"])
    recap = llm_client._build_catchup_prefix(f"d1/conv/{conv['id']}")
    assert "conversation answer" in recap and "legacy question" not in recap


def test_stream_into_conversation_of_permanently_deleted_document(test_client, grounded_doc, isolated_dirs, monkeypatch):
    _fake_stream(monkeypatch)
    from services.conversations import create_conversation
    conv_id = create_conversation("testuser", "document", "grounded-doc", "x")["id"]
    isolated_dirs["db"].db_delete_document("grounded-doc")
    grounded_doc.pop("grounded-doc", None)
    r = _ask(test_client, conversation_id=conv_id)
    assert r.status_code == 404 and r.json()["detail"]["code"] == "conversation_not_found"


# ── Step 2–3: every conversation kind ─────────────────────────────

def _titled_doc(isolated_dirs, doc_id, title, username="testuser"):
    isolated_dirs["db"].db_save_document(
        doc_id, username, f"{doc_id}.pdf", str(isolated_dirs["library_dir"] / f"{doc_id}.pdf"), 1, {"title": title},
    )


def test_legacy_compare_and_paper2code_history_become_conversations(isolated_dirs):
    from services.conversations import (compare_key, conversation_messages, create_conversation,
                                        legacy_conversation_id, list_conversations)
    db = isolated_dirs["db"]
    _titled_doc(isolated_dirs, "d1", "Doc 1")
    _titled_doc(isolated_dirs, "d2", "Doc 2")
    cmp = compare_key(["d2", "d1"])
    db.db_upsert_compare_session(cmp, "testuser", ["d2", "d1"])
    db.db_save_chat_message(cmp, "user", "compare q")
    db.db_save_chat_message(cmp, "assistant", "compare a")
    db.db_save_paper2code_chat("d1", "user", "p2c q")
    db.db_save_paper2code_chat("d1", "assistant", "p2c a")
    rows = {r["kind"]: r for r in list_conversations("testuser")}
    assert rows["compare"]["target"] == "d1,d2" and rows["compare"]["session_key"] == cmp
    assert rows["compare"]["id"] == legacy_conversation_id(cmp) and rows["compare"]["target_label"] == "Doc 1 · Doc 2"
    assert [m["content"] for m in conversation_messages(rows["compare"])] == ["compare q", "compare a"]
    assert rows["paper2code"]["session_key"] == "d1/paper2code" and rows["paper2code"]["legacy"] == 1
    assert rows["paper2code"]["target_label"] == "Doc 1" and rows["paper2code"]["last_message_at"]
    assert [m["content"] for m in conversation_messages(rows["paper2code"])] == ["p2c q", "p2c a"]
    new = create_conversation("testuser", "paper2code", "d1", "fresh")
    db.db_save_paper2code_chat("d1", "user", "new q", conversation_id=new["id"])
    assert [m["content"] for m in conversation_messages(rows["paper2code"])] == ["p2c q", "p2c a"]
    assert [m["content"] for m in conversation_messages(new)] == ["new q"]
    assert len(list_conversations("testuser", kind="paper2code")) == 2


def test_graph_and_whiteboard_messages_are_keyed_by_conversation(isolated_dirs):
    from services import whiteboards
    from services.conversations import (GRAPH_TARGET, conversation_messages, create_conversation,
                                        list_conversations, message_key)
    db = isolated_dirs["db"]
    board = whiteboards.create_whiteboard("testuser", "Board")
    g = create_conversation("testuser", "graph", GRAPH_TARGET, "g")
    w = create_conversation("testuser", "whiteboard", board["id"], "w")
    assert message_key(g) == (g["id"], g["id"])
    db.db_save_chat_message(g["id"], "user", "graph q", conversation_id=g["id"])
    assert [m["content"] for m in conversation_messages(g)] == ["graph q"]
    assert conversation_messages(w) == []
    rows = {r["kind"]: r for r in list_conversations("testuser")}
    assert rows["whiteboard"]["target_label"] == "Board" and rows["graph"]["target_label"] == ""
    assert rows["graph"]["last_message_at"]
    other = whiteboards.create_whiteboard("otheruser", "Theirs")
    create_conversation("testuser", "whiteboard", other["id"], "foreign board")
    assert [r["id"] for r in list_conversations("testuser", kind="whiteboard")] == [w["id"]]


def test_deleting_a_board_drops_its_conversations(isolated_dirs, monkeypatch):
    from services import whiteboards
    from services.conversations import create_conversation, list_conversations
    resets = []
    monkeypatch.setattr("services.library.reset_cli_session", resets.append)
    db = isolated_dirs["db"]
    board = whiteboards.create_whiteboard("testuser", "Board")
    w = create_conversation("testuser", "whiteboard", board["id"], "w")
    db.db_save_chat_message(w["id"], "user", "board q", conversation_id=w["id"])
    whiteboards.delete_whiteboard(board["id"], "testuser")
    assert list_conversations("testuser", kind="whiteboard") == [] and resets == [w["session_key"]]
    assert db.db_get_chat_history(w["id"], conversation_id=w["id"]) == []


def test_compare_with_a_deleted_paper_is_readonly(test_client, isolated_dirs):
    from services.conversations import create_conversation
    _titled_doc(isolated_dirs, "d1", "Doc 1")
    _titled_doc(isolated_dirs, "d2", "Doc 2")
    cid = create_conversation("testuser", "compare", "d1,d2", "c")["id"]
    assert test_client.get(f"/api/conversations/{cid}/messages").json()["conversation"]["readonly"] is False
    isolated_dirs["db"].db_delete_document("d2")
    body = test_client.get(f"/api/conversations/{cid}/messages").json()
    assert body["conversation"]["readonly"] is True


def test_require_conversation_checks_kind_and_target(isolated_dirs):
    from fastapi import HTTPException
    from services.conversations import GRAPH_TARGET, create_conversation, require_conversation
    g = create_conversation("testuser", "graph", GRAPH_TARGET, "g")
    with pytest.raises(HTTPException) as err:
        require_conversation(g["id"], "testuser", "whiteboard", "b1", "q", create=True)
    assert err.value.status_code == 400 and err.value.detail["code"] == "conversation_target_mismatch"
    with pytest.raises(HTTPException) as err:
        require_conversation("missing", "testuser", "graph", GRAPH_TARGET, "q", create=True)
    assert err.value.status_code == 404
    assert require_conversation(g["id"], "testuser", "graph", GRAPH_TARGET, "q", create=True)["id"] == g["id"]
    assert require_conversation(None, "testuser", "graph", GRAPH_TARGET, "hello", create=True)["title"] == "hello"
    assert require_conversation(None, "testuser", "graph", GRAPH_TARGET, "hello", create=False) is None


def test_catchup_recap_reads_graph_conversation(isolated_dirs):
    from services import llm_client
    from services.conversations import GRAPH_TARGET, create_conversation
    db = isolated_dirs["db"]
    g = create_conversation("testuser", "graph", GRAPH_TARGET, "g")
    db.db_save_chat_message(g["id"], "user", "earlier q", conversation_id=g["id"])
    db.db_save_chat_message(g["id"], "assistant", "earlier a", conversation_id=g["id"])
    db.db_save_chat_message(g["id"], "user", "now", conversation_id=g["id"])
    recap = llm_client._build_catchup_prefix(g["session_key"])
    assert "earlier a" in recap and "now" not in recap


def test_list_rows_carry_the_document_mode_of_their_papers(isolated_dirs):
    db = isolated_dirs["db"]
    _doc(isolated_dirs)
    _doc(isolated_dirs, "d2")
    with db.get_db() as conn:
        conn.execute("UPDATE documents SET document_mode = 'general' WHERE id = 'd2'")
    from services.conversations import create_conversation, list_conversations
    create_conversation("testuser", "document", "d1", "research doc")
    create_conversation("testuser", "document", "d2", "general doc")
    create_conversation("testuser", "graph", "graph", "graph")
    modes = {r["title"]: r.get("document_mode") for r in list_conversations("testuser")}
    assert modes == {"research doc": "research", "general doc": "general", "graph": None}


def test_page_conversations_are_keyed_by_conversation_and_carry_their_mode(isolated_dirs):
    from services.conversations import PAGE_KINDS, conversation_messages, create_conversation, list_conversations, message_key
    db = isolated_dirs["db"]
    assert PAGE_KINDS == ("library", "dashboard", "history", "notes")
    lib = create_conversation("testuser", "library", "research", "what next?")
    notes = create_conversation("testuser", "notes", "general", "group my notes")
    assert message_key(lib) == (lib["id"], lib["id"])
    db.db_save_chat_message(lib["id"], "user", "what next?", conversation_id=lib["id"])
    assert [m["content"] for m in conversation_messages(lib)] == ["what next?"]
    rows = {r["kind"]: r for r in list_conversations("testuser")}
    assert rows["library"]["document_mode"] == "research" and rows["library"]["target_label"] == ""
    assert rows["notes"]["document_mode"] == "general"
    assert [r["id"] for r in list_conversations("testuser", kind="library", target="research")] == [lib["id"]]


def test_rename_pin_and_lock_a_conversation(test_client, isolated_dirs, monkeypatch):
    monkeypatch.setattr("services.library.reset_cli_session", lambda key: None)
    _doc(isolated_dirs)
    from services.conversations import create_conversation
    first = create_conversation("testuser", "document", "d1", "first")["id"]
    second = create_conversation("testuser", "document", "d1", "second")["id"]
    renamed = test_client.patch(f"/api/conversations/{first}", json={"title": "  My   name "}).json()["conversation"]
    assert renamed["title"] == "My name" and renamed["target"] == "d1"
    assert test_client.patch(f"/api/conversations/{first}", json={"title": " "}).status_code == 400
    test_client.patch(f"/api/conversations/{first}", json={"pinned": True})
    test_client.patch(f"/api/conversations/{second}", json={"pinned": True})
    pins = lambda: {c["id"]: c["pin_order"] for c in test_client.get("/api/conversations").json()["conversations"]}
    assert pins()[second] < pins()[first]  # newly pinned goes on top
    test_client.put("/api/conversations/pin-order", json={"conversations": [first, second]})
    assert pins() == {first: 0, second: 1}
    test_client.patch(f"/api/conversations/{second}", json={"pinned": False})
    assert pins()[second] is None
    test_client.patch(f"/api/conversations/{first}", json={"locked": True})
    blocked = test_client.delete(f"/api/conversations/{first}")
    assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "conversation_locked"
    test_client.patch(f"/api/conversations/{first}", json={"locked": False})
    assert test_client.delete(f"/api/conversations/{first}").status_code == 200
    assert test_client.patch("/api/conversations/missing", json={"pinned": True}).status_code == 404


def test_paper_groups_gather_document_code_board_and_graph_chats(test_client, isolated_dirs, monkeypatch):
    monkeypatch.setattr("services.library.reset_cli_session", lambda key: None)
    from services import whiteboards
    from services.conversations import GRAPH_TARGET, add_conversation_docs, create_conversation
    _titled_doc(isolated_dirs, "d1", "Doc 1")
    _titled_doc(isolated_dirs, "d2", "Doc 2")
    board = whiteboards.create_whiteboard("testuser", "Board", state={"items": {"i1": {"docId": "d1"}}})
    doc = create_conversation("testuser", "document", "d1", "doc")["id"]
    code = create_conversation("testuser", "paper2code", "d1", "code")["id"]
    wb = create_conversation("testuser", "whiteboard", board["id"], "wb")["id"]
    graph = create_conversation("testuser", "graph", GRAPH_TARGET, "graph")["id"]
    add_conversation_docs(graph, ["d1", "d2", "gone"])
    compare = create_conversation("testuser", "compare", "d1,d2", "cmp")["id"]
    body = test_client.get("/api/conversations").json()
    ids = {c["id"]: c["paper_ids"] for c in body["conversations"]}
    assert ids == {doc: ["d1"], code: ["d1"], wb: ["d1"], graph: ["d1", "d2"], compare: []}
    assert body["papers"]["d1"] == {"title": "Doc 1", "document_mode": "research", "name": "", "pin_order": None, "locked": False}
    test_client.patch("/api/conversations/papers/d1", json={"title": "Mine", "pinned": True, "locked": True})
    assert test_client.patch("/api/conversations/papers/nope", json={"pinned": True}).status_code == 404
    group = test_client.get("/api/conversations").json()["papers"]["d1"]
    assert group["name"] == "Mine" and group["locked"] is True and group["pin_order"] is not None
    assert test_client.delete("/api/conversations/papers/d1").status_code == 409
    test_client.patch("/api/conversations/papers/d1", json={"locked": False})
    test_client.patch(f"/api/conversations/{code}", json={"locked": True})
    assert test_client.delete("/api/conversations/papers/d1").json() == {"deleted": 3, "kept": 1}
    left = test_client.get("/api/conversations").json()
    assert sorted(c["id"] for c in left["conversations"]) == sorted([code, compare])
    assert left["papers"]["d1"]["name"] == "Mine"  # the kept chat keeps its group
    assert test_client.delete("/api/conversations/papers/d2").status_code == 404
