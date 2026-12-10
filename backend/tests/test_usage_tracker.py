"""LLM token·캐시 사용량 기록(services/usage_tracker.py)과 provider별 usage 파싱 테스트."""

import asyncio
import json
import sqlite3

import pytest

import services.llm_client as llm_client
import services.usage_tracker as usage


@pytest.fixture()
def usage_db(tmp_path, monkeypatch):
    path = tmp_path / "usage.db"
    monkeypatch.setattr(usage, "DB_PATH", str(path))
    usage.init_usage_table()
    return path


def _rows(path):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    return [dict(r) for r in conn.execute("SELECT * FROM agy_usage ORDER BY id")]


def test_token_columns_are_added_to_an_old_table_and_init_is_repeatable(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE agy_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, "
                     "day TEXT NOT NULL, week TEXT NOT NULL, month TEXT NOT NULL, call_type TEXT NOT NULL DEFAULT '')")
        conn.execute("INSERT INTO agy_usage (ts, day, week, month, call_type) VALUES ('t', 'd', 'w', 'm', 'chat')")
    monkeypatch.setattr(usage, "DB_PATH", str(path))
    usage.init_usage_table()
    usage.init_usage_table()
    rows = _rows(path)
    assert rows[0]["call_type"] == "chat" and rows[0]["input_tokens"] is None
    assert {"provider", "model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"} <= set(rows[0])


def test_stats_group_tokens_by_label_and_keep_cli_call_counts(usage_db, monkeypatch):
    monkeypatch.setattr(usage, "_get_antigravity_cloud_quota", lambda: None)
    usage.record_call("chat")  # 예전 CLI 기록(provider 없음)
    usage.record_call("chat", provider="claude_code", model="sonnet")
    usage.record_usage("claude", "claude-sonnet", {"input_tokens": 1000, "output_tokens": 50, "cache_read_tokens": 800}, label="chat")
    usage.record_usage("claude", "claude-sonnet", {"input_tokens": 1000, "output_tokens": 70, "cache_read_tokens": 0}, label="chat")

    stats = usage.get_usage_stats()

    assert stats["today"] == 2  # API 호출은 agy 일일 한도 호출 수에 넣지 않는다
    assert stats["tokens"] == [{
        "label": "chat", "provider": "claude", "calls": 2, "input_tokens": 2000, "output_tokens": 120,
        "cache_read_tokens": 800, "cache_write_tokens": 0, "cache_hit_rate": 0.4,
    }]


def test_usage_label_follows_the_innermost_labeled_function(usage_db):
    @usage.usage_labeled(lambda args: args["kind"])
    async def outer(kind):
        usage.record_usage("openai", "m", {"input_tokens": 1})
        await inner()
        usage.record_usage("openai", "m", {"input_tokens": 1})

    @usage.usage_labeled("inner")
    async def inner():
        usage.record_usage("openai", "m", {"input_tokens": 1})

    asyncio.run(outer("outer"))
    usage.record_usage("openai", "m", {"input_tokens": 1})
    assert [r["call_type"] for r in _rows(usage_db)] == ["outer", "inner", "outer", "other"]


class _FakeStreamResponse:
    status_code = 200

    def __init__(self, lines=None, raw=None):
        self._lines = lines or []
        self._raw = raw

    async def aiter_lines(self):
        for line in self._lines:
            yield line

    async def aiter_bytes(self):
        yield self._raw.encode()


class _FakeClient:
    def __init__(self, response, sent):
        self.response = response
        self.sent = sent

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def stream(self, method, url, **kwargs):
        self.sent.append(kwargs.get("json"))
        client = self

        class _Ctx:
            async def __aenter__(self_inner):
                return client.response

            async def __aexit__(self_inner, *exc):
                return False
        return _Ctx()


def _patch_http(monkeypatch, response):
    sent = []
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda *a, **k: _FakeClient(response, sent))

    async def ok(*args, **kwargs):
        return None
    monkeypatch.setattr(llm_client, "_ensure_provider_response_ok", ok)
    return sent


def _drain(agen):
    async def run():
        return "".join([t async for t in agen])
    return asyncio.run(run())


