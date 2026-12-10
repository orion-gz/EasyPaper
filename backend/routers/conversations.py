from typing import Optional

from fastapi import APIRouter, Depends, HTTPException

from services.auth import get_current_user
from services.conversations import (conversation_messages, conversation_readonly, delete_conversation, get_conversation,
                                    list_conversations)

router = APIRouter()
_PRIVATE = ("session_key", "username")


def _public(conversation: dict) -> dict:
    return {key: value for key, value in conversation.items() if key not in _PRIVATE}


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail={"code": "conversation_not_found", "fallback": "Conversation not found."})


@router.get("/conversations")
def list_conversations_endpoint(kind: Optional[str] = None, target: Optional[str] = None,
                                username: str = Depends(get_current_user)):
    return {"conversations": [_public(row) for row in list_conversations(username, kind=kind, target=target)]}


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
