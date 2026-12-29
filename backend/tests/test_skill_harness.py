import asyncio
import logging

import pytest

from services.skill_harness import (
    BARE_SKILL_DEFAULT_PROMPT,
    SkillInvocation,
    SkillMarkerStreamFilter,
    SkillResult,
    SkillRunContext,
    build_queued_skill_turn_note,
    detect_a2ui_visual_intent,
    extract_skill_invocations,
    parse_slash_skill_prefix,
    run_post_answer_skill,
)
from services.skill_registry import SkillDefinition, list_enabled_skills


def test_parse_slash_skill_prefix_handles_prompt_bare_slash_case_and_unknown():
    skills = list_enabled_skills("single", {"enable_ui": True})
    assert parse_slash_skill_prefix("/a2ui 모델 구조 그려줘", skills) == (["a2ui"], "모델 구조 그려줘")
    assert parse_slash_skill_prefix("  /A2UI   Draw encoder ", skills) == (["a2ui"], "Draw encoder")
    assert parse_slash_skill_prefix("/a2ui", skills) == (["a2ui"], BARE_SKILL_DEFAULT_PROMPT)
    assert parse_slash_skill_prefix("/a2ui   ", skills) == (["a2ui"], BARE_SKILL_DEFAULT_PROMPT)
    assert parse_slash_skill_prefix("/unknown foo", skills) == ([], "/unknown foo")
    assert parse_slash_skill_prefix("plain question", skills) == ([], "plain question")
    # Disabled/empty skill list leaves text untouched
    assert parse_slash_skill_prefix("/a2ui foo", []) == ([], "/a2ui foo")
    # Path-like strings without whitespace after skill name are untouched
    assert parse_slash_skill_prefix("/a2ui/file.py", skills) == ([], "/a2ui/file.py")
    # Multiline prompt after /a2ui is preserved
    assert parse_slash_skill_prefix("/a2ui line 1\nline 2", skills) == (["a2ui"], "line 1\nline 2")


def test_parse_slash_skill_prefix_ignores_non_user_invocable_skills(tmp_path):
    internal = SkillDefinition(
        name="internal",
        description="Internal only.",
        mode="post_answer",
        surfaces=("single",),
        user_invocable=False,
        setting_flag=None,
        body="Internal body",
        path=tmp_path / "SKILL.md",
    )
    assert parse_slash_skill_prefix("/internal run this", [internal]) == ([], "/internal run this")


def test_extract_skill_invocations_strips_markers_with_and_without_focus():
    skills = list_enabled_skills("single", {"enable_ui": True})
    raw = "Answer body.\n<<<SKILL:a2ui|CrossModal 4-stage encoder>>>\n"
    clean, invs = extract_skill_invocations(raw, skills)
    assert clean == "Answer body."
    assert len(invs) == 1 and invs[0].name == "a2ui" and invs[0].focus == "CrossModal 4-stage encoder"
    assert invs[0].explicit is False

    raw_no_focus = "Answer.\n- <<<SKILL:A2UI>>>\n<<<SKILL:unknown|x>>>"
    clean2, invs2 = extract_skill_invocations(raw_no_focus, skills)
    assert "<<<SKILL:" not in clean2
    assert clean2 == "Answer."
    assert len(invs2) == 1 and invs2[0].name == "a2ui" and invs2[0].focus == ""


def test_extract_skill_invocations_deduplicates_strips_inline_and_keeps_ordinary_angle_brackets():
    skills = list_enabled_skills("single", {"enable_ui": True})
    raw = (
        "Check x <<< 2 and a <<< b.\n"
        "* <<<SKILL:a2ui|first focus>>>\n"
        "Inline tail <<<SKILL:a2ui|second focus>>>\n"
        "Inline unknown <<<SKILL:ghost|drop me>>>\n"
    )
    clean, invs = extract_skill_invocations(raw, skills)
    assert "x <<< 2 and a <<< b." in clean
    assert "<<<SKILL:" not in clean
    assert len(invs) == 1
    assert invs[0] == SkillInvocation(name="a2ui", focus="first focus", explicit=False)


