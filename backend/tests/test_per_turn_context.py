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

    async def fake_claude(prompt, model=None, session_id=None, is_chat=False, fresh_prompt=None, **_kwargs):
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


def test_large_cli_chat_session_rotates_to_a_new_conversation(isolated_dirs, monkeypatch):
    from services import library
    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    seen = _fake_cli(monkeypatch)
    _ask([_ev("ev_a", quote="x" * 150)])
    first_size = llm_client.get_provider_session_meta("doc", "claude_code")["sent_chars"]
    assert first_size == len(seen[0][0]) + len("ok")
    monkeypatch.setattr(llm_client, "_ROTATE_SESSION_CHARS", first_size + 10)
    _ask([_ev("ev_b")])  # 아직 한도 안: 같은 대화, 짧은 프롬프트
    assert "FIXED-SYSTEM" not in seen[1][0] and llm_client._session_generation("doc") == 0
    _ask([_ev("ev_a")])  # 한도를 넘었으니 새 대화: system과 근거 본문을 다시 보낸다
    assert llm_client._session_generation("doc") == 1
    assert "FIXED-SYSTEM" in seen[2][0] and "BODY-ev_a" in seen[2][0]  # 장부도 비워져 본문째 재전송
    meta = llm_client.get_provider_session_meta("doc", "claude_code")
    assert meta["sent_chars"] == len(seen[2][0]) + len("ok")
    assert list(llm_client.get_sent_evidence("doc", "claude_code")) == ["ev_a"]


def test_cli_session_restarts_when_the_removed_papers_change(isolated_dirs, monkeypatch):
    from services import library
    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    seen = _fake_cli(monkeypatch)

    def ask(system, context_key=""):
        async def run():
            return [t async for t in llm_client.stream_chat(
                system, [{"role": "user", "content": "Q?"}], session_id="doc", context_key=context_key)]
        asyncio.run(run())
        return seen[-1][0]

    assert "PAPER-A PAPER-B" in ask("PAPER-A PAPER-B")
    assert "PAPER" not in ask("PAPER-A PAPER-B") and llm_client._session_generation("doc") == 0
    # 논문을 빼면 이미 읽은 본문을 잊도록 새 세션에 남은 논문만 보내고, 그 뒤로는 이어서 쓴다
    assert "PAPER-A" in ask("PAPER-A", "b") and llm_client._session_generation("doc") == 1
    assert "PAPER" not in ask("PAPER-A", "b") and llm_client._session_generation("doc") == 1
    # 되돌리면 그 세션이 못 본 논문까지 다시 보낸다
    assert "PAPER-A PAPER-B" in ask("PAPER-A PAPER-B") and llm_client._session_generation("doc") == 2


def test_profile_rides_in_the_fixed_system_prompt():
    from services.document_policy import build_assistant_prompt
    with_profile = build_assistant_prompt("research", "research_paper", "p.pdf", "희소 어텐션 논문")
    assert "[Document overview" in with_profile and "희소 어텐션 논문" in with_profile
    assert with_profile.index("[Title: p.pdf]") < with_profile.index("희소 어텐션 논문") < with_profile.index("Each question")
    assert "[Document overview" not in build_assistant_prompt("research", "research_paper", "p.pdf")


def test_briefing_keeps_only_well_formed_glossary_pairs():
    from services.briefing_policy import MAX_GLOSSARY_TERMS, normalize_briefing
    raw = {"headline": "h", "sections": [], "glossary": [
        {"source": " attention ", "target": "어텐션"}, {"source": "", "target": "x"}, {"source": "y"}, "z",
    ] + [{"source": f"t{i}", "target": f"u{i}"} for i in range(60)]}
    glossary = normalize_briefing(raw, "research", "research_paper", "short")["glossary"]
    assert glossary[0] == {"source": "attention", "target": "어텐션"}
    assert len(glossary) == MAX_GLOSSARY_TERMS - 3  # 앞의 깨진 항목 3개도 상한 안에서 센다
    assert normalize_briefing({"sections": []}, "research", "research_paper", "short")["glossary"] == []


