"""services/llm_client.py의 stream_translation() 프롬프트 구성 테스트.

세션이 지속되는 provider(antigravity/claude_code/codex)는 매 페이지마다 규칙
전문을 다시 보내지 않고, 5페이지에 한 번만 리마인드하는 "짧은 프롬프트"를
쓴다. 이때 수식/표/참고문헌 제외 옵션까지 "앞서 안내한 규칙을 유지하라"는
말에만 의존하면 세션이 길어질수록 모델이 잊어버려 표가 번역 결과에 섞여
들어오는 문제가 있었다 - 이를 방지하기 위해 이 옵션들만큼은 짧은 프롬프트
에도 매번 명시적으로 재포함되는지 검증한다.
"""

import pytest

import services.llm_client as llm_client


@pytest.fixture()
def capture_antigravity_prompt(monkeypatch, tmp_path):
    """stream_antigravity가 실제로 외부 CLI를 호출하지 않도록 대체하고,
    전달된 prompt를 캡처해 반환하는 리스트를 제공한다. "sess-1" 세션은 이미
    전체 번역 규칙을 받은 상태(translation_rules_sent)로 시작한다."""
    import config
    monkeypatch.setattr(config, "LIBRARY_DIR", str(tmp_path / "library"))
    llm_client.save_provider_session_meta(llm_client.reading_session_id("sess-1"), "antigravity", "conv-1")
    llm_client._mark_session_flag(
        llm_client.reading_session_id("sess-1"), "antigravity", "translation_rules_sent",
    )
    captured = []

    async def fake_stream_antigravity(prompt, model=None, session_id=None, fresh_prompt=None):
        captured.append(prompt)
        # 실제 streamer처럼 이어 쓸 대화 id를 남긴다.
        llm_client.save_provider_session_meta(session_id, "antigravity", "conv-1")
        yield "번역결과"

    monkeypatch.setattr(llm_client, "stream_antigravity", fake_stream_antigravity)
    monkeypatch.setattr(llm_client, "get_trans_provider", lambda: "antigravity")
    monkeypatch.setattr(llm_client, "get_trans_model", lambda: "gemini")
    return captured


async def _drain(agen):
    async for _ in agen:
        pass


@pytest.mark.asyncio
async def test_short_prompt_reminds_ignore_table(capture_antigravity_prompt):
    await _drain(llm_client.stream_translation(
        text="[S0] Some table content here.",
        ignore_table=True,
        session_id="sess-1",
        page_num=3,  # (3-1) % 5 != 0 이고 1도 아니므로 짧은 프롬프트 경로
    ))
    prompt = capture_antigravity_prompt[0]
    assert "Omit tables completely" in prompt and "never emit Markdown tables" in prompt


@pytest.mark.asyncio
async def test_short_prompt_omits_table_reminder_when_not_ignoring(capture_antigravity_prompt):
    await _drain(llm_client.stream_translation(
        text="[S0] Some table content here.",
        ignore_table=False,
        session_id="sess-1",
        page_num=3,
    ))
    prompt = capture_antigravity_prompt[0]
    assert "Omit tables completely" not in prompt


@pytest.mark.asyncio
async def test_short_prompt_reminds_ignore_math_and_refs(capture_antigravity_prompt):
    await _drain(llm_client.stream_translation(
        text="[S0] Some equation content here.",
        ignore_math=True,
        ignore_table=False,
        ignore_refs=True,
        session_id="sess-1",
        page_num=3,
    ))
    prompt = capture_antigravity_prompt[0]
    assert "Omit mathematical expressions" in prompt
    assert "Omit reference lists and footnotes" in prompt


