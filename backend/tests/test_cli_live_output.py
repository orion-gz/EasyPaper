"""Claude Code and Codex hand over an answer while it is being written, to callers that show it live."""

import asyncio
import json
import os
import stat
import sys
import textwrap

import pytest

import services.llm_client as llm_client
from services.generation_errors import GenerationError, chat_error_payload


@pytest.fixture()
def fake_cli(isolated_dirs, tmp_path, monkeypatch):
    """Install a script as both CLIs. It logs each call's arguments and stdin lines to calls.jsonl."""
    log = tmp_path / "calls.jsonl"

    def install(body):
        script = tmp_path / "fake-cli"
        script.write_text(f"#!{sys.executable}\n" + textwrap.dedent("""
            import json, sys, time
            args = sys.argv[1:]
            def log(**entry):
                with open(LOG, "a") as f: f.write(json.dumps(entry) + "\\n")
            def out(**event): print(json.dumps(event), flush=True)
            log(args=args)
        """).replace("LOG", repr(str(log))) + textwrap.dedent(body))
        script.chmod(script.stat().st_mode | stat.S_IEXEC)
        monkeypatch.setattr(llm_client, "get_claude_code_path", lambda: str(script))
        monkeypatch.setattr(llm_client, "get_codex_path", lambda: str(script))
        return lambda: [json.loads(line) for line in log.read_text().splitlines()]
    return install


def collect(stream, live=True):
    async def run():
        return [token async for token in (llm_client.live_tokens(stream) if live else stream)]
    return asyncio.run(run())


def final_text(tokens):
    text = ""
    for token in tokens:
        text = str(token) if isinstance(token, llm_client.AnswerRestart) else text + token
    return text


CLAUDE = """
    sys.stdin.read()
    def ev(**event): out(type="stream_event", event=event, parent_tool_use_id=None)
    def start(): ev(type="message_start", message={})
    def text(value): ev(type="content_block_delta", index=0, delta={"type": "text_delta", "text": value})
    def result(value, **extra): out(type="result", result=value, is_error=False, **extra)
"""


def test_claude_code_yields_text_before_the_answer_is_finished(fake_cli, tmp_path):
    gate = tmp_path / "gate"
    calls = fake_cli(CLAUDE + f"""
    import os
    out(type="system", subtype="init")
    start(); ev(type="content_block_delta", index=0, delta={{"type": "thinking_delta", "thinking": "hmm"}})
    text("강은 ")
    while not os.path.exists({str(gate)!r}): time.sleep(.01)
    text("흐른다."); ev(type="message_stop")
    result("강은 흐른다.")
    """)

    async def run():
        tokens = []
        async for token in llm_client.live_tokens(llm_client.stream_claude_code("q", session_id="doc")):
            tokens.append(token)
            gate.touch()  # the CLI only goes on once the first piece has arrived here
        return tokens

    assert asyncio.run(asyncio.wait_for(run(), 20)) == ["강은 ", "흐른다."]
    args = calls()[0]["args"]
    assert args[args.index("--output-format") + 1] == "stream-json"
    assert "--include-partial-messages" in args and "--verbose" in args


def test_claude_code_keeps_text_output_for_callers_that_need_the_whole_answer(fake_cli):
    calls = fake_cli("""
    sys.stdin.read()
    print("whole answer", end="")
    """)
    assert collect(llm_client.stream_claude_code("q", session_id="doc"), live=False) == ["whole answer"]
    args = calls()[0]["args"]
    assert args[args.index("--output-format") + 1] == "text"


def test_claude_code_text_before_a_file_read_is_replaced_by_the_answer(fake_cli):
    fake_cli(CLAUDE + """
    start(); text("Let me look at the image."); ev(type="message_stop")
    out(type="user", message={"content": [{"type": "tool_result", "content": "x" * 300_000}]})
    start(); text("It is "); text("a cat."); ev(type="message_stop")
    result("It is a cat.")
    """)
    tokens = collect(llm_client.stream_claude_code("q", session_id="doc"))
    assert tokens == ["Let me look at the image.", "It is ", "a cat."]
    assert final_text(tokens) == "It is a cat."


@pytest.mark.parametrize("streamed", [["It is"], ["It was"], []])
def test_claude_code_ends_with_the_reported_result(fake_cli, streamed):
    fake_cli(CLAUDE + f"""
    start()
    for piece in {streamed!r}: text(piece)
    result("It is a cat.")
    """)
    assert final_text(collect(llm_client.stream_claude_code("q", session_id="doc"))) == "It is a cat."


