import asyncio
import json
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from routers.upload import require_session_owner
from services.auth import get_current_user
from services.llm_client import stream_page_insight
from services.library import save_page_insight, get_page_insight

router = APIRouter()

VALID_KINDS = ("keywords", "summary")


def _validated_languages(session: dict, target_lang: str, source_lang: str) -> tuple[str, str]:
    from services.languages import api_language_error, normalize_document_language
    try:
        target = normalize_document_language(target_lang, allow_legacy=True)
    except ValueError:
        raise HTTPException(status_code=400, detail=api_language_error(target_lang))
    try:
        requested_source = normalize_document_language(source_lang, allow_auto=True)
    except ValueError:
        raise HTTPException(status_code=400, detail=api_language_error(source_lang, source=True))
    source = session.get("detected_source_language", "und") if requested_source == "auto" else requested_source
    return target, source


def _require_insight_feature(session: dict, kind: str) -> None:
    if session.get("document_mode", "research") == "general" and kind == "keywords":
        from services.document_policy import feature_enabled
        if not feature_enabled("advanced_vocabulary"):
            raise HTTPException(status_code=403, detail="고급 어휘 기능이 아직 활성화되지 않았습니다.")


class InsightJobStartRequest(BaseModel):
    target_lang: str = "ko"
    source_lang: str = "auto"
    confirmed: bool = False


@router.get("/insight-jobs/{session_id}/{kind}/estimate")
async def estimate_page_insight_job(session_id: str, kind: str, target_lang: str = "ko", source_lang: str = "auto", current_user: str = Depends(get_current_user)):
    session = await asyncio.to_thread(require_session_owner, session_id, current_user)
    target_lang, source_lang = _validated_languages(session, target_lang, source_lang)
    _require_insight_feature(session, kind)
    from services.insight_job import estimate_insight_job, VALID_JOB_KINDS
    if kind not in VALID_JOB_KINDS:
        raise HTTPException(status_code=400, detail="지원하지 않는 인사이트 작업입니다.")
    return estimate_insight_job(
        session_id, session["pages"], target_lang, kind,
        session.get("document_mode", "research"), session.get("document_type", "research_paper"), source_lang,
    )


@router.post("/insight-jobs/{session_id}/{kind}/start")
async def start_page_insight_job(session_id: str, kind: str, body: InsightJobStartRequest, current_user: str = Depends(get_current_user)):
    session = await asyncio.to_thread(require_session_owner, session_id, current_user)
    from services.processing_policy import ensure_processing_allowed
    ensure_processing_allowed(session, "insight")
    target_lang, source_lang = _validated_languages(session, body.target_lang, body.source_lang)
    _require_insight_feature(session, kind)
    from services.insight_job import estimate_insight_job, start_keyword_job, start_summary_job, VALID_JOB_KINDS
    if kind not in VALID_JOB_KINDS:
        raise HTTPException(status_code=400, detail="지원하지 않는 인사이트 작업입니다.")
    mode = session.get("document_mode", "research")
    doc_type = session.get("document_type", "research_paper")
    estimate = estimate_insight_job(session_id, session["pages"], target_lang, kind, mode, doc_type, source_lang)
    if estimate["requires_confirmation"] and not body.confirmed:
        raise HTTPException(status_code=409, detail={"message": "예상 호출량 확인이 필요합니다.", **estimate})
    title = session.get("metadata", {}).get("title") or session.get("filename", "")
    starter = start_keyword_job if kind == "keywords" else start_summary_job
    return starter(session_id, session["pages"], target_lang, title, mode, doc_type, source_lang)


@router.get("/insight-jobs/{session_id}/{kind}/status")
async def page_insight_job_status(session_id: str, kind: str, current_user: str = Depends(get_current_user)):
    await asyncio.to_thread(require_session_owner, session_id, current_user)
    from services.insight_job import get_insight_job_status
    status = get_insight_job_status(session_id, kind)
    if not status:
        raise HTTPException(status_code=404, detail="인사이트 작업을 찾을 수 없습니다.")
    return status


@router.post("/insight-jobs/{session_id}/{kind}/cancel")
async def cancel_page_insight_job(session_id: str, kind: str, current_user: str = Depends(get_current_user)):
    await asyncio.to_thread(require_session_owner, session_id, current_user)
    from services.insight_job import cancel_insight_job
    return {"cancelled": cancel_insight_job(session_id, kind)}


