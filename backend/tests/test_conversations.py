from tests.test_grounded_screen_context import _chat_document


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