@pytest.mark.asyncio
async def test_reminder_page_uses_full_prompt_not_short_prompt(capture_antigravity_prompt, monkeypatch):
    """page_num=1(리마인드 페이지)은 짧은 프롬프트 경로를 타지 않고 전체
    규칙이 담긴 프롬프트를 그대로 사용해야 한다."""
    monkeypatch.setattr(llm_client, "get_translation_prompt_template", lambda: (
        "{{LANG_INSTRUCTION}}\n{{STYLE_INSTRUCTION}}\n{{RULES_TEXT}}\n{{CONTEXT_PART}}\n{{TEXT}}\n{{TARGET_LANG}}"
    ))
    await _drain(llm_client.stream_translation(
        text="[S0] Some table content here.",
        ignore_table=True,
        session_id="sess-1",
        page_num=1,
    ))
    prompt = capture_antigravity_prompt[0]
    assert "Maintain all previously supplied rules" not in prompt
    assert "Omit tables completely" in prompt


@pytest.mark.asyncio
async def test_custom_template_used_on_followup_pages(tmp_path, monkeypatch, capture_antigravity_prompt):
    import config
    monkeypatch.setattr(config, "PROMPT_FILE", str(tmp_path / "prompt.txt"))
    template = "  Keep original terminology.\n{{TEXT}}  "
    config.save_prompt_editor(template, '{"mode":"advanced"}')
    await _drain(llm_client.stream_translation(text="Example", session_id="s", page_num=2))
    assert capture_antigravity_prompt == ["  Keep original terminology.\nExample  "]
    assert config.get_translation_prompt_editor() == '{"mode":"advanced"}'


@pytest.mark.asyncio
async def test_fresh_reading_session_gets_full_rules_on_any_page(capture_antigravity_prompt):
    """세션이 전체 규칙을 받은 적 없으면(새 세션·초기화·중간 페이지 재개)
    리마인드 페이지가 아니어도 전체 규칙을 보내고, 그 뒤부터 짧은 프롬프트를 쓴다."""
    for _ in range(2):
        await _drain(llm_client.stream_translation(
            text="[S0] Body.", ignore_table=True, session_id="fresh-doc", page_num=3,
        ))
    first, second = capture_antigravity_prompt
    assert "Maintain all previously supplied rules" not in first
    assert "Maintain all previously supplied rules" in second


@pytest.mark.asyncio
async def test_lab_mode_always_sends_full_rules(capture_antigravity_prompt, monkeypatch):
    """Lab Mode runner(deploy/lab/runner.py)는 session을 쓰지 않아 매 호출이 독립이다.
    앞 페이지 규칙이 남아 있지 않으므로 리마인드 페이지가 아니어도 전체 규칙을 보낸다."""
    import services.lab as lab
    real_settings = lab.settings
    monkeypatch.setattr(lab, "settings", lambda: {**real_settings(), "enabled": True})
    await _drain(llm_client._stream_translation(
        text="[S0] Body.", session_id="sess-1", page_num=3, provider_override="antigravity",
    ))
    assert "Maintain all previously supplied rules" not in capture_antigravity_prompt[0]


@pytest.mark.asyncio
async def test_short_prompt_carries_full_rules_for_a_lost_session(monkeypatch, tmp_path):
    """짧은 프롬프트를 보낼 때는 이어 붙일 대화가 사라진 경우를 대비해 전체
    규칙 프롬프트도 fresh_prompt로 함께 넘긴다."""
    import config
    monkeypatch.setattr(config, "LIBRARY_DIR", str(tmp_path / "library"))
    session = llm_client.reading_session_id("doc")
    llm_client._mark_session_flag(session, "claude_code", "translation_rules_sent")
    calls = []

    async def fake_claude(prompt, model=None, session_id=None, fresh_prompt=None):
        calls.append((prompt, fresh_prompt))
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude)
    await _drain(llm_client._stream_translation(
        text="[S0] Body.", session_id="doc", page_num=3, provider_override="claude_code",
    ))
    short, fresh = calls[0]
    assert "Maintain all previously supplied rules" in short
    assert fresh and "Maintain all previously supplied rules" not in fresh and "[S0] Body." in fresh
