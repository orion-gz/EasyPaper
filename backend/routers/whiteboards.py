"""REST & SSE API router for Research Mode Whiteboards."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from services.auth import get_current_user
from services.languages import resolve_output_language
from services.llm_client import AnswerRestart, live_tokens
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
    board_id: Optional[str] = Field(default=None, max_length=128)
    board_title: Optional[str] = Field(default=None, max_length=200)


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
    board_id: Optional[str] = Field(default=None, max_length=128)
    board_title: Optional[str] = Field(default=None, max_length=200)
    mode: Optional[str] = Field(default=None, max_length=24)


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
    resolved_lang = resolve_output_language(scope="workspace", requested=body.language, username=current_user)
    ui_locale = resolve_output_language(scope="ui", username=current_user)
    stream = live_tokens(stream_whiteboard_synthesis(
        current_user,
        prompt=body.prompt,
        doc_selections=doc_selections,
        notes=notes,
        language=resolved_lang,
        ui_locale=ui_locale,
    ))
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
                # `restart`: this token replaces the text sent before it
                event = {'token': chunk, **({'restart': True} if isinstance(chunk, AnswerRestart) else {})}
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
            yield f"data: {json.dumps({'done': True})}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'error': str(exc)}, ensure_ascii=False)}\n\n"

    from services.background_jobs import parse_sse_frame, start_detached_sse, stream_job_response

    def _inspect_synth_frame(frame: str, job) -> None:
        if '"error"' not in frame:
            return
        _, payload = parse_sse_frame(frame)
        if payload and payload.get("error"):
            job.error = {"message": str(payload["error"])}
            job.meta["_failed"] = True

    resolved_title = (body.board_title or "").strip()
    if not resolved_title and body.board_id:
        try:
            resolved_title = str(get_whiteboard(body.board_id, current_user).get("title") or "")
        except Exception:
            resolved_title = ""

    job = start_detached_sse(
        current_user,
        "whiteboard_synthesize",
        event_generator,
        title=resolved_title,
        meta={"board_id": body.board_id, "board_title": resolved_title},
        on_frame=_inspect_synth_frame,
    )
    return stream_job_response(job)


@router.post("/whiteboards/ai-auto-build/candidates")
async def api_whiteboard_ai_auto_build_candidates(
    body: WhiteboardAutoBuildCandidatesRequest = WhiteboardAutoBuildCandidatesRequest(),
    current_user: str = Depends(get_current_user),
):
    resolved_lang = resolve_output_language(scope="workspace", requested=body.language, username=current_user)
    ui_locale = resolve_output_language(scope="ui", username=current_user)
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
    resolved_lang = resolve_output_language(scope="workspace", requested=body.language, username=current_user)
    ui_locale = resolve_output_language(scope="ui", username=current_user)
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
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)}, ensure_ascii=False)}\n\n"
        finally:
            await stream.aclose()

    from services.background_jobs import parse_sse_frame, start_detached_sse, stream_job_response

    def _inspect_autobuild_frame(frame: str, job) -> None:
        if '"error"' not in frame and '"done"' not in frame:
            return
        _, payload = parse_sse_frame(frame)
        if not payload:
            return
        if payload.get("type") == "error" or payload.get("error"):
            job.error = {"message": str(payload.get("error") or payload.get("message") or "Auto-build failed")}
            job.meta["_failed"] = True
        elif payload.get("type") == "done":
            if isinstance(payload.get("summary"), dict):
                job.meta["summary"] = payload["summary"]

    resolved_title = (body.board_title or "").strip()
    if not resolved_title and body.board_id:
        try:
            resolved_title = str(get_whiteboard(body.board_id, current_user).get("title") or "")
        except Exception:
            resolved_title = ""

    build_mode = body.mode or ("skeleton" if body.skeleton else "build")
    job = start_detached_sse(
        current_user,
        "whiteboard_auto_build",
        event_generator,
        title=resolved_title,
        meta={"board_id": body.board_id, "board_title": resolved_title, "mode": build_mode},
        on_frame=_inspect_autobuild_frame,
    )
    return stream_job_response(job)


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
