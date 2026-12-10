import asyncio
import json
import uuid

import httpx
import pytest

import config
from services import llm_client


def test_normalize_effort():
    assert llm_client.normalize_effort("Low") == "low"
    assert llm_client.normalize_effort("medium") == "medium"
    assert llm_client.normalize_effort("High") == "high"
    assert llm_client.normalize_effort("xHigh") == "xhigh"
    assert llm_client.normalize_effort(" MAX ") == "max"
    assert llm_client.normalize_effort("ultra") == "ultra"
    assert llm_client.normalize_effort("") is None
    assert llm_client.normalize_effort("   ") is None
    assert llm_client.normalize_effort(None) is None
    assert llm_client.normalize_effort("invalid") is None


def test_openai_payload_applies_reasoning_effort():
    payload = llm_client._build_openai_payload(
        [{"role": "user", "content": "hi"}],
        "gpt-6.2-astra",
        0.4,
        effort_override="high",
    )
    assert payload["reasoning_effort"] == "high"
    assert "temperature" not in payload

    clamped_gpt6 = llm_client._build_openai_payload(
        [{"role": "user", "content": "hi"}],
        "gpt-6.2-astra",
        0.4,
        effort_override="ultra",
    )
    assert clamped_gpt6["reasoning_effort"] == "xhigh"
    assert "temperature" not in clamped_gpt6

    payload_gpt5 = llm_client._build_openai_payload(
        [{"role": "user", "content": "hi"}],
        "gpt-5.2",
        0.4,
        effort_override="high",
    )
    assert payload_gpt5["reasoning_effort"] == "high"
    assert "temperature" not in payload_gpt5

    clamped_gpt5 = llm_client._build_openai_payload(
        [{"role": "user", "content": "hi"}],
        "gpt-5.2",
        0.4,
        effort_override="max",
    )
    assert clamped_gpt5["reasoning_effort"] == "high"
    assert "temperature" not in clamped_gpt5

    default_gpt5 = llm_client._build_openai_payload(
        [{"role": "user", "content": "hi"}],
        "gpt-5.2",
        0.4,
        effort_override=None,
    )
    assert "reasoning_effort" not in default_gpt5
    assert default_gpt5["temperature"] == 0.4

    non_reasoning = llm_client._build_openai_payload(
        [{"role": "user", "content": "hi"}],
        "gpt-4o",
        0.4,
        effort_override="high",
    )
    assert "reasoning_effort" not in non_reasoning
    assert non_reasoning["temperature"] == 0.4


def test_claude_payload_applies_adaptive_or_extended_thinking():
    adaptive = llm_client._build_claude_payload(
        [{"role": "user", "content": "hi"}],
        "claude-opus-5-5",
        0.4,
        effort_override="high",
    )
    assert adaptive["thinking"] == {"type": "adaptive"}
    assert adaptive["output_config"] == {"effort": "high"}
    assert adaptive["max_tokens"] >= 16384
    assert "temperature" not in adaptive

    clamped_adaptive = llm_client._build_claude_payload(
        [{"role": "user", "content": "hi"}],
        "claude-fable-5-2",
        0.4,
        effort_override="ultra",
    )
    assert clamped_adaptive["output_config"] == {"effort": "max"}
    assert clamped_adaptive["max_tokens"] >= 16384

    legacy_med = llm_client._build_claude_payload(
        [{"role": "user", "content": "hi"}],
        "claude-sonnet-4-6",
        0.4,
        effort_override="medium",
    )
    assert legacy_med["thinking"] == {"type": "enabled", "budget_tokens": 6144}
    assert legacy_med["max_tokens"] > 6144
    assert "temperature" not in legacy_med

    legacy_high = llm_client._build_claude_payload(
        [{"role": "user", "content": "hi"}],
        "claude-opus-4-6",
        0.4,
        effort_override="high",
    )
    assert legacy_high["thinking"] == {"type": "enabled", "budget_tokens": 12288}
    assert legacy_high["max_tokens"] > 12288
    assert "temperature" not in legacy_high

    legacy_default = llm_client._build_claude_payload(
        [{"role": "user", "content": "hi"}],
        "claude-sonnet-4-6",
        0.4,
        effort_override=None,
    )
    assert "thinking" not in legacy_default
    assert legacy_default["temperature"] == 0.4
    assert legacy_default["max_tokens"] == 8192


