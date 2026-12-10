"""POST /chat/compare/stream HTTP 레벨 테스트.

routers.chat._build_compare_id는 순수 함수라 직접 단위 테스트하고, 스트리밍
엔드포인트는 routers.chat.stream_chat(모듈 상단에서 `from ... import
stream_chat`으로 바인딩되어 있으므로 routers.chat.stream_chat을 패치)을
가짜 비동기 제너레이터로 교체해 실제 CLI/외부 API 호출 없이 검증한다.
"""

import pytest

from services.conversations import compare_key as _build_compare_id
import routers.chat as chat_module
from tests.test_grounded_screen_context import _events


@pytest.fixture(autouse=True)
def _cleanup_fake_sessions():
    """routers.upload.sessions는 프로세스 전역 dict라 테스트 간 오염을 막기
    위해, 이 파일에서 주입한 fake 세션 항목을 테스트 후 반드시 지운다."""
    yield
    for key in list(chat_module.sessions.keys()):
        if key.startswith("cmp-doc-"):
            del chat_module.sessions[key]


def _create_doc(isolated_dirs, doc_id, username="testuser", title=None, text="Sample paper text."):
    db = isolated_dirs["db"]
    metadata = {"title": title} if title else {}
    db.db_save_document(doc_id, username, f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 1, metadata)
    chat_module.sessions[doc_id] = {
        "pdf_path": f"/x/{doc_id}.pdf",
        "filename": f"{doc_id}.pdf",
        "pages": [{"page_num": 1, "text": text}],
        "total_pages": 1,
        "metadata": metadata,
        "from_library": True,
        "username": username,
    }


def test_build_compare_id_is_order_independent():
    assert _build_compare_id(["a", "b", "c"]) == _build_compare_id(["c", "a", "b"])


def test_build_compare_id_differs_for_different_sets():
    assert _build_compare_id(["a", "b"]) != _build_compare_id(["a", "c"])


def test_compare_stream_rejects_fewer_than_two_docs(test_client, isolated_dirs):
    _create_doc(isolated_dirs, "cmp-doc-1")
    res = test_client.post("/api/chat/compare/stream", json={"doc_ids": ["cmp-doc-1"], "messages": []})
    assert res.status_code == 400


def test_compare_stream_rejects_more_than_five_docs(test_client, isolated_dirs):
    ids = []
    for i in range(6):
        doc_id = f"cmp-doc-{i}"
        _create_doc(isolated_dirs, doc_id)
        ids.append(doc_id)
    res = test_client.post("/api/chat/compare/stream", json={"doc_ids": ids, "messages": []})
    assert res.status_code == 400


def test_compare_stream_rejects_other_users_document(test_client, isolated_dirs):
    _create_doc(isolated_dirs, "cmp-doc-1", username="testuser")
    _create_doc(isolated_dirs, "cmp-doc-2", username="otheruser")
    res = test_client.post(
        "/api/chat/compare/stream",
        json={"doc_ids": ["cmp-doc-1", "cmp-doc-2"], "messages": [{"role": "user", "content": "비교해줘"}]},
    )
    assert res.status_code == 404


def _fake_stream(monkeypatch):
    seen = {}

    async def fake(system_prompt, history_messages, session_id=None, **_kw):
        seen["key"] = session_id
        yield "Hello"
        yield " World"

    monkeypatch.setattr(chat_module, "stream_chat", fake)
    return seen


def test_compare_stream_creates_conversation_and_streams_tokens(test_client, isolated_dirs, monkeypatch):
    _create_doc(isolated_dirs, "cmp-doc-a", title="Paper A")
    _create_doc(isolated_dirs, "cmp-doc-b", title="Paper B")
    seen = _fake_stream(monkeypatch)

    res = test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-b", "cmp-doc-a"], "new_conversation": True,
        "messages": [{"role": "user", "content": "두 논문의 차이가 뭐야?"}]})

    assert res.status_code == 200
    events = _events(res)
    assert events[0][0] == "conversation" and events[0][1]["target"] == "cmp-doc-a,cmp-doc-b"
    assert "".join(p["delta"] for n, p in events if n == "answer") == "Hello World"
    assert events[-1][0] == "done" and events[-1][1]["answer_message_id"]
    cid = events[0][1]["id"]
    assert seen["key"] == f"conv_{cid}"
    msgs = test_client.get(f"/api/conversations/{cid}/messages").json()["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[1]["content"] == "Hello World"


def test_compare_legacy_conversation_keeps_cmp_key(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _create_doc(isolated_dirs, "cmp-doc-a", title="Paper A")
    _create_doc(isolated_dirs, "cmp-doc-b", title="Paper B")
    key = _build_compare_id(["cmp-doc-a", "cmp-doc-b"])
    db.db_upsert_compare_session(key, "testuser", ["cmp-doc-a", "cmp-doc-b"])
    db.db_save_chat_message(key, "user", "예전 질문")
    db.db_save_chat_message(key, "assistant", "예전 답")
    legacy = test_client.get("/api/conversations", params={"kind": "compare"}).json()["conversations"][0]
    seen = _fake_stream(monkeypatch)

    res = test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-a", "cmp-doc-b"], "conversation_id": legacy["id"],
        "messages": [{"role": "user", "content": "이어서"}]})

    assert [n for n, _ in _events(res)][0] == "answer"
    assert seen["key"] == key
    assert [m["content"] for m in db.db_get_chat_history(key)] == ["예전 질문", "예전 답", "이어서", "Hello World"]


def test_compare_stream_rejects_conversation_of_other_target(test_client, isolated_dirs, monkeypatch):
    for doc in ("cmp-doc-a", "cmp-doc-b", "cmp-doc-c"):
        _create_doc(isolated_dirs, doc)
    _fake_stream(monkeypatch)
    first = _events(test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-a", "cmp-doc-b"], "messages": [{"role": "user", "content": "q"}]}))
    res = test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-a", "cmp-doc-c"], "conversation_id": first[0][1]["id"],
        "messages": [{"role": "user", "content": "q"}]})
    assert res.status_code == 400


def test_list_compare_sessions_uses_two_queries_and_preserves_missing_titles(
    isolated_dirs, monkeypatch
):
    db = isolated_dirs["db"]
    db.db_save_document("batch-doc-1", "testuser", "one.pdf", "/x/one.pdf", 1, {"title": "One"})
    db.db_save_document("batch-doc-2", "testuser", "two.pdf", "/x/two.pdf", 1, {})
    db.db_upsert_compare_session("cmp_batch_1", "testuser", ["batch-doc-1", "batch-doc-2"])
    db.db_upsert_compare_session("cmp_batch_2", "testuser", ["batch-doc-1", "missing-doc"])

    original_get_db = db.get_db
    statements = []

    def traced_get_db():
        conn = original_get_db()
        conn.set_trace_callback(statements.append)
        return conn

    monkeypatch.setattr(db, "get_db", traced_get_db)

    sessions = db.db_list_compare_chat_sessions("testuser")

    select_statements = [statement for statement in statements if statement.lstrip().upper().startswith("SELECT")]
    assert len(select_statements) == 2
    assert sessions[0]["titles"] == ["One", "(삭제된 논문)"]
    assert sessions[1]["titles"] == ["One", "two.pdf"]