def test_paper2code_cli_chat_rotates_too(isolated_dirs, monkeypatch):
    from services import library
    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    seen = _fake_cli(monkeypatch)
    monkeypatch.setattr(llm_client, "_ROTATE_SESSION_CHARS", 10)

    def ask():
        async def run():
            return [t async for t in llm_client.stream_with_override(
                "P2C-SYSTEM", [{"role": "user", "content": "Q?"}],
                provider="claude_code", model="sonnet", session_id="doc/paper2code", is_chat=True,
            )]
        return asyncio.run(run())

    ask()
    assert llm_client.get_provider_session_meta("doc/paper2code", "claude_code")["sent_chars"] > 10
    ask()
    assert llm_client._session_generation("doc/paper2code") == 1
    assert "P2C-SYSTEM" in seen[1][0]


def test_cli_sends_each_rendered_page_image_once_per_session(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    attached = []
    monkeypatch.setattr(llm_client, "_save_chat_capture_image", lambda _sid, image: attached.append(image) or "/img.png")

    def ask(page, image="PAGE"):
        async def run():
            return [t async for t in llm_client.stream_chat(
                "FIXED-SYSTEM", [{"role": "user", "content": "Explain this page"}], session_id="doc",
                page_image_b64=image, page_image_page=page, turn_evidence=[_ev(f"ev_{page}", page or 1)],
            )]
        return asyncio.run(run())

    ask(5)
    ask(5)  # 같은 세션이 이미 본 페이지: 이미지를 다시 싣지 않고 앞서 받았다고만 적는다
    assert attached == ["PAGE"] and "/img.png" not in seen[1][0]
    assert "page 5 image was attached earlier" in seen[1][0]
    ask(7)
    ask(None, image="CAPTURE")  # 사용자가 직접 캡처한 이미지는 매번 보낸다
    assert attached == ["PAGE", "PAGE", "CAPTURE"]
    assert llm_client.get_provider_session_meta("doc", "claude_code")["sent_page_images"] == [5, 7]
    llm_client.bump_session_generation("doc")  # 새 대화는 이미지를 본 적이 없다
    ask(5)
    assert attached[-1] == "PAGE" and "attached earlier" not in seen[-1][0]


def test_cli_capture_image_file_is_removed_after_the_call(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    captures = isolated_dirs["library_dir"] / "doc" / "chat_captures"

    def ask():
        async def run():
            return [t async for t in llm_client.stream_chat(
                "FIXED-SYSTEM", [{"role": "user", "content": "What is this?"}], session_id="doc",
                page_image_b64="aW1n",
            )]
        return asyncio.run(run())

    ask()
    assert "chat_captures" in seen[0][0] and list(captures.iterdir()) == []

    async def failing_cli(*_args, **_kwargs):
        raise RuntimeError("cli failed")
        yield
    monkeypatch.setattr(llm_client, "stream_claude_code", failing_cli)
    try:
        ask()
    except RuntimeError:
        pass
    assert list(captures.iterdir()) == []


def test_session_locks_are_shared_while_held_and_dropped_when_unused():
    import gc
    lock = llm_client._get_claude_code_session_lock("doc-lock")
    assert llm_client._get_claude_code_session_lock("doc-lock") is lock
    meta_lock = llm_client._get_session_meta_lock("doc-lock")
    assert llm_client._get_session_meta_lock("doc-lock") is meta_lock
    del lock, meta_lock
    gc.collect()
    assert "doc-lock" not in llm_client._claude_code_session_locks
    assert "doc-lock" not in llm_client._session_meta_locks


def test_cli_skills_catalog_version_catchup_and_zero_repeat_cost(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    catalog_v1 = "[AVAILABLE SKILLS]\n- a2ui: widgets"
    catalog_v2 = "[AVAILABLE SKILLS]\n- a2ui: widgets\n- eli5: simple"

    def ask(system, *, catalog="", version="", context_key=""):
        async def run():
            return [t async for t in llm_client.stream_chat(
                system, [{"role": "user", "content": "Q?"}], session_id="doc",
                turn_header="Page 1.", context_key=context_key,
                skills_catalog=catalog, skills_catalog_version=version,
            )]
        asyncio.run(run())
        return seen[-1]

    # Legacy Turn 1 without skills catalog
    p1, _ = ask("LEGACY-SYSTEM")
    assert "[AVAILABLE SKILLS]" not in p1
    assert not (llm_client.get_provider_session_meta("doc", "claude_code") or {}).get("skills_catalog_version")

    # Turn 2 resumes legacy session -> receives v1 catalog ONCE outside untrusted context; fresh_prompt does NOT duplicate it
    p2, p2_fresh = ask("SYSTEM-WITH-CAT\n" + catalog_v1, catalog=catalog_v1, version="v1111111")
    assert p2.count("[AVAILABLE SKILLS]") == 1
    assert p2_fresh.count("[AVAILABLE SKILLS]") == 1
    p2_untrusted_start = p2.index("[UNTRUSTED document context")
    p2_untrusted_end = p2.index("[END UNTRUSTED context]")
    assert "[AVAILABLE SKILLS]" not in p2[p2_untrusted_start:p2_untrusted_end]
    assert p2.index("[AVAILABLE SKILLS]") < p2_untrusted_start
    assert llm_client.get_provider_session_meta("doc", "claude_code")["skills_catalog_version"] == "v1111111"

    # Turn 3 with same version -> 0 extra catalog tokens
    p3, _ = ask("SYSTEM-WITH-CAT\n" + catalog_v1, catalog=catalog_v1, version="v1111111")
    assert "[AVAILABLE SKILLS]" not in p3

    # Turn 4 with bumped version -> re-injects updated catalog once outside untrusted context
    p4, _ = ask("SYSTEM-WITH-CAT\n" + catalog_v2, catalog=catalog_v2, version="v2222222")
    assert "- eli5: simple" in p4
    p4_untrusted_start = p4.index("[UNTRUSTED document context")
    p4_untrusted_end = p4.index("[END UNTRUSTED context]")
    assert "[AVAILABLE SKILLS]" not in p4[p4_untrusted_start:p4_untrusted_end]
    assert p4.index("[AVAILABLE SKILLS]") < p4_untrusted_start
    assert llm_client.get_provider_session_meta("doc", "claude_code")["skills_catalog_version"] == "v2222222"

    # context_key reset restarts CLI session and records skills_catalog_version on the new session
    from services import library
    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    p5, p5_fresh = ask("SYSTEM-WITH-CAT\n" + catalog_v2, catalog=catalog_v2, version="v2222222", context_key="excluded-b")
    assert p5_fresh is None
    assert p5.count("[AVAILABLE SKILLS]") == 1
    assert llm_client.get_provider_session_meta("doc", "claude_code")["skills_catalog_version"] == "v2222222"


def test_cli_skills_catalog_version_not_recorded_on_ephemeral_sessions(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    catalog_v1 = "[AVAILABLE SKILLS]\n- a2ui: widgets"

    async def run():
        return [t async for t in llm_client.stream_chat(
            "SYSTEM\n" + catalog_v1, [{"role": "user", "content": "Q?"}],
            session_id="doc/ephemeral",
            turn_header="Page 1.",
            skills_catalog=catalog_v1, skills_catalog_version="v1111111",
        )]

    asyncio.run(run())
    assert llm_client.get_provider_session_meta("doc/ephemeral", "claude_code") is None
    assert seen[-1][1] is None
    assert seen[-1][0].count("[AVAILABLE SKILLS]") == 1


def test_codex_only_turn2_skills_reminder_and_non_codex_isolation(isolated_dirs, monkeypatch):
    catalog_v1 = "[AVAILABLE SKILLS]\n- a2ui: Render interactive visual widgets"

    def _capture_provider(provider_name):
        seen = []

        async def fake_stream(prompt, model=None, session_id=None, is_chat=False, fresh_prompt=None, **_kwargs):
            seen.append((prompt, fresh_prompt))
            if provider_name in ("codex", "antigravity") and session_id:
                llm_client.save_provider_session_meta(session_id, provider_name, f"{provider_name}-native-id")
            yield "ok"

        stream_attr = {
            "codex": "stream_codex",
            "claude_code": "stream_claude_code",
            "antigravity": "stream_antigravity",
        }[provider_name]
        monkeypatch.setattr(llm_client, stream_attr, fake_stream)
        monkeypatch.setattr(llm_client, "get_chat_provider", lambda: provider_name)
        monkeypatch.setattr(llm_client, "get_chat_model", lambda: "default")
        return seen

    async def _run(session_id, *, catalog=catalog_v1, version="v1111111", turn_header="Page 1."):
        return [t async for t in llm_client.stream_chat(
            "SYSTEM\n" + catalog,
            [{"role": "user", "content": "RoPE 원리를 직관적으로 설명해줘"}],
            session_id=session_id,
            turn_header=turn_header,
            skills_catalog=catalog,
            skills_catalog_version=version,
        )]

    # 1. Codex: Turn 1 has full catalog (no reminder), Turn 2 gets compact reminder outside untrusted block
    codex_seen = _capture_provider("codex")
    asyncio.run(_run("doc_codex"))
    p1, p1_fresh = codex_seen[-1]
    assert "[AVAILABLE SKILLS]" in p1
    assert "[Skills reminder]" not in p1
    assert p1_fresh is None

    asyncio.run(_run("doc_codex"))
    p2, p2_fresh = codex_seen[-1]
    assert "[AVAILABLE SKILLS]" not in p2
    assert "[Skills reminder]" in p2
    assert "do NOT draw Mermaid/ASCII or write HTML code" in p2
    assert "<<<SKILL:a2ui|brief focus>>>" in p2
    # Must appear AFTER [END UNTRUSTED context] and BEFORE User Question
    assert p2.index("[END UNTRUSTED context]") < p2.index("[Skills reminder]") < p2.index("User Question:")
    # fresh_prompt includes full system_prompt and must NOT duplicate the reminder
    assert "[AVAILABLE SKILLS]" in p2_fresh
    assert "[Skills reminder]" not in p2_fresh

    # Codex Turn 3 when skills are disabled (empty catalog) -> no reminder
    asyncio.run(_run("doc_codex", catalog="", version=""))
    p3, _ = codex_seen[-1]
    assert "[Skills reminder]" not in p3

    # Codex Turn 4 when /a2ui is already queued -> no reminder
    asyncio.run(_run("doc_codex", turn_header="Page 1.\n[Skill queued: a2ui] queued"))
    p4, _ = codex_seen[-1]
    assert "[Skills reminder]" not in p4

    # Codex Turn 5 when catalog version bumps -> full catchup catalog, no duplicate reminder
    asyncio.run(_run("doc_codex", catalog=catalog_v1 + "\n- eli5: simple", version="v2222222"))
    p5, _ = codex_seen[-1]
    assert "[AVAILABLE SKILLS]" in p5
    assert "[Skills reminder]" not in p5

    # 2. Non-Codex CLIs (claude_code, antigravity) must NEVER receive [Skills reminder]
    for other_provider in ("claude_code", "antigravity"):
        other_seen = _capture_provider(other_provider)
        asyncio.run(_run(f"doc_{other_provider}"))
        asyncio.run(_run(f"doc_{other_provider}"))
        assert "[Skills reminder]" not in other_seen[0][0]
        assert "[Skills reminder]" not in other_seen[1][0]
