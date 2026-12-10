"""질문별 근거 전달: 고정 system prompt, CLI 근거 장부, Claude prompt cache."""

import asyncio

import services.llm_client as llm_client
from services.context_retrieval import _chunk_evidence, chunk_pages, restore_evidence


def _ev(eid, page=1, quote=None):
    return {"evidence_id": eid, "page_num": page, "section": "Intro", "quote": quote or f"BODY-{eid}"}


def _ask(evidence, session_id="doc", question="Q?"):
    async def run():
        return [t async for t in llm_client.stream_chat(
            "FIXED-SYSTEM", [{"role": "user", "content": question}], session_id=session_id,
            turn_header="The reader is viewing page 1.", turn_evidence=evidence,
        )]
    return asyncio.run(run())


def _fake_cli(monkeypatch, lose_session_on_call=None):
    seen = []

    async def fake_claude(prompt, model=None, session_id=None, is_chat=False, fresh_prompt=None):
        seen.append((prompt, fresh_prompt))
        if len(seen) == lose_session_on_call:
            # streamer가 사라진 대화를 감지하면 provider meta를 비우고 fresh_prompt를 보낸다
            llm_client._forget_native_session(session_id, "claude_code")
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "sonnet")
    return seen


def test_cli_second_turn_sends_only_unseen_evidence(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    _ask([_ev("ev_a"), _ev("ev_b")])
    _ask([_ev("ev_b"), _ev("ev_c", page=2)])
    (first, first_fresh), (second, second_fresh) = seen

    assert "FIXED-SYSTEM" in first and "BODY-ev_a" in first and "BODY-ev_b" in first
    assert first_fresh is None
    assert "FIXED-SYSTEM" not in second
    assert "BODY-ev_c" in second and "BODY-ev_b" not in second
    assert "[E:ev_b] (p.1)" in second and "viewing page 1" in second
    # 대화가 사라져 새로 시작하면 본문 전체를 다시 보내야 한다
    assert "FIXED-SYSTEM" in second_fresh and "BODY-ev_b" in second_fresh and "BODY-ev_c" in second_fresh
    assert list(llm_client.get_sent_evidence("doc", "claude_code")) == ["ev_a", "ev_b", "ev_c"]


def test_lost_cli_session_keeps_only_evidence_the_new_session_saw(isolated_dirs, monkeypatch):
    _fake_cli(monkeypatch, lose_session_on_call=2)
    _ask([_ev("ev_a")])
    _ask([_ev("ev_c")])
    assert list(llm_client.get_sent_evidence("doc", "claude_code")) == ["ev_c"]


def test_evidence_ledger_is_capped_oldest_first(isolated_dirs):
    llm_client.save_provider_session_meta("doc", provider="codex", conversation_id="thread")
    llm_client._mark_chat_context_sent("doc", "codex")
    items = [_ev(f"ev_{i}") for i in range(llm_client._SENT_EVIDENCE_LIMIT + 20)]
    llm_client._record_sent_evidence("doc", "codex", items)
    ledger = llm_client.get_sent_evidence("doc", "codex")
    assert len(ledger) == llm_client._SENT_EVIDENCE_LIMIT
    assert "ev_0" not in ledger and f"ev_{len(items) - 1}" in ledger
    assert llm_client._chat_context_already_sent("doc", "codex")


def test_restore_evidence_rebuilds_ids_cited_from_earlier_turns():
    pages = [{"page_num": 1, "text": "Alpha intro."}, {"page_num": 2, "text": "Beta result 42%."}]
    earlier = _chunk_evidence("doc", 3, chunk_pages(pages)[1], pages[1])
    current = _chunk_evidence("doc", 3, chunk_pages(pages)[0], pages[0])
    answer = f"Result [E:{earlier['evidence_id']}] and [E:{current['evidence_id']}] and [E:ev_unknown]."
    restored = restore_evidence("doc", pages, 3, answer, [current], {earlier["evidence_id"]: 2, "ev_unknown": 1})
    assert restored == [earlier]
    # 다른 content revision의 id는 본문이 바뀐 것이므로 복원하지 않는다
    assert restore_evidence("doc", pages, 4, answer, [current], {earlier["evidence_id"]: 2}) == []


def test_api_chat_keeps_system_fixed_and_puts_evidence_in_last_turn(isolated_dirs, monkeypatch):
    calls = []

    async def fake_claude(messages, model=None, temperature=0.5, cache_prompt=False):
        calls.append((messages, cache_prompt))
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude", fake_claude)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "claude")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "claude-sonnet-4-5")
    _ask([_ev("ev_a")])
    _ask([_ev("ev_b")], session_id=None)
    _ask([_ev("ev_c")], session_id="doc/ephemeral")
    (first, cached), (second, uncached), (_third, ephemeral_cached) = calls

    assert first[0] == second[0] == {"role": "system", "content": "FIXED-SYSTEM"}
    assert "BODY-ev_a" in first[-1]["content"] and first[-1]["content"].endswith("User Question:\nQ?")
    assert "BODY-ev_b" in second[-1]["content"]
    assert cached is True and uncached is False and ephemeral_cached is False


def test_claude_payload_cache_breakpoints_cover_system_and_history():
    messages = [
        {"role": "system", "content": "SYS"},
        {"role": "user", "content": "q1"},
        {"role": "assistant", "content": "a1"},
        {"role": "user", "content": "evidence + q2"},
    ]
    payload = llm_client._build_claude_payload(messages, "claude-sonnet-4-5", cache_prompt=True)
    assert payload["system"] == [{"type": "text", "text": "SYS", "cache_control": {"type": "ephemeral"}}]
    assert payload["messages"][1]["content"] == [
        {"type": "text", "text": "a1", "cache_control": {"type": "ephemeral"}},
    ]
    assert payload["messages"][-1]["content"] == "evidence + q2"
    assert messages[2]["content"] == "a1"
    plain = llm_client._build_claude_payload(messages, "claude-sonnet-4-5")
    assert plain["system"] == "SYS" and plain["messages"][1]["content"] == "a1"


def test_ollama_chat_trims_history_but_keeps_system(isolated_dirs, monkeypatch):
    payloads = []

    async def fake_ollama(payload, timeout_msg=None):
        payloads.append(payload)
        yield "ok"

    monkeypatch.setattr(llm_client, "_stream_ollama_chat", fake_ollama)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "ollama")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "llama3.1:8b")
    history = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"m{i}"} for i in range(21)]

    async def run():
        return [t async for t in llm_client.stream_chat(
            "FIXED-SYSTEM", history, session_id="doc", turn_evidence=[_ev("ev_a")],
        )]

    asyncio.run(run())
    sent = payloads[0]["messages"]
    assert sent[0]["content"] == "FIXED-SYSTEM"
    assert len(sent) == 1 + llm_client._OLLAMA_HISTORY_MESSAGES
    assert "BODY-ev_a" in sent[-1]["content"] and sent[-1]["content"].endswith("m20")