def test_stream_filter_strips_split_markers_and_preserves_normal_angle_brackets():
    skills = list_enabled_skills("single", {"enable_ui": True})
    flt = SkillMarkerStreamFilter(skills)
    chunks = ["Hello ", "x <<< 2", " world\n<", "<<", "SK", "ILL:a2ui|", "enc", "oder>>>", "\n"]
    out = "".join(flt.feed(c) for c in chunks)
    tail, invs = flt.finish()
    full_text = out + tail
    assert "x <<< 2" in full_text
    assert "<<<SKILL:" not in full_text
    assert len(invs) == 1 and invs[0].name == "a2ui" and invs[0].focus == "encoder"


@pytest.mark.parametrize("chunk_size", [1, 2, 3, 4, 5])
def test_stream_filter_handles_arbitrary_small_splits_without_leaking_markers(chunk_size):
    skills = list_enabled_skills("single", {"enable_ui": True})
    source = (
        "Intro with x <<< 2.\n"
        "<<< 2 at line start\n"
        "- <<< 2 after bullet\n"
        "  - <<<SKILL:A2UI|4-stage encoder>>>\r\n"
        "* <<<SKILL:unknown_skill|should vanish>>>\n"
        "Middle text <<<SKILL:a2ui|duplicate>>> end.\n"
        "<<<SKILL:other_unknown>>>"
    )
    flt = SkillMarkerStreamFilter(skills)
    emitted_chunks = []
    for i in range(0, len(source), chunk_size):
        piece = flt.feed(source[i : i + chunk_size])
        if piece:
            emitted_chunks.append(piece)
    tail, invs = flt.finish()
    if tail:
        emitted_chunks.append(tail)

    full_text = "".join(emitted_chunks)
    assert "Intro with x <<< 2." in full_text
    assert "<<< 2 at line start" in full_text
    assert "- <<< 2 after bullet" in full_text
    assert "Middle text " in full_text and " end." in full_text
    assert "<<<SKILL" not in full_text
    assert "4-stage encoder" not in full_text
    assert "should vanish" not in full_text
    assert "other_unknown" not in full_text
    assert len(invs) == 1
    assert invs[0].name == "a2ui"
    assert invs[0].focus == "4-stage encoder"


def test_stream_filter_handles_eof_marker_extra_angle_brackets_and_long_dashes():
    skills = list_enabled_skills("single", {"enable_ui": True})

    # Leading extra `<` before marker is preserved while marker itself is stripped
    flt1 = SkillMarkerStreamFilter(skills)
    text1 = "Note: <<<<SKILL:a2ui|focus>>>"
    out1 = "".join(flt1.feed(ch) for ch in text1)
    tail1, invs1 = flt1.finish()
    assert out1 + tail1 == "Note: <"
    assert len(invs1) == 1 and invs1[0].name == "a2ui" and invs1[0].focus == "focus"

    # Long markdown divider (>16 dashes) passes through cleanly
    flt2 = SkillMarkerStreamFilter(skills)
    divider = "-" * 30 + "\nBody"
    out2 = "".join(flt2.feed(ch) for ch in divider)
    tail2, invs2 = flt2.finish()
    assert out2 + tail2 == divider
    assert invs2 == []

    # Marker at EOF without trailing newline and with leading bullet
    flt3 = SkillMarkerStreamFilter(skills)
    text3 = "Final answer.\n  * <<<SKILL:a2ui|EOF diagram>>>"
    out3 = "".join(flt3.feed(ch) for ch in text3)
    tail3, invs3 = flt3.finish()
    assert out3 + tail3 == "Final answer.\n"
    assert len(invs3) == 1 and invs3[0].focus == "EOF diagram"