def test_claude_code_failure_is_an_error_not_an_answer(fake_cli):
    fake_cli(CLAUDE + """
    out(type="assistant", message={"model": "<synthetic>", "content": [{"type": "text", "text": "You've hit your limit"}]})
    out(type="result", result="You've hit your limit · resets 3pm (UTC)", is_error=True)
    sys.exit(1)
    """)
    tokens = []

    async def run():
        async for token in llm_client.live_tokens(llm_client.stream_claude_code("q", session_id="doc")):
            tokens.append(token)

    with pytest.raises(GenerationError) as error:
        asyncio.run(run())
    assert tokens == [] and chat_error_payload(error.value)["code"] == "quota_exceeded"


def test_claude_code_starts_a_missing_conversation_live(fake_cli):
    calls = fake_cli(CLAUDE + """
    if "--resume" in args:
        out(type="result", is_error=True, errors=["No conversation found with session ID: x"])
        sys.exit(1)
    start(); text("ok"); result("ok")
    """)
    assert collect(llm_client.stream_claude_code("q", session_id="doc")) == ["ok"]
    assert ["--resume" in call["args"] for call in calls()] == [True, False]


# A stand-in for `codex app-server`: answers the handshake, then runs `turn()`.
CODEX = """
    def note(method, **params): out(method=method, params=params)
    def item(state, id, text="", phase=None):
        note("item/" + state, item={"type": "agentMessage", "id": id, "text": text, "phase": phase}, turnId="t1")
    def delta(id, value): note("item/agentMessage/delta", itemId=id, delta=value, turnId="t1")
    def usage(turn, inp, cached, outp, before=0):
        def count(more): return {"inputTokens": inp + more, "cachedInputTokens": cached + more, "outputTokens": outp + more,
                                 "cacheWriteInputTokens": more}
        note("thread/tokenUsage/updated", turnId=turn, tokenUsage={"last": count(0), "total": count(before)})
    def done(status="completed", error=None): note("turn/completed", turn={"id": "t1", "status": status, "error": error})
    def serve(turn, open_thread=lambda m: {"result": {"thread": {"id": "thread-new"}}}):
        for line in sys.stdin:
            m = json.loads(line); log(sent=m)
            if m.get("method") == "initialize": out(id=m["id"], result={})
            elif m.get("method", "").startswith("thread/"): out(id=m["id"], **open_thread(m))
            elif m.get("method") == "turn/start":
                out(id=m["id"], result={"turn": {"id": "t1"}}); turn(m)
"""


def test_codex_yields_text_before_the_answer_is_finished(fake_cli, tmp_path):
    gate = tmp_path / "gate"
    calls = fake_cli(CODEX + f"""
    import os
    def turn(m):
        usage("earlier-turn", 900, 900, 9)
        item("started", "c", phase="commentary"); delta("c", "Thinking about it."); item("completed", "c", "Thinking about it.", "commentary")
        item("started", "a"); delta("a", "강은 ")
        while not os.path.exists({str(gate)!r}): time.sleep(.01)
        delta("a", "흐른다."); item("completed", "a", "강은 흐른다."); usage("t1", 100, 40, 5); done()
    serve(turn)
    """)
    recorded = []
    llm_client_record, llm_client._record_cli_call = llm_client._record_cli_call, lambda *a: recorded.append(a)
    try:
        async def run():
            tokens = []
            stream = llm_client.stream_codex("질문", model="gpt-x|low", session_id="doc", is_chat=True, image_path="/tmp/a.png")
            async for token in llm_client.live_tokens(stream):
                tokens.append(token)
                gate.touch()
            return tokens
        assert asyncio.run(asyncio.wait_for(run(), 20)) == ["강은 ", "흐른다."]
    finally:
        llm_client._record_cli_call = llm_client_record
    sent = [call["sent"] for call in calls() if "sent" in call]
    thread = next(m["params"] for m in sent if m.get("method") == "thread/start")
    assert thread["sandbox"] == "read-only" and thread["approvalPolicy"] == "never" and thread["model"] == "gpt-x"
    turn_input = next(m["params"]["input"] for m in sent if m.get("method") == "turn/start")
    assert "질문" in turn_input[0]["text"] and turn_input[1] == {"type": "localImage", "path": "/tmp/a.png"}
    assert "app-server" in calls()[0]["args"]
    assert llm_client.get_provider_session_meta("doc", "codex")["conversation_id"] == "thread-new"
    assert recorded == [("codex", "gpt-x", None, True, {
        "input_tokens": 100, "output_tokens": 5, "cache_read_tokens": 40, "cache_write_tokens": 0})]


