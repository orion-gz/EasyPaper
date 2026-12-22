"""Why a provider call failed: the wording below was captured from the real CLIs, their binaries and service logs."""
import asyncio
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from services import llm_client
from services.generation_errors import GenerationError, chat_error_payload, provider_error


@pytest.mark.parametrize(("code", "text"), [
    ("quota_exceeded", "error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 35h12m5s."),
    ("quota_exceeded", "You've hit your limit · resets 3pm (Asia/Seoul)"),
    ("quota_exceeded", "You've hit your session limit · resets 3pm"),
    ("quota_exceeded", "You've hit your usage limit. Upgrade to Plus to continue using Codex, or try again at 3:45 PM."),
    ("quota_exceeded", "You exceeded your current quota, please check your plan and billing details."),
    ("insufficient_credits", "Credit balance is too low"),
    ("insufficient_credits", "You've hit your monthly spend limit"),
    ("insufficient_credits", "Your workspace is out of credits. Add credits to continue."),
    ("insufficient_credits", '{"error": {"message": "You exceeded your current quota", "type": "insufficient_quota"}}'),
    ("rate_limited", "API Error: Server is temporarily limiting requests (not your usage limit)"),
    ("rate_limited", "Rate limit reached for gpt-5 in organization org-x on tokens per min"),
    ("unsupported_model", "There's an issue with the selected model (no-such). It may not exist or you may not have access to it."),
    ("unsupported_model", "The 'no-such' model is not supported when using Codex with a ChatGPT account."),
    ("unsupported_model", 'Error: invalid model selection (--model "Gemini" --effort "low"): --effort is not supported for model "Gemini"'),
    ("unsupported_model", '{"error":"model \'llama9\' not found"}'),
    ("client_outdated", "The 'gpt-6' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again."),
    ("client_outdated", "It looks like your version of Claude Code (1.0.2) needs an update."),
    ("authentication_failed", "Not logged in · Please run /login"),
    ("authentication_failed", "Your access token could not be refreshed. Please log out and sign in again."),
    ("authentication_failed", "Error: authentication required. Run 'agy' to log in, then retry."),
    ("authentication_failed", "API key not valid. Please pass a valid API key."),
    ("context_too_long", "Prompt is too long"),
    ("context_too_long", "Codex ran out of room in the model's context window. Start a new thread"),
    ("provider_unavailable", "Selected model is at capacity. Please try a different model."),
    ("provider_unavailable", "Our servers are experiencing high traffic right now, please try again in a minute."),
    ("timeout", "Error: timeout waiting for response"),
    ("generation_failed", "OSError: Disk quota exceeded"),
    ("generation_failed", "WARNING: failed to clean up stale arg0 temp dirs: Permission denied (os error 13)"),
])
def test_cause_is_read_from_the_provider_wording(code, text):
    assert chat_error_payload(provider_error("X", "failed", text))["code"] == code


@pytest.mark.parametrize(("status", "code"), [
    (401, "authentication_failed"), (402, "insufficient_credits"), (404, "unsupported_model"),
    (429, "rate_limited"), (529, "provider_unavailable"), (400, "generation_failed"),
])
def test_http_status_decides_when_the_body_does_not(status, code):
    with pytest.raises(GenerationError) as error:
        asyncio.run(llm_client._ensure_provider_response_ok(httpx.Response(status, text="{}"), "OpenAI"))
    assert error.value.document_task_error_code == code
    assert error.value.error_params["provider"] == "OpenAI"


def test_a_cause_past_the_shown_200_characters_still_counts():
    body = json.dumps({"error": {"message": "x" * 300, "type": "insufficient_quota"}})
    with pytest.raises(GenerationError) as error:
        asyncio.run(llm_client._ensure_provider_response_ok(httpx.Response(429, text=body), "OpenAI"))
    assert error.value.document_task_error_code == "insufficient_credits"