@router.get("/insight/{session_id}/{page_num}")
async def get_page_insight_stream(
    session_id: str,
    page_num: int,
    kind: str,
    target_lang: str = "ko",
    source_lang: str = "auto",
    force: bool = False,
    current_user: str = Depends(get_current_user)
):
    """
    특정 페이지의 키워드/단어 설명(kind=keywords) 또는 요약(kind=summary)을
    SSE 스트리밍으로 반환합니다. 이미 생성된 적이 있으면 캐시에서 즉시 반환하고,
    force=true면 캐시를 무시하고 새로 생성합니다.
    """
    if kind not in VALID_KINDS:
        raise HTTPException(status_code=400, detail=f"kind는 {VALID_KINDS} 중 하나여야 합니다.")

    session = await asyncio.to_thread(require_session_owner, session_id, current_user)
    from services.processing_policy import ensure_processing_allowed
    ensure_processing_allowed(session, "insight")
    target_lang, source_lang = _validated_languages(session, target_lang, source_lang)
    _require_insight_feature(session, kind)
    total_pages = session["total_pages"]

    if page_num < 1 or page_num > total_pages:
        raise HTTPException(
            status_code=400,
            detail=f"페이지 번호는 1~{total_pages} 사이여야 합니다."
        )

    pages = session["pages"]
    page_data = next((p for p in pages if p["page_num"] == page_num), None)
    if not page_data:
        raise HTTPException(status_code=404, detail="페이지를 찾을 수 없습니다.")

    page_text = page_data.get("text", "").strip()
    document_mode = session.get("document_mode", "research")
    document_type = session.get("document_type", "research_paper")
    from services.document_policy import insight_cache_suffix
    suffix = insight_cache_suffix(document_mode, document_type, target_lang, source_lang)
    doc_title = session.get("metadata", {}).get("title") or session.get("filename", "")

    if not force:
        cached = get_page_insight(session_id, page_num, kind, suffix)
        if cached:
            async def cached_stream():
                chunk_size = 100
                for i in range(0, len(cached), chunk_size):
                    data = json.dumps({"content": cached[i:i + chunk_size], "done": False, "cached": True}, ensure_ascii=False)
                    yield f"data: {data}\n\n"
                yield f"data: {json.dumps({'content': '', 'done': True, 'cached': True}, ensure_ascii=False)}\n\n"

            return StreamingResponse(cached_stream(), media_type="text/event-stream")

    if not page_text:
        async def empty_stream():
            msg = "이 페이지에는 분석할 텍스트가 없습니다."
            yield f"data: {json.dumps({'content': msg, 'done': False, 'cached': False}, ensure_ascii=False)}\n\n"
            yield f"data: {json.dumps({'content': '', 'done': True, 'cached': False}, ensure_ascii=False)}\n\n"

        return StreamingResponse(empty_stream(), media_type="text/event-stream")

    async def event_stream():
        full_result = []
        try:
            async for token in stream_page_insight(
                kind,
                page_text,
                target_lang=target_lang,
                source_lang=source_lang,
                doc_title=doc_title,
                document_mode=document_mode,
                document_type=document_type,
                session_id=session_id
            ):
                full_result.append(token)
                if document_mode == "general" and kind == "keywords":
                    continue
                data = json.dumps({"content": token, "done": False, "cached": False}, ensure_ascii=False)
                yield f"data: {data}\n\n"

            complete_result = "".join(full_result).strip()
            if document_mode == "general" and kind == "keywords":
                try:
                    from services.vocabulary import validate_vocabulary_result
                    complete_result = json.dumps(
                        validate_vocabulary_result(complete_result, page_text, page_num),
                        ensure_ascii=False,
                    )
                except (ValueError, json.JSONDecodeError):
                    complete_result = json.dumps(
                        {"schema_version": 1, "advanced_words": [], "technical_terms": []},
                        ensure_ascii=False,
                    )
            if document_mode == "general" and kind == "keywords":
                data = json.dumps({"content": complete_result, "done": False, "cached": False}, ensure_ascii=False)
                yield f"data: {data}\n\n"
            save_page_insight(session_id, page_num, kind, complete_result, suffix)
            yield f"data: {json.dumps({'content': '', 'done': True, 'cached': False}, ensure_ascii=False)}\n\n"
        except Exception:
            error_data = json.dumps({"error": {"code": "generation_failed", "params": {}, "fallback": "Generation failed."}, "done": True})
            yield f"data: {error_data}\n\n"
            return

    from services.background_jobs import parse_sse_frame, start_detached_sse, stream_job_response

    def _inspect_insight_frame(frame: str, job) -> None:
        if '"error"' not in frame:
            return
        _, payload = parse_sse_frame(frame)
        if payload and payload.get("error"):
            job.error = payload["error"]
            job.meta["_failed"] = True

    job = start_detached_sse(
        current_user,
        "insight_page",
        event_stream,
        doc_id=session_id,
        title=str(doc_title),
        meta={"doc_id": session_id, "page_num": page_num, "insight_kind": kind},
        dedupe_key=None if force else f"insight_page:{session_id}:{page_num}:{kind}:{suffix}",
        on_frame=_inspect_insight_frame,
    )
    return stream_job_response(job)
