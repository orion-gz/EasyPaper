"""POST /api/chat/page/stream: library/dashboard/history/notes conversations with server-built context."""

import asyncio
import config
import routers.chat as chat_module
from tests.test_grounded_screen_context import _events

Q = "What should I read next?"


def _doc(isolated_dirs, doc_id, title, mode="research"):
    isolated_dirs["db"].db_save_document(doc_id, "testuser", f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 10,
                                         {"title": title}, document_mode=mode)


def _fake_stream(monkeypatch):
    seen = {}

    async def fake(system_prompt, history_messages, session_id=None, config_group="chat",
                   turn_header="", turn_evidence=(), **_kw):
        seen.update(system=system_prompt, key=session_id, group=config_group, header=turn_header)
        yield "Page "
        yield "Answer"

    monkeypatch.setattr(chat_module, "stream_chat", fake)
    return seen


def _ask(test_client, **body):
    body.setdefault("kind", "library")
    body.setdefault("mode", "research")
    body.setdefault("messages", [{"role": "user", "content": Q}])
    return test_client.post("/api/chat/page/stream", json=body)


def test_page_stream_creates_a_library_conversation_with_page_context(test_client, isolated_dirs, monkeypatch):
    _doc(isolated_dirs, "p1", "Sparse Attention")
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True, selected_doc_ids=["p1"]))
    names = [n for n, _ in events]
    assert events[0] == ("conversation", {**events[0][1], "kind": "library", "target": "research", "title": Q})
    assert names[-1] == "done"
    cid = events[0][1]["id"]
    assert seen["key"] == f"conv_{cid}" and seen["group"] == "chat"
    assert "[논문: Sparse Attention]" in seen["header"]
    assert "Sparse Attention" not in seen["system"] and "Paper Library" in seen["system"]
    msgs = test_client.get(f"/api/conversations/{cid}/messages").json()["messages"]
    assert [m["content"] for m in msgs] == [Q, "Page Answer"]


def test_page_stream_continues_and_rejects_another_mode_or_kind(test_client, isolated_dirs, monkeypatch):
    seen = _fake_stream(monkeypatch)
    cid = _events(_ask(test_client, new_conversation=True))[0][1]["id"]
    first_key = seen["key"]
    events = _events(_ask(test_client, conversation_id=cid))
    assert "conversation" not in [n for n, _ in events] and seen["key"] == first_key
    r = _ask(test_client, conversation_id=cid, mode="general")
    assert r.status_code == 400 and "conversation_target_mismatch" in r.text
    assert _ask(test_client, conversation_id=cid, kind="notes").status_code == 400


def test_page_stream_reports_left_out_local_only_papers(test_client, isolated_dirs, monkeypatch):
    _doc(isolated_dirs, "p1", "Open Paper")
    _doc(isolated_dirs, "p2", "Secret Paper")
    isolated_dirs["db"].db_update_processing_policy("p2", "local_only")
    monkeypatch.setattr(config, "get_chat_provider", lambda: "openai")
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True))
    assert events[0][0] == "conversation" and events[1] == ("excluded", {"count": 1})
    assert "Open Paper" in seen["header"] and "Secret Paper" not in seen["header"]


def test_a_refused_page_send_leaves_no_conversation(test_client, isolated_dirs, monkeypatch):
    from fastapi import HTTPException

    def refuse(*_a, **_k):
        raise HTTPException(status_code=429, detail="slow down")

    _fake_stream(monkeypatch)
    monkeypatch.setattr(chat_module, "enforce_rate_limit", refuse)
    assert _ask(test_client, new_conversation=True).status_code == 429
    rows = test_client.get("/api/conversations").json()["conversations"]
    assert not [c for c in rows if c["kind"] == "library"]


def test_general_mode_prompt_says_documents(test_client, isolated_dirs, monkeypatch):
    seen = _fake_stream(monkeypatch)
    _events(_ask(test_client, kind="dashboard", mode="general", new_conversation=True))
    assert "Document Home" in seen["system"] and "[Document: Title]" in seen["system"]


def _paper_stream(monkeypatch):
    seen = {}

    async def fake(system_prompt, history_messages, **_kw):
        seen["system"] = system_prompt
        yield "Read X.\n<<<PAP"
        yield "ERS>>>\n- Found Paper (2019)\n"

    monkeypatch.setattr(chat_module, "stream_chat", fake)
    return seen


def _patch_resolver(monkeypatch):
    from services import outside_papers

    async def resolve(title):
        return {"title": "Found Paper", "url": "https://doi.org/10.1/x", "year": 2019}
    monkeypatch.setattr(outside_papers, "resolve_reference", resolve)
    monkeypatch.setattr(outside_papers, "_is_plausible_match", lambda q, r: True)


def test_research_library_answer_gets_openalex_links_and_hides_the_list(test_client, isolated_dirs, monkeypatch):
    seen = _paper_stream(monkeypatch)
    _patch_resolver(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True))
    deltas = [p["delta"] for n, p in events if n == "answer"]
    joined = "".join(deltas)
    assert "<<<PAPERS>>>" not in "".join(deltas) and not any("<<<" in d for d in deltas)
    assert joined.startswith("Read X.\n") and "[Found Paper](https://doi.org/10.1/x) (2019)" in joined
    cid = events[0][1]["id"]
    msgs = test_client.get(f"/api/conversations/{cid}/messages").json()["messages"]
    assert msgs[-1]["content"] == joined.strip()
    assert "<<<PAPERS>>>" in seen["system"]


def test_general_library_has_no_paper_rule(test_client, isolated_dirs, monkeypatch):
    seen = _fake_stream(monkeypatch)
    _events(_ask(test_client, mode="general", new_conversation=True))
    assert "<<<PAPERS>>>" not in seen["system"]


def test_a_failing_outside_papers_note_still_saves_the_answer(test_client, isolated_dirs, monkeypatch):
    _paper_stream(monkeypatch)

    async def boom(*_a, **_k):
        raise RuntimeError("boom")
    monkeypatch.setattr(chat_module, "outside_papers_note", boom)
    events = _events(_ask(test_client, new_conversation=True))
    names = [n for n, _ in events]
    assert "error" not in names and names[-1] == "done" and "answer_message_id" in events[-1][1]
    cid = events[0][1]["id"]
    msgs = test_client.get(f"/api/conversations/{cid}/messages").json()["messages"]
    assert msgs[-1]["content"] == "Read X."


def test_a_slow_outside_papers_note_is_cut_off_and_the_answer_still_saved(test_client, isolated_dirs, monkeypatch):
    _paper_stream(monkeypatch)

    async def slow(*_a, **_k):
        await asyncio.sleep(5)
        return "NOTE"
    monkeypatch.setattr(chat_module, "outside_papers_note", slow)
    monkeypatch.setattr(chat_module, "OUTSIDE_NOTE_TIMEOUT", 0.05)
    events = _events(_ask(test_client, new_conversation=True))
    assert events[-1][0] == "done" and "answer_message_id" in events[-1][1]
    msgs = test_client.get(f"/api/conversations/{events[0][1]['id']}/messages").json()["messages"]
    assert msgs[-1]["content"] == "Read X."
