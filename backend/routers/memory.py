"""What the settings tab "memory" shows and changes: how much the AI chats can look up, and their notes about the reader."""
from collections import Counter
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StringConstraints

from services import memory_notes
from services.auth import get_current_user
from services.conversations import list_conversations
from services.memory_items import KINDS, Shelf

router = APIRouter()


class NoteText(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=memory_notes.NOTE_CHARS)]


class NewNote(NoteText):
    source: Literal["user", "ai"] = "user"  # "ai" when a note of the AI is put back


def _done(result: dict | None) -> dict | None:
    if result and result["action"] == "full":
        raise HTTPException(status_code=409, detail={
            "code": "memory_full", "fallback": "There is no room for this note. Shorten or delete one first."})
    return result


def _require_note(username: str, note_id: int) -> None:
    if note_id not in [note["id"] for note in memory_notes.list_notes(username)]:
        raise HTTPException(status_code=404, detail={"code": "memory_note_not_found", "fallback": "Note not found."})


@router.get("/memory")
def read_memory(current_user: str = Depends(get_current_user)):
    counts = Counter(item.kind for item in Shelf(current_user).items())
    notes = memory_notes.list_notes(current_user)
    about = {chat["id"]: chat["target_label"] for chat in list_conversations(current_user)}
    return {
        "counts": {kind: counts[kind] for kind in KINDS},
        "notes": [{"id": note["id"], "text": note["text"], "source": note["source"], "updated_at": note["updated_at"],
                   "about": about.get(note["conversation_id"], "")} for note in notes],
        "used": sum(len(note["text"]) for note in notes), "limit": memory_notes.TOTAL_CHARS,
    }


@router.post("/memory/notes")
def add_note(data: NewNote, current_user: str = Depends(get_current_user)):
    return _done(memory_notes.add_note(current_user, data.text, data.source))


@router.patch("/memory/notes/{note_id}")
def change_note(note_id: int, data: NoteText, current_user: str = Depends(get_current_user)):
    _require_note(current_user, note_id)
    return _done(memory_notes.change_note(current_user, note_id, data.text))


@router.delete("/memory/notes/{note_id}")
def drop_note(note_id: int, current_user: str = Depends(get_current_user)):
    _require_note(current_user, note_id)
    return memory_notes.drop_note(current_user, note_id)