def test_claude_api_usage_counts_cached_input_as_input(usage_db, monkeypatch):
    monkeypatch.setattr(llm_client, "get_claude_api_key", lambda: "k")
    events = [
        {"type": "message_start", "message": {"usage": {"input_tokens": 20, "cache_read_input_tokens": 900,
                                                        "cache_creation_input_tokens": 80, "output_tokens": 1}}},
        {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "hi"}},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 42}},
    ]
    _patch_http(monkeypatch, _FakeStreamResponse(lines=[f"data: {json.dumps(e)}" for e in events]))

    assert _drain(llm_client.stream_claude([{"role": "user", "content": "q"}], model="claude-sonnet")) == "hi"
    row = _rows(usage_db)[0]
    assert (row["provider"], row["input_tokens"], row["cache_read_tokens"], row["cache_write_tokens"], row["output_tokens"]) == (
        "claude", 1000, 900, 80, 42)


def test_openai_requests_and_records_stream_usage(usage_db, monkeypatch):
    monkeypatch.setattr(llm_client, "get_openai_api_key", lambda: "k")
    monkeypatch.setattr("services.lab.selection", lambda: None)
    chunks = [
        {"choices": [{"delta": {"content": "hi"}}], "usage": None},
        {"choices": [], "usage": {"prompt_tokens": 500, "completion_tokens": 9, "prompt_tokens_details": {"cached_tokens": 384}}},
    ]
    sent = _patch_http(monkeypatch, _FakeStreamResponse(lines=[f"data: {json.dumps(c)}" for c in chunks] + ["data: [DONE]"]))

    assert _drain(llm_client.stream_openai([{"role": "user", "content": "q"}], model="gpt-5", bypass_local_vllm=True)) == "hi"
    assert sent[0]["stream_options"] == {"include_usage": True}
    row = _rows(usage_db)[0]
    assert (row["provider"], row["input_tokens"], row["cache_read_tokens"], row["output_tokens"]) == ("openai", 500, 384, 9)


def test_gemini_records_last_usage_metadata(usage_db, monkeypatch):
    monkeypatch.setattr(llm_client, "get_gemini_api_key", lambda: "k")
    body = json.dumps([
        {"candidates": [{"content": {"parts": [{"text": "a"}]}}], "usageMetadata": {"promptTokenCount": 300}},
        {"candidates": [{"content": {"parts": [{"text": "b"}]}}],
         "usageMetadata": {"promptTokenCount": 300, "cachedContentTokenCount": 200, "candidatesTokenCount": 12, "thoughtsTokenCount": 30}},
    ])
    _patch_http(monkeypatch, _FakeStreamResponse(raw=body))

    assert _drain(llm_client.stream_gemini([{"role": "user", "content": "q"}], model="gemini-3-flash")) == "ab"
    rows = _rows(usage_db)
    assert len(rows) == 1
    assert (rows[0]["input_tokens"], rows[0]["cache_read_tokens"], rows[0]["output_tokens"]) == (300, 200, 42)


def test_ollama_records_eval_counts(usage_db, monkeypatch):
    monkeypatch.setattr("services.lab.selection", lambda: None)
    lines = [json.dumps({"message": {"content": "hi"}, "done": False}),
             json.dumps({"message": {"content": ""}, "done": True, "prompt_eval_count": 1234, "eval_count": 56})]
    _patch_http(monkeypatch, _FakeStreamResponse(lines=lines))

    payload = llm_client._build_ollama_payload([{"role": "user", "content": "q"}], "qwen3")
    assert _drain(llm_client._stream_ollama_chat(payload, bypass_lab_transport=True)) == "hi"
    row = _rows(usage_db)[0]
    assert (row["provider"], row["model"], row["input_tokens"], row["output_tokens"]) == ("ollama", "qwen3", 1234, 56)


def test_codex_turn_usage_is_recorded_with_the_entry_label(usage_db, isolated_dirs, monkeypatch):
    from tests.test_cli_session_regroup import _install_fake_codex
    calls = _install_fake_codex(monkeypatch)

    def with_usage(process):
        process.lines.insert(-1, json.dumps({"type": "turn.completed", "usage": {
            "input_tokens": 15266, "cached_input_tokens": 11136, "cache_write_input_tokens": 0, "output_tokens": 6}}).encode())

    @usage.usage_labeled("insight")
    async def run():
        stream = llm_client.stream_codex("q", session_id=llm_client.ephemeral_session_id("doc"))
        async for _ in stream:
            pass

    original = asyncio.create_subprocess_exec

    async def create(*args, **kwargs):
        process = await original(*args, **kwargs)
        with_usage(process)
        return process
    monkeypatch.setattr(asyncio, "create_subprocess_exec", create)

    asyncio.run(run())
    row = _rows(usage_db)[0]
    assert (row["call_type"], row["provider"], row["input_tokens"], row["cache_read_tokens"], row["output_tokens"]) == (
        "insight", "codex", 15266, 11136, 6)
    assert calls