def test_gemini_payload_applies_thinking_config():
    g4 = llm_client._build_gemini_payload(
        [{"role": "user", "content": "hi"}],
        "gemini-4-neon",
        0.4,
        effort_override="high",
    )
    assert g4["generationConfig"]["thinkingConfig"]["thinkingLevel"] == "HIGH"

    g3 = llm_client._build_gemini_payload(
        [{"role": "user", "content": "hi"}],
        "gemini-3.8-flash",
        0.4,
        effort_override="low",
    )
    assert g3["generationConfig"]["thinkingConfig"]["thinkingLevel"] == "LOW"

    g25 = llm_client._build_gemini_payload(
        [{"role": "user", "content": "hi"}],
        "gemini-2.5-pro",
        0.4,
        effort_override="medium",
    )
    assert g25["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 4096

    default_g4 = llm_client._build_gemini_payload(
        [{"role": "user", "content": "hi"}],
        "gemini-4-neon",
        0.4,
        effort_override=None,
    )
    assert "thinkingConfig" not in default_g4["generationConfig"]
    assert default_g4["generationConfig"]["maxOutputTokens"] == 8192


@pytest.mark.asyncio
async def test_stream_gemini_filters_thought_parts_and_sends_thinking_config(monkeypatch):
    captured = {}

    def handler(request):
        captured.update(json.loads(request.content))
        chunks = [
            {"candidates": [{"content": {"parts": [{"thought": True, "text": "INTERNAL_THOUGHT"}]}}]},
            {"candidates": [{"content": {"parts": [{"thought": True, "text": "MORE_THOUGHT"}, {"text": "{\"ok\": "}]}}]},
            {"candidates": [{"content": {"parts": [{"text": "true}"}]}}]},
        ]
        return httpx.Response(200, content=json.dumps(chunks).encode("utf-8"))

    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(llm_client, "get_gemini_api_key", lambda: "test-key")
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda **kw: real_client(transport=transport, **kw))

    tokens = [
        tok
        async for tok in llm_client.stream_gemini(
            [{"role": "user", "content": "hello"}],
            "gemini-4-neon",
            0.3,
            effort_override="high",
        )
    ]
    assert "".join(tokens) == '{"ok": true}'
    assert "INTERNAL_THOUGHT" not in "".join(tokens)
    assert "MORE_THOUGHT" not in "".join(tokens)
    assert captured["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "HIGH"}


def test_ollama_think_flag_respects_reasoning_models():
    assert llm_client._ollama_think_flag("deepseek-r1:8b", "high") is True
    assert llm_client._ollama_think_flag("deepseek-r1:8b", "low") is False
    assert llm_client._ollama_think_flag("qwen3.5:9b", "medium") is True
    assert llm_client._ollama_think_flag("qwen3.5:9b", "low") is False
    assert llm_client._ollama_think_flag("phi4-reasoning:14b", "high") is True
    assert llm_client._ollama_think_flag("llama3.1:8b", "high") is False
    assert llm_client._ollama_think_flag("deepseek-r1:8b", None) is False


@pytest.mark.asyncio
async def test_stream_with_override_respects_lab_mode_and_cli_turn_context(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "LIBRARY_DIR", str(tmp_path / "library"))
    calls = []

    async def fake_claude_code(prompt, model=None, session_id=None, is_chat=False, usage_label=None, effort_override=None, fresh_prompt=None):
        calls.append({"prompt": prompt, "model": model, "session_id": session_id, "effort": effort_override, "fresh": fresh_prompt})
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude_code)
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr("services.lab.selection", lambda: None)

    tokens = [
        tok
        async for tok in llm_client.stream_with_override(
            "SYS",
            [{"role": "user", "content": "TURN1"}],
            provider="claude_code",
            model="sonnet|medium",
            effort="high",
            session_id="doc1/paper2code",
            is_chat=True,
            always_include_turn_context=True,
        )
    ]
    assert "".join(tokens) == "ok"
    assert calls[-1]["effort"] == "high"
    assert calls[-1]["session_id"] == "doc1/paper2code"
    assert "SYS" in calls[-1]["prompt"]
    assert "TURN1" in calls[-1]["prompt"]

    # Turn 2 with always_include_turn_context=True still receives full latest user turn payload
    tokens2 = [
        tok
        async for tok in llm_client.stream_with_override(
            "SYS",
            [
                {"role": "user", "content": "TURN1"},
                {"role": "assistant", "content": "ok"},
                {"role": "user", "content": "LIVE_CODE_TURN2"},
            ],
            provider="claude_code",
            model="sonnet|medium",
            effort="high",
            session_id="doc1/paper2code",
            is_chat=True,
            always_include_turn_context=True,
        )
    ]
    assert "".join(tokens2) == "ok"
    assert "LIVE_CODE_TURN2" in calls[-1]["prompt"]
    assert "SYS" in calls[-1]["prompt"]
    assert "TURN1" not in calls[-1]["prompt"]
    # A lost CLI conversation restarts with the first-turn prompt, recap included.
    assert calls[0]["fresh"] is None
    assert "SYS" in calls[-1]["fresh"] and "TURN1" in calls[-1]["fresh"]

    # When always_include_turn_context=False on Turn 2, system instructions are omitted
    tokens3 = [
        tok
        async for tok in llm_client.stream_with_override(
            "SYS",
            [
                {"role": "user", "content": "TURN1"},
                {"role": "assistant", "content": "ok"},
                {"role": "user", "content": "FOLLOWUP_ONLY"},
            ],
            provider="claude_code",
            model="sonnet|medium",
            effort="high",
            session_id="doc1/paper2code",
            is_chat=True,
            always_include_turn_context=False,
        )
    ]
    assert "".join(tokens3) == "ok"
    assert "FOLLOWUP_ONLY" in calls[-1]["prompt"]
    assert "SYS" not in calls[-1]["prompt"]

    # Lab Mode enabled: follows lab.selection() (mapping vllm -> openai) and drops effort override
    openai_calls = []

    async def fake_openai(messages, model, temperature=0.5, effort_override=None):
        openai_calls.append({"messages": messages, "model": model, "effort_override": effort_override})
        yield "lab-ok"

    monkeypatch.setattr(llm_client, "stream_openai", fake_openai)
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def allow_memory(_server):
        yield

    monkeypatch.setattr("services.lab_resources.admission", allow_memory)
    vllm_cfg = {
        "engine": "vllm",
        "provider": "vllm",
        "model": "Qwen/Qwen3-32B",
        "models": ["Qwen/Qwen3-32B"],
        "url": "http://vllm:8000/v1",
        "enabled": True,
        "lab_shared": True,
    }
    monkeypatch.setattr("services.lab.selection", lambda: vllm_cfg)
    monkeypatch.setattr("services.lab.configuration", lambda *a, **k: vllm_cfg)
    monkeypatch.setattr("services.lab.require_access", lambda *a, **k: {"username": "alice"})
    from services.lab_context import identity

    tok_id = identity.set("alice")
    try:
        lab_tokens = [
            tok
            async for tok in llm_client.stream_with_override(
                "SYS",
                [{"role": "user", "content": "hello"}],
                provider="claude",
                model="claude-opus-5-5",
                effort="high",
            )
        ]
    finally:
        identity.reset(tok_id)

    assert "".join(lab_tokens) == "lab-ok"
    assert openai_calls[-1]["model"] == "Qwen/Qwen3-32B"
    assert openai_calls[-1]["effort_override"] is None

    # Lab Mode with lab.selection() == None falls back to get_chat_provider/get_chat_model and drops effort
    monkeypatch.setattr("services.lab.selection", lambda: None)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "sonnet|medium")
    lab_fallback_tokens = [
        tok
        async for tok in llm_client.stream_with_override(
            "SYS",
            [{"role": "user", "content": "fallback"}],
            provider="openai",
            model="gpt-6.2-astra",
            effort="high",
            session_id="doc2/paper2code",
        )
    ]
    assert "".join(lab_fallback_tokens) == "ok"
    assert calls[-1]["model"] == "sonnet|medium"
    assert calls[-1]["effort"] is None


