"""같은 질문에 다시 답하기: 질문을 새로 저장하지 않고, 새 답변이 저장될 때 예전 답변과 그 뒤 대화를 바꾼다."""

from types import SimpleNamespace

import pytest

import routers.chat as chat_router
from tests.test_grounded_screen_context import _events, grounded_doc  # noqa: F401
from tests.test_paper2code_api import _setup_isolated_db

QUESTION = "What does Figure 1 show?"


@pytest.fixture
def answers(monkeypatch):
    """모델이 차례로 낼 답변. 예외를 넣으면 그 턴은 실패한다."""
    fake = SimpleNamespace(queue=[], calls=[])

    async def fake_stream(system_prompt, messages, **kwargs):
        fake.calls.append(kwargs)
        answer = fake.queue.pop(0)
        if isinstance(answer, Exception):
            raise answer
        yield answer
    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    return fake


def _ask(client, question=QUESTION, **body):
    return client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": question}], **body})


def _rows(client, conversation_id):
    messages = client.get(f"/api/conversations/{conversation_id}/messages").json()["messages"]
    return [(message["role"], message["content"]) for message in messages]


def _event(events, name):
    return next((payload for event, payload in events if event == name), None)


def test_regenerating_replaces_the_answer_and_what_followed(test_client, grounded_doc, answers):  # noqa: F811
    answers.queue += ["first", "second", "better"]
    events = _events(_ask(test_client, new_conversation=True))
    conversation_id = _event(events, "conversation")["id"]
    question_id = _event(events, "question")["message_id"]
    _events(_ask(test_client, "And then?", conversation_id=conversation_id))

    events = _events(_ask(test_client, conversation_id=conversation_id, regenerate_message_id=question_id))

    assert _event(events, "question")["message_id"] == question_id
    assert _rows(test_client, conversation_id) == [("user", QUESTION), ("assistant", "better")]


def test_a_failed_regeneration_keeps_the_old_answer(test_client, grounded_doc, answers):  # noqa: F811
    answers.queue += ["first", RuntimeError("model is gone"), "retried"]
    events = _events(_ask(test_client, new_conversation=True))
    conversation_id = _event(events, "conversation")["id"]
    question_id = _event(events, "question")["message_id"]

    events = _events(_ask(test_client, conversation_id=conversation_id, regenerate_message_id=question_id))
    assert _event(events, "error")
    assert _rows(test_client, conversation_id) == [("user", QUESTION), ("assistant", "first")]

    _events(_ask(test_client, conversation_id=conversation_id, regenerate_message_id=question_id))
    assert _rows(test_client, conversation_id) == [("user", QUESTION), ("assistant", "retried")]


def test_an_unanswered_question_sent_again_is_the_same_question(test_client, grounded_doc, answers):  # noqa: F811
    answers.queue += [RuntimeError("model is gone"), "fine"]
    events = _events(_ask(test_client, new_conversation=True))
    conversation_id = _event(events, "conversation")["id"]
    question = _event(events, "question")
    assert _event(_events(_ask(test_client, conversation_id=conversation_id)), "question") == question
    assert _rows(test_client, conversation_id) == [("user", QUESTION), ("assistant", "fine")]


def test_only_a_question_of_this_conversation_can_be_answered_again(test_client, grounded_doc, answers):  # noqa: F811
    answers.queue += ["mine", "other", "again"]
    events = _events(_ask(test_client, new_conversation=True))
    mine = _event(events, "conversation")["id"]
    question_id = _event(events, "question")["message_id"]
    other = _event(_events(_ask(test_client, new_conversation=True)), "conversation")["id"]

    _events(_ask(test_client, "New question", conversation_id=other, regenerate_message_id=question_id))

    assert _rows(test_client, mine) == [("user", QUESTION), ("assistant", "mine")]
    assert _rows(test_client, other) == [("user", QUESTION), ("assistant", "other"),
                                         ("user", "New question"), ("assistant", "again")]


@pytest.mark.parametrize("path, target", [
    ("graph", {"kind": "graph"}),
    ("page", {"kind": "library", "mode": "research"}),
])
def test_workspace_chats_replace_the_answer_too(test_client, isolated_dirs, answers, path, target):
    answers.queue += ["first", "better"]
    body = {**target, "messages": [{"role": "user", "content": QUESTION}]}
    events = _events(test_client.post(f"/api/chat/{path}/stream", json={**body, "new_conversation": True}))
    conversation_id = _event(events, "conversation")["id"]
    question_id = _event(events, "question")["message_id"]

    _events(test_client.post(f"/api/chat/{path}/stream", json={
        **body, "conversation_id": conversation_id, "regenerate_message_id": question_id}))

    assert _rows(test_client, conversation_id)[0] == ("user", QUESTION)
    assert [content.split("\n")[0] for role, content in _rows(test_client, conversation_id) if role == "assistant"] == ["better"]