def test_stream_filter_handles_unicode_expanding_chars_before_inline_markers():
    skills = list_enabled_skills("single", {"enable_ui": True})

    # Single PDF ligature `ﬁ` (expands to "FI" under .upper()) before split inline marker
    flt1 = SkillMarkerStreamFilter(skills)
    out1 = flt1.feed("efﬁcient <<<SKILL:a2ui|arch") + flt1.feed("itecture>>>\n")
    tail1, invs1 = flt1.finish()
    full1 = out1 + tail1
    assert full1 == "efﬁcient \n"
    assert "<<<SKILL" not in full1 and "<<SKILL" not in full1
    assert len(invs1) == 1 and invs1[0].name == "a2ui" and invs1[0].focus == "architecture"

    # >=10 expanding Unicode chars (`ﬁ`, `ﬂ`, `ﬀ`, `ﬃ`, `ß`) before split inline marker
    prefix = "ﬁﬂﬀﬃß" * 3  # 15 chars that expand to 33 chars under .upper()
    flt2 = SkillMarkerStreamFilter(skills)
    out2 = flt2.feed(f"{prefix} <<<SKILL:a2ui|model ") + flt2.feed("diagram>>>\n")
    tail2, invs2 = flt2.finish()
    full2 = out2 + tail2
    assert full2 == f"{prefix} \n"
    assert "<<<SKILL" not in full2
    assert len(invs2) == 1 and invs2[0].name == "a2ui" and invs2[0].focus == "model diagram"

    # Expanding chars right before a partial prefix split (`<<<SK` + `ILL:...`)
    flt3 = SkillMarkerStreamFilter(skills)
    out3 = flt3.feed(f"{prefix} efﬁcient <<<SK") + flt3.feed("ILL:a2ui|efﬁcient arch>>>\n")
    tail3, invs3 = flt3.finish()
    full3 = out3 + tail3
    assert full3 == f"{prefix} efﬁcient \n"
    assert "<<<SKILL" not in full3
    assert len(invs3) == 1 and invs3[0].name == "a2ui" and invs3[0].focus == "efﬁcient arch"


def test_queued_skill_turn_note_handles_a2ui_and_pre_answer_hook(tmp_path):
    a2ui_skills = list_enabled_skills("single", {"enable_ui": True})
    note = build_queued_skill_turn_note(["a2ui"], a2ui_skills)
    assert note == (
        "[Skill queued: a2ui] An interactive visual (widget or HTML) will be generated automatically "
        "after your explanation. Write a clear, concise Markdown/LaTeX explanation and "
        "do NOT draw Mermaid or ASCII diagrams or write HTML code."
    )
    assert build_queued_skill_turn_note(["unknown"], a2ui_skills) == ""
    assert build_queued_skill_turn_note([], a2ui_skills) == ""

    pre_skill = SkillDefinition(
        name="eli5",
        description="Explain simply.",
        mode="pre_answer",
        surfaces=("single",),
        user_invocable=True,
        setting_flag=None,
        body="Use simple analogies.",
        path=tmp_path / "SKILL.md",
    )
    pre_note = build_queued_skill_turn_note(["eli5"], [pre_skill])
    assert "[Skill instructions: eli5]" in pre_note
    assert "Use simple analogies." in pre_note

    combined = build_queued_skill_turn_note(["A2UI", "eli5", "a2ui"], a2ui_skills + [pre_skill])
    assert combined.count("[Skill queued: a2ui]") == 1
    assert "[Skill instructions: eli5]" in combined