@pytest.mark.asyncio
async def test_stream_with_override_dispatches_api_and_ollama_without_mutating_defaults(monkeypatch):
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr("services.lab.selection", lambda: None)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "antigravity")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "gemini-4-hydrogen-medium")

    seen = []

    async def fake_openai(messages, model, temperature=0.5, effort_override=None):
        seen.append(("openai", model, effort_override))
        yield "o"

    async def fake_claude(messages, model, temperature=0.5, effort_override=None):
        seen.append(("claude", model, effort_override))
        yield "c"

    async def fake_gemini(messages, model, temperature=0.5, image_b64=None, effort_override=None):
        seen.append(("gemini", model, effort_override))
        yield "g"

    ollama_payloads = []

    async def fake_ollama(payload, timeout_msg=""):
        ollama_payloads.append(payload)
        yield "l"

    monkeypatch.setattr(llm_client, "stream_openai", fake_openai)
    monkeypatch.setattr(llm_client, "stream_claude", fake_claude)
    monkeypatch.setattr(llm_client, "stream_gemini", fake_gemini)
    monkeypatch.setattr(llm_client, "_stream_ollama_chat", fake_ollama)

    assert [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="openai", model="gpt-6.2-astra", effort="xHigh")] == ["o"]
    assert [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="claude", model="claude-opus-5-5", effort="high")] == ["c"]
    assert [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="gemini", model="gemini-4-neon", effort="medium")] == ["g"]
    assert [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="ollama", model="qwen3.5:9b", effort="high")] == ["l"]

    assert seen == [
        ("openai", "gpt-6.2-astra", "xhigh"),
        ("claude", "claude-opus-5-5", "high"),
        ("gemini", "gemini-4-neon", "medium"),
    ]
    assert ollama_payloads[0]["model"] == "qwen3.5:9b"
    assert ollama_payloads[0]["think"] is True
    # Global defaults untouched
    assert llm_client.get_chat_provider() == "antigravity"
    assert llm_client.get_chat_model() == "gemini-4-hydrogen-medium"


