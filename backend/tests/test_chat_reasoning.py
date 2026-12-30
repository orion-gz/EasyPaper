"""AI Chat streams model reasoning/thinking traces live while preparing an answer."""

import asyncio
import json

import httpx
import pytest

import services.llm_client as llm_client
from tests.test_cli_live_output import (
    CLAUDE,
    CODEX,
    _ask_group,
    _ask_page,
    _ask_paper,
    fake_cli,  # noqa: F401
)
from tests.test_grounded_screen_context import _events


def _collect(stream, *, live: bool = True, include_reasoning: bool = False):
    async def run():
        wrapped = llm_client.live_tokens(stream, include_reasoning=include_reasoning) if live else stream
        return [token async for token in wrapped]

    return asyncio.run(run())


# ── 1. Inline <think>...</think> streaming splitter ──


def test_think_tag_splitter_separates_reasoning_and_answer_across_arbitrary_chunks():
    splitter = llm_client._ThinkTagSplitter()
    raw = "<think>Step 1: check page 4.\nStep 2: compare.</think>\n\nThe answer is 42."
    emitted = []
    for ch in raw:
        emitted.extend(splitter.feed(ch))
    emitted.extend(splitter.flush())

    reasoning = "".join(t.text for t in emitted if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in emitted if isinstance(t, str))
    assert reasoning == "Step 1: check page 4.\nStep 2: compare."
    assert answer == "The answer is 42."


def test_think_tag_splitter_preserves_angle_brackets_and_handles_case_insensitivity():
    splitter = llm_client._ThinkTagSplitter()
    pieces = ["If x < ", "y and ", "<THINK>check ", "bounds</THINK>\n", "then x < 10."]
    emitted = []
    for piece in pieces:
        emitted.extend(splitter.feed(piece))
    emitted.extend(splitter.flush())

    reasoning = "".join(t.text for t in emitted if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in emitted if isinstance(t, str))
    assert reasoning == "check bounds"
    assert answer == "If x < y and then x < 10."


# ── 2. Provider-level ReasoningDelta extraction ──


def test_ollama_streams_thinking_field_and_inline_think_only_when_reasoning_enabled(monkeypatch):
    lines = [
        json.dumps({"message": {"thinking": "Checking ", "content": ""}, "done": False}),
        json.dumps({"message": {"thinking": "equation 3.", "content": ""}, "done": False}),
        json.dumps({"message": {"content": "<think>Double check.</think>\nFinal "}, "done": False}),
        json.dumps({"message": {"content": "answer."}, "done": True}),
    ]
    body = ("\n".join(lines) + "\n").encode("utf-8")

    def handler(_request):
        return httpx.Response(200, content=body)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))

    payload = {"model": "deepseek-r1:8b", "messages": [{"role": "user", "content": "hi"}], "stream": True}

    with_reasoning = _collect(
        llm_client._stream_ollama_chat(payload, bypass_lab_transport=True),
        include_reasoning=True,
    )
    reasoning = "".join(t.text for t in with_reasoning if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in with_reasoning if isinstance(t, str))
    assert reasoning == "Checking equation 3.Double check."
    assert answer == "Final answer."

    without_reasoning = _collect(
        llm_client._stream_ollama_chat(payload, bypass_lab_transport=True),
        include_reasoning=False,
    )
    assert all(isinstance(t, str) for t in without_reasoning)
    assert not any(isinstance(t, llm_client.ReasoningDelta) for t in without_reasoning)

    # Interactive chat enables Ollama's native `think` flag for reasoning-capable models
    # unless explicitly overridden to low effort.
    chat_payload = llm_client._build_ollama_payload(
        [{"role": "user", "content": "hi"}], "deepseek-r1:8b", include_thoughts=True,
    )
    assert chat_payload["think"] is True
    low_payload = llm_client._build_ollama_payload(
        [{"role": "user", "content": "hi"}], "deepseek-r1:8b", effort_override="low", include_thoughts=True,
    )
    assert low_payload["think"] is False
    non_reasoning_payload = llm_client._build_ollama_payload(
        [{"role": "user", "content": "hi"}], "llama3.1:8b", include_thoughts=True,
    )
    assert non_reasoning_payload["think"] is False