@pytest.mark.asyncio
async def test_run_post_answer_skill_executes_ephemerally_and_validates_a2ui():
    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    seen = {}

    async def fake_stream(system_prompt, history_messages, session_id=None, config_group="chat", usage_label=None, **_kw):
        seen.update(
            system=system_prompt,
            user=history_messages[-1]["content"],
            session_id=session_id,
            config_group=config_group,
            usage_label=usage_label,
        )
        yield (
            "<a2ui>\n"
            'root = ArchitectureDiagram(title="Net", direction="BT", '
            'nodes=[{id:"a", label:"In", kind:"input", page_num:1}, {id:"b", label:"Out", kind:"output"}], '
            'edges=[{from:"a", to:"b"}])\n'
            "</a2ui>"
        )

    ctx = SkillRunContext(
        surface_kind="single",
        session_key="conv_abc",
        user_question="Draw the model",
        answer_text="It has In -> Out.",
        focus_hint="Net architecture",
        evidence=[{"evidence_id": "ev_1", "page_num": 1, "quote": "Model architecture details."}],
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 5},
        valid_evidence_ids={"ev_1"},
        default_doc_id="doc1",
        allow_sandbox_visual=False,
        surface_id="msg_tmp",
        explicit=True,
    )
    res = await run_post_answer_skill(skill, ctx, stream_fn=fake_stream)
    assert isinstance(res, SkillResult)
    assert res.skill_name == "a2ui"
    assert res.status == "ok" and res.ui_surface is not None
    assert res.failure_reason is None
    assert res.ui_surface["surfaceId"] == "msg_tmp"
    assert res.ui_surface["components"][0]["type"] == "ArchitectureDiagram"
    assert seen["session_id"] == "conv_abc/ephemeral"
    assert seen["config_group"] == "chat"
    assert seen["usage_label"] == "a2ui_skill"
    assert "SandboxVisual" not in seen["system"]
    assert "[Skill Focus]" in seen["user"] and "[ev_1] Page 1: Model architecture details." in seen["user"]
    assert "Output ONLY ONE valid <a2ui>...</a2ui> block." in seen["user"]


@pytest.mark.asyncio
async def test_run_post_answer_skill_bounds_prompt_and_prioritizes_cited_evidence():
    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    captured = {}

    async def fake_stream(system_prompt, history_messages, **_kw):
        captured["user"] = history_messages[-1]["content"]
        yield '<a2ui>root = Text(text="ok")</a2ui>'

    # 12 long evidence items (~1000 chars each = ~12,000 chars total > 6,000 cap).
    # Item ev_11 is cited in answer_text so it must be prioritized ahead of uncited items.
    evidence = [
        {"evidence_id": f"ev_{i}", "page_num": i + 1, "quote": f"quote-{i}-" + ("x" * 1400)}
        for i in range(12)
    ]
    ctx = SkillRunContext(
        surface_kind="single",
        session_key="doc1",
        user_question="Q" * 3000,
        answer_text="See [ev_11] for the core result. " + ("A" * 8000),
        focus_hint="F" * 500,
        evidence=evidence,
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 20},
        default_doc_id="doc1",
        surface_id="msg_bounds",
    )
    res = await run_post_answer_skill(skill, ctx, stream_fn=fake_stream)
    assert res.status == "ok"

    user_msg = captured["user"]
    q_section = user_msg.split("[User Question]\n", 1)[1].split("\n\n[Skill Focus]", 1)[0]
    f_section = user_msg.split("[Skill Focus]\n", 1)[1].split("\n\n[Assistant Answer", 1)[0]
    a_section = user_msg.split("[Assistant Answer (already shown to the user)]\n", 1)[1].split("\n\n[Supporting Evidence]", 1)[0]
    ev_section = user_msg.split("[Supporting Evidence]\n", 1)[1].split("\n\nOutput ONLY ONE", 1)[0]

    assert len(q_section) == 1500
    assert len(f_section) == 240
    assert len(a_section) == 6000
    assert len(ev_section) <= 6000
    # Cited evidence ev_11 was prioritized first and its quote truncated to <= 1000 chars
    first_ev_line = ev_section.splitlines()[0]
    assert first_ev_line.startswith("[ev_11] Page 12: quote-11-")
    assert len(first_ev_line.split(": ", 1)[1]) <= 1000


