"""Lab mode hands over CLI text as it is written: adapter in the image, runner, then the application."""

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

import httpx
import pytest

import services.lab_runner as lab_runner
import services.llm_client as llm_client
from tests.test_cli_live_output import CLAUDE, CODEX, fake_cli, final_text  # noqa: F401
from tests.test_lab_runner import runner

LAB = Path(__file__).parents[2] / "deploy/lab"


@pytest.fixture()
def adapter(fake_cli, tmp_path):
    """Run the image's adapter with a scripted CLI on PATH."""
    def start(provider, body, model="m"):
        calls = fake_cli(body)
        (tmp_path / "bin").mkdir()
        (tmp_path / "bin" / provider.partition("_")[0]).symlink_to(tmp_path / "fake-cli")
        process = subprocess.Popen(
            [sys.executable, str(LAB / "cli_stream_adapter.py"), provider, model], cwd=tmp_path,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, env={**os.environ, "PATH": f"{tmp_path / 'bin'}:/usr/bin:/bin"})
        process.stdin.write("질문".encode())
        process.stdin.close()
        return process, calls
    return start


def _finish(started):
    process, calls = started
    return process.stdout.read().decode(), process.wait(10), calls()


LAB_BODIES = {
    "claude_code": CLAUDE + """
    import os
    start(); text("강은 ")
    while not os.path.exists("gate"): time.sleep(.01)
    text("흐른다."); result("강은 흐른다.")
    """,
    "codex": CODEX + """
    import os
    def turn(m):
        item("started", "c", phase="commentary"); delta("c", "Thinking."); item("completed", "c", "Thinking.", "commentary")
        item("started", "a"); delta("a", "강은 ")
        while not os.path.exists("gate"): time.sleep(.01)
        delta("a", "흐른다."); item("completed", "a", "강은 흐른다."); done()
    serve(turn)
    """,
}


@pytest.mark.parametrize("provider", LAB_BODIES)
def test_adapter_prints_text_before_the_answer_is_finished(adapter, tmp_path, provider):
    started = adapter(provider, LAB_BODIES[provider])
    assert started[0].stdout.read1(100).decode() == "강은 "
    (tmp_path / "gate").touch()
    text, code, calls = _finish(started)
    assert (text, code) == ("흐른다.", 0)
    if provider == "claude_code":
        args = calls[0]["args"]
        assert args[args.index("--tools") + 1] == "" and args[args.index("--model") + 1] == "m"
        assert args[args.index("--permission-mode") + 1] == "dontAsk"
    else:
        sent = {c["sent"].get("method"): c["sent"].get("params") for c in calls if "sent" in c}
        thread = sent["thread/start"]
        assert (thread["sandbox"], thread["approvalPolicy"], thread["ephemeral"], thread["model"]) == (
            "read-only", "never", True, "m")
        assert sent["turn/start"]["input"] == [{"type": "text", "text": "질문"}]


@pytest.mark.parametrize("provider, body", [
    ("claude_code", CLAUDE + """
    start(); text("It is a d"); start(); text("It is "); text("a cat."); result("It is a cat.")
    """),
    ("codex", CODEX + """
    def turn(m):
        item("started", "a"); delta("a", "It is a d")
        item("started", "b"); delta("b", "It is "); delta("b", "a cat."); item("completed", "b", "It is a cat."); done()
    serve(turn)
    """),
])
def test_adapter_marks_an_answer_written_anew(adapter, provider, body):
    assert _finish(adapter(provider, body))[:2] == ("It is a d\x1eIt is a cat.", 0)


@pytest.mark.parametrize("provider, body", [
    ("claude_code", CLAUDE + """
    start(); text("It is"); out(type="result", result="You've hit your limit", is_error=True); sys.exit(1)
    """),
    ("codex", CODEX + """
    serve(lambda m: done("failed", {"message": "You've hit your limit"}))
    """),
])
def test_adapter_failure_ends_with_the_reason(adapter, provider, body):
    text, code, _ = _finish(adapter(provider, body))
    assert text.endswith("You've hit your limit") and code != 0