@pytest.mark.asyncio
async def test_cli_effort_clamping_per_provider_and_model(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "LIBRARY_DIR", str(tmp_path / "library"))
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr("services.lab.selection", lambda: None)

    claude_efforts = []
    codex_efforts = []
    agy_efforts = []

    async def fake_claude_code(prompt, model=None, session_id=None, is_chat=False, usage_label=None, effort_override=None):
        claude_efforts.append((model, effort_override))
        yield "ok"

    async def fake_codex(prompt, model=None, session_id=None, is_chat=False, usage_label=None, effort_override=None, image_path=None):
        codex_efforts.append((model, effort_override))
        yield "ok"

    async def fake_agy(prompt, model=None, session_id=None, is_chat=False, usage_label=None, effort_override=None):
        agy_efforts.append((model, effort_override))
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude_code)
    monkeypatch.setattr(llm_client, "stream_codex", fake_codex)
    monkeypatch.setattr(llm_client, "stream_antigravity", fake_agy)

    # claude_code: clamps ultra -> max, preserves xhigh/max
    for eff in ("ultra", "max", "xhigh"):
        [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="claude_code", model="sonnet|low", effort=eff)]
    assert claude_efforts == [("sonnet|low", "max"), ("sonnet|low", "max"), ("sonnet|low", "xhigh")]

    # codex: GPT-6 allows ultra/max/xhigh except gpt-6-luna clamps ultra -> max; non-GPT-6 clamps max/ultra -> high
    for mdl, eff in [
        ("gpt-6.2-astra|low", "ultra"),
        ("gpt-6.2-astra|low", "max"),
        ("gpt-6-luna|low", "ultra"),
        ("gpt-6-luna|low", "xhigh"),
        ("gpt-5.6-terra", "ultra"),
        ("gpt-5.6-terra", "max"),
        ("gpt-5.6-terra", "high"),
    ]:
        [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="codex", model=mdl, effort=eff)]
    assert codex_efforts == [
        ("gpt-6.2-astra|low", "ultra"),
        ("gpt-6.2-astra|low", "max"),
        ("gpt-6-luna|low", "max"),
        ("gpt-6-luna|low", "xhigh"),
        ("gpt-5.6-terra", "high"),
        ("gpt-5.6-terra", "high"),
        ("gpt-5.6-terra", "high"),
    ]

    # antigravity: non-embedded clamps max/ultra -> high; embedded drops effort
    for mdl, eff in [
        ("gemini-4-neon", "ultra"),
        ("gemini-4-neon", "max"),
        ("gemini-4-neon", "xhigh"),
        ("gemini-4-neon-medium", "high"),
    ]:
        [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="antigravity", model=mdl, effort=eff)]
    assert agy_efforts == [
        ("gemini-4-neon", "high"),
        ("gemini-4-neon", "high"),
        ("gemini-4-neon", "xhigh"),
        ("gemini-4-neon-medium", None),
    ]


