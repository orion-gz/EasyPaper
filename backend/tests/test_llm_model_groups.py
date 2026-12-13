import pytest

import config
import services.llm_client as llm_client


def test_analysis_and_library_settings_fallback_chain(monkeypatch):
    monkeypatch.setattr(config, "TRANS_PROVIDER", "trans-provider")
    monkeypatch.setattr(config, "TRANS_MODEL", "trans-model")
    monkeypatch.setattr(config, "DEFAULT_AI_PROVIDER", "")
    monkeypatch.setattr(config, "DEFAULT_AI_MODEL", "")
    monkeypatch.setattr(config, "CHAT_PROVIDER", "chat-provider")
    monkeypatch.setattr(config, "CHAT_MODEL", "chat-model")
    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "")
    monkeypatch.setattr(config, "LIBRARY_PROVIDER", "")
    monkeypatch.setattr(config, "LIBRARY_MODEL", "")

    assert config.get_default_ai_provider() == "trans-provider"
    assert config.get_default_ai_model() == "trans-model"
    assert config.get_analysis_provider() == "chat-provider"
    assert config.get_analysis_model() == "chat-model"
    assert config.get_library_provider() == "chat-provider"
    assert config.get_library_model() == "chat-model"

    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "analysis-provider")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "analysis-model")
    assert config.get_library_provider() == "analysis-provider"
    assert config.get_library_model() == "analysis-model"


def test_whiteboard_and_paper2code_settings_fallback_and_override(monkeypatch):
    monkeypatch.setattr(config, "CHAT_PROVIDER", "chat-provider")
    monkeypatch.setattr(config, "CHAT_MODEL", "chat-model")
    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "analysis-provider")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "analysis-model")
    monkeypatch.setattr(config, "WHITEBOARD_PROVIDER", "")
    monkeypatch.setattr(config, "WHITEBOARD_MODEL", "")
    monkeypatch.setattr(config, "PAPER2CODE_PROVIDER", "")
    monkeypatch.setattr(config, "PAPER2CODE_MODEL", "")

    assert config.get_whiteboard_provider() == "chat-provider"
    assert config.get_whiteboard_model() == "chat-model"
    assert config.get_paper2code_provider() == "analysis-provider"
    assert config.get_paper2code_model() == "analysis-model"

    monkeypatch.setattr(config, "WHITEBOARD_PROVIDER", "claude_code")
    monkeypatch.setattr(config, "WHITEBOARD_MODEL", "sonnet|high")
    monkeypatch.setattr(config, "PAPER2CODE_PROVIDER", "codex")
    monkeypatch.setattr(config, "PAPER2CODE_MODEL", "gpt-5.4|high")

    assert config.get_whiteboard_provider() == "claude_code"
    assert config.get_whiteboard_model() == "sonnet|high"
    assert config.get_paper2code_provider() == "codex"
    assert config.get_paper2code_model() == "gpt-5.4|high"


def test_ai_panel_conversations_use_the_chat_provider(monkeypatch):
    from services import processing_policy
    monkeypatch.setattr(config, "get_chat_provider", lambda: "chat-provider")
    monkeypatch.setattr(config, "get_whiteboard_provider", lambda: "whiteboard-provider")
    monkeypatch.setattr(config, "get_paper2code_provider", lambda: "paper2code-provider")

    assert processing_policy.provider_for_operation("graph_chat") == "chat-provider"
    assert processing_policy.provider_for_operation("whiteboard") == "whiteboard-provider"
    assert processing_policy.provider_for_operation("paper2code") == "paper2code-provider"


@pytest.mark.asyncio
async def test_stream_chat_selects_chat_and_whiteboard_model_groups(monkeypatch):
    seen = []

    async def fake_stream_openai(messages, model=None, temperature=0.5):
        seen.append(("openai", model))
        yield "ok-openai"

    async def fake_stream_gemini(messages, model=None, temperature=0.5, image_b64=None):
        seen.append(("gemini", model))
        yield "ok-gemini"

    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "openai")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "gpt-5.4")
    monkeypatch.setattr(llm_client, "get_whiteboard_provider", lambda: "gemini")
    monkeypatch.setattr(llm_client, "get_whiteboard_model", lambda: "gemini-4-neon")
    monkeypatch.setattr(llm_client, "stream_openai", fake_stream_openai)
    monkeypatch.setattr(llm_client, "stream_gemini", fake_stream_gemini)

    chat_tokens = [tok async for tok in llm_client.stream_chat("sys", [{"role": "user", "content": "hi"}], usage_label="graph")]
    wb_tokens = [tok async for tok in llm_client.stream_chat("sys", [{"role": "user", "content": "hi"}], config_group="whiteboard")]

    assert chat_tokens == ["ok-openai"]
    assert wb_tokens == ["ok-gemini"]
    assert seen == [("openai", "gpt-5.4"), ("gemini", "gemini-4-neon")]
    with pytest.raises(ValueError):
        [tok async for tok in llm_client.stream_chat("sys", [{"role": "user", "content": "hi"}], config_group="graph")]


@pytest.mark.asyncio
async def test_json_features_select_their_model_group(monkeypatch):
    calls = []

    async def fake_json_call(prompt, **kwargs):
        calls.append(kwargs["config_group"])
        return []

    monkeypatch.setattr(llm_client, "_llm_json_array_with_retry", fake_json_call)

    await llm_client.extract_paper_concepts("title", "text")
    await llm_client.match_question_to_concepts("question", ["concept"])
    await llm_client.find_similar_concepts(["new"], ["existing"])
    await llm_client.score_paper_concept_relevance("title", "text", ["concept"])
    await llm_client.generate_reading_recommendations(["title"], ["category"])
    await llm_client.generate_dashboard_insights({})

    assert calls == [
        "analysis",
        "chat",
        "library",
        "library",
        "library",
        "library",
    ]
