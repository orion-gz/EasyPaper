"""Document chat and Paper2Code chat give a question every page it needs."""
import pytest

import services.llm_client as llm_client
from services.context_retrieval import _chunk_evidence, chunk_pages
from tests.test_grounded_screen_context import _chat_document, _events

FILL = "Plain body text of the page, long enough to be a real paragraph of a paper. " * 40
PAGES = [{"page_num": n, "text": text} for n, text in enumerate((
    f"1 Introduction\n\n{FILL}", f"2 Method\n\n{FILL}\n\n2.1 Data\n\n{FILL}",
    f"2.2 Design\n\nThe design starts here. {FILL}", f"The design uses 44 blocks. {FILL}",
    f"The design ends here. {FILL}\n\n3 Results\n\n{FILL}", f"Accuracy is 91 percent. {FILL}",
    f"4 Conclusion\n\n{FILL}"), 1)]


@pytest.fixture()
def paper(isolated_dirs, monkeypatch):
    sessions = _chat_document(isolated_dirs)
    sessions["grounded-doc"].update(pages=PAGES, total_pages=len(PAGES))
    monkeypatch.setattr("config.get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr("config.get_chat_model", lambda: "sonnet")
    monkeypatch.setattr("services.context_retrieval.should_expand_query", lambda *_args, **_kwargs: (False, None))
    yield sessions
    sessions.pop("grounded-doc", None)


def _model(monkeypatch, *replies, target="routers.chat.stream_chat"):
    """Each reply gets {page: evidence id} of its call and returns the text."""
    calls = []

    async def fake_stream(system_prompt, messages, turn_header="", turn_evidence=(), memory_prompt=None, **_kwargs):
        pages = {}
        for item in turn_evidence:
            pages.setdefault(item["page_num"], item["evidence_id"])
        calls.append({"system": system_prompt, "header": turn_header, "pages": sorted(pages), "memory": memory_prompt,
                      "question": messages[-1]["content"]})
        text = replies[len(calls) - 1](pages)
        for start in range(0, len(text), 7):
            yield text[start:start + 7]

    monkeypatch.setattr(target, fake_stream)
    return calls


def _ask(client, question, page=3, **extra):
    return _events(client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": question}],
        "screen_context": {"mode": "viewer", "page_num": page, "include_visual": False}, **extra}))


def _shown(events):
    text = ""
    for name, payload in events:
        if name == "answer_replace":
            text = payload["text"]
        elif name == "answer":
            text += payload["delta"]
    return text


def test_a_named_section_is_supplied_in_full(test_client, paper, monkeypatch):
    calls = _model(monkeypatch, lambda ev: f"It uses 44 blocks [E:{ev[4]}].")
    events = _ask(test_client, "section 2.2에 대해 설명해줘")
    assert {3, 4, 5} <= set(calls[0]["pages"]) and len(calls) == 1
    assert "2.2 Design (p.3-5)" in calls[0]["system"]
    assert "Pages you have in full: 3, 4." in calls[0]["header"]  # page 5 goes on with section 3
    assert _shown(events) == "It uses 44 blocks [p.4]."


def test_this_section_goes_on_after_the_page_on_screen(test_client, paper, monkeypatch):
    calls = _model(monkeypatch, lambda ev: "Done.")
    _ask(test_client, "이 섹션 설명해줘", page=3)
    assert {3, 4, 5} <= set(calls[0]["pages"]) and "whole text of: 2.2 Design." in calls[0]["header"]


def test_requested_pages_are_read_before_the_answer(test_client, paper, monkeypatch):
    calls = _model(monkeypatch, lambda ev: "<<<READ:6>>>",
                   lambda ev: f"Accuracy is 91 [E:{ev[6]}]. The design starts here [E:{ev[3]}].")
    events = _ask(test_client, "이게 결과랑 어떻게 이어져?", new_conversation=True)
    names = [name for name, _ in events]
    assert ("reading", {"pages": [6]}) in events and names.index("reading") < names.index("answer")
    assert 6 in calls[1]["pages"] and 3 in calls[1]["pages"]
    assert _shown(events) == "Accuracy is 91 [p.6]. The design starts here [p.3]."
    assert "READ" not in "".join(p.get("delta", "") + p.get("text", "") for n, p in events if n.startswith("answer"))
    assert {i["page_num"] for i in dict(events)["evidence"]["items"]} == {3, 6}
    conversation = dict(events)["conversation"]["id"]
    stored = test_client.get(f"/api/conversations/{conversation}/messages").json()["messages"]
    assert [m["role"] for m in stored] == ["user", "assistant"] and "READ" not in stored[1]["content"]


def test_a_question_counts_once(test_client, paper, monkeypatch):
    counted = []
    monkeypatch.setattr("routers.chat.enforce_rate_limit", lambda scope, user: counted.append(scope))
    _model(monkeypatch, lambda ev: "<<<READ:6>>>", lambda ev: "Done.")
    _ask(test_client, "결과는?")
    assert counted == ["chat"]