@pytest.mark.asyncio
async def test_standalone_explicit_openai_bypasses_local_vllm_and_lab_scoped(monkeypatch):
    captured = []

    def handler(request):
        captured.append({
            "url": str(request.url),
            "auth": request.headers.get("authorization"),
            "body": json.loads(request.content),
        })
        return httpx.Response(200, content=b'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')

    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda **kw: real_client(transport=transport, **kw))
    monkeypatch.setattr(llm_client, "get_openai_api_key", lambda: "openai-direct-key")
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr(
        "services.lab.selection",
        lambda: {
            "id": "nonexistent-vllm",
            "provider": "vllm",
            "model": "Qwen/Qwen3-32B",
            "url": "http://vllm.local:8000/v1",
            "api_key": "vllm-secret",
        },
    )

    tokens = [
        tok
        async for tok in llm_client.stream_with_override(
            "SYS",
            [{"role": "user", "content": "hi"}],
            provider="openai",
            model="gpt-6.2-astra",
            effort="high",
        )
    ]
    assert "".join(tokens) == "ok"
    assert len(captured) == 1
    assert captured[0]["url"] == "https://api.openai.com/v1/chat/completions"
    assert captured[0]["auth"] == "Bearer openai-direct-key"
    assert captured[0]["body"]["model"] == "gpt-6.2-astra"
    assert captured[0]["body"]["reasoning_effort"] == "high"
    assert "temperature" not in captured[0]["body"]
    assert "cache_salt" not in captured[0]["body"]


@pytest.mark.asyncio
async def test_standalone_normalizes_provider_case_and_resolves_or_rejects_missing_model(monkeypatch):
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr("services.lab.selection", lambda: None)

    seen = []

    async def fake_openai(messages, model, temperature=0.5, effort_override=None, bypass_local_vllm=False):
        seen.append(("openai", model, bypass_local_vllm))
        yield "ok"

    async def fake_claude_code(prompt, model=None, session_id=None, is_chat=False, usage_label=None, effort_override=None):
        seen.append(("claude_code", model))
        yield "cli"

    monkeypatch.setattr(llm_client, "stream_openai", fake_openai)
    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude_code)

    # Case normalization
    assert [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="  OpenAI ", model="gpt-6.2-astra")] == ["ok"]
    assert seen[-1] == ("openai", "gpt-6.2-astra", True)

    # Resolves missing model from matching analysis/chat/trans config when available
    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "openai")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "gpt-6.2-sol")
    assert [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="OpenAI", model=None)] == ["ok"]
    assert seen[-1] == ("openai", "gpt-6.2-sol", True)

    # Does NOT steal vllm model from lab.selection() and raises ValueError when no matching standalone model exists
    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "")
    monkeypatch.setattr(config, "CHAT_PROVIDER", "ollama")
    monkeypatch.setattr(config, "CHAT_MODEL", "qwen3.5:9b")
    monkeypatch.setattr(config, "TRANS_PROVIDER", "ollama")
    monkeypatch.setattr(config, "TRANS_MODEL", "qwen3.5:9b")
    monkeypatch.setattr("services.lab.selection", lambda: {"provider": "vllm", "model": "Qwen/Qwen3-32B", "url": "http://vllm:8000/v1"})

    for prov in ("openai", "gemini", "claude"):
        with pytest.raises(ValueError, match="model is required"):
            [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider=prov, model=None)]

    # CLI providers still allow model=None
    assert [t async for t in llm_client.stream_with_override("S", [{"role": "user", "content": "u"}], provider="  Claude_Code ", model=None)] == ["cli"]
    assert seen[-1] == ("claude_code", None)