@pytest.mark.parametrize(("text", "expected"), [
    ("quota reached. Resets in 35h12m5s.", timedelta(hours=35, minutes=12, seconds=5)),
    ("usage limit. Try again in 2 days 3 hours 4 minutes.", timedelta(days=2, hours=3, minutes=4)),
    ("Rate limit reached. Please try again in 6m0s.", timedelta(minutes=6)),
])
def test_reset_duration_becomes_a_time(text, expected):
    params = provider_error("X", "failed", text).error_params
    assert abs(datetime.fromisoformat(params["reset_at"]) - datetime.now(timezone.utc) - expected) < timedelta(seconds=5)


@pytest.mark.parametrize(("text", "expected"), [
    ("You've hit your limit · resets 3pm (Asia/Seoul)", "3pm (Asia/Seoul)"),
    ("You've hit your usage limit. Upgrade to Pro or try again at 3:45 PM.", "3:45 PM"),
    ("You've hit your usage limit. Try again later.", None),
])
def test_reset_clock_time_keeps_the_provider_wording(text, expected):
    params = provider_error("X", "failed", text).error_params
    assert params.get("reset_text") == expected and "reset_at" not in params


def test_retry_after_header_is_used_when_the_body_has_no_time():
    params = provider_error("X", "failed", "Too many requests", status=429, retry_after="30").error_params
    assert "reset_at" in params


class _Stream:
    def __init__(self, data):
        self.data = data

    async def read(self, size=-1):
        data, self.data = self.data, b""
        return data

    async def readline(self):
        line, _, self.data = self.data.partition(b"\n")
        return line


class _Stdin:
    def write(self, data): pass
    async def drain(self): pass
    def close(self): pass


class _Process:
    def __init__(self, stdout, stderr, returncode=1):
        self.stdout, self.stderr, self.stdin, self.returncode = _Stream(stdout), _Stream(stderr), _Stdin(), returncode

    async def wait(self):
        return self.returncode


def _run_cli(monkeypatch, tmp_path, stream, stdout=b"", stderr=b"", spawn_error=None):
    import config
    from services import lab
    monkeypatch.setattr(config, "LIBRARY_DIR", str(tmp_path))
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})

    async def spawn(*args, **kwargs):
        if spawn_error:
            raise spawn_error
        return _Process(stdout, stderr)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    tokens = []

    async def run():
        async for token in stream("hi", session_id=llm_client.ephemeral_session_id("doc")):
            tokens.append(token)

    with pytest.raises(GenerationError) as error:
        asyncio.run(run())
    return chat_error_payload(error.value), tokens


def test_claude_code_limit_on_stdout_is_an_error_not_an_answer(monkeypatch, tmp_path):
    payload, tokens = _run_cli(monkeypatch, tmp_path, llm_client.stream_claude_code,
                               stdout="You've hit your limit · resets 3pm (UTC)".encode())
    assert tokens == []
    assert payload["code"] == "quota_exceeded"
    assert payload["params"]["provider"] == "Claude Code" and payload["params"]["reset_text"] == "3pm (UTC)"
    assert "hit your limit" in payload["message"]


def test_codex_reports_the_failed_turn_not_the_stderr_noise(monkeypatch, tmp_path):
    message = "The 'gpt-6' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again."
    stdout = b"\n".join(json.dumps(event).encode() for event in (
        {"type": "thread.started", "thread_id": "t"},
        {"type": "item.completed", "item": {"type": "error", "message": "Model metadata for `gpt-6` not found."}},
        {"type": "error", "message": message},
        {"type": "turn.failed", "error": {"message": message}},
    ))
    payload, _ = _run_cli(monkeypatch, tmp_path, llm_client.stream_codex, stdout=stdout, stderr=b"WARN MCP server unavailable")
    assert payload["code"] == "client_outdated"
    assert message in payload["message"]


def test_missing_cli_asks_for_installation(monkeypatch, tmp_path):
    payload, _ = _run_cli(monkeypatch, tmp_path, llm_client.stream_antigravity, spawn_error=FileNotFoundError("agy"))
    assert payload["code"] == "cli_not_installed"
    assert payload["params"]["provider"] == "Antigravity"