def test_openai_streams_reasoning_content_and_think_tags_only_when_reasoning_enabled(monkeypatch):
    sse_lines = [
        'data: {"choices":[{"delta":{"reasoning_content":"First thought. "}}]}',
        'data: {"choices":[{"delta":{"reasoning":"Second thought."}}]}',
        'data: {"choices":[{"delta":{"content":"<think>Third.</think>\\nAnswer text."}}]}',
        "data: [DONE]",
    ]
    body = ("\n".join(sse_lines) + "\n").encode("utf-8")

    def handler(_request):
        return httpx.Response(200, content=body)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(llm_client, "get_openai_api_key", lambda: "sk-test")
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))

    with_reasoning = _collect(
        llm_client.stream_openai([{"role": "user", "content": "hi"}], model="gpt-5.4", bypass_local_vllm=True),
        include_reasoning=True,
    )
    reasoning = "".join(t.text for t in with_reasoning if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in with_reasoning if isinstance(t, str))
    assert reasoning == "First thought. Second thought.Third."
    assert answer == "Answer text."

    without_reasoning = _collect(
        llm_client.stream_openai([{"role": "user", "content": "hi"}], model="gpt-5.4", bypass_local_vllm=True),
        include_reasoning=False,
    )
    assert all(isinstance(t, str) for t in without_reasoning)


def test_gemini_requests_and_emits_thoughts_only_when_reasoning_enabled(monkeypatch):
    captured = []

    def handler(request):
        captured.append(json.loads(request.content))
        chunks = [
            {"candidates": [{"content": {"parts": [{"thought": True, "text": "**Step 1**\nInspecting table."}]}}]},
            {"candidates": [{"content": {"parts": [{"thought": True, "text": " Comparing rows."}, {"text": "Result is 91%."}]}}]},
        ]
        return httpx.Response(200, content=json.dumps(chunks).encode("utf-8"))

    real_client = httpx.AsyncClient
    monkeypatch.setattr(llm_client, "get_gemini_api_key", lambda: "gem-key")
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))

    with_reasoning = _collect(
        llm_client.stream_gemini([{"role": "user", "content": "hi"}], model="gemini-4-neon"),
        include_reasoning=True,
    )
    assert captured[-1]["generationConfig"]["thinkingConfig"] == {"includeThoughts": True}
    reasoning = "".join(t.text for t in with_reasoning if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in with_reasoning if isinstance(t, str))
    assert reasoning == "**Step 1**\nInspecting table. Comparing rows."
    assert answer == "Result is 91%."

    # Legacy model must not get thinkingConfig even with include_reasoning=True
    legacy_payload = llm_client._build_gemini_payload(
        [{"role": "user", "content": "hi"}], "gemini-2.0-flash", include_thoughts=True,
    )
    assert "thinkingConfig" not in legacy_payload["generationConfig"]

    # Without reasoning, behavior stays identical to existing contract
    without_reasoning = _collect(
        llm_client.stream_gemini([{"role": "user", "content": "hi"}], model="gemini-4-neon"),
        include_reasoning=False,
    )
    assert "thinkingConfig" not in captured[-1]["generationConfig"]
    assert without_reasoning == ["Result is 91%."]


def test_claude_api_streams_thinking_deltas_only_when_reasoning_enabled(monkeypatch):
    sse_lines = [
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Analyzing "}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"section 2."}}',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Answer."}}',
    ]
    body = ("\n".join(sse_lines) + "\n").encode("utf-8")

    def handler(_request):
        return httpx.Response(200, content=body)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(llm_client, "get_claude_api_key", lambda: "ant-key")
    monkeypatch.setattr(llm_client.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))

    with_reasoning = _collect(
        llm_client.stream_claude([{"role": "user", "content": "hi"}], model="claude-sonnet-4-6", effort_override="medium"),
        include_reasoning=True,
    )
    reasoning = "".join(t.text for t in with_reasoning if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in with_reasoning if isinstance(t, str))
    assert reasoning == "Analyzing section 2."
    assert answer == "Answer."

    without_reasoning = _collect(
        llm_client.stream_claude([{"role": "user", "content": "hi"}], model="claude-sonnet-4-6", effort_override="medium"),
        include_reasoning=False,
    )
    assert without_reasoning == ["Answer."]


def test_claude_code_cli_emits_thinking_deltas_when_reasoning_enabled(fake_cli):
    fake_cli(CLAUDE + """
    start()
    ev(type="content_block_start", index=0, content_block={"type": "thinking", "thinking": ""})
    ev(type="content_block_delta", index=0, delta={"type": "thinking_delta", "thinking": "Reading figure 2. "})
    ev(type="content_block_delta", index=0, delta={"type": "thinking_delta", "thinking": "Found peak at 91%."})
    text("Peak accuracy is 91%.")
    ev(type="message_stop")
    result("Peak accuracy is 91%.")
    """)
    tokens = _collect(llm_client.stream_claude_code("q", session_id="doc"), include_reasoning=True)
    reasoning = "".join(t.text for t in tokens if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in tokens if isinstance(t, str))
    assert reasoning == "Reading figure 2. Found peak at 91%."
    assert answer == "Peak accuracy is 91%."

    no_reasoning = _collect(llm_client.stream_claude_code("q", session_id="doc"), include_reasoning=False)
    assert no_reasoning == ["Peak accuracy is 91%."]