@pytest.mark.asyncio
async def test_run_post_answer_skill_logs_warning_on_failure_and_timeout(caplog):
    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    ctx = SkillRunContext(
        surface_kind="single",
        session_key="doc1",
        user_question="q",
        answer_text="a",
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 1},
        surface_id="msg_1",
    )

    async def no_block(*_a, **_kw):
        yield "Just plain text without tags"

    with caplog.at_level(logging.WARNING):
        res1 = await run_post_answer_skill(skill, ctx, stream_fn=no_block)
    assert res1.status == "failed" and res1.failure_reason == "no_a2ui_block"
    assert any("no_a2ui_block" in r.message for r in caplog.records)

    async def slow_stream(*_a, **_kw):
        await asyncio.sleep(5)
        yield "<a2ui>root = Text('late')</a2ui>"

    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res2 = await run_post_answer_skill(skill, ctx, stream_fn=slow_stream, timeout_seconds=0.05)
    assert res2.status == "failed" and res2.failure_reason == "timeout_or_error"
    assert any("a2ui" in r.message.lower() and "timeout_or_error" in r.message for r in caplog.records)

    async def broken_stream(*_a, **_kw):
        raise RuntimeError("provider unavailable")
        yield ""  # pragma: no cover

    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res3 = await run_post_answer_skill(skill, ctx, stream_fn=broken_stream)
    assert res3.status == "failed" and res3.failure_reason == "timeout_or_error"
    assert any("timeout_or_error" in r.message for r in caplog.records)

    async def bad_dsl_stream(*_a, **_kw):
        yield "<a2ui>not valid dsl {{{</a2ui>"

    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res4 = await run_post_answer_skill(skill, ctx, stream_fn=bad_dsl_stream)
    assert res4.status == "failed" and res4.failure_reason == "parse_failed"
    assert any("parse_failed" in r.message for r in caplog.records)

    async def rejected_widget_stream(*_a, **_kw):
        yield '<a2ui>root = UnknownWidget(title="bad")</a2ui>'

    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res5 = await run_post_answer_skill(skill, ctx, stream_fn=rejected_widget_stream)
    assert res5.status == "failed" and res5.failure_reason == "validation_rejected"
    assert any("validation_rejected" in r.message for r in caplog.records)


@pytest.mark.asyncio
async def test_run_post_answer_skill_catches_prompt_setup_errors(monkeypatch, caplog):
    import services.skill_harness as skill_harness

    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    ctx = SkillRunContext(
        surface_kind="single",
        session_key="doc1",
        user_question="Draw encoder",
        answer_text="Encoder answer.",
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 1},
        surface_id="msg_missing_skill",
    )

    def broken_prompt(*_args, **_kwargs):
        raise FileNotFoundError("missing SKILL.md")

    monkeypatch.setattr(skill_harness, "render_a2ui_skill_prompt", broken_prompt)

    with caplog.at_level(logging.WARNING):
        res = await run_post_answer_skill(skill, ctx)

    assert res.skill_name == "a2ui"
    assert res.status == "failed"
    assert res.failure_reason == "timeout_or_error"
    assert res.ui_surface is None
    assert any(
        "timeout_or_error" in rec.message and "FileNotFoundError" in rec.message
        for rec in caplog.records
    )


@pytest.mark.asyncio
async def test_run_post_answer_skill_skips_unknown_skill_without_raising(tmp_path):
    other = SkillDefinition(
        name="custom_future",
        description="Future skill.",
        mode="post_answer",
        surfaces=("single",),
        user_invocable=True,
        setting_flag=None,
        body="Future body",
        path=tmp_path / "SKILL.md",
    )
    ctx = SkillRunContext(
        surface_kind="single",
        session_key="doc1",
        user_question="q",
        answer_text="a",
    )
    res = await run_post_answer_skill(other, ctx)
    assert res.skill_name == "custom_future"
    assert res.status == "skipped"


def test_get_skills_endpoint_returns_user_invocable_skills(test_client):
    res = test_client.get("/api/skills")
    assert res.status_code == 200
    skills = res.json()["skills"]
    assert any(
        s["name"] == "a2ui"
        and s["user_invocable"] is True
        and s["setting_flag"] == "enable_ui"
        and s["surfaces"] == ["single", "compare", "graph"]
        and isinstance(s["description"], str) and s["description"]
        for s in skills
    )


