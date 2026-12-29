"""services/llm_client.py의 stream_translation() 프롬프트 구성 테스트.

번역은 페이지마다 독립 호출이다. 세션에 기대지 않으므로 수식/표/참고문헌 제외
옵션을 포함한 전체 규칙이 매 페이지 프롬프트에 들어가야 하고, 문서 개요와 이
페이지 용어집은 캐시된 briefing에서 가져와 함께 보낸다.
"""

import json

import pytest

import services.llm_client as llm_client


@pytest.fixture()
def capture_antigravity_prompt(monkeypatch, isolated_dirs):
    """stream_antigravity를 대체해 전달된 (prompt, session_id)를 캡처한다."""
    captured = []

    async def fake_stream_antigravity(prompt, model=None, session_id=None, fresh_prompt=None):
        captured.append((prompt, session_id))
        yield "번역결과"

    monkeypatch.setattr(llm_client, "stream_antigravity", fake_stream_antigravity)
    monkeypatch.setattr(llm_client, "get_trans_provider", lambda: "antigravity")
    monkeypatch.setattr(llm_client, "get_trans_model", lambda: "gemini")
    return captured


async def _drain(agen):
    async for _ in agen:
        pass


def _save_briefing(doc_id, target_lang="ko", **extra):
    from services.library import save_page_insight
    briefing = {
        "schema_version": 3, "headline": "희소 어텐션으로 긴 문맥을 처리한다",
        "sections": [
            {"id": "research_question", "title": "연구 문제", "kind": "prose", "content": "긴 입력의 비용 [p.2]", "items": []},
            {"id": "review", "title": "확인", "kind": "quiz", "content": "", "items": [{"question": "왜 희소한가?", "answer": "비용"}]},
            {"id": "related_papers", "title": "관련 논문", "kind": "citation_graph", "content": "", "items": ["Longformer"]},
        ],
        "glossary": [
            {"source": "attention", "target": "어텐션"},
            {"source": "AI", "target": "인공지능"},
            {"source": "注意機構", "target": "주의 메커니즘"},
        ],
        **extra,
    }
    save_page_insight(doc_id, 0, "adaptive_briefing_v3", json.dumps(briefing, ensure_ascii=False),
                      suffix=f"adaptive-briefing-v4:auto:{target_lang}:research_paper")


@pytest.mark.asyncio
@pytest.mark.parametrize("page_num", [1, 3])
async def test_every_page_sends_full_rules_in_the_translation_session(capture_antigravity_prompt, page_num):
    await _drain(llm_client.stream_translation(
        text="[S0] Some table content here.", ignore_math=True, ignore_table=True, ignore_refs=True,
        session_id="sess-1", page_num=page_num,
    ))
    prompt, session_id = capture_antigravity_prompt[0]
    assert "Omit tables completely" in prompt and "never emit Markdown tables" in prompt
    assert "Omit mathematical expressions" in prompt
    assert "Omit reference lists and footnotes" in prompt
    assert "Maintain all previously supplied rules" not in prompt
    assert session_id == llm_client.translation_session_id("sess-1") == "sess-1/translation"
    assert llm_client.get_ai_session_meta("sess-1") is None  # 채팅 세션은 건드리지 않는다


@pytest.mark.asyncio
async def test_table_rule_follows_the_option(capture_antigravity_prompt):
    await _drain(llm_client.stream_translation(
        text="[S0] Some table content here.", ignore_table=False, session_id="sess-1", page_num=3,
    ))
    assert "Omit tables completely" not in capture_antigravity_prompt[0][0]


@pytest.mark.asyncio
async def test_custom_template_used_on_every_page(tmp_path, monkeypatch, capture_antigravity_prompt):
    import config
    monkeypatch.setattr(config, "PROMPT_FILE", str(tmp_path / "prompt.txt"))
    template = "  Keep original terminology.\n{{TEXT}}  "
    config.save_prompt_editor(template, '{"mode":"advanced"}')
    await _drain(llm_client.stream_translation(text="Example", session_id="s", page_num=2))
    assert capture_antigravity_prompt[0][0] == "  Keep original terminology.\nExample  "
    assert config.get_translation_prompt_editor() == '{"mode":"advanced"}'


@pytest.mark.asyncio
async def test_profile_and_page_glossary_ride_on_the_prompt(capture_antigravity_prompt):
    _save_briefing("doc-g")
    await _drain(llm_client.stream_translation(
        text="[S0] Self-attention, as she said, is cheap. 注意機構は重要だ。",
        session_id="doc-g", page_num=4, prev_context="앞 페이지 번역",
    ))
    prompt = capture_antigravity_prompt[0][0]
    assert "희소 어텐션으로 긴 문맥을 처리한다" in prompt and "연구 문제: 긴 입력의 비용" in prompt
    assert "Longformer" not in prompt  # 관련 논문 목록은 번역 배경으로 쓸모없다.
    assert "왜 희소한가" not in prompt and "[p.2]" not in prompt  # 확인 질문과 근거 페이지도 마찬가지다.
    assert "attention → 어텐션" in prompt
    assert "注意機構 → 주의 메커니즘" in prompt  # CJK는 앞뒤 글자와 붙어 있어도 찾는다.
    assert "AI → 인공지능" not in prompt  # "said" 속 "ai"는 용어가 아니다.
    assert prompt.index("Document overview") < prompt.index("Glossary") < prompt.index("Previous translated context")