def test_codex_records_only_what_each_question_used(fake_cli, monkeypatch):
    """`codex exec` reports the total of the whole conversation, not of the question."""
    recorded = []
    monkeypatch.setattr(llm_client, "_record_cli_call", lambda *a: recorded.append(a[-1] and list(a[-1].values())))
    totals = iter([100, 250, None, 700])

    def ask(live=False):
        total = next(totals)
        fake_cli(CODEX + f"""
    def turn(m): item("completed", "a", "ok"); usage("t1", 150, 150, 150, before=250); done()
    if args[0] == "app-server":
        serve(turn, lambda m: {{"result": {{"thread": {{"id": "thread-new"}}}}}}); sys.exit()
    sys.stdin.read()
    out(type="thread.started", thread_id="thread-new")
    out(type="item.completed", item={{"type": "agent_message", "text": "ok"}})
    out(type="turn.completed", usage=dict.fromkeys(
        ["input_tokens", "output_tokens", "cached_input_tokens", "cache_write_input_tokens"], {total}))
    """)
        assert "".join(collect(llm_client.stream_codex("q", session_id="doc"), live=live)) == "ok"

    ask()
    ask()
    ask(live=True)  # the same conversation through the other interface: 150 more, 400 in all
    ask()
    assert recorded == [[100] * 4, [150] * 4, [150, 150, 150, 0], [300, 300, 300, 450]]


def test_codex_conversation_of_an_older_version_is_not_counted_from_its_start(fake_cli, monkeypatch):
    recorded = []
    monkeypatch.setattr(llm_client, "_record_cli_call", lambda *a: recorded.append(a[-1]))
    llm_client.save_provider_session_meta("doc", provider="codex", conversation_id="thread-old")
    fake_cli("""
    sys.stdin.read()
    out(type="item.completed", item={"type": "agent_message", "text": "ok"})
    out(type="turn.completed", usage={"input_tokens": 9000, "output_tokens": 90})
    """)
    collect(llm_client.stream_codex("q", session_id="doc"), live=False)
    collect(llm_client.stream_codex("q", session_id="doc"), live=False)
    assert recorded == [None, {"input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_write_tokens": 0}]


def test_codex_answer_cut_off_by_a_reconnect_is_written_again(fake_cli):
    fake_cli(CODEX + """
    def turn(m):
        item("started", "a"); delta("a", "It is a d")
        note("error", error={"message": "stream disconnected"}, willRetry=True)
        item("started", "b"); delta("b", "It is "); delta("b", "a cat."); item("completed", "b", "It is a cat."); done()
    serve(turn)
    """)
    assert final_text(collect(llm_client.stream_codex("q", session_id="doc"))) == "It is a cat."


def test_codex_refuses_requests_nobody_can_approve(fake_cli):
    calls = fake_cli(CODEX + """
    def turn(m):
        out(id="ask", method="item/commandExecution/requestApproval", params={})
        log(sent=json.loads(sys.stdin.readline()))
        item("started", "a"); delta("a", "ok"); item("completed", "a", "ok"); done()
    serve(turn)
    """)
    assert collect(llm_client.stream_codex("q", session_id="doc")) == ["ok"]
    reply = next(c["sent"] for c in calls() if c.get("sent", {}).get("id") == "ask")
    assert "error" in reply


def test_codex_failed_turn_reports_the_provider_message(fake_cli):
    fake_cli(CODEX + """
    serve(lambda m: done("failed", {"message": "The 'gpt-6' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again."}))
    """)
    with pytest.raises(GenerationError) as error:
        collect(llm_client.stream_codex("q", session_id="doc"))
    assert chat_error_payload(error.value)["code"] == "client_outdated"


def test_codex_lost_thread_starts_again_live_with_the_full_prompt(fake_cli):
    llm_client.save_provider_session_meta("doc", provider="codex", conversation_id="thread-old")
    llm_client._mark_session_flag("doc", "codex", "chat_context_sent")
    calls = fake_cli(CODEX + """
    def turn(m): item("started", "a"); delta("a", "ok"); item("completed", "a", "ok"); done()
    serve(turn, lambda m: {"error": {"code": -32600, "message": "no rollout found for thread id x"}}
          if m["method"] == "thread/resume" else {"result": {"thread": {"id": "thread-new"}}})
    """)
    assert collect(llm_client.stream_codex("short", session_id="doc", fresh_prompt="FULL RULES")) == ["ok"]
    text = next(c["sent"]["params"]["input"][0]["text"] for c in calls() if c.get("sent", {}).get("method") == "turn/start")
    assert "FULL RULES" in text and "short" not in text
    meta = llm_client.get_provider_session_meta("doc", "codex")
    assert meta["conversation_id"] == "thread-new" and "chat_context_sent" not in meta


