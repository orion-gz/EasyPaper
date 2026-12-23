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

    monkeypatch.setattr(llm_client, "get_analysis_provider", lambda: "openai")
    monkeypatch.setattr(llm_client, "get_analysis_model", lambda: "analysis-model")
    [tok async for tok in llm_client.stream_chat("sys", [{"role": "user", "content": "hi"}], config_group="analysis")]

    assert chat_tokens == ["ok-openai"]
    assert wb_tokens == ["ok-gemini"]
    assert seen == [("openai", "gpt-5.4"), ("gemini", "gemini-4-neon"), ("openai", "analysis-model")]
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


def test_figure_settings_fallback_override_and_data_transfer(monkeypatch):
    from services import data_transfer

    monkeypatch.setattr(config, "CHAT_PROVIDER", "chat-provider")
    monkeypatch.setattr(config, "CHAT_MODEL", "chat-model")
    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "")
    monkeypatch.setattr(config, "FIGURE_PROVIDER", "")
    monkeypatch.setattr(config, "FIGURE_MODEL", "")

    assert config.get_figure_provider() == "chat-provider"
    assert config.get_figure_model() == "chat-model"

    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "gemini")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "gemini-2.5-flash")
    assert config.get_figure_provider() == "gemini"
    assert config.get_figure_model() == "gemini-2.5-flash"

    monkeypatch.setattr(config, "FIGURE_PROVIDER", "openai")
    monkeypatch.setattr(config, "FIGURE_MODEL", "gpt-4o-mini")
    assert config.get_figure_provider() == "openai"
    assert config.get_figure_model() == "gpt-4o-mini"
    assert "figure_provider" in data_transfer.SYSTEM_KEYS
    assert "figure_model" in data_transfer.SYSTEM_KEYS


def test_system_settings_api_round_trips_figure_provider_and_validates(test_client, monkeypatch):
    import routers.auth as auth_router

    saved = {}

    async def healthy():
        return {"available_models": []}

    monkeypatch.setattr(auth_router, "check_ollama_health", healthy)
    monkeypatch.setattr(config, "_write_settings", lambda data: saved.update(data))
    monkeypatch.setattr(config, "FIGURE_PROVIDER", "")
    monkeypatch.setattr(config, "FIGURE_MODEL", "")

    payload = {
        "ollama_host": "http://localhost:11434",
        "trans_provider": "ollama",
        "trans_model": "gemma4:e4b",
        "chat_provider": "ollama",
        "chat_model": "gemma4:e4b",
        "figure_provider": "gemini",
        "figure_model": "gemini-2.5-flash",
    }
    post_resp = test_client.post("/api/settings/system", json=payload)
    assert post_resp.status_code == 200, post_resp.text
    assert saved["FIGURE_PROVIDER"] == "gemini"
    assert saved["FIGURE_MODEL"] == "gemini-2.5-flash"

    get_resp = test_client.get("/api/settings/system")
    assert get_resp.status_code == 200
    assert get_resp.json()["figure_provider"] == "gemini"
    assert get_resp.json()["figure_model"] == "gemini-2.5-flash"

    bad_resp = test_client.post(
        "/api/settings/system",
        json={**payload, "figure_provider": "invalid_provider"},
    )
    assert bad_resp.status_code == 400


@pytest.mark.asyncio
async def test_stream_chat_selects_figure_group_and_forwards_effort(monkeypatch):
    seen = []

    async def fake_stream_claude(messages, model=None, temperature=0.5, cache_prompt=False, effort_override=None):
        seen.append(("claude", model, cache_prompt, effort_override))
        yield "explained-claude"

    async def fake_stream_codex(prompt, model=None, session_id=None, is_chat=False, fresh_prompt=None, image_path=None, effort_override=None):
        seen.append(("codex", model, llm_client.is_ephemeral_session(session_id), effort_override))
        yield "explained-codex"

    monkeypatch.setattr(llm_client, "get_figure_provider", lambda: "claude")
    monkeypatch.setattr(llm_client, "get_figure_model", lambda: "claude-haiku-4-5")
    monkeypatch.setattr(llm_client, "stream_claude", fake_stream_claude)

    tokens = [
        tok async for tok in llm_client.stream_chat(
            "sys",
            [{"role": "user", "content": "explain"}],
            session_id=llm_client.ephemeral_session_id("doc-1"),
            config_group="figure",
            usage_label="figure_explanation",
            effort_override="low",
        )
    ]
    assert tokens == ["explained-claude"]

    monkeypatch.setattr(llm_client, "get_figure_provider", lambda: "codex")
    monkeypatch.setattr(llm_client, "get_figure_model", lambda: "gpt-5.4-mini")
    monkeypatch.setattr(llm_client, "stream_codex", fake_stream_codex)

    codex_tokens = [
        tok async for tok in llm_client.stream_chat(
            "sys",
            [{"role": "user", "content": "explain"}],
            session_id=llm_client.ephemeral_session_id("doc-1"),
            config_group="figure",
            usage_label="figure_explanation",
            effort_override="low",
        )
    ]
    assert codex_tokens == ["explained-codex"]
    assert seen == [
        ("claude", "claude-haiku-4-5", False, "low"),
        ("codex", "gpt-5.4-mini", True, "low"),
    ]