def test_get_skills_endpoint_filters_non_invocable_and_requires_auth(test_client, tmp_path, monkeypatch):
    (tmp_path / "visible").mkdir()
    (tmp_path / "visible" / "SKILL.md").write_text(
        "---\nname: visible\ndescription: User visible.\nuser_invocable: true\nsurfaces: [single]\n---\nBody\n",
        encoding="utf-8",
    )
    (tmp_path / "hidden").mkdir()
    (tmp_path / "hidden" / "SKILL.md").write_text(
        "---\nname: hidden\ndescription: Hidden skill.\nuser_invocable: false\nsurfaces: [single]\n---\nBody\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("EASYPAPER_SKILLS_DIR", str(tmp_path))

    res = test_client.get("/api/skills")
    assert res.status_code == 200
    names = [s["name"] for s in res.json()["skills"]]
    assert names == ["visible"]

    # Verify /api/skills is wired with get_current_user dependency
    from main import app
    from services.auth import get_current_user

    skill_routes = [r for r in app.routes if getattr(r, "path", None) == "/api/skills"]
    assert len(skill_routes) == 1
    dep_calls = {dep.call for dep in skill_routes[0].dependant.dependencies}
    assert get_current_user in dep_calls


def test_ephemeral_a2ui_prompt_pins_answer_language():
    from services.skill_harness import _build_a2ui_ephemeral_user_prompt
    from services.skill_registry import render_a2ui_skill_prompt

    sys_prompt = render_a2ui_skill_prompt("single", ephemeral=True)
    for token in ("titles", "labels", "captions", "[Assistant Answer]", "[User Question]"):
        assert token in sys_prompt

    ctx = SkillRunContext(
        surface_kind="single",
        session_key="doc1",
        user_question="エンコーダ構造を説明してください",
        answer_text="エンコーダは複数の層で構成されています。",
        surface_id="msg_1",
    )
    user_prompt = _build_a2ui_ephemeral_user_prompt(ctx)
    for token in ("titles", "labels", "captions", "[Assistant Answer]", "[User Question]"):
        assert token in user_prompt

    ctx_with_lang = SkillRunContext(
        surface_kind="single",
        session_key="doc1",
        user_question=BARE_SKILL_DEFAULT_PROMPT,
        answer_text="概要です。",
        surface_id="msg_2",
        output_language="ja",
    )
    assert "Japanese (ja)" in _build_a2ui_ephemeral_user_prompt(ctx_with_lang)
    assert "Japanese (ja)" in render_a2ui_skill_prompt("single", ephemeral=True, output_language="ja")
    assert "Japanese (ja)" in render_a2ui_skill_prompt(
        "single", ephemeral=True, allow_sandbox_visual=True, output_language="ja"
    )


@pytest.mark.asyncio
async def test_run_post_answer_skill_html_first_compiles_visual_and_supports_dsl_fallback_and_policy():
    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    seen = {}

    async def fake_html_stream(system_prompt, history_messages, **_kw):
        seen["system"] = system_prompt
        seen["user"] = history_messages[-1]["content"]
        yield (
            '<visual title="Multi-Head Attention" caption="Parallel heads" height="320">\n'
            "<style>.wrap { display: grid; gap: 8px; }</style>\n"
            '<div class="wrap"><svg viewBox="0 0 320 120"><rect width="320" height="120" rx="8"/></svg>'
            '<button class="ep-cite" data-ep-page="4">p. 4</button></div>\n'
            "</visual>"
        )

    ctx_allowed = SkillRunContext(
        surface_kind="single",
        session_key="conv_html_1",
        user_question="Draw Multi-Head Attention",
        answer_text="MHA projects Q, K, V in parallel.",
        focus_hint="MHA diagram",
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 10},
        default_doc_id="doc1",
        allow_sandbox_visual=True,
        surface_id="msg_html_1",
        output_language="ko",
    )
    res_html = await run_post_answer_skill(skill, ctx_allowed, stream_fn=fake_html_stream)
    assert res_html.status == "ok" and res_html.ui_surface is not None
    assert res_html.ui_surface["components"][0]["type"] == "SandboxVisual"
    assert res_html.ui_surface["components"][0]["title"] == "Multi-Head Attention"
    assert "<visual" in seen["system"]
    assert "Output ONLY ONE" in seen["user"]
    assert "<visual" in seen["user"]
    assert "Korean (ko)" in seen["user"]

    # Fallback: when allow_sandbox_visual=True but model emits <a2ui> DSL, still compiles cleanly
    async def fake_dsl_fallback(*_a, **_kw):
        yield (
            "<a2ui>\n"
            'root = ArchitectureDiagram(title="Net", direction="BT", '
            'nodes=[{id:"a", label:"In", kind:"input", page_num:1}, {id:"b", label:"Out", kind:"output"}], '
            'edges=[{from:"a", to:"b"}])\n'
            "</a2ui>"
        )

    res_dsl = await run_post_answer_skill(skill, ctx_allowed, stream_fn=fake_dsl_fallback)
    assert res_dsl.status == "ok" and res_dsl.ui_surface is not None
    assert res_dsl.ui_surface["components"][0]["type"] == "ArchitectureDiagram"

    # Security: unsafe external script inside <visual> rejected
    async def fake_unsafe_html(*_a, **_kw):
        yield '<visual title="Bad"><script src="https://evil.test/x.js"></script><div>x</div></visual>'

    res_bad = await run_post_answer_skill(skill, ctx_allowed, stream_fn=fake_unsafe_html)
    assert res_bad.status == "failed" and res_bad.failure_reason == "validation_rejected"

    # Policy: allow_sandbox_visual=False (e.g., local_only) must NOT accept raw <visual> HTML
    ctx_blocked = SkillRunContext(
        surface_kind="single",
        session_key="conv_local_1",
        user_question="Draw Multi-Head Attention",
        answer_text="MHA projects Q, K, V.",
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 10},
        default_doc_id="doc1",
        allow_sandbox_visual=False,
        surface_id="msg_local_1",
    )
    res_blocked = await run_post_answer_skill(skill, ctx_blocked, stream_fn=fake_html_stream)
    assert res_blocked.status == "failed" and res_blocked.failure_reason == "no_a2ui_block"


