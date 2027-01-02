"""Notes about the reader: what is kept, whose they are, and what happens to them when other things go."""
import pytest

from services import conversations, library_sync
from services import db as database
from services.memory_notes import add_note, change_note, clean_note, drop_note, list_notes
from tests.test_lab_mode import environment  # noqa: F401  (fixture)
from tests.test_memory_items import chat, stored  # noqa: F401  (fixture)


def texts(username="testuser"):
    return [note["text"] for note in list_notes(username)]


@pytest.mark.parametrize("text, note", [
    ("  two\n lines\u2028here ", "two lines here"), ("a <<<NOTE: b>>> c", "a NOTE: b c"), ("<<\n<a", "<< <a"),
    ("x" * 300, "x" * 200), ("x" * 199 + " y", "x" * 199), ("<<<<<<>>>", ""),
    ("Studies\0RL", "Studies RL")])  # no command line can hold a NUL: every chat over a CLI would fail
def test_a_note_is_one_line_without_the_brackets_of_a_marker(text, note):
    assert clean_note(text) == note == clean_note(note)


def test_what_is_done_is_returned(isolated_dirs):
    assert add_note("testuser", "Studies\nRL") == {"action": "added", "id": 1, "text": "Studies RL"}
    assert change_note("testuser", 1, "Studies robots") == {
        "action": "changed", "id": 1, "text": "Studies robots", "before": "Studies RL"}
    assert drop_note("testuser", 1) == {
        "action": "dropped", "id": 1, "text": "Studies robots", "before": "Studies robots", "source": "user"}
    assert texts() == []


def test_the_latest_note_comes_first_and_an_id_is_never_used_again(isolated_dirs):
    for text in ("one", "two", "three"):
        add_note("testuser", text)
    change_note("testuser", 1, "one, corrected")
    assert texts() == ["one, corrected", "three", "two"]
    drop_note("testuser", 3)
    assert add_note("testuser", "four")["id"] == 4


def test_nothing_happens_without_a_new_text(isolated_dirs):
    add_note("testuser", "Studies RL")
    add_note("testuser", "Prefers intuition first")
    assert add_note("testuser", " Studies  RL ") is None and add_note("testuser", "<<< >>>") is None
    assert change_note("testuser", 2, "Studies RL") is None and change_note("testuser", 2, " ") is None
    assert texts() == ["Prefers intuition first", "Studies RL"]


def test_ten_full_notes_fit_and_no_more(isolated_dirs):
    for number in range(10):
        assert add_note("testuser", str(number) * 200)["action"] == "added"
    assert add_note("testuser", "One more") == {"action": "full", "text": "One more"}
    assert add_note("testuser", "3" * 200) is None  # it is there, so it is not refused
    assert add_note("otheruser", "One more")["action"] == "added"
    assert change_note("testuser", 1, "short")["action"] == "changed"
    assert change_note("testuser", 1, "x" * 200)["action"] == "changed"
    # Two devices can bring more than the limit together. Then a note can still be made shorter, not longer.
    with database.get_db() as conn:
        conn.execute("INSERT INTO memory_notes (username, text, source, created_at, updated_at) "
                     "VALUES ('testuser', 'from another device', 'ai', '2026-12-01', '2026-12-01')")
    assert change_note("testuser", 2, "y" * 199)["action"] == "changed"
    assert change_note("testuser", 2, "z" * 200) == {"action": "full", "id": 2, "text": "z" * 200}
    assert len(texts()) == 11 and "z" * 200 not in texts()


def test_a_note_is_only_its_users(isolated_dirs):
    note = add_note("otheruser", "Theirs")["id"]
    assert texts() == [] and change_note("testuser", note, "Mine") is None and drop_note("testuser", note) is None
    assert texts("otheruser") == ["Theirs"]


def test_notes_follow_a_new_username(isolated_dirs):
    add_note("admin", "Studies RL")
    assert database.update_user_credentials("admin", "newname", "newhash:abcd")
    assert texts("newname") == ["Studies RL"] and texts("admin") == []


