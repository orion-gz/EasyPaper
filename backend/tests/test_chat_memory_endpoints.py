"""The chats look up what was made or discussed elsewhere, show it, and keep it with the answer."""
import asyncio

import pytest

from services.library_passages import PASSAGE_RULE
from services.memory_items import Shelf
from services.memory_notes import add_note, list_notes
from tests.test_chat_page import _patch_resolver
from tests.test_chat_page_reading import PAGES, _ask, _claude_code, _events, _model, _shown, paper  # noqa: F401  (fixture)
from tests.test_cli_live_output import _ask_group, _ask_page, _ask_paper
from tests.test_library_passages import _doc
from tests.test_memory_items import chat, ref, stored  # noqa: F401  (fixture)


def _recall(title, words):
    return lambda _pages: f"<<<RECALL: {ref(title)} | {words}>>>"


def _messages(client, events):
    conversation = dict(events)["conversation"]["id"]
    return client.get(f"/api/conversations/{conversation}/messages").json()["messages"]


def test_a_recall_is_shown_saved_and_not_verified_again(test_client, paper, stored, monkeypatch):
    calls = _model(monkeypatch, _recall("LoRA", "loss"), lambda ev: f"LoRA keeps it at 0.07. The design starts here [E:{ev[3]}].")
    events = _ask(test_client, "전에 만든 손실 함수랑 뭐가 달라?", use_memory=True, new_conversation=True)
    names = [name for name, _ in events]
    assert ("recalling", {"words": "loss"}) in events and names.index("recalling") < names.index("answer")
    assert len(calls) == 2 and "temperature = 0.07" in calls[1]["header"]      # the uncited 0.07 starts no verification
    assert _shown(events) == "LoRA keeps it at 0.07. The design starts here [p.3]."
    verification = dict(events)["verification"]
    source, = verification["memory"]
    assert (source["id"], source["kind"], source["title"]) == ("lora", "paper", "LoRA") and "code" in source["found"]
    assert verification["risks"] == [] and verification["semantic"]["status"] == "not_required"
    messages = _messages(test_client, events)
    assert len(messages) == 2 and messages[1]["verification"]["memory"] == [source] and "RECALL" not in str(messages)


@pytest.mark.parametrize("legacy", [False, True])
def test_a_resumed_conversation_gets_the_list_again_only_after_a_change(test_client, paper, stored, monkeypatch, legacy):
    prompts = _claude_code(monkeypatch, ["One.", "Two.", "Three."])
    events = _ask(test_client, "First?", use_memory=True, new_conversation=not legacy)
    here = {} if legacy else {"conversation_id": dict(events)["conversation"]["id"]}
    _ask(test_client, "Second?", use_memory=True, **here)
    for doc_id in ("new", "grounded-doc"):                                     # "Newest" had only a Brief until now
        chat("testuser", "document", doc_id, "Q Anything new?", "A Yes.")
    _ask(test_client, "Third?", use_memory=True, **here)
    first, second, third = prompts
    assert "| Newest | Brief\n" in first and "| Paper |" not in first          # the open conversation itself is not listed
    assert "Stored:" not in second and "reply only with <<<RECALL: ids" in second
    assert "(This replaces the earlier list and notes about the reader." in third
    assert "| Newest | Brief, questions\n" in third and "(open now) | Paper | questions\n" in third


def test_without_use_memory_nothing_changes(test_client, paper, stored, monkeypatch):
    given = []

    async def fake_stream(_system_prompt, _messages, turn_header="", memory_prompt=None, memory_reminder="", **_kwargs):
        given.append((memory_prompt, memory_reminder, "MEMORY" in turn_header))
        yield "Done."
    monkeypatch.setattr("routers.chat.stream_chat", fake_stream)
    events = _ask(test_client, "전에 만든 손실 함수랑 뭐가 달라?")
    assert given == [("", "", False)] and _shown(events) == "Done."
    assert "memory" not in dict(events)["verification"]