async def _run_in_format(visual_format, reply, *, allow_sandbox_visual=True):
    """Run the skill in one format; return the result and the prompts the model saw."""
    seen = {}

    async def fake_stream(system_prompt, history_messages, **_kw):
        seen.update(system=system_prompt, user=history_messages[-1]["content"])
        yield reply

    ctx = SkillRunContext(
        surface_kind="single",
        session_key="conv_format",
        user_question="Show the heads",
        answer_text="There are 8 heads.",
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 5},
        default_doc_id="doc1",
        allow_sandbox_visual=allow_sandbox_visual,
        visual_format=visual_format,
    )
    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    return await run_post_answer_skill(skill, ctx, stream_fn=fake_stream), seen


_WIDGET_REPLY = '<a2ui>\nroot = Metric(label="Heads", value="8", page_num=1)\n</a2ui>'
_HTML_REPLY = '<visual title="Heads"><div class="ep-card">8 heads</div></visual>'


@pytest.mark.asyncio
async def test_a2ui_format_neither_offers_nor_accepts_html():
    res, seen = await _run_in_format("a2ui", _HTML_REPLY)
    assert "<visual" not in seen["system"] + seen["user"]
    assert res.status == "failed" and res.failure_reason == "no_a2ui_block"

    res, _ = await _run_in_format("a2ui", _WIDGET_REPLY)
    assert res.ui_surface["components"][0]["type"] == "Metric"


@pytest.mark.asyncio
async def test_sandbox_format_asks_for_html_unless_the_sandbox_is_not_allowed():
    res, seen = await _run_in_format("sandbox", _HTML_REPLY)
    assert seen["user"].endswith("The user chose HTML: output the `<visual>` block, never `<a2ui>`.")
    assert res.ui_surface["components"][0]["type"] == "SandboxVisual"

    res, seen = await _run_in_format("sandbox", _WIDGET_REPLY, allow_sandbox_visual=False)
    assert "<visual" not in seen["system"] + seen["user"]
    assert res.ui_surface["components"][0]["type"] == "Metric"