@pytest.mark.parametrize("refusal", [
    'print("error: unrecognized subcommand", file=sys.stderr); sys.exit(2)',
    'm = json.loads(sys.stdin.readline()); out(id=m["id"], error={"code": -32601, "message": "unknown method"}); sys.stdin.read(); sys.exit(0)',
])
def test_codex_without_a_usable_app_server_answers_through_exec(fake_cli, refusal):
    calls = fake_cli(f"""
    if args[0] == "app-server":
        {refusal}
    sys.stdin.read()
    out(type="thread.started", thread_id="thread-new")
    out(type="item.completed", item={{"type": "agent_message", "text": "a whole answer " * 10_000}})
    """)
    assert "".join(collect(llm_client.stream_codex("q", session_id="doc"))) == "a whole answer " * 10_000
    assert [call["args"][0] for call in calls()] == ["app-server", "exec"]


def test_codex_stops_when_the_reader_stops(fake_cli, tmp_path):
    pid_file = tmp_path / "pid"
    fake_cli(CODEX + f"""
    import os
    open({str(pid_file)!r}, "w").write(str(os.getpid()))
    def turn(m): item("started", "a"); delta("a", "one "); time.sleep(60)
    serve(turn)
    """)

    async def run():
        async def read():
            async for _ in llm_client.live_tokens(llm_client.stream_codex("q", session_id="doc")):
                started.set()
        started = asyncio.Event()
        task = asyncio.create_task(read())
        await asyncio.wait_for(started.wait(), 20)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        with pytest.raises(ProcessLookupError):
            os.kill(int(pid_file.read_text()), 0)
    asyncio.run(run())


# --- Every chat screen shows CLI text as it arrives, and drops text the model took back ---

LIVE_ANSWER = CLAUDE + """
    start(); text("Let me open "); text("the file first."); ev(type="message_stop")
    start(); text("Accuracy improved "); text("a lot, "); text("as the table shows."); ev(type="message_stop")
    result("Accuracy improved a lot, as the table shows.")
"""


def _ask_paper(client, chat, isolated_dirs, **extra):
    from tests.test_grounded_screen_context import _chat_document
    _chat_document(isolated_dirs)
    if chat == "paper2code":
        db = isolated_dirs["db"]
        db.db_upsert_paper2code_project("grounded-doc", status="ready", language="python", overview_summary="x")
        db.db_replace_paper2code_concepts("grounded-doc", [{
            "id": "c1", "position": 0, "title": "Step", "summary": "s", "paper_page_num": 1, "original_code": "y = 1"}])
        return client.post("/api/paper2code/grounded-doc/chat/stream", json={
            "question": "Explain", "target_type": "concept", "concept_id": "c1", **extra})
    return client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": "Explain the accuracy result"}], **extra})


def _ask_group(client, chat, isolated_dirs, **extra):
    from tests.test_chat_graph import _two_papers
    _two_papers(isolated_dirs)
    ids = ["rgchat-doc-1", "rgchat-doc-2"]
    body = {"new_conversation": True, "messages": [{"role": "user", "content": "Compare them"}]}
    if chat == "compare":
        return client.post("/api/chat/compare/stream", json={**body, "doc_ids": ids, **extra})
    if chat == "whiteboard":
        from services.whiteboards import create_whiteboard
        body["board_id"] = create_whiteboard("testuser", "Board")["id"]
    return client.post("/api/chat/graph/stream", json={
        **body, "kind": chat, "primary_doc_id": ids[0], "related_doc_ids": ids[1:], **extra})


def _ask_page(client, chat, isolated_dirs, **extra):
    return client.post("/api/chat/page/stream", json={
        "kind": chat, "mode": "research", "new_conversation": True,
        "messages": [{"role": "user", "content": "What next?"}], **extra})