@pytest.mark.asyncio
async def test_cli_isolation_and_antigravity_embedded_effort(tmp_path, monkeypatch):
    library_dir = tmp_path / "library"
    library_dir.mkdir()
    monkeypatch.setattr(config, "LIBRARY_DIR", str(library_dir))
    monkeypatch.setattr(llm_client, "get_claude_code_path", lambda: "claude")
    monkeypatch.setattr(llm_client, "get_agy_path", lambda: "agy")
    monkeypatch.setattr(llm_client, "save_provider_session_meta", lambda *a, **k: None)
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr("services.lab.selection", lambda: None)

    class FakeStdin:
        def write(self, data):
            pass

        async def drain(self):
            pass

        def close(self):
            pass

    class FakeProcess:
        def __init__(self, chunks):
            self.stdin = FakeStdin()
            self.returncode = 0
            self.chunks = list(chunks) + [b""]

    exec_calls = []

    async def fake_exec(*args, **kwargs):
        exec_calls.append({"args": args, "kwargs": kwargs})
        return FakeProcess([b"ok"])

    async def fake_read(process, label=None):
        return process.chunks.pop(0)

    async def fake_wait(process, label=None):
        pass

    def fake_stderr(process):
        async def drain():
            return b""

        return asyncio.create_task(drain())

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(llm_client, "_read_chunk_with_timeout", fake_read)
    monkeypatch.setattr(llm_client, "_wait_with_timeout", fake_wait)
    monkeypatch.setattr(llm_client, "_start_stderr_drain", fake_stderr)

    doc_id = str(uuid.uuid4())
    p2c_session = f"{doc_id}/paper2code"
    expected_uuid = str(uuid.uuid5(uuid.NAMESPACE_URL, p2c_session))

    res = [
        tok
        async for tok in llm_client.stream_claude_code(
            "hello",
            model="sonnet|medium",
            session_id=p2c_session,
            usage_label="paper2code",
            effort_override="high",
        )
    ]
    assert res == ["ok"]
    claude_args = exec_calls[-1]["args"]
    assert "--effort" in claude_args and claude_args[claude_args.index("--effort") + 1] == "high"
    assert "--resume" in claude_args and claude_args[claude_args.index("--resume") + 1] == expected_uuid
    assert expected_uuid != doc_id

    # Antigravity with embedded effort variant must NOT append --effort
    monkeypatch.setattr(llm_client, "get_antigravity_session_meta", lambda sid: {"conversation_id": "conv-1"})
    monkeypatch.setattr(llm_client, "get_last_provider", lambda sid: "antigravity")

    agy_res = [
        tok
        async for tok in llm_client.stream_antigravity(
            "hello",
            model="gemini-4-neon-medium",
            session_id=p2c_session,
            effort_override="high",
        )
    ]
    assert agy_res == ["ok"]
    agy_args = exec_calls[-1]["args"]
    assert "--effort" not in agy_args
    assert "--model" in agy_args and agy_args[agy_args.index("--model") + 1] == "gemini-4-neon-medium"

    # Antigravity without embedded effort DOES pass --effort
    agy_res2 = [
        tok
        async for tok in llm_client.stream_antigravity(
            "hello",
            model="gemini-4-neon",
            session_id=p2c_session,
            effort_override="high",
        )
    ]
    assert agy_res2 == ["ok"]
    agy_args2 = exec_calls[-1]["args"]
    assert "--effort" in agy_args2 and agy_args2[agy_args2.index("--effort") + 1] == "high"


@pytest.mark.asyncio
async def test_complete_json_with_override_strips_fences_and_retries(monkeypatch):
    responses = iter([
        '```json\n{"eligible": true, "language": "python"}\n```',
    ])

    async def fake_stream(sys_p, hist, **kw):
        yield next(responses)

    monkeypatch.setattr(llm_client, "stream_with_override", fake_stream)
    parsed = await llm_client.complete_json_with_override(
        "SYS",
        "USER",
        provider="openai",
        model="gpt-6.2-astra",
        effort="low",
    )
    assert parsed == {"eligible": True, "language": "python"}

    # Retry with compact repair prompt on JSONDecodeError
    recorded_calls = []
    retry_responses = iter([
        "{broken json",
        '{"concepts": [{"title": "Step 1"}]}',
    ])

    async def fake_retry_stream(sys_p, hist, **kw):
        recorded_calls.append({"sys": sys_p, "hist": hist, "kw": kw})
        yield next(retry_responses)

    monkeypatch.setattr(llm_client, "stream_with_override", fake_retry_stream)
    repaired = await llm_client.complete_json_with_override(
        "SYS",
        "USER_SCHEMA",
        provider="claude",
        model="claude-opus-5-5",
        effort="high",
        max_retries=2,
    )
    assert repaired == {"concepts": [{"title": "Step 1"}]}
    assert len(recorded_calls) == 2
    assert "valid JSON" in recorded_calls[1]["hist"][-1]["content"]

    # Exceeding max_retries raises JSONDecodeError
    always_bad_calls = []

    async def fake_always_bad(sys_p, hist, **kw):
        always_bad_calls.append(hist)
        yield "not json"

    monkeypatch.setattr(llm_client, "stream_with_override", fake_always_bad)
    with pytest.raises(json.JSONDecodeError):
        await llm_client.complete_json_with_override("SYS", "USER", max_retries=2)
    assert len(always_bad_calls) == 3