def test_adapter_passes_no_empty_model(adapter):
    _, _, calls = _finish(adapter("claude_code", CLAUDE + "\n    result('ok')\n", model=""))
    assert "--model" not in calls[0]["args"]


def test_example_profiles_use_the_adapter_that_the_image_contains():
    providers = json.loads((LAB / "runner.example.json").read_text())["providers"]
    for name in ("claude_code", "codex"):
        assert providers[name]["run"] == ["python3", "/opt/easypaper/cli_stream_adapter.py", name, "{model}"]
    assert "cli_stream_adapter.py /opt/easypaper/" in (LAB / "Dockerfile.cli").read_text()
    assert "/opt/easypaper" in (LAB / "build-cli-runtime.sh").read_text()


def test_runner_keeps_characters_that_a_read_cuts_in_half(monkeypatch):
    # 4096-byte reads end inside a 3-byte character.
    script = "import sys; sys.stdout.buffer.write(('a' + '가' * 5000).encode()); sys.stdout.flush()"
    monkeypatch.setattr(runner, "command", lambda *a: ([sys.executable, "-c", script], [sys.executable, "-c", "pass"]))
    chunks = []

    async def emit(text):
        chunks.append(text)

    request = runner.Inference(account="a" * 32, provider="codex", prompt="")
    assert asyncio.run(runner.execute(request, "run", emit)) == 0
    assert "".join(chunks) == "a" + "가" * 5000


def test_runner_keeps_the_answer_of_a_cli_that_exits_before_reading_the_prompt(monkeypatch):
    uvloop = pytest.importorskip("uvloop")  # the loop uvicorn runs; its closed pipe raises RuntimeError
    monkeypatch.setattr(runner, "command", lambda *a: ([sys.executable, "-c", "print('answer')"], [sys.executable, "-c", "pass"]))
    start = asyncio.create_subprocess_exec

    async def start_and_let_exit(*args, **kwargs):
        process = await start(*args, **kwargs)
        await process.wait()
        return process

    monkeypatch.setattr(runner.asyncio, "create_subprocess_exec", start_and_let_exit)
    chunks = []

    async def emit(text):
        chunks.append(text)

    request = runner.Inference(account="a" * 32, provider="codex", prompt="question")
    with asyncio.Runner(loop_factory=uvloop.new_event_loop) as loop:
        assert loop.run(runner.execute(request, "run", emit)) == 0
    assert "".join(chunks) == "answer\n"


@pytest.mark.parametrize("live", [True, False])
@pytest.mark.parametrize("pieces, live_tokens, answer", [
    (["one ", "two"], ["one ", "two"], "one two"),
    (["It is a d", "\x1eIt is ", "a cat."], ["It is a d", "It is ", "a cat."], "It is a cat."),
    (["It is a d\x1eIt was\x1e", "It is a cat."], ["It is a d", "It was", "", "It is a cat."], "It is a cat."),
])
def test_application_replaces_an_answer_written_anew(monkeypatch, live, pieces, live_tokens, answer):
    body = "".join(json.dumps({"text": piece}) + "\n" for piece in pieces)
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text=body))
    monkeypatch.setattr(lab_runner, "client", lambda: httpx.AsyncClient(transport=transport, base_url="http://runner"))
    monkeypatch.setattr(lab_runner.lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(lab_runner.lab, "require_access", lambda username: {"id": "a" * 32})

    async def run():
        stream = lab_runner.stream("codex", "q", "m", None)
        return [token async for token in (llm_client.live_tokens(stream) if live else stream)]

    tokens = asyncio.run(run())
    if live:
        assert tokens == live_tokens and final_text(tokens) == answer
    else:
        # A caller that keeps every token must never see text that is taken back.
        assert "".join(tokens) == answer