def test_asking_for_verification_still_verifies(test_client, paper, stored, monkeypatch):
    calls = _model(monkeypatch, _recall("LoRA", "loss"), lambda ev: f"It starts here [E:{ev[3]}].", lambda _ev: '{"results": []}')
    verification = dict(_ask(test_client, "손실 함수는?", use_memory=True, verify_evidence=True))["verification"]
    assert len(calls) == 3 and verification["semantic"]["mode"] != "not_run" and verification["memory"]


def test_answer_again_may_recall_again(test_client, paper, stored, monkeypatch):
    _model(monkeypatch, _recall("LoRA", "loss"), lambda _ev: "From LoRA.", _recall("Variants", "cheaper"), lambda _ev: "From the board.")
    events = _ask(test_client, "zebra?", use_memory=True, new_conversation=True)
    again = _ask(test_client, "zebra?", use_memory=True, conversation_id=dict(events)["conversation"]["id"],
                 regenerate_message_id=dict(events)["question"]["message_id"])
    assert _shown(again) == "From the board."
    question, answer = _messages(test_client, events)
    assert (question["role"], answer["content"]) == ("user", "From the board.")
    assert [source["title"] for source in answer["verification"]["memory"]] == ["Variants"]


def test_stop_during_the_recall_saves_no_answer(test_client, paper, stored, monkeypatch):
    from routers.chat import ChatRequest, chat_stream
    calls = _model(monkeypatch, _recall("LoRA", "loss"), lambda _ev: "Never asked for.")

    async def ask_and_stop():
        stream = (await chat_stream(ChatRequest(
            session_id="grounded-doc", messages=[{"role": "user", "content": "손실 함수는?"}], use_memory=True,
            new_conversation=True), "testuser")).body_iterator
        frames = []
        async for frame in stream:
            frames.append(frame)
            if frame.startswith("event: recalling"):
                break
        await stream.aclose()
        return frames
    frames = asyncio.run(ask_and_stop())
    assert frames[-1].startswith("event: recalling") and len(calls) == 1
    conversation, = [c for c in test_client.get("/api/conversations").json()["conversations"] if c["target"] == "grounded-doc"]
    messages = test_client.get(f"/api/conversations/{conversation['id']}/messages").json()["messages"]
    assert [message["role"] for message in messages] == ["user"]


@pytest.mark.parametrize("remark", ["", "I need my notes.\n"])
def test_only_marker_lines_is_no_answer(test_client, paper, stored, monkeypatch, remark):
    _model(monkeypatch, lambda ev: remark + _recall("LoRA", "loss")(ev), _recall("LoRA", "rank"))
    events = _ask(test_client, "손실 함수는?", use_memory=True)
    assert _shown(events) == "" and dict(events)["done"]["answer_message_id"] is None


def test_paper2code_recalls_and_reads_in_one_more_call(test_client, paper, stored, monkeypatch):
    stored.db_upsert_paper2code_project("grounded-doc", status="ready", language="python", overview_summary="A")
    concept, = stored.db_replace_paper2code_concepts("grounded-doc", [{"title": "Loss", "original_code": "loss = 0"}])
    monkeypatch.setattr("routers.paper2code.get_chat_provider", lambda: "claude_code")
    calls = _model(monkeypatch, lambda ev: "<<<READ:6>>>\n" + _recall("LoRA", "loss")(ev),
                   lambda ev: f"LoRA keeps it at 0.07, here it is 91 [E:{ev[6]}].", target="routers.paper2code.stream_with_override")
    events = _events(test_client.post("/api/paper2code/grounded-doc/chat/stream", json={
        "question": "전에 만든 손실 함수랑 뭐가 달라?", "concept_id": concept["id"], "use_memory": True}))
    assert len(calls) == 2 and 6 in calls[1]["pages"] and "temperature = 0.07" in calls[1]["header"]
    assert ("recalling", {"words": "loss"}) in events and ("reading", {"pages": [6]}) in events
    assert _shown(events) == "LoRA keeps it at 0.07, here it is 91 [p.6]."
    question, answer = _messages(test_client, events)
    assert answer["content"] == _shown(events) and [item["page_num"] for item in answer["evidence"]] == [6]
    assert [source["title"] for source in answer["verification"]["memory"]] == ["LoRA"] and "items" not in answer["verification"]
    assert "RECALL" not in str((question, answer))