def test_parse_json_response_handles_trailing_prose_after_leading_fence():
    raw_trailing = '```json\n{"eligible": true, "score": 1}\n```\nHere is a brief explanation of the JSON above.'
    assert llm_client._parse_json_response(raw_trailing) == {"eligible": True, "score": 1}

    raw_think_and_trailing = (
        '<think>internal reasoning</think>\n'
        '```json\n{"concepts": [{"title": "Attention"}]}\n```\n'
        'Note: extracted from Section 3.'
    )
    assert llm_client._parse_json_response(raw_think_and_trailing) == {
        "concepts": [{"title": "Attention"}]
    }

    # Valid raw JSON containing triple backticks inside a string value still parses directly
    raw_embedded = '{"summary": "Example:\\n```python\\nx = 1\\n```"}'
    assert llm_client._parse_json_response(raw_embedded) == {
        "summary": "Example:\n```python\nx = 1\n```"
    }


@pytest.mark.asyncio
async def test_stream_gemini_handles_null_parts_gracefully(monkeypatch):
    monkeypatch.setattr(llm_client, "get_gemini_api_key", lambda: "gem-test-key")
    payload_bytes = (
        '[{"candidates":[{"content":{"parts":null}}]},'
        '{"candidates":[{"content":null}]},'
        '{"candidates":[{"content":{"parts":[{"text":"Hello "},{"thought":true,"text":"secret"},{"text":"world"}]}}]}]'
    ).encode("utf-8")

    def handler(request):
        return httpx.Response(200, content=payload_bytes)

    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda **kw: real_client(transport=transport, **kw))

    tokens = [
        tok
        async for tok in llm_client.stream_gemini(
            [{"role": "user", "content": "hi"}],
            model="gemini-2.5-flash",
        )
    ]
    assert "".join(tokens) == "Hello world"


@pytest.mark.asyncio
async def test_lab_scoped_handles_slash_session_id_and_skips_chat_context_marker(monkeypatch):
    from services import db, lab, lab_context, lab_tasks

    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    monkeypatch.setattr(
        "services.lab.selection",
        lambda: {"id": "srv1", "provider": "claude_code", "model": "sonnet"},
    )
    checked_users = []
    monkeypatch.setattr("services.lab.require_access", lambda u: checked_users.append(u) or {"username": u})
    monkeypatch.setattr(
        db,
        "db_get_document",
        lambda doc_id: {"id": "doc_base", "username": "alice", "content_revision": 4} if doc_id == "doc_base" else None,
    )

    observed_scopes = []
    marked_calls = []

    async def fake_claude_code(prompt, **kw):
        observed_scopes.append((lab_context.identity.get(), lab_tasks.cache_scope.get()))
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude_code", fake_claude_code)
    monkeypatch.setattr(llm_client, "_mark_chat_context_sent", lambda sid, prov: marked_calls.append((sid, prov)))

    # 1. Background owner lookup works for slash-delimited session_id ("doc_base/paper2code")
    prev_token = lab_context.identity.set(None)
    try:
        tokens = [
            tok
            async for tok in llm_client.stream_with_override(
                "SYS",
                [{"role": "user", "content": "hi"}],
                session_id="doc_base/paper2code",
                is_chat=True,
            )
        ]
        assert tokens == ["ok"]
        assert observed_scopes == [("alice", ("doc_base", 4))]
        assert "alice" in checked_users
        assert marked_calls == []
    finally:
        lab_context.identity.reset(prev_token)

    # 2. Cross-account ownership check triggers even for slash-delimited session_id
    bob_token = lab_context.identity.set("bob")
    try:
        with pytest.raises(RuntimeError, match="Document belongs to another account"):
            async for _ in llm_client.stream_with_override(
                "SYS",
                [{"role": "user", "content": "hi"}],
                session_id="doc_base/paper2code",
                is_chat=True,
            ):
                pass
    finally:
        lab_context.identity.reset(bob_token)

    # 3. Direct _mark_chat_context_sent is also a no-op when Lab Mode is enabled
    monkeypatch.undo()
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    monkeypatch.setattr(
        llm_client,
        "_write_session_meta",
        lambda *a, **k: pytest.fail("_mark_chat_context_sent must not write ai_session.json in Lab Mode"),
    )
    llm_client._mark_chat_context_sent("doc_base/paper2code", "claude_code")