def test_only_requests_is_no_answer(test_client, paper, monkeypatch):
    _model(monkeypatch, *[lambda ev, n=n: f"<<<READ:{n}>>>" for n in (6, 7, 1)])
    events = _ask(test_client, "결과는?")
    assert _shown(events) == "" and dict(events)["done"]["answer_message_id"] is None


def test_ollama_gets_the_section_but_no_request_line(test_client, paper, monkeypatch):
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "small")
    calls = _model(monkeypatch, lambda ev: "Done.")
    _ask(test_client, "section 2.2 설명", page=1)
    assert {3, 4, 5} <= set(calls[0]["pages"])
    assert "<<<READ" not in calls[0]["system"] + calls[0]["header"]


def test_sections_named_in_a_quoted_passage_are_not_the_question(test_client, paper, monkeypatch):
    looked_at = []
    monkeypatch.setattr("routers.chat.sections_in_question", lambda question, outline, page=None: looked_at.append(question) or [])
    _model(monkeypatch, lambda ev: "Done.")
    _ask(test_client, "[인용된 본문 내용 (페이지 1)]:\n\"see Section 2.2\"\n\n[질문]:\n무슨 뜻이야?", page=1)
    assert looked_at == ["무슨 뜻이야?"]


def _claude_code(monkeypatch, replies):
    prompts = []

    async def fake_cli(prompt, model=None, session_id=None, is_chat=False, fresh_prompt=None, **_kwargs):
        prompts.append(prompt)
        yield replies[len(prompts) - 1]
    monkeypatch.setattr(llm_client, "stream_claude_code", fake_cli)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "sonnet")
    return prompts


def test_a_cli_session_gets_only_the_new_pages(test_client, paper, monkeypatch):
    prompts = _claude_code(monkeypatch, ["<<<READ:6>>>", "Done.", "Again."])
    _ask(test_client, "이게 결과랑 어떻게 이어져?")
    assert "The design starts here." in prompts[0] and "Accuracy is 91" not in prompts[0]
    assert "Accuracy is 91" in prompts[1] and "The design starts here." not in prompts[1]
    assert "not a new question" in prompts[1].rpartition("User Question:")[2] and "not a new question" not in prompts[0]
    _ask(test_client, "더 자세히")
    assert "Pages you have in full: 3, 6" in prompts[2]


def test_pages_of_a_session_that_starts_over_are_not_claimed(test_client, paper, monkeypatch):
    earlier = [_chunk_evidence("grounded-doc", 1, c, PAGES[5]) for c in chunk_pages(PAGES) if c["page_num"] == 6]
    llm_client._mark_chat_context_sent("grounded-doc", "claude_code")
    llm_client._record_sent_evidence("grounded-doc", "claude_code", earlier)
    assert llm_client.resumed_evidence("grounded-doc", "claude_code")
    assert llm_client.resumed_evidence("grounded-doc", "openai") == {}
    llm_client._add_sent_chars("grounded-doc", "claude_code", llm_client._ROTATE_SESSION_CHARS + 1)
    prompts = _claude_code(monkeypatch, ["Done."])
    _ask(test_client, "zzz")
    assert "Pages you have in full: 3." in prompts[0]


def test_code_chat_reads_pages_too(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    from services import auth, db
    from tests.test_paper2code_api import _setup_isolated_db
    _setup_isolated_db(tmp_path, monkeypatch, "reading.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "a.pdf", str(tmp_path / "a.pdf"), len(PAGES), {"title": "A"})
    db.db_upsert_paper2code_project("doc1", status="ready", language="python", overview_summary="A")
    db.db_replace_paper2code_concepts("doc1", [
        {"id": "c1", "position": 0, "title": "c1", "summary": "", "original_code": "code"}])
    monkeypatch.setattr("routers.paper2code.require_session_owner", lambda sid, user: {
        "id": "doc1", "username": "alice", "filename": "a.pdf", "content_revision": 1, "pages": PAGES})
    monkeypatch.setattr("routers.paper2code.get_chat_provider", lambda: "claude_code")
    calls = _model(monkeypatch, lambda ev: "<<<READ:6>>>", lambda ev: f"91 [E:{ev[6]}] and 44 [E:{ev[4]}].",
                   target="routers.paper2code.stream_with_override")
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    try:
        client = TestClient(app)
        events = _events(client.post("/api/paper2code/doc1/chat/stream", json={
            "question": "section 2.2가 코드에 어떻게 반영됐어?", "concept_id": "c1"}))
        conversation = dict(events)["conversation"]["id"]
        stored = client.get(f"/api/conversations/{conversation}/messages").json()["messages"]
    finally:
        app.dependency_overrides.pop(auth.get_current_user, None)
    assert {3, 4, 5} <= set(calls[0]["pages"]) and 6 in calls[1]["pages"]
    assert ("reading", {"pages": [6]}) in events and _shown(events) == "91 [p.6] and 44 [p.4]."
    assert [m["content"] for m in stored] == ["section 2.2가 코드에 어떻게 반영됐어?", "91 [p.6] and 44 [p.4]."]