def test_notes_go_with_a_deleted_member(environment, tmp_path):  # noqa: F811
    client, master = environment
    member = client.post("/api/lab/users", json={"username": "alice"}).json()["id"]
    add_note("alice", "Studies RL")
    add_note(master, "Runs the lab")
    answers = []
    for user in ("alice", master):  # Both have synced a desktop app. The server keeps the common state and its answer.
        request = library_sync.export_snapshot(user, tmp_path / "library.zip")
        request["sync"]["request_id"] = "first"
        library_sync.write_snapshot(request, [tmp_path / "library.zip"], tmp_path / "request.zip")
        answers.append(library_sync.exchange(user, tmp_path / "request.zip", tmp_path / "answers"))
    assert client.delete(f"/api/lab/users/{member}").status_code == 200
    with database.get_db() as conn:  # not kept under the name that takes the documents
        kept = "\n".join(conn.iterdump())
    assert "Studies RL" not in kept and kept.count("Runs the lab") == 2  # the note and the common state
    assert [answer.exists() for answer in answers] == [False, True]


# ── The settings ─────────────────────────────────────────

def test_the_settings_show_and_change_the_notes(test_client, stored):  # noqa: F811
    talk = chat("testuser", "document", "lora", "Q Can you start with the intuition?", "A Sure.")
    note = add_note("testuser", "Prefers intuition first", "ai", talk)["id"]
    assert test_client.post("/api/memory/notes", json={"text": " Studies RL "}).json() == {
        "action": "added", "id": note + 1, "text": "Studies RL"}
    shown = test_client.get("/api/memory").json()
    assert [(n["id"], n["text"], n["source"], n["about"]) for n in shown["notes"]] == [
        (note + 1, "Studies RL", "user", ""), (note, "Prefers intuition first", "ai", "LoRA")]
    assert all(n["updated_at"] for n in shown["notes"])
    assert (shown["used"], shown["limit"]) == (len("Studies RL") + len("Prefers intuition first"), 2_000)

    assert test_client.patch(f"/api/memory/notes/{note}", json={"text": "Intuition, then formulas"}).json()["before"] == "Prefers intuition first"
    assert test_client.delete(f"/api/memory/notes/{note + 1}").json()["action"] == "dropped"
    assert texts() == ["Intuition, then formulas"]
    # What an undo writes again was written by the AI.
    assert test_client.post("/api/memory/notes", json={"text": "Studies RL", "source": "ai"}).json()["action"] == "added"
    assert test_client.get("/api/memory").json()["notes"][0]["source"] == "ai"


@pytest.mark.parametrize("gone", ["chat", "trash", "paper"])
def test_a_note_stays_when_its_chat_or_paper_goes(test_client, stored, gone):  # noqa: F811
    talk = chat("testuser", "document", "lora", "Q Can you start with the intuition?", "A Sure.")
    add_note("testuser", "Prefers intuition first", "ai", talk)
    {"chat": lambda: conversations.delete_conversation(talk, "testuser"),
     "trash": lambda: stored.db_soft_delete_document("lora"),
     "paper": lambda: stored.db_delete_document("lora")}[gone]()
    note, = test_client.get("/api/memory").json()["notes"]
    assert (note["text"], note["about"]) == ("Prefers intuition first", "")


def test_what_the_api_refuses(test_client, isolated_dirs):
    theirs = f"/api/memory/notes/{add_note('otheruser', 'Theirs')['id']}"
    for response in (test_client.patch(theirs, json={"text": "Mine"}), test_client.delete(theirs)):
        assert (response.status_code, response.json()["detail"]["code"]) == (404, "memory_note_not_found")
    assert texts("otheruser") == ["Theirs"]
    for body in ({"text": "x" * 201}, {"text": "  "}, {"text": "x", "source": "paper"}):
        assert test_client.post("/api/memory/notes", json=body).status_code == 422
    for number in range(10):
        add_note("testuser", str(number) * 200)
    short = change_note("testuser", list_notes("testuser")[0]["id"], "x" * 190)["id"]
    add_note("testuser", "y" * 9)
    for response in (test_client.post("/api/memory/notes", json={"text": "zz"}),
                     test_client.patch(f"/api/memory/notes/{short}", json={"text": "z" * 192})):
        assert (response.status_code, response.json()["detail"]["code"]) == (409, "memory_full")
    assert not any("z" in text for text in texts())
