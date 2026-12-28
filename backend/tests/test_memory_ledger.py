"""A CLI conversation gets the memory list once, and again only when it changed. An API gets it every time."""
import asyncio

import pytest

import services.llm_client as llm_client
from test_per_turn_context import _ev, _fake_cli


def _ask(memory, reminder="", session_id="doc"):
    async def run():
        return [token async for token in llm_client.stream_chat(
            "FIXED-SYSTEM", [{"role": "user", "content": "Q?"}], session_id=session_id, turn_evidence=[_ev("ev_a")],
            memory_prompt=memory, memory_reminder=reminder)]
    return asyncio.run(run())


def test_the_list_goes_once_and_again_when_it_changed(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    for memory in ("LIST-1", "LIST-1", "LIST-2", "", "", "LIST-2", None):
        _ask(memory, reminder="REMIND" if memory else "")
    first, same, changed, off, still_off, on, silent = (prompt for prompt, _ in seen)
    assert first.index("FIXED-SYSTEM\n\nLIST-1") < first.index("BODY-ev_a") and "REMIND" not in first
    assert "LIST" not in same and "REMIND" in same
    assert "replaces the earlier one" in changed and "LIST-2" in changed and "REMIND" not in changed
    assert "turned memory off" in off and "LIST" not in off and "memory" not in still_off
    assert "replaces the earlier one" in on and "LIST-2" in on
    assert "LIST" not in silent and "memory" not in silent
    assert "FIXED-SYSTEM\n\nLIST-1" in seen[1][1]          # fresh_prompt, for a conversation that got lost
    # Models missed these lines above the pages, so they stand right before the question.
    for prompt, line in ((same, "REMIND"), (changed, "LIST-2"), (off, "turned memory off")):
        assert prompt.index("[END UNTRUSTED context]") < prompt.index(line) < prompt.index("User Question:")


def test_a_lost_conversation_knows_the_list_it_started_again_with(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch, lose_session_on_call=2)
    for memory in ("LIST-1", "LIST-2", "LIST-2"):
        _ask(memory)
    assert "LIST-2" in seen[1][1] and "LIST" not in seen[2][0]


def test_a_conversation_from_before_gets_the_list(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    for memory in (None, "", "LIST-1", "LIST-1"):
        _ask(memory)
    _, off, added, same = (prompt for prompt, _ in seen)
    assert "memory" not in off                              # it never had a list, so there is nothing to take back
    assert "LIST-1" in added and "replaces the earlier one" not in added
    assert "LIST-1" not in same


def test_lab_mode_gets_the_list_every_time(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    monkeypatch.setattr("services.lab.selection", lambda: None)     # no shared model to queue for
    for _ in range(2):
        _ask("LIST-1", reminder="REMIND")
    assert all("FIXED-SYSTEM\n\nLIST-1" in prompt and "REMIND" not in prompt for prompt, _ in seen)


@pytest.mark.parametrize("provider, system", [
    ("claude", ["FIXED-SYSTEM", "LIST-1"]), ("openai", ["FIXED-SYSTEM\n\nLIST-1"]), ("gemini", ["FIXED-SYSTEM\n\nLIST-1"])])
def test_an_api_gets_the_list_after_the_system_prompt(isolated_dirs, monkeypatch, provider, system):
    calls = []

    async def fake_api(messages, **_kwargs):
        calls.append([message["content"] for message in messages if message["role"] == "system"])
        yield "ok"

    monkeypatch.setattr(llm_client, f"stream_{provider}", fake_api)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: provider)
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "model")
    for memory in ("LIST-1", ""):
        _ask(memory, reminder="REMIND" if memory else "")
    assert calls == [system, ["FIXED-SYSTEM"]]


def test_the_claude_api_caches_the_list_on_its_own():
    messages = [{"role": "system", "content": "FIXED"}, {"role": "system", "content": "LIST"}, {"role": "user", "content": "Q"}]
    system = llm_client._build_claude_payload(messages, "claude-sonnet-5-6", cache_prompt=True)["system"]
    assert [block["text"] for block in system] == ["FIXED", "LIST"] and all("cache_control" in block for block in system)
    assert llm_client._build_claude_payload(messages, "claude-sonnet-5-6")["system"] == "FIXED\n\nLIST"
