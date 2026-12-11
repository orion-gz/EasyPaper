from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from services.auth import get_current_user
from services.conversations import (conversation_messages, conversation_readonly, delete_conversation,
                                    delete_paper_conversations, get_conversation, list_conversations, paper_groups,
                                    set_pin_order, update_conversation, update_paper_group)

router = APIRouter()
_PRIVATE = ("session_key", "username")


def _public(conversation: dict) -> dict:
    return {key: value for key, value in conversation.items() if key not in _PRIVATE}


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail={"code": "conversation_not_found", "fallback": "Conversation not found."})


class ListItemUpdate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=500)
    pinned: Optional[bool] = None
    locked: Optional[bool] = None


class PinOrder(BaseModel):
    conversations: List[str] = Field(default_factory=list, max_length=500)
    papers: List[str] = Field(default_factory=list, max_length=500)


@router.get("/conversations")
def list_conversations_endpoint(kind: Optional[str] = None, target: Optional[str] = None,
                                username: str = Depends(get_current_user)):
    rows = list_conversations(username, kind=kind, target=target)
    return {"conversations": [_public(row) for row in rows], "papers": paper_groups(username, rows)}


@router.put("/conversations/pin-order")
def pin_order_endpoint(data: PinOrder, username: str = Depends(get_current_user)):
    set_pin_order(username, data.conversations, data.papers)
    return {"status": "ok"}


@router.patch("/conversations/papers/{doc_id}")
def update_paper_group_endpoint(doc_id: str, data: ListItemUpdate, username: str = Depends(get_current_user)):
    if not update_paper_group(username, doc_id, data.title, data.pinned, data.locked):
        raise _not_found()
    return {"status": "ok"}


@router.delete("/conversations/papers/{doc_id}")
def delete_paper_group_endpoint(doc_id: str, username: str = Depends(get_current_user)):
    result = delete_paper_conversations(username, doc_id)
    if result is None:
        raise _not_found()
    return result


@router.patch("/conversations/{conversation_id}")
def update_conversation_endpoint(conversation_id: str, data: ListItemUpdate, username: str = Depends(get_current_user)):
    conversation = update_conversation(conversation_id, username, data.title, data.pinned, data.locked)
    if not conversation:
        raise _not_found()
    return {"conversation": _public(conversation)}


@router.get("/conversations/{conversation_id}/messages")
def conversation_messages_endpoint(conversation_id: str, username: str = Depends(get_current_user)):
    conversation = get_conversation(conversation_id, username)
    if not conversation:
        raise _not_found()
    return {"conversation": {**_public(conversation), "readonly": conversation_readonly(conversation)},
            "messages": conversation_messages(conversation)}


@router.delete("/conversations/{conversation_id}")
def delete_conversation_endpoint(conversation_id: str, username: str = Depends(get_current_user)):
    if not delete_conversation(conversation_id, username):
        raise _not_found()
    return {"status": "deleted"}
