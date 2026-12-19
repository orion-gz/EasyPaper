"""REST & SSE API router for Research Mode Whiteboards."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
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
from services.whiteboard_ai_builder import (
    DEFAULT_AUTO_BUILD_PAPERS,
    MAX_AUTO_BUILD_PAPERS,
    get_auto_build_candidates,
    stream_whiteboard_auto_build,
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
    language: Optional[str] = Field(default=None, max_length=16)


class WhiteboardAutoBuildCandidatesRequest(BaseModel):
    folder_id: Optional[str] = Field(default=None, max_length=128)
    existing_doc_ids: List[str] = Field(default_factory=list, max_length=100)
    seed_doc_id: Optional[str] = Field(default=None, max_length=128)
    max_papers: int = Field(default=DEFAULT_AUTO_BUILD_PAPERS, ge=1, le=MAX_AUTO_BUILD_PAPERS)
    language: Optional[str] = Field(default=None, max_length=16)
    relation_mode: str = Field(default="all", max_length=24)


class WhiteboardBoardLink(BaseModel):
    from_doc_id: str = Field(max_length=128)
    to_doc_id: str = Field(max_length=128)
    label: str = Field(default="", max_length=120)


class WhiteboardAutoBuildRequest(BaseModel):
    prompt: str = Field(default="", max_length=4000)
    scope: str = Field(default="auto", max_length=24)
    doc_ids: List[str] = Field(default_factory=list, max_length=MAX_AUTO_BUILD_PAPERS)
    folder_id: Optional[str] = Field(default=None, max_length=128)
    seed_doc_id: Optional[str] = Field(default=None, max_length=128)
    existing_doc_ids: List[str] = Field(default_factory=list, max_length=100)
    expand_board_related: bool = True
    max_papers: int = Field(default=DEFAULT_AUTO_BUILD_PAPERS, ge=1, le=MAX_AUTO_BUILD_PAPERS)
    include_notes: bool = True
    include_relations: bool = True
    include_matrix: bool = True
    include_synthesis: bool = True
    include_external_recommendations: bool = False
    language: Optional[str] = Field(default=None, max_length=16)
    relation_mode: str = Field(default="all", max_length=24)
    skeleton: bool = False
    board_links: List[WhiteboardBoardLink] = Field(default_factory=list, max_length=60)


def _resolve_whiteboard_languages(requested: Optional[str], username: str) -> tuple[str, str]:
    from services.languages import UI_LOCALES, normalize_ui_locale, resolve_output_language

    resolved_lang = resolve_output_language(scope="workspace", requested=requested, username=username)
    if requested is not None and requested.strip():
        try:
            ui_locale = normalize_ui_locale(resolved_lang)
        except ValueError:
            ui_locale = "en"
    elif resolved_lang in UI_LOCALES:
        ui_locale = resolved_lang
    else:
        ui_locale = resolve_output_language(scope="ui", username=username)
    return resolved_lang, ui_locale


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
    resolved_lang, ui_locale = _resolve_whiteboard_languages(body.language, current_user)
    stream = stream_whiteboard_synthesis(
        current_user,
        prompt=body.prompt,
        doc_selections=doc_selections,
        notes=notes,
        language=resolved_lang,
        ui_locale=ui_locale,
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


@router.post("/whiteboards/ai-auto-build/candidates")
async def api_whiteboard_ai_auto_build_candidates(
    body: WhiteboardAutoBuildCandidatesRequest = WhiteboardAutoBuildCandidatesRequest(),
    current_user: str = Depends(get_current_user),
):
    resolved_lang, ui_locale = _resolve_whiteboard_languages(body.language, current_user)
    return get_auto_build_candidates(
        current_user,
        folder_id=body.folder_id,
        existing_doc_ids=body.existing_doc_ids,
        seed_doc_id=body.seed_doc_id,
        max_papers=body.max_papers,
        language=resolved_lang,
        ui_locale=ui_locale,
        relation_mode=body.relation_mode,
    )


@router.post("/whiteboards/ai-auto-build")
async def api_whiteboard_ai_auto_build(
    request: Request,
    body: WhiteboardAutoBuildRequest = WhiteboardAutoBuildRequest(),
    current_user: str = Depends(get_current_user),
):
    resolved_lang, ui_locale = _resolve_whiteboard_languages(body.language, current_user)
    stream = stream_whiteboard_auto_build(
        current_user,
        prompt=body.prompt,
        scope=body.scope,
        doc_ids=body.doc_ids,
        folder_id=body.folder_id,
        seed_doc_id=body.seed_doc_id,
        existing_doc_ids=body.existing_doc_ids,
        expand_board_related=body.expand_board_related,
        max_papers=body.max_papers,
        include_notes=body.include_notes,
        include_relations=body.include_relations,
        include_matrix=body.include_matrix,
        include_synthesis=body.include_synthesis,
        include_external_recommendations=body.include_external_recommendations,
        language=resolved_lang,
        ui_locale=ui_locale,
        relation_mode=body.relation_mode,
        skeleton=body.skeleton,
        board_links=[link.model_dump() for link in body.board_links],
    )
    # Prime generator so validation / ownership / rate-limit errors return proper HTTP status before streaming
    try:
        first_event = await anext(stream)
    except StopAsyncIteration:
        first_event = None
    except HTTPException:
        await stream.aclose()
        raise

    async def event_generator():
        try:
            if first_event is not None:
                yield f"data: {json.dumps(first_event, ensure_ascii=False)}\n\n"
            async for event in stream:
                if await request.is_disconnected():
                    break
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)}, ensure_ascii=False)}\n\n"
        finally:
            await stream.aclose()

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