def test_codex_cli_emits_reasoning_summary_and_commentary_when_reasoning_enabled(fake_cli):
    fake_cli(CODEX + """
    def turn(m):
        note("item/reasoning/summaryTextDelta", itemId="r1", delta="**Checking method**\\nComparing losses.")
        note("item/reasoning/summaryPartAdded", itemId="r1")
        note("item/reasoning/summaryTextDelta", itemId="r1", delta="Verifying table 1.")
        item("started", "c1", phase="commentary")
        delta("c1", "Reviewing page 4 results.")
        item("completed", "c1", "Reviewing page 4 results.", "commentary")
        item("started", "a1")
        delta("a1", "Accuracy is 91%.")
        item("completed", "a1", "Accuracy is 91%.")
        done()
    serve(turn)
    """)
    tokens = _collect(llm_client.stream_codex("q", session_id="doc", is_chat=True), include_reasoning=True)
    reasoning = "".join(t.text for t in tokens if isinstance(t, llm_client.ReasoningDelta))
    answer = "".join(t for t in tokens if isinstance(t, str))
    assert "**Checking method**\nComparing losses." in reasoning
    assert "Verifying table 1." in reasoning
    assert "Reviewing page 4 results." in reasoning
    assert answer == "Accuracy is 91%."

    no_reasoning = _collect(llm_client.stream_codex("q", session_id="doc", is_chat=True), include_reasoning=False)
    assert no_reasoning == ["Accuracy is 91%."]


# ── 3. End-to-end SSE across ALL AI Chat endpoints ──


CLAUDE_WITH_THINKING = CLAUDE + """
    start()
    ev(type="content_block_start", index=0, content_block={"type": "thinking", "thinking": ""})
    ev(type="content_block_delta", index=0, delta={"type": "thinking_delta", "thinking": "Inspecting evidence. "})
    ev(type="content_block_delta", index=0, delta={"type": "thinking_delta", "thinking": "Drafting answer."})
    text("Accuracy improved.")
    ev(type="message_stop")
    result("Accuracy improved.")
"""


@pytest.mark.parametrize("chat, ask", [
    ("document", _ask_paper),
    ("paper2code", _ask_paper),
    ("compare", _ask_group),
    ("graph", _ask_group),
    ("whiteboard", _ask_group),
    ("library", _ask_page),
    ("history", _ask_page),
])
def test_all_ai_chat_endpoints_emit_reasoning_sse_without_polluting_saved_answer(
    fake_cli, test_client, isolated_dirs, monkeypatch, chat, ask,
):
    from routers.chat import sessions

    for name in ("get_chat_provider", "get_whiteboard_provider"):
        monkeypatch.setattr(f"config.{name}", lambda: "claude_code")
        monkeypatch.setattr(llm_client, name, lambda: "claude_code")
    fake_cli(CLAUDE_WITH_THINKING)
    try:
        response = ask(test_client, chat, isolated_dirs)
        assert response.status_code == 200, response.text
        events = _events(response)
    finally:
        for key in [k for k in sessions if k.startswith(("rgchat-doc-", "grounded-doc"))]:
            del sessions[key]

    names = [name for name, _ in events]
    reasoning_text = "".join(payload.get("delta", "") for name, payload in events if name == "reasoning")
    answer_text = ""
    for name, payload in events:
        if name == "answer_replace":
            answer_text = payload["text"]
        elif name == "answer":
            answer_text += payload["delta"]

    assert "reasoning" in names
    assert names.index("reasoning") < names.index("answer")
    assert reasoning_text == "Inspecting evidence. Drafting answer."
    assert answer_text == "Accuracy improved."
    assert "Inspecting evidence" not in answer_text

    conversation = next((payload["id"] for name, payload in events if name == "conversation"), None)
    messages = (
        test_client.get(f"/api/conversations/{conversation}/messages").json()["messages"]
        if conversation
        else isolated_dirs["db"].db_get_chat_history("grounded-doc")
    )
    saved_answers = [m["content"] for m in messages if m["role"] == "assistant"]
    assert saved_answers == ["Accuracy improved."]