@pytest.mark.asyncio
async def test_glossary_needs_a_briefing_in_the_target_language(capture_antigravity_prompt):
    _save_briefing("doc-ja", target_lang="ja")
    await _drain(llm_client.stream_translation(text="[S0] attention.", session_id="doc-ja", target_lang="ko"))
    prompt = capture_antigravity_prompt[0][0]
    assert "Document overview" in prompt  # 개요는 다른 언어 briefing이라도 배경으로 쓴다.
    assert "Glossary" not in prompt


@pytest.mark.asyncio
async def test_no_briefing_means_no_profile_or_glossary(capture_antigravity_prompt):
    await _drain(llm_client.stream_translation(text="[S0] attention.", session_id="doc-none"))
    prompt = capture_antigravity_prompt[0][0]
    assert "Document overview" not in prompt and "Glossary" not in prompt


@pytest.mark.asyncio
async def test_profile_prefers_the_target_language_briefing(capture_antigravity_prompt):
    _save_briefing("doc-2", target_lang="ko", headline="KO-HEADLINE")
    _save_briefing("doc-2", target_lang="ja", headline="JA-HEADLINE")  # 더 최근 것
    await _drain(llm_client.stream_translation(text="[S0] attention.", session_id="doc-2", target_lang="ko"))
    prompt = capture_antigravity_prompt[0][0]
    assert "KO-HEADLINE" in prompt and "JA-HEADLINE" not in prompt


@pytest.mark.asyncio
async def test_translation_session_rotates_by_size(isolated_dirs, monkeypatch):
    from services import library
    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    seen = []

    async def fake_claude(prompt, model=None, session_id=None, **_kwargs):
        seen.append(session_id)
        yield "번역"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude)
    session = llm_client.translation_session_id("doc-r")
    await _drain(llm_client._stream_translation(text="[S0] Body.", session_id="doc-r", provider_override="claude_code"))
    first = llm_client.get_provider_session_meta(session, "claude_code")["sent_chars"]
    assert first > len("번역")
    monkeypatch.setattr(llm_client, "_ROTATE_TRANSLATION_CHARS", first + 10)
    await _drain(llm_client._stream_translation(text="[S0] Body.", session_id="doc-r", provider_override="claude_code"))
    assert llm_client._session_generation(session) == 0  # 한도 안: 같은 세션
    await _drain(llm_client._stream_translation(text="[S0] Body.", session_id="doc-r", provider_override="claude_code"))
    assert llm_client._session_generation(session) == 1  # 한도 초과: 새 세션
    assert llm_client.get_provider_session_meta(session, "claude_code")["sent_chars"] == first
    assert seen == [session] * 3


@pytest.mark.asyncio
async def test_later_pages_in_the_session_get_a_short_prompt(isolated_dirs, monkeypatch):
    _save_briefing("doc-s")
    calls = []

    async def fake_claude(prompt, model=None, session_id=None, fresh_prompt=None, **_kwargs):
        calls.append((prompt, fresh_prompt))
        yield "번역"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude)
    for _ in range(2):
        await _drain(llm_client._stream_translation(
            text="[S0] attention is cheap.", session_id="doc-s", ignore_table=True,
            prev_context="앞 페이지 번역", provider_override="claude_code",
        ))
    (first, first_fresh), (second, second_fresh) = calls
    assert first_fresh is None and "Document overview" in first and "앞 페이지 번역" in first
    assert "Maintain all previously supplied rules" in second
    assert "Omit tables completely" in second and "attention → 어텐션" in second
    assert "Document overview" not in second and "앞 페이지 번역" not in second
    assert second_fresh == first  # 대화가 사라졌으면 전체 프롬프트로 다시 시작한다


@pytest.mark.asyncio
async def test_lab_mode_always_sends_the_full_translation_prompt(isolated_dirs, monkeypatch):
    import services.lab as lab
    llm_client._add_sent_chars(llm_client.translation_session_id("doc-l"), "claude_code", 500)
    real_settings = lab.settings
    monkeypatch.setattr(lab, "settings", lambda: {**real_settings(), "enabled": True})
    prompts = []

    async def fake_claude(prompt, model=None, session_id=None, **_kwargs):
        prompts.append(prompt)
        yield "번역"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude)
    await _drain(llm_client._stream_translation(
        text="[S0] Body.", session_id="doc-l", provider_override="claude_code", model_override="haiku",
    ))
    assert "Maintain all previously supplied rules" not in prompts[0]
