"""Short notes about the reader, which every AI chat gets: what they said about themselves and how they want answers.

The model writes one with a line at the end of an answer (services/chat_memory.py), the reader in the settings.
What was done is returned, so that it can be shown and undone; None when there was nothing to do."""
from __future__ import annotations

from datetime import datetime, timezone

from services.db import get_db
from services.glossary import merge_keyed

NOTE_CHARS, TOTAL_CHARS = 200, 2_000
# What backups and the library sync carry. Ids and conversations mean nothing on another device. An app that finds
# longer notes or another field refuses the whole archive: a change here needs a new key in library_sync.OPTIONAL_KEYS.
_CARRIED = ("text", "source", "created_at", "updated_at")


def clean_note(text: str) -> str:
    """One line that cannot be read as a marker line and that a command line can hold (no NUL)."""
    return " ".join(text.replace("\0", " ").replace("<<<", " ").replace(">>>", " ").split())[:NOTE_CHARS].rstrip()


def list_notes(username: str) -> list[dict]:
    """The latest first."""
    with get_db() as conn:
        return [dict(row) for row in conn.execute(
            "SELECT id, text, source, conversation_id, updated_at FROM memory_notes WHERE username = ? "
            "ORDER BY updated_at DESC, id DESC", (username,))]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def add_note(username: str, text: str, source: str = "user", conversation_id: str | None = None) -> dict | None:
    text, texts = clean_note(text), [note["text"] for note in list_notes(username)]
    if not text or text in texts:
        return None
    if sum(map(len, texts)) + len(text) > TOTAL_CHARS:
        return {"action": "full", "text": text}
    now = _now()
    with get_db() as conn:
        added = conn.execute(
            "INSERT OR IGNORE INTO memory_notes (username, text, source, conversation_id, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?)", (username, text, source, conversation_id, now, now))
    return {"action": "added", "id": added.lastrowid, "text": text} if added.rowcount else None


def change_note(username: str, note_id: int, text: str) -> dict | None:
    text, texts = clean_note(text), {note["id"]: note["text"] for note in list_notes(username)}
    before = texts.get(note_id)
    if not text or before is None or text in texts.values():
        return None
    # Notes from two devices can be more than the limit together. A shorter text is always a step back to it.
    if len(text) > len(before) and sum(map(len, texts.values())) - len(before) + len(text) > TOTAL_CHARS:
        return {"action": "full", "id": note_id, "text": text}
    with get_db() as conn:
        changed = conn.execute("UPDATE OR IGNORE memory_notes SET text = ?, updated_at = ? WHERE id = ? AND username = ?",
                               (text, _now(), note_id, username))
    return {"action": "changed", "id": note_id, "text": text, "before": before} if changed.rowcount else None


def drop_note(username: str, note_id: int) -> dict | None:
    note = next((note for note in list_notes(username) if note["id"] == note_id), None)
    if not note:
        return None
    with get_db() as conn:
        conn.execute("DELETE FROM memory_notes WHERE id = ?", (note_id,))
    return {"action": "dropped", "id": note_id, "text": note["text"], "before": note["text"], "source": note["source"]}


def export_notes(conn, username: str) -> list[dict]:
    """The notes for a backup or a sync, by text."""
    return [dict(row) for row in conn.execute(
        f"SELECT {', '.join(_CARRIED)} FROM memory_notes WHERE username = ? ORDER BY text", (username,))]


def _is_time(value) -> bool:
    """A time as _now() writes it. Python reads more formats than a browser, and texts are compared for the order."""
    try:
        return value.endswith("+00:00") and datetime.fromisoformat(value).isoformat() == value
    except (AttributeError, ValueError):
        return False


def is_valid(notes) -> bool:
    """Whether notes read from an archive have the shape that this app stores."""
    return isinstance(notes, list) and all(
        isinstance(note, dict) and set(note) == set(_CARRIED)
        and isinstance(note["text"], str) and note["text"] and note["text"] == clean_note(note["text"])
        and note["source"] in ("user", "ai") and _is_time(note["created_at"]) and _is_time(note["updated_at"])
        for note in notes) and len({note["text"] for note in notes}) == len(notes)


def merge(base, local, remote) -> list[dict]:
    """Three-way merge by text. A note that was edited on both devices becomes two, and the reader decides."""
    merged = merge_keyed(*({note["text"]: note for note in side or ()} for side in (base, local, remote)))
    return [merged[text] for text in sorted(merged)]


def restore_notes(conn, username: str, notes: list[dict], *, replace: bool) -> None:
    """A backup only adds the texts that are missing. A sync makes `notes` the only ones; a row whose text stays keeps
    its id and its conversation."""
    if replace:
        gone = {note["text"] for note in export_notes(conn, username)} - {note["text"] for note in notes}
        conn.executemany("DELETE FROM memory_notes WHERE username = ? AND text = ?", [(username, text) for text in gone])
    known = ("UPDATE SET source = excluded.source, created_at = excluded.created_at, updated_at = excluded.updated_at"
             if replace else "NOTHING")
    conn.executemany(
        "INSERT INTO memory_notes (username, text, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?) "
        f"ON CONFLICT (username, text) DO {known}", [(username, *(note[key] for key in _CARRIED)) for note in notes])