@pytest.mark.asyncio
async def test_auto_format_takes_either_and_follows_a_format_named_in_the_question():
    res, seen = await _run_in_format("auto", _HTML_REPLY)
    assert "If [User Question] asks for a format by name" in seen["user"]
    assert "The user chose HTML" not in seen["user"]
    assert res.ui_surface["components"][0]["type"] == "SandboxVisual"

    res, _ = await _run_in_format("auto", _WIDGET_REPLY)
    assert res.ui_surface["components"][0]["type"] == "Metric"


def test_detect_a2ui_visual_intent_matches_explicit_requests_and_blocks_false_positives():
    # Positive Korean & English explicit visualization requests
    for prompt in [
        "이 논문 모델 구조를 그림으로 그려줘",
        "RoPE 회전 원리를 시각화해줘",
        "FlashAttention 메모리 계층 도식화해줘",
        "KV-Cache 시뮬레이터 만들어줘",
        "두 논문 차이점 비교표로 정리해줘",
        "핵심 내용 퀴즈 내줘",
        "Draw the Transformer encoder architecture",
        "Visualize how RoPE preserves relative position",
        "Plot the softmax temperature curve",
        "Make an interactive calculator for KV cache memory",
        "Quiz me on section 3",
    ]:
        assert detect_a2ui_visual_intent(prompt), f"Expected visual intent match for: {prompt!r}"

    # Opt-out guards
    assert detect_a2ui_visual_intent("그림 없이 텍스트로만 모델 구조 설명해줘") == ""
    assert detect_a2ui_visual_intent("Explain the architecture without a diagram, text only") == ""

    # Plain factual / reading questions must NOT trigger false positives
    for plain in [
        "이 논문 요약해줘",
        "Figure 3에서 정확도가 몇 퍼센트야?",
        "3페이지 그림 설명해줘",
        "Explain the diagram on page 3",
        "What is the plot of Chapter 2?",
        "이 논문에서 사용한 데이터셋은 뭐야?",
    ]:
        assert detect_a2ui_visual_intent(plain) == "", f"Unexpected false positive for: {plain!r}"

    # Quoted paper passage mentioning "diagram" / "chart" must NOT trigger on a plain question
    quoted = (
        "[인용된 본문 내용 (Page 3)]\n"
        "Figure 2 shows the architecture diagram and flowchart.\n\n"
        "[질문]:\n이 문장이 무슨 뜻이야?"
    )
    assert detect_a2ui_visual_intent(quoted) == ""

    quoted_visual = (
        "[인용된 본문 내용 (Page 3)]\n"
        "Multi-head attention projects Q, K, V.\n\n"
        "[질문]:\n이 부분을 구조도로 그려줘"
    )
    assert detect_a2ui_visual_intent(quoted_visual) == "이 부분을 구조도로 그려줘"


def test_unclosed_eof_skill_marker_is_recovered_and_stripped_in_batch_and_stream():
    skills = list_enabled_skills("single", {"enable_ui": True})
    raw = "RoPE 설명 본문입니다.\n<<<SKILL:a2ui|RoPE 회전 시각화】【。"
    cleaned, invs = extract_skill_invocations(raw, skills)
    assert cleaned == "RoPE 설명 본문입니다."
    assert len(invs) == 1
    assert invs[0].name == "a2ui"
    assert invs[0].focus == "RoPE 회전 시각화"

    flt = SkillMarkerStreamFilter(skills)
    out = "".join(flt.feed(ch) for ch in raw)
    tail, stream_invs = flt.finish()
    assert (out + tail).strip() == "RoPE 설명 본문입니다."
    assert "<<<SKILL:" not in (out + tail)
    assert len(stream_invs) == 1
    assert stream_invs[0].name == "a2ui"
    assert stream_invs[0].focus == "RoPE 회전 시각화"