def test_a_comparison_replaces_the_answer_too(test_client, isolated_dirs, answers):
    from tests.test_chat_compare import _create_doc
    for doc_id in ("cmp-doc-1", "cmp-doc-2"):
        _create_doc(isolated_dirs, doc_id, title=doc_id)
    try:
        answers.queue += ["first", "better"]
        body = {"doc_ids": ["cmp-doc-1", "cmp-doc-2"], "messages": [{"role": "user", "content": QUESTION}]}
        events = _events(test_client.post("/api/chat/compare/stream", json={**body, "new_conversation": True}))
        conversation_id = _event(events, "conversation")["id"]
        question_id = _event(events, "question")["message_id"]
        _events(test_client.post("/api/chat/compare/stream", json={
            **body, "conversation_id": conversation_id, "regenerate_message_id": question_id}))
        assert _rows(test_client, conversation_id) == [("user", QUESTION), ("assistant", "better")]
    finally:
        for doc_id in ("cmp-doc-1", "cmp-doc-2"):
            chat_router.sessions.pop(doc_id, None)


def test_a_code_question_keeps_its_quoted_lines(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    from services import auth, db

    _setup_isolated_db(tmp_path, monkeypatch, "regenerate.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "a.pdf", str(tmp_path / "a.pdf"), 1, {"title": "A"})
    db.db_upsert_paper2code_project("doc1", status="ready", language="python", overview_summary="A")
    db.db_replace_paper2code_concepts("doc1", [
        {"id": cid, "position": i, "title": cid, "summary": "", "original_code": f"code_{cid}"} for i, cid in enumerate(("c1", "c2"))])
    monkeypatch.setattr("routers.paper2code.require_session_owner", lambda sid, user: {
        "id": "doc1", "username": "alice", "filename": "a.pdf", "content_revision": 1,
        "pages": [{"page_num": 1, "text": "Scaled dot product."}]})
    turns, replies = [], ["first", "better"]

    async def fake_stream(system_prompt, history, **kwargs):
        turns.append((history, kwargs["turn_header"]))
        yield replies.pop(0)
    monkeypatch.setattr("routers.paper2code.stream_with_override", fake_stream)
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    try:
        client = TestClient(app)
        url = "/api/paper2code/doc1/chat/stream"
        events = _events(client.post(url, json={
            "question": "Why?", "concept_id": "c1", "quoted_code": "quoted_line = 1", "quoted_line_start": 3}))
        conversation_id = _event(events, "conversation")["id"]
        question_id = _event(events, "question")["message_id"]
        # 다른 개념을 보는 중에 다시 생성해도 질문이 가리킨 코드로 답한다.
        _events(client.post(url, json={"question": "Why?", "concept_id": "c2", "conversation_id": conversation_id,
                                       "regenerate_message_id": question_id}))
        assert _rows(client, conversation_id) == [("user", "Why?"), ("assistant", "better")]
    finally:
        app.dependency_overrides.pop(auth.get_current_user, None)
    history, header = turns[1]
    assert [message["role"] for message in history] == ["user"]
    assert "quoted_line = 1" in header and "code_c1" in header


def test_a_quoted_image_is_sent_again_from_the_saved_copy(test_client, grounded_doc, answers):  # noqa: F811
    import base64
    image = base64.b64encode(b"png bytes").decode()
    question = "[인용된 이미지 (Page 1)|qimg_1_a]\n\n질문:\nWhat is this?"
    answers.queue += ["first", "better"]
    events = _events(_ask(test_client, question, new_conversation=True, image_base64=image))
    _events(_ask(test_client, question, conversation_id=_event(events, "conversation")["id"],
                 regenerate_message_id=_event(events, "question")["message_id"]))
    assert [call["page_image_b64"] for call in answers.calls] == [image, image]


def test_a_document_without_extracted_pages_can_still_be_asked_about(test_client, grounded_doc, answers):  # noqa: F811
    grounded_doc["grounded-doc"]["pages"] = []
    answers.queue += ["fine"]
    response = _ask(test_client, new_conversation=True, screen_context={"mode": "viewer", "page_num": 3},
                    selected_text="some quoted words")
    assert response.status_code == 200
    assert _event(_events(response), "answer") == {"delta": "fine"}
