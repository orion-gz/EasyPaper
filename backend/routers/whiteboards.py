"""REST & SSE API router for Research Mode Whiteboards."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from services.auth import get_current_user
from services.whiteboards import (
    create_whiteboard,
    delete_whiteboard,
    duplicate_whiteboard,
    get_suggested_links,
    get_whiteboard,
    list_whiteboards,
    stream_whiteboard_synthesis,
    update_whiteboard,
)

router = APIRouter()


class WhiteboardCreateRequest(BaseModel):
    title: str = Field(default="Untitled Whiteboard", max_length=120)
    viewport: Optional[Dict[str, Any]] = None
    state: Optional[Dict[str, Any]] = None


class WhiteboardUpdateRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=120)
    viewport: Optional[Dict[str, Any]] = None
    state: Optional[Dict[str, Any]] = None
    expected_version: Optional[int] = Field(default=None, ge=1)


class WhiteboardDuplicateRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=120)


class SuggestedLinksRequest(BaseModel):
    doc_ids: List[str] = Field(default_factory=list, max_length=100)


class SynthesisDocSelection(BaseModel):
    doc_id: str = Field(min_length=1, max_length=128)
    pages: List[int] = Field(default_factory=list, max_length=40)


class SynthesisNoteItem(BaseModel):
    title: Optional[str] = Field(default="", max_length=200)
    content: str = Field(default="", max_length=12_000)


class WhiteboardSynthesizeRequest(BaseModel):
    prompt: str = Field(default="", max_length=4000)
    docs: List[SynthesisDocSelection] = Field(default_factory=list, max_length=12)
    notes: List[SynthesisNoteItem] = Field(default_factory=list, max_length=24)
    language: str = Field(default="ko", max_length=16)


@router.get("/whiteboards")
async def api_list_whiteboards(current_user: str = Depends(get_current_user)):
    return {"whiteboards": list_whiteboards(current_user)}


@router.post("/whiteboards")
async def api_create_whiteboard(
    body: WhiteboardCreateRequest,
    current_user: str = Depends(get_current_user),
):
    return create_whiteboard(
        current_user,
        title=body.title,
        viewport=body.viewport,
        state=body.state,
    )


@router.post("/whiteboards/suggested-links")
async def api_whiteboard_suggested_links(
    body: SuggestedLinksRequest,
    current_user: str = Depends(get_current_user),
):
    return {"links": get_suggested_links(current_user, body.doc_ids)}


@router.post("/whiteboards/ai-synthesize")
async def api_whiteboard_ai_synthesize(
    body: WhiteboardSynthesizeRequest,
    current_user: str = Depends(get_current_user),
):
    doc_selections = [item.model_dump() for item in body.docs]
    notes = [item.model_dump() for item in body.notes]
    stream = stream_whiteboard_synthesis(
        current_user,
        prompt=body.prompt,
        doc_selections=doc_selections,
        notes=notes,
        language=body.language,
    )
    # Prime generator so validation / ownership / rate-limit errors return proper HTTP status before streaming
    try:
        first_chunk = await anext(stream)
    except StopAsyncIteration:
        first_chunk = None
    except HTTPException:
        raise

    async def event_generator():
        try:
            if first_chunk is not None:
                yield f"data: {json.dumps({'token': first_chunk}, ensure_ascii=False)}\n\n"
            async for chunk in stream:
                yield f"data: {json.dumps({'token': chunk}, ensure_ascii=False)}\n\n"
            yield f"data: {json.dumps({'done': True})}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'error': str(exc)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/whiteboards/{board_id}")
async def api_get_whiteboard(
    board_id: str,
    current_user: str = Depends(get_current_user),
):
    return get_whiteboard(board_id, current_user)


@router.patch("/whiteboards/{board_id}")
async def api_update_whiteboard(
    board_id: str,
    body: WhiteboardUpdateRequest,
    current_user: str = Depends(get_current_user),
):
    return update_whiteboard(
        board_id,
        current_user,
        title=body.title,
        viewport=body.viewport,
        state=body.state,
        expected_version=body.expected_version,
    )


@router.post("/whiteboards/{board_id}/duplicate")
async def api_duplicate_whiteboard(
    board_id: str,
    body: WhiteboardDuplicateRequest = WhiteboardDuplicateRequest(),
    current_user: str = Depends(get_current_user),
):
    return duplicate_whiteboard(board_id, current_user, new_title=body.title)


@router.delete("/whiteboards/{board_id}")
async def api_delete_whiteboard(
    board_id: str,
    current_user: str = Depends(get_current_user),
):
    delete_whiteboard(board_id, current_user)
    return {"status": "deleted", "id": board_id}