@pytest.mark.parametrize("chat, ask", [
    ("document", _ask_paper), ("paper2code", _ask_paper), ("compare", _ask_group), ("graph", _ask_group),
    ("whiteboard", _ask_group), ("library", _ask_page), ("history", _ask_page),
])
def test_chat_shows_cli_text_as_it_is_written(fake_cli, test_client, isolated_dirs, monkeypatch, chat, ask):
    from routers.chat import sessions
    from tests.test_grounded_screen_context import _events
    for name in ("get_chat_provider", "get_whiteboard_provider"):
        monkeypatch.setattr(f"config.{name}", lambda: "claude_code")
        monkeypatch.setattr(llm_client, name, lambda: "claude_code")
    fake_cli(LIVE_ANSWER)
    try:
        response = ask(test_client, chat, isolated_dirs)
        assert response.status_code == 200, response.text
        events = _events(response)
    finally:
        for key in [key for key in sessions if key.startswith(("rgchat-doc-", "grounded-doc"))]:
            del sessions[key]

    shown, frames = "", []
    for name, payload in events:
        if name in ("answer", "answer_replace"):
            shown = shown + payload["delta"] if name == "answer" else payload["text"]
            frames.append(shown)
    assert any(frame.startswith("Let me") for frame in frames)
    assert any(frame.startswith("Accuracy") and frame != shown for frame in frames)
    assert shown == "Accuracy improved a lot, as the table shows."
    # The saved answer is the one on screen.
    conversation = next((payload["id"] for name, payload in events if name == "conversation"), None)
    messages = (test_client.get(f"/api/conversations/{conversation}/messages").json()["messages"] if conversation
                else isolated_dirs["db"].db_get_chat_history("grounded-doc"))
    assert [m["content"] for m in messages if m["role"] == "assistant"] == [shown]


def test_whiteboard_note_shows_cli_text_as_it_is_written(fake_cli, test_client, isolated_dirs, monkeypatch):
    monkeypatch.setattr(llm_client, "get_whiteboard_provider", lambda: "claude_code")
    fake_cli(LIVE_ANSWER)
    response = test_client.post("/api/whiteboards/ai-synthesize", json={
        "prompt": "Summarize", "docs": [], "notes": [{"title": "n", "content": "Accuracy improved"}], "language": "en"})
    events = [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]
    assert events == [
        {"token": "Let me open "}, {"token": "the file first."},
        {"token": "Accuracy improved ", "restart": True}, {"token": "a lot, "}, {"token": "as the table shows."},
        {"done": True},
    ]


# --- A page translation is shown while it is written; only the finished text is stored ---

LIVE_TRANSLATION = CLAUDE + """
    start(); text("[S0] 정확"); time.sleep(PAUSE)
    start(); text("[S0] 정확도가 "); text("올랐다."); ev(type="message_stop")
    result("[S0] 정확도가 올랐다.")
"""


@pytest.fixture()
def cli_translation(isolated_dirs, monkeypatch):
    from routers import translate
    from services import translation_job
    from tests.test_grounded_screen_context import _chat_document
    _chat_document(isolated_dirs)
    for module in (llm_client, translate, translation_job):
        monkeypatch.setattr(module, "get_trans_provider", lambda: "claude_code")
    yield "grounded-doc"
    from routers.chat import sessions
    sessions.pop("grounded-doc", None)


def test_page_translation_shows_cli_text_as_it_is_written(fake_cli, test_client, cli_translation):
    fake_cli(LIVE_TRANSLATION.replace("PAUSE", "0"))
    url = f"/api/translate/{cli_translation}/1?source_lang=en"
    events = [json.loads(line[6:]) for line in test_client.get(url).text.splitlines() if line.startswith("data: ")]
    assert [(e["content"], e.get("restart", False)) for e in events[:-1]] == [
        ("[S0] 정확", False), ("[S0] 정확도가 ", True), ("올랐다.", False)]
    assert events[-1]["done"] and "error" not in events[-1]
    # What is stored is the answer that counts.
    stored = [json.loads(line[6:]) for line in test_client.get(url).text.splitlines() if line.startswith("data: ")]
    assert stored[-1]["cached"] and "".join(e["content"] for e in stored) == "정확도가 올랐다."


def test_translation_job_reports_the_page_it_is_writing(fake_cli, cli_translation):
    from services import translation_job
    fake_cli(LIVE_TRANSLATION.replace("PAUSE", "1"))

    async def run():
        translation_job.start_job(cli_translation, [{"page_num": 1, "text": "Accuracy improved."}], source_lang="en")
        seen = []
        while (job := translation_job.get_job_status(cli_translation))["status"] == "running":
            if job.get("live_page") and job["live_page"] not in seen:
                seen.append(job["live_page"])
            await asyncio.sleep(.02)
        return seen, job
    seen, job = asyncio.run(asyncio.wait_for(run(), 30))
    assert {"page_num": 1, "text": "[S0] 정확"} in seen
    assert job["status"] == "completed" and "live_page" not in job
    from services.library import get_translation_full
    from services.document_policy import translation_cache_candidates
    suffix = translation_cache_candidates("research", "research_paper", "ko", "academic", False, True, False, "en")[0]
    assert get_translation_full(cli_translation, 1, suffix, fallback=False)["translation"] == "정확도가 올랐다."