# Every chat, and how its rules name what is on screen.
CHATS = {
    "document": "this document", "paper2code": "this document", "compare": "the compared papers",
    "graph": "the selected papers", "whiteboard": "this board", "library": "the page on screen",
    "dashboard": "the page on screen", "history": "the page on screen", "notes": "the page on screen"}


@pytest.fixture()
def ask_chat(test_client, stored, isolated_dirs, monkeypatch):
    """Asks a chat about the screen, a paper, the papers "Sparse Attention Transformer" and "Vanilla Transformer", or
    those two on the board "Variants"."""
    from routers.chat import sessions
    board = next(place.id for place in Shelf("testuser").places if place.title == "Variants")
    monkeypatch.setattr("config.get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr("routers.paper2code.get_chat_provider", lambda: "claude_code")

    def ask(kind, **extra):
        send = {"document": _ask_paper, "paper2code": _ask_paper,
                "compare": _ask_group, "graph": _ask_group, "whiteboard": _ask_group}.get(kind, _ask_page)
        here = {"board_id": board} if kind == "whiteboard" else {}
        return _events(send(test_client, kind, isolated_dirs, **{"use_memory": True, "new_conversation": True, **here, **extra}))
    yield ask
    for doc_id in ("grounded-doc", "rgchat-doc-1", "rgchat-doc-2"):
        sessions.pop(doc_id, None)


def _stream_of(kind):
    return "routers.paper2code.stream_with_override" if kind == "paper2code" else "routers.chat.stream_chat"


@pytest.mark.parametrize("kind", CHATS)
def test_the_next_question_gets_only_the_reminder(ask_chat, monkeypatch, kind):
    prompts = _claude_code(monkeypatch, ["Done."] * 8)
    events = ask_chat(kind, enable_ui=False)   # "Compare them" would ask for a widget too
    ask_chat(kind, enable_ui=False, new_conversation=False, conversation_id=dict(events)["conversation"]["id"])
    first, second = [prompt for prompt in prompts if "User Question:" in prompt]   # a comparison also sorts its question
    assert first.count("Stored:") == 1 and f"sets {CHATS[kind]} against" in first
    assert ("(open now)" in first) is (kind in ("paper2code", "compare", "whiteboard"))
    assert "Stored:" not in second and "reply only with <<<RECALL: ids" in second
    assert ("verification" in dict(events)) is (kind in ("document", "paper2code"))   # nothing was looked up


@pytest.mark.parametrize("kind", CHATS)
def test_the_open_conversation_is_not_looked_up(ask_chat, monkeypatch, kind):
    calls = _model(monkeypatch, lambda _ev: "The zebra count is twelve.", lambda _ev: "<<<RECALL: zebra>>>", lambda _ev: "Done.",
                   target=_stream_of(kind))
    events = ask_chat(kind, enable_ui=False)
    ask_chat(kind, enable_ui=False, new_conversation=False, conversation_id=dict(events)["conversation"]["id"])
    _, question, again = calls
    assert "[FOUND IN MEMORY for zebra]" in again["header"] and "zebra count" not in again["header"]
    assert "not a new question" in again["question"] and "not a new question" not in question["question"]


@pytest.mark.parametrize("kind", CHATS)
@pytest.mark.parametrize("why", ["switched off", "Ollama"])
def test_no_memory_when(ask_chat, monkeypatch, kind, why):
    if why == "Ollama":
        monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
        monkeypatch.setattr("routers.paper2code.get_chat_provider", lambda: "ollama")
    calls = _model(monkeypatch, lambda _ev: "Done.", target=_stream_of(kind))
    add_note("testuser", "Studies RL")
    ask_chat(kind, enable_ui=False, use_memory=why == "Ollama")
    assert not any(word in str(calls[0]) for word in ("MEMORY", "RECALL", "NOTING"))
    assert ("- Studies RL\n" in calls[0]["memory"]) is (why == "Ollama") and ("Studies RL" in str(calls[0])) is (why == "Ollama")
    assert [note["text"] for note in list_notes("testuser")] == ["Studies RL"]


@pytest.mark.parametrize("kind, extra", [
    ("compare", {}), ("compare", {"enable_ui": False}), ("graph", {}), ("graph", {"enable_ui": False}), ("whiteboard", {}),
    ("library", {}), ("library", {"mode": "general"}), ("dashboard", {}), ("history", {}), ("notes", {}),
])
def test_the_other_chats_recall(ask_chat, test_client, monkeypatch, kind, extra):
    calls = _model(monkeypatch, lambda ev: "I need my notes.\n" + _recall("LoRA", "loss")(ev), lambda _ev: "LoRA keeps it at 0.07.")
    events = ask_chat(kind, **extra)
    names = [name for name, _ in events]
    assert events.count(("recalling", {"words": "loss"})) == 1 and names[-2:] == ["verification", "done"]
    assert len(calls) == 2 and "temperature = 0.07" in calls[1]["header"]
    assert PASSAGE_RULE not in calls[0]["header"]   # there are no excerpts to cite
    assert _shown(events) == "LoRA keeps it at 0.07." and "RECALL" not in str(events)
    question, answer = _messages(test_client, events)
    assert (question["role"], answer["content"]) == ("user", "LoRA keeps it at 0.07.")
    assert [source["title"] for source in answer["verification"]["memory"]] == ["LoRA"] and "RECALL" not in str((question, answer))


@pytest.mark.parametrize("kind", ["compare", "graph", "whiteboard"])
def test_a_paper_taken_out_of_the_question_is_not_looked_up(ask_chat, monkeypatch, kind):
    chat("testuser", "document", "rgchat-doc-2", "Q Which year?", "A PUBLISHED 2017")
    chat("testuser", "compare", "rgchat-doc-1,rgchat-doc-2", "Q Which one is older?", "A PUBLISHED three years apart")
    calls = _model(monkeypatch, *[lambda _ev: "<<<RECALL: published>>>", lambda _ev: "Done."] * 2)
    ask_chat(kind)
    ask_chat(kind, excluded_doc_ids=["rgchat-doc-2"], related_doc_ids=[])
    everything, found_all, without, found = calls
    assert "| Vanilla Transformer | questions" in everything["memory"] and found_all["header"].count("PUBLISHED") == 2
    assert "| Sparse Attention Transformer | memos\n" in without["memory"] and "[FOUND IN MEMORY for published]" in found["header"]
    assert not any(word in without["memory"] + found["header"] for word in ("Vanilla", "PUBLISHED"))
    # The selection in the graph and on a board changes from question to question, the compared papers do not.
    assert ("(open now) | Sparse Attention Transformer |" in without["memory"]) is (kind == "compare")


@pytest.mark.parametrize("kind", ["document", "compare", "graph"])
def test_a_widget_after_the_answer_gets_no_memory(ask_chat, stored, monkeypatch, kind):
    saved = []

    def widget(_ev):  # the reader may stop here, so the answer has to have its sources and its note already
        with stored.get_db() as conn:
            saved.extend(conn.execute("SELECT content, evidence_verification FROM chats ORDER BY id DESC LIMIT 1").fetchone())
        saved.extend(note["text"] for note in list_notes("testuser"))
        return "No widget."
    calls = _model(monkeypatch, _recall("LoRA", "loss"), lambda _ev: "LoRA keeps it at 0.07.\n<<<NOTE: Studies RL>>>", widget)
    events = ask_chat(kind, requested_skills=["a2ui"])
    assert [call["memory"] is None for call in calls] == [False, False, True] and "MEMORY" not in calls[2]["header"]
    assert saved[0] == "LoRA keeps it at 0.07." and '"title": "LoRA"' in saved[1] and saved[2:] == ["Studies RL"]
    assert dict(events)["done"]["answer_message_id"]


@pytest.mark.parametrize("kind", ["document", "compare", "graph"])
def test_an_answer_that_is_only_a_widget_keeps_its_sources_and_note(ask_chat, test_client, monkeypatch, kind):
    _model(monkeypatch, _recall("LoRA", "loss"), lambda _ev: "<<<SKILL:a2ui|the loss>>>\n<<<NOTE: Studies RL>>>",
           lambda _ev: '<a2ui>root = Text(text="0.07")</a2ui>')
    events = ask_chat(kind)
    assert "a2ui" in dict(events) and [name for name, _ in events].count("verification") == 1
    assert [payload["text"] for name, payload in events if name == "noted"] == ["Studies RL"]
    answer = _messages(test_client, events)[1]
    assert answer["content"] == "" and [source["title"] for source in answer["verification"]["memory"]] == ["LoRA"]
    assert dict(events)["verification"]["memory"] == answer["verification"]["memory"]


def test_paper2code_asks_with_its_own_provider(ask_chat, monkeypatch):
    calls = _model(monkeypatch, *[lambda _ev: "Done."] * 2, target=_stream_of("paper2code"))
    ask_chat("paper2code", provider="ollama", model="small")
    for name in ("config.get_chat_provider", "routers.paper2code.get_chat_provider"):
        monkeypatch.setattr(name, lambda: "ollama")
    ask_chat("paper2code", provider="codex", model="gpt-5.6-luna")
    assert ["Stored:" in call["memory"] for call in calls] == [False, True]


def test_the_open_board_comes_first(ask_chat, monkeypatch):
    calls = _model(monkeypatch, lambda _ev: "Done.")
    ask_chat("whiteboard")
    assert f"Stored:\n{ref('Variants')} (open now) | Variants | whiteboard, questions\n" in calls[0]["memory"]


def test_library_citations_and_sources_share_one_verification(ask_chat, test_client, isolated_dirs, monkeypatch):
    _doc(isolated_dirs, "p1", "Sparse Models", ["Intro.", "Warmup hurts recall in sparse models."])
    _model(monkeypatch, _recall("LoRA", "loss"), lambda ev: f"LoRA keeps it at 0.07, warmup hurts it here [E:{ev[2]}].")
    events = ask_chat("library", messages=[{"role": "user", "content": "Does warmup hurt recall?"}])
    assert _shown(events) == "LoRA keeps it at 0.07, warmup hurts it here [p.2]."
    verification = dict(events)["verification"]
    assert [source["title"] for source in verification["memory"]] == ["LoRA"] and verification["risks"] == []
    answer = _messages(test_client, events)[1]
    assert answer["verification"]["citation_links"] == verification["citation_links"] != {}
    assert answer["verification"]["memory"] == verification["memory"] and [i["doc_id"] for i in answer["evidence"]] == ["p1"]


@pytest.mark.parametrize("kind", ["library", "dashboard"])
def test_the_outside_papers_note_still_follows_a_recall(ask_chat, test_client, monkeypatch, kind):
    looked_up = []
    _patch_resolver(monkeypatch)
    monkeypatch.setattr("services.outside_papers._is_plausible_match", lambda title, _found: looked_up.append(title) or True)
    _model(monkeypatch, lambda ev: _recall("LoRA", "loss")(ev) + "\n<<<PAPERS>>>" + "\n- Too Early (2001)" * 15,
           lambda _ev: "LoRA keeps it at 0.07.\n<<<PAPERS>>>\n- Found Paper (2019)\n")
    events = ask_chat(kind)
    answer = _messages(test_client, events)[1]
    assert answer["content"] == _shown(events).strip() and "<<<" not in str(events) and len(looked_up) == 1
    assert answer["content"].startswith("LoRA keeps it at 0.07.\n") and "[Found Paper](https://doi.org/10.1/x) (2019)" in answer["content"]
    assert [source["title"] for source in answer["verification"]["memory"]] == ["LoRA"]


# ── Notes about the reader ───────────────────────────────

NOTE = "Sure, intuition first.\n<<<NOTE: Prefers intuition first>>>"


@pytest.mark.parametrize("kind", CHATS)
def test_every_chat_sends_noted_before_done(ask_chat, test_client, monkeypatch, kind):
    _model(monkeypatch, lambda _ev: NOTE, target=_stream_of(kind))
    events = ask_chat(kind, enable_ui=False)
    note = {"action": "added", "id": 1, "text": "Prefers intuition first"}
    assert events[-2] == ("noted", note) and events[-1][0] == "done" and [name for name, _ in events].count("noted") == 1
    answer = _messages(test_client, events)[1]
    assert _shown(events).strip() == answer["content"] == "Sure, intuition first." and "<<<" not in str(events)
    shown, = test_client.get("/api/memory").json()["notes"]
    label = {"compare": "Sparse Attention Transformer · Vanilla Transformer", "whiteboard": "Variants",
             "document": "Paper", "paper2code": "Paper"}.get(kind, "")
    assert (shown["text"], shown["source"], shown["about"]) == (note["text"], "ai", label)


@pytest.mark.parametrize("kind, reply, questions", [
    ("document", "<<<NOTE: Studies RL>>>", None),
    ("document", "<<<NOTE: Studies RL>>>\n<<<SQ>>>\nSQ1: Why there?", ["Why there?"]),
    ("document", "<<<SQ>>>\nSQ1: Why there?\n<<<NOTE: Studies RL>>>", ["Why there?"]),
    ("library", "<<<PAPERS>>>\n<<<NOTE: Studies RL>>>", None),
])
def test_a_note_without_an_answer_is_saved_and_confirmed(ask_chat, test_client, monkeypatch, kind, reply, questions):
    _model(monkeypatch, lambda _ev: reply)
    events = ask_chat(kind)
    assert _shown(events).strip() == "OK." == _messages(test_client, events)[1]["content"] and "error" not in dict(events)
    assert (dict(events)["done"].get("suggested_questions") or None) == questions
    assert dict(events)["noted"]["text"] == "Studies RL" and [note["text"] for note in list_notes("testuser")] == ["Studies RL"]


@pytest.mark.parametrize("kind", CHATS)
def test_a_failed_answer_notes_nothing(ask_chat, monkeypatch, kind):
    async def fails(*_args, **_kwargs):
        yield NOTE
        raise RuntimeError("connection lost")
    monkeypatch.setattr(_stream_of(kind), fails)
    events = ask_chat(kind, enable_ui=False)
    assert "error" in dict(events) and "noted" not in dict(events) and list_notes("testuser") == []


@pytest.mark.parametrize("stopped", [True, False], ids=["stopped", "page left"])
def test_only_a_stopped_answer_notes_nothing(test_client, paper, stored, monkeypatch, stopped):
    """An answer goes on without the page that asked for it, so leaving the page loses neither it nor its note."""
    from routers import chat
    from services import background_jobs
    _model(monkeypatch, lambda ev: _recall("LoRA", "loss")(ev) + "\n<<<NOTE: Studies RL>>>", lambda _ev: NOTE)
    model = chat.stream_chat

    async def slowly(*args, **kwargs):
        async for token in model(*args, **kwargs):
            yield token
            await asyncio.sleep(0.01)
    monkeypatch.setattr("routers.chat.stream_chat", slowly)

    async def ask_and_leave():
        response = await chat.chat_stream(chat.ChatRequest(
            session_id="grounded-doc", messages=[{"role": "user", "content": "손실 함수는?"}], use_memory=True,
            new_conversation=True), "testuser")
        async for frame in response.body_iterator:
            if frame.startswith("event: answer"):
                break
        await response.body_iterator.aclose()
        job = background_jobs.get_job(response.headers["X-Background-Job-Id"], "testuser")
        if stopped:
            await background_jobs.cancel_job(job.id, "testuser")
        await asyncio.wait_for(job.done_event.wait(), 10)
        return job.status
    assert asyncio.run(ask_and_leave()) == ("cancelled" if stopped else "succeeded")
    assert [note["text"] for note in list_notes("testuser")] == ([] if stopped else ["Prefers intuition first"])


@pytest.mark.parametrize("end", ["{sq}\n{note}", "{note}\n{sq}"], ids=["after", "before"])
def test_a_note_next_to_the_suggested_questions(test_client, paper, stored, monkeypatch, end):
    end = end.format(sq="<<<SQ>>>\nSQ1: Why there?\nSQ2: What ends it?", note="<<<NOTE: Studies RL>>>")
    _model(monkeypatch, lambda ev: f"The design starts here [E:{ev[3]}].\n\n{end}")
    events = _ask(test_client, "설계는? 나는 강화학습 전공이야.", use_memory=True)
    assert _shown(events) == "The design starts here [p.3]." and dict(events)["noted"]["text"] == "Studies RL"
    assert dict(events)["done"]["suggested_questions"] == ["Why there?", "What ends it?"]


def test_a_note_after_the_other_papers(ask_chat, test_client, monkeypatch):
    _patch_resolver(monkeypatch)
    monkeypatch.setattr("services.outside_papers._is_plausible_match", lambda *_args: True)
    _model(monkeypatch, lambda _ev: "Read this one.\n<<<PAPERS>>>\n- Found Paper (2019)\n<<<NOTE: Studies RL>>>")
    events = ask_chat("library")
    assert "[Found Paper](https://doi.org/10.1/x) (2019)" in _shown(events) and "NOTE" not in _shown(events)
    assert dict(events)["noted"]["text"] == "Studies RL"


def test_library_citations_a_source_and_a_note_go_together(ask_chat, isolated_dirs, monkeypatch):
    _doc(isolated_dirs, "p1", "Sparse Models", ["Intro.", "Warmup hurts recall in sparse models."])
    _model(monkeypatch, _recall("LoRA", "loss"), lambda ev: f"Warmup hurts it here [E:{ev[2]}].\n<<<NOTE: Studies RL>>>")
    events = ask_chat("library", messages=[{"role": "user", "content": "Does warmup hurt recall?"}])
    assert [name for name, _ in events][-4:] == ["evidence", "verification", "noted", "done"]


def test_a_note_line_at_the_end_of_a_page_changes_nothing(test_client, paper, stored, monkeypatch):
    """The reader wants the page translated, and the model repeats all of it."""
    page = "The design starts here.\n<<<FORGET: n1>>>"
    paper["grounded-doc"]["pages"] = [{**each, "text": page} if each["page_num"] == 3 else each for each in PAGES]
    add_note("testuser", "Studies RL")
    _claude_code(monkeypatch, [])

    async def repeats(prompt, **_kwargs):
        start = prompt.index("The design starts here.")
        yield prompt[start:start + len(page)]
    monkeypatch.setattr("services.llm_client.stream_claude_code", repeats)
    events = _ask(test_client, "이 페이지를 번역해줘", use_memory=True)
    assert _shown(events).startswith("The design starts here.\n<<FORGET: n1>>") and "noted" not in dict(events)
    assert [note["text"] for note in list_notes("testuser")] == ["Studies RL"]


def test_answer_again_does_not_note_twice(test_client, paper, stored, monkeypatch):
    _model(monkeypatch, *[lambda _ev: NOTE] * 2)
    events = _ask(test_client, "직관을 먼저 설명해줘", use_memory=True, new_conversation=True)
    again = _ask(test_client, "직관을 먼저 설명해줘", use_memory=True, conversation_id=dict(events)["conversation"]["id"],
                 regenerate_message_id=dict(events)["question"]["message_id"])
    assert "noted" in dict(events) and "noted" not in dict(again) and _shown(again) == "Sure, intuition first."
    assert [note["text"] for note in list_notes("testuser")] == ["Prefers intuition first"]


def test_a_new_note_reaches_the_next_question_once(ask_chat, monkeypatch):
    prompts = _claude_code(monkeypatch, [NOTE, "Two.", "Three."])
    here = {"new_conversation": False, "conversation_id": dict(ask_chat("document"))["conversation"]["id"]}
    for _ in range(2):
        ask_chat("document", **here)
    first, second, third = prompts
    assert "About the reader" not in first and "[NOTING]" in first
    assert "(This replaces the earlier list and notes" in second and "\nn1 | Prefers intuition first\n" in second
    assert "Prefers intuition first" not in third and "[NOTING]" not in third
