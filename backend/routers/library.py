from fastapi import Request, APIRouter, BackgroundTasks, HTTPException, Depends, Query
from fastapi.responses import FileResponse, Response
from pathlib import Path
from datetime import date
import mimetypes
from services.ownership import require_owned_document
from services.auth import get_current_user
from services.library import (
    list_documents, search_documents, get_document, permanently_delete_document,
    soft_delete_document, restore_document, empty_trash,
    get_translation, get_pdf_path, get_cover_path,
    patch_document_metadata,
    get_chat_quote_image_path, list_folders, create_folder, update_folder, delete_folder, move_documents_to_folder
)
from pydantic import BaseModel, Field, field_validator, model_validator
import asyncio
import json
import re

router = APIRouter()


def _document_translation_suffix(doc, target_lang, style, ignore_math, ignore_table, ignore_refs):
    if target_lang is None or style is None:
        return ""
    from services.document_policy import translation_cache_suffix
    return translation_cache_suffix(
        doc.get("document_mode", "research"), doc.get("document_type", "research_paper"),
        target_lang, style, bool(ignore_math), bool(ignore_table), bool(ignore_refs),
    )


from typing import Literal, Optional

class FolderCreateRequest(BaseModel):
    name: str
    parent_id: Optional[str] = None
    color: str = "#6b7280"

class FolderUpdateRequest(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None
    parent_id: Optional[str] = None
    move: bool = False

class DocumentMoveRequest(BaseModel):
    doc_ids: list[str]
    folder_id: Optional[str] = None

class DocumentTitleUpdateRequest(BaseModel):
    title: str

class DocumentLanguagesUpdateRequest(BaseModel):
    source_language: Optional[str] = None
    preferred_target_language: Optional[str] = None
    reading_mode: Optional[str] = None

class DocumentProcessingPolicyUpdateRequest(BaseModel):
    processing_policy: str


class ReparsePreviewRequest(BaseModel):
    candidate_engine: str



async def _load_document_images(doc_id: str, doc: dict, pdf_path: str) -> list[dict]:
    from services.cache import get_cached_images, save_images_cache
    images = get_cached_images(
        doc_id, pdf_path, doc.get("parser_engine"), doc.get("parser_version"),
    )
    if images is not None:
        return images
    import asyncio
    engine = doc.get("parser_engine") or "pymupdf"
    if engine in {"marker", "mineru"}:
        # Desktop parsers live in managed environments. Direct imports can
        # silently fall back to PyMuPDF after a restart.
        from services.reparse import load_document_parse
        payload = await asyncio.to_thread(
            load_document_parse, doc_id, doc, pdf_path,
        )
        return payload.get("images") or []
    else:
        from services.pdf_parser import extract_pdf_images
        images = await asyncio.to_thread(extract_pdf_images, pdf_path, engine)
    save_images_cache(
        doc_id, pdf_path, images, doc.get("parser_engine"), doc.get("parser_version"),
    )
    return images


async def _load_diagnostic_images(doc_id: str, doc: dict, pdf_path: str) -> list[dict]:
    try:
        return await _load_document_images(doc_id, doc, pdf_path)
    except Exception:
        return []


MAX_LIBRARY_MIRROR_JSON_BYTES = 5 * 1024 * 1024


class LibraryMirrorPayload(BaseModel):
    data: dict = Field(default_factory=dict)

    @field_validator("data")
    @classmethod
    def limit_serialized_size(cls, value: dict) -> dict:
        encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(encoded) > MAX_LIBRARY_MIRROR_JSON_BYTES:
            raise ValueError("주석 또는 메모 데이터는 5MiB 이하여야 합니다.")
        return value


class LibrarySyncMutation(BaseModel):
    mutation_id: str = Field(min_length=1, max_length=128)
    operation: Literal["upsert", "delete"]
    item_id: str = Field(min_length=1, max_length=128)
    page_key: str = Field(min_length=1, max_length=64)
    base_version: int = Field(default=0, ge=0)
    item: Optional[dict] = None

    @model_validator(mode="after")
    def require_upsert_item(self):
        if self.operation == "upsert" and not isinstance(self.item, dict):
            raise ValueError("upsert 작업에는 item이 필요합니다.")
        return self


class LibrarySyncPayload(BaseModel):
    client_id: str = Field(min_length=1, max_length=128)
    mutations: list[LibrarySyncMutation] = Field(min_length=1, max_length=1000)

    @field_validator("mutations")
    @classmethod
    def limit_serialized_size(cls, value):
        encoded = json.dumps(
            [mutation.model_dump() for mutation in value], ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        if len(encoded) > MAX_LIBRARY_MIRROR_JSON_BYTES:
            raise ValueError("주석 또는 메모 동기화 데이터는 5MiB 이하여야 합니다.")
        return value


@router.get("/library/folders")
async def get_library_folders(current_user: str = Depends(get_current_user)):
    return {"folders": list_folders(current_user)}

@router.post("/library/folders")
async def create_library_folder(body: FolderCreateRequest, current_user: str = Depends(get_current_user)):
    import uuid
    name = body.name.strip()
    if not name or len(name) > 120:
        raise HTTPException(status_code=400, detail="폴더 이름은 1~120자여야 합니다.")
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", body.color):
        raise HTTPException(status_code=400, detail="폴더 색상 형식이 올바르지 않습니다.")
    try:
        return create_folder(current_user, str(uuid.uuid4()), name, body.parent_id, body.color)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

@router.patch("/library/folders/{folder_id}")
async def patch_library_folder(folder_id: str, body: FolderUpdateRequest, current_user: str = Depends(get_current_user)):
    if body.name is not None and (not body.name.strip() or len(body.name.strip()) > 120):
        raise HTTPException(status_code=400, detail="폴더 이름은 1~120자여야 합니다.")
    if body.color is not None and not re.fullmatch(r"#[0-9a-fA-F]{6}", body.color):
        raise HTTPException(status_code=400, detail="폴더 색상 형식이 올바르지 않습니다.")
    try:
        ok = update_folder(current_user, folder_id, name=body.name.strip() if body.name is not None else None, color=body.color, parent_id=body.parent_id, move=body.move)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not ok: raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")
    return {"ok": True}

@router.delete("/library/folders/{folder_id}")
async def delete_library_folder(folder_id: str, delete_papers: bool = False, document_mode: Optional[str] = None, current_user: str = Depends(get_current_user)):
    if not delete_folder(current_user, folder_id, delete_papers, document_mode): raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")
    return {"ok": True}

@router.post("/library/documents/move")
async def move_library_documents(body: DocumentMoveRequest, current_user: str = Depends(get_current_user)):
    try:
        moved = move_documents_to_folder(current_user, body.doc_ids, body.folder_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if moved != len(set(body.doc_ids)): raise HTTPException(status_code=404, detail="일부 논문을 찾을 수 없습니다.")
    return {"moved": moved}


@router.get("/library")
async def get_library(
    target_lang: Optional[str] = None,
    style: Optional[str] = None,
    ignore_math: Optional[bool] = None,
    ignore_table: Optional[bool] = None,
    ignore_refs: Optional[bool] = None,
    document_mode: Optional[str] = None,
    current_user: str = Depends(get_current_user)
):
    """라이브러리의 모든 문서 목록을 반환합니다."""
    docs = list_documents(current_user, target_lang, style, ignore_math, ignore_table, ignore_refs, document_mode=document_mode)
    return {"documents": docs, "total": len(docs)}


@router.get("/library/trash")
async def get_library_trash(
    target_lang: Optional[str] = None,
    style: Optional[str] = None,
    ignore_math: Optional[bool] = None,
    document_mode: Optional[str] = None,
    ignore_table: Optional[bool] = None,
    ignore_refs: Optional[bool] = None,
    current_user: str = Depends(get_current_user)
):
    """휴지통에 보관 중인 문서 목록을 반환합니다."""
    docs = list_documents(current_user, target_lang, style, ignore_math, ignore_table, ignore_refs, only_trash=True, document_mode=document_mode)
    return {"documents": docs, "total": len(docs)}


@router.delete("/library/trash/empty")
async def empty_library_trash(
    document_mode: Literal["research", "general"] = "research",
    current_user: str = Depends(get_current_user),
):
    """휴지통을 완전히 비웁니다(영구 삭제)."""
    from services.document_workers import quiesce_document
    for doc in list_documents(current_user, only_trash=True, document_mode=document_mode):
        async with quiesce_document(doc["id"]):
            permanently_delete_document(doc["id"])
    return {"message": "휴지통이 비워졌습니다."}


@router.get("/library/command-search")
async def command_search(
    background: BackgroundTasks,
    q: str = Query(default="", max_length=200),
    document_mode: Literal["research", "general"] = "research",
    current_user: str = Depends(get_current_user),
):
    from services.workspace_search import search_workspace
    if not q.strip():  # the palette just opened: catch up on synced or imported documents before the user types
        from services.library_passages import index_missing_documents
        background.add_task(index_missing_documents, current_user)
    return {"results": await asyncio.to_thread(search_workspace, current_user, q, document_mode)}


@router.get("/library/search")
async def search_library(q: str = "", document_mode: Optional[str] = None, current_user: str = Depends(get_current_user)):
    """파일명/제목·카테고리와 번역된 본문 텍스트를 가로질러 검색합니다.

    /library/{doc_id}보다 먼저 등록해야 한다 - 그렇지 않으면 "search"가
    doc_id 경로 파라미터로 잘못 매칭된다.
    """
    docs = search_documents(current_user, q, document_mode=document_mode)
    return {"documents": docs, "total": len(docs)}


@router.get("/library/graph")
async def get_library_graph(current_user: str = Depends(get_current_user)):
    """개인 지식 그래프(논문/개념/메모 노드 + 인용/카테고리/개념보유/유사개념 엣지)를 반환합니다.

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "graph"가 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.knowledge_graph import get_graph_data
    return await get_graph_data(current_user)


@router.get("/library/graph/questions")
async def get_library_graph_questions(node_id: str, current_user: str = Depends(get_current_user)):
    """지식 그래프의 Concept/Paper 노드 클릭 시 상세 패널에 보여줄 관련 질문
    목록을 반환합니다. node_id는 "concept:{id}" 또는 "paper:{doc_id}" 형태."""
    from services.knowledge_graph import get_related_questions
    return {"questions": await get_related_questions(current_user, node_id)}


class GraphUserLinkRequest(BaseModel):
    source_doc_id: str
    target_doc_id: str
    relation: str = "related"
    note: str = ""


class GraphSuggestionResponseRequest(BaseModel):
    source_doc_id: str
    target_doc_id: str
    action: str  # "accept" | "dismiss"
    relation: str = "related"
    note: str = ""


class GraphResyncRequest(BaseModel):
    doc_id: Optional[str] = None


@router.post("/library/graph/links")
async def upsert_library_graph_link(
    req: GraphUserLinkRequest,
    current_user: str = Depends(get_current_user),
):
    """사용자가 리서치 그래프에서 두 논문을 직접 연결(관계 유형 + 메모)합니다."""
    from services.knowledge_graph import upsert_user_paper_link
    try:
        edge = upsert_user_paper_link(
            current_user,
            req.source_doc_id,
            req.target_doc_id,
            req.relation,
            req.note,
        )
    except PermissionError:
        raise HTTPException(status_code=404, detail="Document not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"edge": edge}


@router.delete("/library/graph/links")
async def delete_library_graph_link(
    source_doc_id: str,
    target_doc_id: str,
    current_user: str = Depends(get_current_user),
):
    """사용자가 직접 생성한 논문 연결 엣지를 삭제합니다."""
    from services.knowledge_graph import delete_user_paper_link
    try:
        deleted = delete_user_paper_link(current_user, source_doc_id, target_doc_id)
    except PermissionError:
        raise HTTPException(status_code=404, detail="Document not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"deleted": deleted}


@router.post("/library/graph/suggestions/respond")
async def respond_library_graph_suggestion(
    req: GraphSuggestionResponseRequest,
    current_user: str = Depends(get_current_user),
):
    """AI 연결 제안(`suggested_link`)을 수락(내 연결로 승격)하거나 숨깁니다."""
    from services.knowledge_graph import respond_to_suggested_link
    try:
        return respond_to_suggested_link(
            current_user,
            req.source_doc_id,
            req.target_doc_id,
            req.action,
            relation=req.relation,
            note=req.note,
        )
    except PermissionError:
        raise HTTPException(status_code=404, detail="Document not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/library/graph/resync")
async def resync_library_graph(
    req: Optional[GraphResyncRequest] = None,
    current_user: str = Depends(get_current_user),
):
    """단일 논문 또는 전체 연구 논문의 Research Graph(개념·태그·양방향 인용)를 재분석합니다."""
    from services.knowledge_graph import resync_graph_documents
    doc_id = req.doc_id if req else None
    try:
        return await resync_graph_documents(current_user, doc_id=doc_id)
    except PermissionError:
        raise HTTPException(status_code=404, detail="Document not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/library/graph/search")
async def search_library_graph(q: str = "", current_user: str = Depends(get_current_user)):
    """지식 그래프 탭 전용 통합 검색(논문/개념/메모/질문)입니다. 질문은
    그래프 노드가 아니므로 매칭되면 그 질문이 연결된 concept/paper 노드로
    대체 매핑됩니다."""
    from services.knowledge_graph import search_graph_nodes
    return await search_graph_nodes(current_user, q)


@router.get("/library/graph/recommendations")
async def get_library_reading_recommendations(force: bool = False, current_user: str = Depends(get_current_user)):
    """읽은 논문들을 근거로 다음에 읽으면 좋을 논문을 추천합니다. LLM+OpenAlex
    호출이 여러 번 들어가는 무거운 작업이라 프론트에서 사용자가 명시적으로
    요청했을 때만 호출해야 합니다(그래프 조회 시 자동 호출 안 함).
    force=true면 유효한 캐시가 있어도 무시하고 새로 생성합니다(대시보드의
    "다시 받기" 버튼용).

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "graph"가 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.processing_policy import ensure_documents_processing_allowed
    ensure_documents_processing_allowed(list_documents(current_user), "recommendation")
    from services.knowledge_graph import get_reading_recommendations
    return {"recommendations": await get_reading_recommendations(current_user, force=force)}


@router.get("/library/graph/recommendations/cached")
async def get_library_reading_recommendations_cached(current_user: str = Depends(get_current_user)):
    """대시보드 진입 시 호출하는 가벼운 버전입니다. 유효한 캐시가 있으면 그대로
    반환하고, 없거나 만료됐으면 LLM+OpenAlex를 호출해 새로 생성하지 않고
    recommendations: null을 반환합니다(대시보드를 열 때마다 무거운 재계산이
    도는 것을 방지 - 새로 생성은 여전히 "추천 받기" 버튼을 눌렀을 때만 함).

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "graph"가 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.knowledge_graph import get_cached_reading_recommendations
    return {"recommendations": await get_cached_reading_recommendations(current_user)}


@router.get("/library/timeline")
async def get_library_timeline(current_user: str = Depends(get_current_user)):
    """업로드/읽음/질문/메모를 시간순으로 병합한 개인 활동 타임라인을 반환합니다.

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "timeline"이 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.knowledge_graph import get_activity_timeline
    return {"events": await get_activity_timeline(current_user)}


@router.get("/library/graph/heatmap")
async def get_library_concept_heatmap(current_user: str = Depends(get_current_user)):
    """개념별 논문 수/질문 수를 활동량 순으로 반환합니다(Concept Heatmap).

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "graph"가 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.knowledge_graph import get_concept_heatmap
    return {"heatmap": await get_concept_heatmap(current_user)}


@router.get("/library/graph/heatmap/matrix")
async def get_library_concept_heatmap_matrix(force: bool = False, current_user: str = Depends(get_current_user)):
    """개념 히트맵을 논문(행) x 개념(열) 매트릭스로 반환합니다(2D 히트맵 UI용).
    셀 값은 LLM이 논문마다 채점하며 하루 단위로 캐싱됩니다 - force=True면
    캐시를 무시하고 새로 채점합니다("다시 계산" 버튼).

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "graph"가 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.knowledge_graph import get_concept_paper_matrix
    return await get_concept_paper_matrix(current_user, force=force)


@router.get("/library/graph/gaps")
async def get_library_knowledge_gaps(current_user: str = Depends(get_current_user)):
    """질문이 거의 없는 개념, 메모 없이 읽음 표시된 논문 등 격차를 감지합니다
    (Knowledge Gap Detection, 순수 규칙 기반 - LLM 호출 없음).

    /library/{doc_id}보다 먼저 등록해야 한다.
    """
    from services.knowledge_graph import get_knowledge_gaps
    return {"gaps": await get_knowledge_gaps(current_user)}


@router.get("/library/dashboard")
async def get_library_dashboard(current_user: str = Depends(get_current_user)):
    """지식 그래프 탭의 "대시보드" 뷰에 필요한 통계/히트맵/격차/최근 활동을
    한 번에 반환합니다.

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "dashboard"가 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.knowledge_graph import get_dashboard_summary
    return await get_dashboard_summary(current_user)


@router.get("/library/dashboard/insights")
async def get_library_dashboard_insights(current_user: str = Depends(get_current_user)):
    """대시보드 "AI 인사이트" 카드의 내용을 반환합니다. 하루 단위 캐시가 없으면
    LLM 응답을 기다리므로 /library/dashboard와 분리되어 있습니다."""
    from services.knowledge_graph import get_shared_ai_insights
    return {"insights": await get_shared_ai_insights(current_user)}


class ReadingHeartbeatRequest(BaseModel):
    seconds: int
    category: str = "reading"
    request_id: Optional[str] = Field(default=None, min_length=1, max_length=128)
    day: Optional[date] = None


@router.get("/library/reading-stats")
async def get_library_reading_stats(since_days: Optional[int] = None, document_mode: Optional[str] = None, current_user: str = Depends(get_current_user)):
    """Reading History 페이지의 "읽은 시간" 관련 위젯(총 읽기 시간, 카테고리별
    시간 분포, 논문별 읽기 시간 랭킹)에 쓰이는 실측 집계를 반환합니다. 프론트가
    뷰어/비교 화면에서 보낸 하트비트(POST /library/{doc_id}/reading-heartbeat)를
    누적한 값이며, since_days를 주면 최근 N일로 제한합니다.

    /library/{doc_id}보다 먼저 등록해야 한다 - /library/search와 동일한
    이유로, 그렇지 않으면 "reading-stats"가 doc_id 경로 파라미터로 잘못 매칭된다.
    """
    from services.db import db_get_reading_time_stats
    return db_get_reading_time_stats(current_user, since_days, document_mode=document_mode)


class StartSessionRequest(BaseModel):
    totalPages: Optional[int] = None


@router.post("/library/{doc_id}/reading-session/start")
async def start_reading_session_api(doc_id: str, body: Optional[StartSessionRequest] = None, current_user: str = Depends(get_current_user)):
    """PDF Viewer 진입 시 Reading Session을 생성하거나 2분 이내 이전 세션과 병합합니다."""
    require_owned_document(doc_id, current_user)
    import uuid
    from datetime import datetime, timezone
    from services.db import db_get_latest_reading_session, db_save_reading_session

    latest = db_get_latest_reading_session(doc_id, current_user)
    now = datetime.now(timezone.utc)

    if latest and latest.get("updated_at") and not latest.get("ended_at"):
        try:
            last_updated = datetime.fromisoformat(latest["updated_at"])
            diff_sec = (now - last_updated).total_seconds()
            if 0 <= diff_sec <= 120:
                stored_pages = json.loads(latest.get("page_sessions_json") or "[]")
                current_page = max(stored_pages, key=lambda p: p.get("leaveTime", 0), default={"page": 1}).get("page", 1)
                return {
                    "sessionId": latest["id"],
                    "merged": True,
                    "startedAt": latest["started_at"],
                    "activeReadingTime": latest["active_reading_time"],
                    "version": latest["version"],
                    "currentPage": current_page,
                    "pageSessions": stored_pages,
                    "interactionSummary": json.loads(latest.get("interaction_summary_json") or "{}"),
                    "totalPages": latest.get("total_pages", 0),
                }
        except Exception:
            pass

    new_session_id = str(uuid.uuid4())
    now_iso = now.isoformat()
    db_save_reading_session(
        session_id=new_session_id,
        username=current_user,
        paper_id=doc_id,
        started_at=now_iso,
        ended_at=None,
        active_reading_time=0,
        version=0,
        page_sessions_json="[]",
        interaction_summary_json="{}",
        reading_depth="Opened",
        reading_score=0.0,
        reading_confidence=0.0,
        verified_pages_count=0,
        total_pages=body.totalPages if body and body.totalPages else 0,
    )
    return {
        "sessionId": new_session_id,
        "merged": False,
        "startedAt": now_iso,
        "activeReadingTime": 0,
        "version": 0,
    }


from services.reading_analytics import ReadingSessionPayload


@router.post("/library/{doc_id}/reading-session/heartbeat")
async def post_reading_session_heartbeat_api(doc_id: str, payload: ReadingSessionPayload, current_user: str = Depends(get_current_user)):
    """Viewer에서 20초 간격으로 전달되는 Heartbeat 데이터를 처리하고 Analytics를 재계산합니다."""
    require_owned_document(doc_id, current_user)
    if payload.paperId != doc_id:
        raise HTTPException(status_code=400, detail="paperId does not match the route document")

    import json
    from datetime import datetime, timezone
    from services.db import (
        db_get_user_reading_profile,
        db_save_reading_session,
        db_get_reading_session,
        db_upsert_reading_page_evidence,
    )
    from services.reading_analytics import build_page_evidence, process_reading_analytics

    doc = get_document(doc_id)
    doc_total_pages = doc.get("total_pages", 0) if doc else 0

    existing = db_get_reading_session(payload.sessionId, current_user)
    if existing and existing["paper_id"] != doc_id:
        raise HTTPException(status_code=409, detail="session belongs to another document")
    if existing and payload.version <= existing["version"]:
        return {"stale": True, "version": existing["version"]}

    profile = db_get_user_reading_profile(current_user)
    user_ema = profile.get("ema_seconds_per_page", 600.0)

    res = process_reading_analytics(
        payload,
        doc_total_pages,
        user_ema,
        previous_reading_score=existing["reading_score"] if existing else 0.0,
    )

    started_at = existing["started_at"] if existing else datetime.now(timezone.utc).isoformat()

    saved = db_save_reading_session(
        session_id=payload.sessionId,
        username=current_user,
        paper_id=doc_id,
        started_at=started_at,
        ended_at=existing["ended_at"] if existing else None,
        active_reading_time=int(payload.activeReadingTime),
        version=payload.version,
        page_sessions_json=json.dumps([ps.model_dump() for ps in payload.pageSessions]),
        interaction_summary_json=json.dumps(payload.interactionSummary.model_dump()),
        reading_depth=res.readingDepth,
        reading_score=res.readingScore,
        reading_confidence=res.readingConfidence,
        verified_pages_count=res.verifiedPagesCount,
        verified_pages_json=json.dumps(sorted(
            int(page) for page, score in res.pageScores.items() if score >= 50.0
        )),
        total_pages=res.totalPages,
        reading_activity=res.readingActivity,
        minimum_evidence_time=res.minimumEvidenceTime,
    )

    if not saved:
        current = db_get_reading_session(payload.sessionId, current_user)
        return {"stale": True, "version": current["version"] if current else payload.version}

    if res.readingActivity != "ignored":
        db_upsert_reading_page_evidence(
            current_user,
            doc_id,
            payload.sessionId,
            build_page_evidence(payload.pageSessions, user_ema, res.totalPages),
            res.totalPages,
        )
    return res.model_dump()


@router.post("/library/{doc_id}/reading-session/end")
async def end_reading_session_api(doc_id: str, payload: ReadingSessionPayload, current_user: str = Depends(get_current_user)):
    """Viewer 세션 종료 시 최종 상태를 기록하고 Analytics 결과를 저장합니다."""
    require_owned_document(doc_id, current_user)
    if payload.paperId != doc_id:
        raise HTTPException(status_code=400, detail="paperId does not match the route document")

    import json
    from datetime import datetime, timezone
    from services.db import (
        db_get_reading_session,
        db_get_user_reading_profile,
        db_save_reading_session,
        db_save_user_reading_profile,
        db_upsert_reading_page_evidence,
    )
    from services.reading_analytics import (
        build_page_evidence, count_meaningful_page_sessions,
        process_reading_analytics, update_user_ema,
    )

    doc = get_document(doc_id)
    doc_total_pages = doc.get("total_pages", 0) if doc else 0
    existing = db_get_reading_session(payload.sessionId, current_user)
    if existing and existing["paper_id"] != doc_id:
        raise HTTPException(status_code=409, detail="session belongs to another document")
    if existing and payload.version <= existing["version"]:
        return {"stale": True, "version": existing["version"]}

    profile = db_get_user_reading_profile(current_user)
    user_ema = profile.get("ema_seconds_per_page", 600.0)
    res = process_reading_analytics(
        payload,
        doc_total_pages,
        user_ema,
        previous_reading_score=existing["reading_score"] if existing else 0.0,
    )
    started_at = existing["started_at"] if existing else datetime.now(timezone.utc).isoformat()
    now_iso = datetime.now(timezone.utc).isoformat()

    saved = db_save_reading_session(
        session_id=payload.sessionId,
        username=current_user,
        paper_id=doc_id,
        started_at=started_at,
        ended_at=now_iso,
        active_reading_time=int(payload.activeReadingTime),
        version=payload.version,
        page_sessions_json=json.dumps([ps.model_dump() for ps in payload.pageSessions]),
        interaction_summary_json=json.dumps(payload.interactionSummary.model_dump()),
        reading_depth=res.readingDepth,
        reading_score=res.readingScore,
        reading_confidence=res.readingConfidence,
        verified_pages_count=res.verifiedPagesCount,
        verified_pages_json=json.dumps(sorted(
            int(page) for page, score in res.pageScores.items() if score >= 50.0
        )),
        total_pages=res.totalPages,
        reading_activity=res.readingActivity,
        minimum_evidence_time=res.minimumEvidenceTime,
    )

    if not saved:
        current = db_get_reading_session(payload.sessionId, current_user)
        return {"stale": True, "version": current["version"] if current else payload.version}

    if res.readingActivity != "ignored":
        db_upsert_reading_page_evidence(
            current_user,
            doc_id,
            payload.sessionId,
            build_page_evidence(payload.pageSessions, user_ema, res.totalPages),
            res.totalPages,
        )

    if not existing or not existing.get("ended_at"):
        new_ema, new_count = update_user_ema(
            user_ema,
            profile.get("session_count", 0),
            payload.activeReadingTime,
            count_meaningful_page_sessions(payload.pageSessions),
        )
        db_save_user_reading_profile(current_user, new_ema, new_count)

    patch_document_metadata(doc_id, {"last_read_at": now_iso})

    return res.model_dump()


@router.get("/library/reading-analytics-summary")
async def get_reading_analytics_summary_api(since_days: Optional[int] = None, document_mode: Optional[str] = None, current_user: str = Depends(get_current_user)):
    """전체 논문의 Reading Analytics 요약 집계 정보(평균 Score, Depth, Confidence 등)를 반환합니다."""
    from services.db import db_get_all_reading_analytics_summary, db_get_user_reading_profile
    summary = db_get_all_reading_analytics_summary(current_user, since_days, document_mode=document_mode)
    profile = db_get_user_reading_profile(current_user)
    summary["user_profile"] = profile
    return summary


@router.get("/library/{doc_id}/reading-analytics")
async def get_paper_reading_analytics_api(doc_id: str, current_user: str = Depends(get_current_user)):
    """Return cumulative per-page Reading Analytics for one paper."""
    require_owned_document(doc_id, current_user)
    from services.db import db_get_paper_reading_stats

    stats = db_get_paper_reading_stats(doc_id, current_user)
    if not stats:
        return {
            "reading_score": 0.0,
            "reading_confidence": 0.0,
            "reading_depth": "Opened",
            "verified_pages_count": 0,
            "meaningful_pages_count": 0,
            "total_pages": 0,
            "active_reading_time": 0,
            "page_scores": {},
        }
    return {
        "paperId": doc_id,
        **stats,
    }


@router.get("/library/{doc_id}/processing-policy")
async def get_document_processing_policy(doc_id: str, current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    from services.processing_policy import document_processing_status
    return document_processing_status(doc)


@router.patch("/library/{doc_id}/processing-policy")
async def patch_document_processing_policy(doc_id: str, body: DocumentProcessingPolicyUpdateRequest, current_user: str = Depends(get_current_user)):
    require_owned_document(doc_id, current_user)
    from services.db import db_update_processing_policy
    from services.processing_policy import document_processing_status, normalize_processing_policy
    try:
        policy = normalize_processing_policy(body.processing_policy)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "invalid_processing_policy", "fallback": str(exc)})
    if policy == "local_only":
        from services.document_workers import quiesce_document
        async with quiesce_document(doc_id):
            updated = db_update_processing_policy(doc_id, policy)
    else:
        updated = db_update_processing_policy(doc_id, policy)
    from routers.upload import sessions
    if doc_id in sessions:
        sessions[doc_id]["processing_policy"] = policy
    return document_processing_status(updated)



@router.get("/library/{doc_id}/parsing-diagnostics")
async def get_document_parsing_diagnostics(doc_id: str, revision: Optional[int] = None,
                                           current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    from services.reparse import get_diagnostics, save_diagnostics
    requested_revision = int(revision or doc.get("content_revision") or 1)
    report = get_diagnostics(doc_id, requested_revision)
    if report is None and requested_revision == int(doc.get("content_revision") or 1):
        from routers.upload import require_session_owner
        session = await asyncio.to_thread(require_session_owner, doc_id, current_user)
        images = await _load_diagnostic_images(doc_id, doc, session["pdf_path"])
        from services.pdf_diagnostics import diagnose_pages
        report = diagnose_pages(
            session["pages"], images, doc.get("parser_engine"), doc.get("parser_version"),
        )
        save_diagnostics(doc_id, requested_revision, report)
    if report is None:
        raise HTTPException(status_code=404, detail="파싱 진단 보고서를 찾을 수 없습니다.")
    return report


@router.post("/library/{doc_id}/reparse-preview")
async def create_document_reparse_preview(doc_id: str, body: ReparsePreviewRequest,
                                          current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    from routers.upload import require_session_owner
    session = await asyncio.to_thread(require_session_owner, doc_id, current_user)
    images = await _load_diagnostic_images(doc_id, doc, session["pdf_path"])
    from services.reparse import create_preview
    try:
        return create_preview(doc, session["pages"], session["pdf_path"], body.candidate_engine, images)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/library/{doc_id}/reparse-preview/{task_id}")
async def get_document_reparse_preview(doc_id: str, task_id: str,
                                       current_user: str = Depends(get_current_user)):
    require_owned_document(doc_id, current_user)
    from services.reparse import get_preview, preview_impact
    preview = get_preview(task_id)
    if not preview or preview["doc_id"] != doc_id:
        raise HTTPException(status_code=404, detail="재분석 미리보기를 찾을 수 없습니다.")
    preview["impact"] = preview_impact(doc_id, int(preview["source_revision"]))
    return preview


@router.post("/library/{doc_id}/reparse-preview/{task_id}/apply")
async def apply_document_reparse_preview(doc_id: str, task_id: str,
                                         current_user: str = Depends(get_current_user)):
    require_owned_document(doc_id, current_user)
    from routers.upload import sessions
    from services.reparse import apply_preview
    try:
        return await apply_preview(doc_id, task_id, sessions)
    except KeyError:
        raise HTTPException(status_code=404, detail="재분석 미리보기를 찾을 수 없습니다.")
    except ValueError as exc:
        raise HTTPException(status_code=409, detail={"code": "reparse_preview_not_ready", "fallback": str(exc)})
    except RuntimeError as exc:
        code = str(exc)
        if code in {"pdf_revision_conflict", "content_revision_conflict"}:
            raise HTTPException(status_code=409, detail={"code": code, "fallback": "문서가 변경되어 후보 결과를 적용할 수 없습니다."})
        raise HTTPException(status_code=500, detail={"code": "reparse_apply_failed", "fallback": code})


@router.get("/library/{doc_id}")
async def get_library_document(
    doc_id: str,
    target_lang: Optional[str] = None,
    style: Optional[str] = None,
    ignore_math: Optional[bool] = None,
    ignore_table: Optional[bool] = None,
    ignore_refs: Optional[bool] = None,
    current_user: str = Depends(get_current_user)
):
    """특정 문서의 메타데이터와 번역 완료 페이지 목록을 반환합니다."""
    doc = get_document(doc_id, target_lang, style, ignore_math, ignore_table, ignore_refs)
    require_owned_document(doc_id, current_user, doc)
    from services.document_preparation import start_preparation
    doc['preparation'] = start_preparation(doc, retry=True)
    return doc


@router.get("/library/{doc_id}/preparation")
async def get_document_preparation(doc_id: str, current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    from services.document_preparation import start_preparation
    result = start_preparation(doc)
    if result['status'] == 'ready':
        result = {**result, 'detected_source_language': doc.get('detected_source_language', 'und'),
                  'source_language_confidence': doc.get('source_language_confidence')}
    return result


@router.get("/library/{doc_id}/translation/{page_num}")
async def get_library_translation(
    doc_id: str,
    page_num: int,
    target_lang: Optional[str] = None,
    style: Optional[str] = None,
    ignore_math: Optional[bool] = None,
    ignore_table: Optional[bool] = None,
    ignore_refs: Optional[bool] = None,
    current_user: str = Depends(get_current_user)
):
    """라이브러리에서 특정 페이지 번역을 가져옵니다."""
    doc = require_owned_document(doc_id, current_user)
    suffix = _document_translation_suffix(
        doc, target_lang, style, ignore_math, ignore_table, ignore_refs,
    )
        
    from services.library import get_translation_full, place_sentences
    full_cached = get_translation_full(doc_id, page_num, suffix)
    if not full_cached.get("translation"):
        raise HTTPException(status_code=404, detail="번역이 없습니다.")
    return {
        "page": page_num,
        "translation": full_cached["translation"],
        "sentences": place_sentences(doc_id, page_num, full_cached.get("sentences", [])),
        "warnings": full_cached.get("warnings", [])
    }


class UpdateTranslationPayload(BaseModel):
    translation: str
    sentences: list[dict]


@router.put("/library/{doc_id}/translation/{page_num}")
async def update_library_translation(
    doc_id: str,
    page_num: int,
    payload: UpdateTranslationPayload,
    target_lang: Optional[str] = None,
    style: Optional[str] = None,
    ignore_math: Optional[bool] = None,
    ignore_table: Optional[bool] = None,
    ignore_refs: Optional[bool] = None,
    current_user: str = Depends(get_current_user)
):
    """라이브러리의 특정 페이지 번역 데이터를 수정하여 캐시 및 DB에 저장합니다."""
    doc = require_owned_document(doc_id, current_user)
    suffix = _document_translation_suffix(
        doc, target_lang, style, ignore_math, ignore_table, ignore_refs,
    )

    from services.library import save_translation
    from services.cache import save_translation_cache

    payload_dict = {
        "translation": payload.translation,
        "sentences": payload.sentences
    }
    payload_json = json.dumps(payload_dict, ensure_ascii=False)

    # DB에 영구 저장
    save_translation(doc_id, page_num, payload_json, suffix)
    # 메모리 캐시 최신화
    save_translation_cache(doc_id, page_num, payload_json, suffix)

    return {"status": "success"}


@router.get("/library/{doc_id}/pdf")
async def get_library_pdf(doc_id: str, current_user: str = Depends(get_current_user)):
    """라이브러리 PDF 파일을 서빙합니다."""
    require_owned_document(doc_id, current_user)
    pdf_path = get_pdf_path(doc_id)
    if not pdf_path:
        raise HTTPException(status_code=404, detail="PDF 파일을 찾을 수 없습니다.")
    return FileResponse(pdf_path, media_type="application/pdf")


class ExportPdfRequest(BaseModel):
    annotations: dict = {}
    memos: dict = {}
    target_lang: Optional[str] = None
    style: Optional[str] = None
    ignore_math: Optional[bool] = None
    ignore_table: Optional[bool] = None
    ignore_refs: Optional[bool] = None
    ui_locale: Optional[str] = None


@router.post("/library/{doc_id}/export-pdf")
async def export_annotated_pdf(
    doc_id: str,
    payload: ExportPdfRequest,
    current_user: str = Depends(get_current_user)
):
    """번역/하이라이트/밑줄/메모가 반영된 PDF를 생성해 반환합니다.

    하이라이트·밑줄·메모는 브라우저 localStorage에만 있으므로 요청 본문으로
    전달받는다(서버는 이 데이터를 저장하지 않고 즉시 PDF 생성에만 사용).
    """
    doc = require_owned_document(doc_id, current_user)
    pdf_path = doc.get("pdf_path") if doc.get("content_kind") == "html_article" else get_pdf_path(doc_id)
    if not pdf_path:
        raise HTTPException(status_code=404, detail="Document file not found.")

    from services.languages import resolve_output_language
    from services.pdf_export import get_export_labels

    ui_locale = resolve_output_language(
        scope="ui", requested=payload.ui_locale, username=current_user
    )
    resolved_target_lang = resolve_output_language(
        scope="document", requested=payload.target_lang, doc=doc, username=current_user
    )

    suffix = _document_translation_suffix(
        doc, resolved_target_lang, payload.style, payload.ignore_math,
        payload.ignore_table, payload.ignore_refs,
    )

    from services.library import get_translation_full
    total_pages = doc.get("total_pages", 0) or 0
    translations = {}
    for page_num in range(1, total_pages + 1):
        full = get_translation_full(doc_id, page_num, suffix)
        text = (full or {}).get("translation")
        if text:
            translations[str(page_num)] = text

    try:
        if doc.get("content_kind") == "html_article":
            from services.pdf_export import generate_article_pdf
            manifest = json.loads(Path(pdf_path).read_text(encoding="utf-8"))
            pdf_bytes = await asyncio.to_thread(
                generate_article_pdf,
                manifest,
                translations,
                payload.memos,
                payload.annotations,
                str(Path(pdf_path).parent),
                target_lang=resolved_target_lang,
                ui_locale=ui_locale,
            )
        else:
            from services.pdf_export import generate_annotated_pdf
            pdf_bytes = await asyncio.to_thread(
                generate_annotated_pdf,
                pdf_path,
                payload.annotations,
                translations,
                payload.memos,
                target_lang=resolved_target_lang,
                ui_locale=ui_locale,
            )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to generate PDF: {str(e)}")

    from fastapi.responses import Response
    from urllib.parse import quote
    base_filename = (doc.get("filename") or "document").rsplit(".", 1)[0]
    filename_suffix = get_export_labels(ui_locale)["pdf_filename_suffix"]
    export_filename = f"{base_filename}{filename_suffix}"
    encoded_filename = quote(export_filename)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"attachment; filename=\"export.pdf\"; filename*=UTF-8''{encoded_filename}"
        }
    )


@router.get("/library/{doc_id}/cover")
async def get_library_cover(doc_id: str, current_user: str = Depends(get_current_user)):
    """라이브러리 카드 미리보기용 1페이지 상단(제목+abstract) 캡쳐 이미지를 서빙합니다.

    최초 1회만 PyMuPDF로 렌더링하고 이후엔 파일만 서빙하지만(get_cover_path
    내부에서 이미 캐싱), 그 최초 렌더링 자체가 동기 CPU 작업이라 이벤트
    루프를 블로킹하지 않도록 스레드로 넘긴다."""
    import asyncio
    require_owned_document(doc_id, current_user)
    cover_path = await asyncio.to_thread(get_cover_path, doc_id)
    if not cover_path:
        raise HTTPException(status_code=404, detail="미리보기 이미지를 생성할 수 없습니다.")
    return FileResponse(cover_path, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/library/{doc_id}/chat-image/{quote_id}")
async def get_library_chat_quote_image(doc_id: str, quote_id: str, current_user: str = Depends(get_current_user)):
    """채팅에서 인용한 이미지를 서빙합니다. 채팅을 보낸 브라우저의 localStorage에
    이미지가 있으면 프론트는 이 엔드포인트를 거치지 않고 그걸 우선 쓰고, 없을
    때(다른 기기/브라우저에서 히스토리를 열었을 때)만 여기서 복원합니다."""
    require_owned_document(doc_id, current_user)
    image_path = get_chat_quote_image_path(doc_id, quote_id)
    if not image_path:
        raise HTTPException(status_code=404, detail="인용 이미지를 찾을 수 없습니다.")
    return FileResponse(image_path, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@router.delete("/library/{doc_id}")
async def delete_library_document(doc_id: str, current_user: str = Depends(get_current_user)):
    """라이브러리 문서를 휴지통으로 이동(Soft Delete)합니다."""
    require_owned_document(doc_id, current_user)
    if not soft_delete_document(doc_id):
        raise HTTPException(status_code=404, detail="문서를 찾을 수 없습니다.")
    return {"message": "문서가 휴지통으로 이동되었습니다."}

@router.post("/library/{doc_id}/reading-heartbeat")
async def post_reading_heartbeat(doc_id: str, body: ReadingHeartbeatRequest, current_user: str = Depends(get_current_user)):
    """뷰어/비교 화면이 보이고 포커스된 동안 프론트가 주기적으로 보내는 경과
    시간(초)을 누적합니다. category는 'reading'(PDF 영역 상호작용) / 'chat'(채팅
    영역 상호작용) / 'compare'(논문 비교 채팅 화면) 중 하나입니다.
    한 번의 하트비트 간격(예: 20초) 이상을 보내는 조작을 막기 위해 상한을 둡니다."""
    require_owned_document(doc_id, current_user)
    if body.category not in ("reading", "chat", "compare"):
        raise HTTPException(status_code=400, detail="알 수 없는 category입니다.")
    seconds = max(0, min(body.seconds, 120))
    from services.db import db_add_reading_time
    db_add_reading_time(doc_id, current_user, body.category, seconds, request_id=body.request_id, recorded_day=body.day.isoformat() if body.day else None)
    return {"message": "ok"}


@router.post("/library/{doc_id}/restore")
async def restore_library_document(doc_id: str, current_user: str = Depends(get_current_user)):
    """휴지통에서 문서를 복원합니다."""
    require_owned_document(doc_id, current_user)
    if not restore_document(doc_id):
        raise HTTPException(status_code=404, detail="문서를 찾을 수 없습니다.")
    return {"message": "문서가 성공적으로 복원되었습니다."}

@router.delete("/library/{doc_id}/permanent")
async def delete_library_document_permanently(doc_id: str, current_user: str = Depends(get_current_user)):
    """라이브러리에서 문서를 영구히 삭제(Hard Delete)합니다."""
    doc = require_owned_document(doc_id, current_user)
    if not doc.get("is_deleted"):
        raise HTTPException(status_code=409, detail="휴지통에 있는 문서만 영구 삭제할 수 있습니다.")
    from services.document_workers import quiesce_document
    async with quiesce_document(doc_id):
        doc = require_owned_document(doc_id, current_user)
        if not doc.get("is_deleted"):
            raise HTTPException(status_code=409, detail="휴지통에 있는 문서만 영구 삭제할 수 있습니다.")
        if not permanently_delete_document(doc_id):
            raise HTTPException(status_code=404, detail="문서를 찾을 수 없습니다.")
    return {"message": "문서가 영구적으로 삭제되었습니다."}


@router.post("/library/{doc_id}/clear-cache")
async def clear_library_document_cache(doc_id: str, current_user: str = Depends(get_current_user)):
    """특정 문서의 PDF 텍스트 및 이미지 추출 디스크 캐시를 삭제합니다."""
    require_owned_document(doc_id, current_user)
    from services.pdf_diagnostics import parser_identity
    from services.reparse import reset_document_parser_cache
    from routers.upload import sessions
    engine, version = parser_identity()
    cleared_files, freed_bytes = await reset_document_parser_cache(doc_id, engine, version, sessions)
    return {
        "message": "PDF 추출 캐시가 삭제되었습니다.",
        "cleared_files": cleared_files,
        "freed_bytes": freed_bytes,
    }




@router.get("/library/{doc_id}/images")
async def get_library_document_images(doc_id: str, current_user: str = Depends(get_current_user), page: int | None = None, single: bool = False):
    """특정 문서의 모든 페이지에서 이미지/Figure 좌표 정보(백분율) 목록을 반환합니다.

    find_tables()/get_drawings() 등을 페이지마다 두 차례 훑는 무거운 연산이라,
    extract_pages()와 동일하게 디스크에 캐싱해 서버 재시작 이후에도 문서를
    다시 열 때마다 재계산하지 않게 한다. 또한 이 연산은 완전히 동기
    CPU-bound(PyMuPDF, GIL 점유)라 캐시 미스 시 asyncio 이벤트 루프를 그대로
    블로킹하면 그동안 다른 요청(라이브러리 목록 등)이 전부 멈추므로,
    별도 스레드로 넘긴다."""
    doc = require_owned_document(doc_id, current_user)
    pdf_path = get_pdf_path(doc_id)
    if not pdf_path:
        raise HTTPException(status_code=404, detail="PDF 파일을 찾을 수 없습니다.")

    if page is not None and page < 1:
        raise HTTPException(status_code=422, detail="Invalid page")
    try:
        from services.db import db_has_page_insight
        has_figure_explanations = db_has_page_insight(doc_id, "figure_explanation", page_num=0)
        if page is not None:
            import asyncio
            from services.image_window import load_image_window
            window = await asyncio.to_thread(load_image_window, doc_id, doc, pdf_path, page, single=single)
            return {**window, "has_figure_explanations": has_figure_explanations}
        return {
            "images": await _load_document_images(doc_id, doc, pdf_path),
            "has_figure_explanations": has_figure_explanations,
        }
    except Exception as e:
        import logging
        logging.getLogger(__name__).exception("Image region extraction failed for %s", doc_id)
        raise HTTPException(status_code=500, detail=f"이미지 좌표 추출 실패: {str(e)}")


@router.get("/library/{doc_id}/figure-reference")
async def resolve_figure_reference(doc_id: str, label: str = Query(min_length=1, max_length=80),
                                   page: int = Query(ge=1), current_user: str = Depends(get_current_user)):
    from services.image_window import resolve_figure
    doc = require_owned_document(doc_id, current_user)
    path = get_pdf_path(doc_id)
    if not path:
        raise HTTPException(status_code=404, detail="PDF not found")
    image = await asyncio.to_thread(resolve_figure, doc_id, doc, path, label, page)
    return {"image": image}


@router.get("/library/{doc_id}/figure-image/{index}")
async def get_library_figure_image(doc_id: str, index: int, current_user: str = Depends(get_current_user)):
    """지식 그래프의 Figure/Table 노드 상세보기에서 실제 그림/표 영역을 PNG로
    크롭해 서빙합니다. 좌표는 클라이언트가 아니라 서버에 캐시된 좌표
    (get_cached_images)에서만 가져와, 신뢰할 수 없는 클라이언트 입력으로
    임의 좌표를 렌더링하지 않습니다."""
    from services.cache import get_cached_images
    from services.pdf_parser import render_image_crop_bytes

    doc = require_owned_document(doc_id, current_user)
    pdf_path = get_pdf_path(doc_id)
    if not pdf_path:
        raise HTTPException(status_code=404, detail="PDF 파일을 찾을 수 없습니다.")

    images = get_cached_images(doc_id, pdf_path, doc.get("parser_engine"), doc.get("parser_version"))
    if images is None or index < 0 or index >= len(images):
        raise HTTPException(status_code=404, detail="Figure 정보를 찾을 수 없습니다.")

    img = images[index]
    # min_output_width: 상세 패널이 이미지를 패널 폭에 맞춰 확대 표시하므로,
    # 수식처럼 원본 영역이 작은 크롭도 최소 해상도를 보장해 흐려 보이지 않게 한다.
    png_bytes = render_image_crop_bytes(pdf_path, img["page"], img, min_output_width=900)
    if png_bytes is None:
        raise HTTPException(status_code=404, detail="Figure 이미지를 생성할 수 없습니다.")
    return Response(content=png_bytes, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/library/{doc_id}/references")
async def get_library_references(doc_id: str, current_user: str = Depends(get_current_user)):
    """참고문헌 목록(키 -> 원문 텍스트)과 본문의 인용 방식, 목록이 시작하는 쪽을 반환합니다.

    외부 API 호출 없이 PDF 텍스트만 파싱한다 - 실제 외부 링크 조회는
    사용자가 본문에서 특정 인용 표기를 클릭했을 때만
    (/library/{doc_id}/references/{ref_num}) 그때그때 수행한다. 논문 한 편에
    참고문헌이 수십~백여 개인 경우가 흔한데, 열 때마다 전부 미리 조회하면
    외부 API 레이트리밋에 바로 걸리고 대부분은 클릭되지도 않아 낭비다.
    """
    doc = require_owned_document(doc_id, current_user)
    return await _reference_list(doc)


async def _reference_list(doc: dict) -> dict:
    from services.reference_parser import load_reference_list
    try:
        return await asyncio.to_thread(load_reference_list, doc)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="PDF 파일을 찾을 수 없습니다.") from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/library/{doc_id}/references/{ref_num}")
async def resolve_library_reference(doc_id: str, ref_num: str, current_user: str = Depends(get_current_user)):
    """특정 번호의 참고문헌을 외부(OpenAlex, 가능하면 arXiv)에서
    검색해 링크를 반환합니다. 결과(성공/실패 모두)는 캐시해 같은 항목을
    반복 조회하지 않습니다."""
    doc = require_owned_document(doc_id, current_user)

    from services.library import get_page_insight, save_page_insight

    # v3: the list reader can now give a key to a different entry than before.
    cache_suffix = f"v3_{ref_num}"
    cached = get_page_insight(doc_id, 0, "reference_url", suffix=cache_suffix)
    if cached is not None:
        try:
            data = json.loads(cached)
        except Exception:
            data = {}
        if not data:
            raise HTTPException(status_code=404, detail="외부에서 일치하는 논문을 찾지 못했습니다.")
        return data

    ref_text = (await _reference_list(doc))["references"].get(ref_num)
    if not ref_text:
        raise HTTPException(status_code=404, detail="해당 번호의 참고문헌을 찾을 수 없습니다.")

    from services.processing_policy import ensure_external_lookup_allowed
    ensure_external_lookup_allowed(doc)
    from services.reference_linker import resolve_reference
    result = await resolve_reference(ref_text)
    save_page_insight(doc_id, 0, "reference_url", json.dumps(result or {}, ensure_ascii=False), suffix=cache_suffix)

    if not result:
        raise HTTPException(status_code=404, detail="외부에서 일치하는 논문을 찾지 못했습니다.")
    return result


class ReferenceRankingRequest(BaseModel):
    target_lang: Optional[str] = None
    force: bool = False

    @field_validator("target_lang")
    @classmethod
    def validate_language(cls, value):
        if value is None:
            return None
        from services.languages import normalize_document_language
        return normalize_document_language(value)


def _document_language(value: Optional[str], *, doc: Optional[dict] = None, username: Optional[str] = None) -> str:
    from services.languages import normalize_document_language, resolve_output_language
    if value is not None:
        try:
            return normalize_document_language(value)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    return resolve_output_language(scope="document", doc=doc, username=username)


async def _reference_evaluation(doc_id: str, work):
    """Await an evaluation and turn its failures into the status codes the viewer knows."""
    try:
        return await work
    except HTTPException:
        raise
    except asyncio.TimeoutError as exc:
        raise HTTPException(504, "Reference analysis timed out") from exc
    except Exception as exc:
        import logging
        logging.getLogger(__name__).exception("Reference analysis failed for %s", doc_id)
        raise HTTPException(502, "Reference analysis failed; retry later") from exc


def _reference_view(doc_id: str, ref_key: str, target_lang: str, current_user: str) -> dict:
    """One reference as the ranking shows it, so no surface can disagree with another."""
    from services.reference_ranking import load_ranking, ranking_view
    ranking = load_ranking(doc_id, target_lang)
    if not ranking:
        return {"status": "not_analyzed"}
    item = ranking_view(doc_id, ranking, current_user)["items"].get(ref_key)
    if item is None:
        raise HTTPException(404, "Reference not found")
    return {"status": "complete", "key": ref_key, **item}


@router.get("/library/{doc_id}/reference-ranking")
async def get_reference_ranking(doc_id: str, target_lang: Optional[str] = None, current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    from services.reference_ranking import load_ranking, ranking_view
    resolved_lang = _document_language(target_lang, doc=doc, username=current_user)
    ranking = load_ranking(doc_id, resolved_lang)
    return ranking_view(doc_id, ranking, current_user) if ranking else {"status": "not_analyzed"}


@router.post("/library/{doc_id}/reference-ranking")
async def post_reference_ranking(doc_id: str, body: ReferenceRankingRequest,
                                 current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    from services.reference_ranking import ranking_view, request_ranking
    resolved_lang = _document_language(body.target_lang, doc=doc, username=current_user)
    ranking = await _reference_evaluation(doc_id, request_ranking(doc, resolved_lang, body.force))
    return ranking_view(doc_id, ranking, current_user)


@router.get("/library/{doc_id}/references/{ref_key}/analysis")
async def get_reference_analysis(doc_id: str, ref_key: str, target_lang: Optional[str] = None,
                                 current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    resolved_lang = _document_language(target_lang, doc=doc, username=current_user)
    return _reference_view(doc_id, ref_key, resolved_lang, current_user)


@router.post("/library/{doc_id}/references/{ref_key}/analysis")
async def post_reference_analysis(doc_id: str, ref_key: str, body: ReferenceRankingRequest,
                                  current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    from services.reference_ranking import request_reference_detail
    resolved_lang = _document_language(body.target_lang, doc=doc, username=current_user)
    await _reference_evaluation(doc_id, request_reference_detail(doc, ref_key, resolved_lang))
    return _reference_view(doc_id, ref_key, resolved_lang, current_user)


class EquationBBox(BaseModel):
    left: float
    top: float
    width: float
    height: float


class FigureExplanationRequest(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    target_lang: str = "ko"
    figure_page: int | None = Field(default=None, ge=1)
    force: bool = False
    bbox: EquationBBox | None = None

    @field_validator("target_lang")
    @classmethod
    def validate_language(cls, value):
        from services.languages import normalize_document_language
        return normalize_document_language(value)

    @model_validator(mode="after")
    def validate_target(self):
        from services.figure_explanation import normalize_equation_bbox, parse_figure_label
        if self.bbox is not None:
            if (self.label or "").strip() != "Equation":
                raise ValueError("Bounding box is only supported for unnumbered Equation targets")
            if self.figure_page is None:
                raise ValueError("figure_page is required for unnumbered Equation targets")
            norm = normalize_equation_bbox(self.bbox.model_dump())
            self.label = "Equation"
            self.bbox = EquationBBox(**norm)
            return self
        kind, identifier = parse_figure_label(self.label)
        self.label = f"{kind} {identifier}"
        return self


@router.get("/library/{doc_id}/figures/explanation")
async def get_figure_explanation(
    doc_id: str,
    label: str = Query(min_length=1, max_length=80),
    figure_page: int = Query(ge=1),
    target_lang: str = "ko",
    left: float | None = Query(default=None),
    top: float | None = Query(default=None),
    width: float | None = Query(default=None),
    height: float | None = Query(default=None),
    current_user: str = Depends(get_current_user),
):
    doc = require_owned_document(doc_id, current_user)
    from services.languages import normalize_document_language
    from services.figure_explanation import get_cached_explanation, normalize_equation_bbox, parse_figure_label
    coords = (left, top, width, height)
    has_any_coord = any(v is not None for v in coords)
    bbox = None
    try:
        target_lang = normalize_document_language(target_lang)
        if has_any_coord:
            if any(v is None for v in coords):
                raise ValueError("All bounding box coordinates (left, top, width, height) are required")
            if (label or "").strip() != "Equation":
                raise ValueError("Bounding box is only supported for unnumbered Equation targets")
            bbox = normalize_equation_bbox({"left": left, "top": top, "width": width, "height": height})
        else:
            parse_figure_label(label)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return get_cached_explanation(doc, label, figure_page, target_lang, bbox=bbox)


@router.post("/library/{doc_id}/figures/explanation")
async def post_figure_explanation(
    doc_id: str,
    body: FigureExplanationRequest,
    current_user: str = Depends(get_current_user),
):
    doc = require_owned_document(doc_id, current_user)
    from services import figure_explanation
    try:
        return await figure_explanation.request_explanation(
            doc,
            body.label,
            body.target_lang,
            figure_page=body.figure_page,
            force=body.force,
            bbox=body.bbox.model_dump() if body.bbox is not None else None,
        )
    except HTTPException:
        raise
    except asyncio.TimeoutError as exc:
        raise HTTPException(504, "Figure explanation timed out") from exc
    except Exception as exc:
        import logging
        logging.getLogger(__name__).exception("Figure explanation failed for %s", doc_id)
        raise HTTPException(502, "Figure explanation failed; retry later") from exc


@router.get("/library/{doc_id}/annotations")
async def get_library_annotations(doc_id: str, current_user: str = Depends(get_current_user)):
    """서버 기준 하이라이트/주석 snapshot을 반환합니다."""
    require_owned_document(doc_id, current_user)
    from services.db import db_get_annotations
    result = db_get_annotations(doc_id)
    return result or {"data": {}, "updated_at": None, "revision": 0,
                      "item_versions": {}, "tombstones": {}}


@router.put("/library/{doc_id}/annotations")
async def put_library_annotations(doc_id: str, payload: LibraryMirrorPayload, current_user: str = Depends(get_current_user)):
    """구버전 클라이언트 데이터를 삭제 없이 안전하게 병합합니다."""
    require_owned_document(doc_id, current_user)
    from services.db import db_put_annotations
    db_put_annotations(doc_id, payload.data)
    return {"status": "ok"}


@router.patch("/library/{doc_id}/annotations")
async def patch_library_annotations(doc_id: str, payload: LibrarySyncPayload, current_user: str = Depends(get_current_user)):
    require_owned_document(doc_id, current_user)
    from services.annotation_sync import apply_mutations
    return apply_mutations("annotations", doc_id, payload.client_id,
                           [mutation.model_dump() for mutation in payload.mutations])


@router.get("/library/{doc_id}/memos")
async def get_library_memos(doc_id: str, current_user: str = Depends(get_current_user)):
    """서버 기준 메모 snapshot을 반환합니다."""
    require_owned_document(doc_id, current_user)
    from services.db import db_get_memos
    result = db_get_memos(doc_id)
    return result or {"data": {}, "updated_at": None, "revision": 0,
                      "item_versions": {}, "tombstones": {}}


@router.put("/library/{doc_id}/memos")
async def put_library_memos(doc_id: str, payload: LibraryMirrorPayload, current_user: str = Depends(get_current_user)):
    """구버전 클라이언트 데이터를 삭제 없이 안전하게 병합합니다."""
    require_owned_document(doc_id, current_user)
    from services.db import db_put_memos
    db_put_memos(doc_id, payload.data)
    return {"status": "ok"}


@router.patch("/library/{doc_id}/memos")
async def patch_library_memos(doc_id: str, payload: LibrarySyncPayload, current_user: str = Depends(get_current_user)):
    require_owned_document(doc_id, current_user)
    from services.annotation_sync import apply_mutations
    return apply_mutations("memos", doc_id, payload.client_id,
                           [mutation.model_dump() for mutation in payload.mutations])


@router.get("/library/tags/ontology")
async def get_paper_tag_ontology(current_user: str = Depends(get_current_user)):
    """Return the closed tag ontology used by both AI and manual editing."""
    from services.paper_tags import PAPER_TAG_SCHEMA_VERSION, TAG_ONTOLOGY
    return {"version": PAPER_TAG_SCHEMA_VERSION, "roles": TAG_ONTOLOGY}


@router.put("/library/{doc_id}/tags")
async def update_paper_tags(
    doc_id: str,
    payload: dict,
    current_user: str = Depends(get_current_user),
):
    """Persist an explicit user tag decision and protect it from AI backfills."""
    doc = require_owned_document(doc_id, current_user)
    from services.paper_tags import flatten_categories, normalize_tag_items

    items = []
    for field, role in (("primary_topics", "primary_topic"), ("domains", "domain"), ("methods", "method")):
        values = payload.get(field, [])
        if not isinstance(values, list):
            raise HTTPException(status_code=400, detail=f"{field}는 배열이어야 합니다.")
        items.extend({"name": name, "role": role, "confidence": 1.0, "evidence": "사용자 지정"} for name in values)

    existing_tags = ((doc.get("metadata") or {}).get("paper_tags") or {}) if isinstance(doc, dict) else {}
    for field, role in (("subdomains", "subdomain"), ("specific_methods", "specific_method")):
        if field in payload:
            values = payload.get(field, [])
            if not isinstance(values, list):
                raise HTTPException(status_code=400, detail=f"{field}는 배열이어야 합니다.")
            items.extend({"name": name, "role": role, "confidence": 1.0, "evidence": "사용자 지정"} for name in values)
        else:
            for existing_item in existing_tags.get(field, []) or []:
                raw_name = existing_item.get("name") if isinstance(existing_item, dict) else existing_item
                if isinstance(raw_name, str) and raw_name.strip():
                    items.append({
                        "name": raw_name.strip(),
                        "role": role,
                        "confidence": existing_item.get("confidence", 0.9) if isinstance(existing_item, dict) else 0.9,
                        "evidence": existing_item.get("evidence", "") if isinstance(existing_item, dict) else "",
                    })

    paper_tags = normalize_tag_items(items, source="user")
    if not paper_tags.get("primary_topics"):
        raise HTTPException(status_code=400, detail="핵심 주제를 하나 이상 선택해 주세요.")
    requested_count = sum(len(payload.get(field, [])) for field in ("primary_topics", "domains", "methods"))
    if len(flatten_categories(paper_tags)) != requested_count:
        raise HTTPException(status_code=400, detail="허용되지 않거나 중복된 태그가 포함되어 있습니다.")
    metadata = patch_document_metadata(doc_id, {
        "paper_tags": paper_tags,
        "categories": flatten_categories(paper_tags),
    })
    from routers.upload import sessions
    if doc_id in sessions:
        sessions[doc_id]["metadata"] = metadata
    return {"status": "success", "metadata": metadata}


@router.post("/library/{doc_id}/tags/reclassify")
async def reclassify_paper_tags(
    doc_id: str,
    current_user: str = Depends(get_current_user),
):
    """Explicitly replace current tags using the latest classifier schema."""
    doc = require_owned_document(doc_id, current_user)
    from services.library import get_pdf_path
    from services.paper_tags import classify_and_store_paper_tags
    import asyncio

    pdf_path = get_pdf_path(doc_id)
    if not pdf_path:
        raise HTTPException(status_code=404, detail="PDF 파일을 찾을 수 없습니다.")
    from services.reparse import load_document_pages
    pages = await asyncio.to_thread(load_document_pages, doc_id, doc, pdf_path)
    title = (doc.get("metadata") or {}).get("title") or doc.get("filename") or ""
    paper_tags = await classify_and_store_paper_tags(doc_id, pages, title, force=True)
    if not paper_tags:
        raise HTTPException(status_code=502, detail="태그를 분류하지 못했습니다.")
    refreshed = require_owned_document(doc_id, current_user)
    from routers.upload import sessions
    if doc_id in sessions:
        sessions[doc_id]["metadata"] = refreshed.get("metadata") or {}
    return {"status": "success", "metadata": refreshed.get("metadata") or {}}


@router.get("/library/{doc_id}/bibliography")
async def get_library_bibliography(
    doc_id: str,
    refresh: bool = Query(False),
    current_user: str = Depends(get_current_user)
):
    """Library 상세 패널 Quick Info의 Venue/DOI/ArXiv/Citations를 채운다. 논문
    자체의 서지 정보는 데이터베이스에 없으므로, 제목으로 OpenAlex를 검색해서
    찾는다(참고문헌 링크 연결과 동일한 무료/키 불필요 API - services/
    reference_linker.py). refresh=True 시 기존 캐시를 지우고 재검색하되,
    사용자가 잠근 citekey와 기존 구조화 필드는 보존합니다."""
    doc = require_owned_document(doc_id, current_user)
    meta = doc.get("metadata") or {}

    cached = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else None
    if cached and not refresh:
        return cached

    empty = {"venue": None, "doi": None, "arxiv_id": None, "citation_count": None}
    from services.processing_policy import has_local_only
    if has_local_only([doc]):
        return cached or empty  # not cached: lifting the policy later should look it up

    from services.bibliography import collect_user_citekeys, normalize_bibliography
    from services.reference_linker import PaperLookupUnavailable, resolve_paper_metadata
    title = meta.get("title") or doc.get("filename") or ""
    existing_doi = cached.get("doi") if cached else None
    existing_arxiv = cached.get("arxiv_id") if cached else None
    try:
        result = await resolve_paper_metadata(
            title, doi=existing_doi, arxiv_id=existing_arxiv, raise_unavailable=True,
        )
    except PaperLookupUnavailable:
        return cached or empty  # not cached: the next visit tries again

    locked_citekey = (
        str(cached.get("citekey")).strip()
        if cached and cached.get("citekey_locked") and cached.get("citekey")
        else None
    )
    if result or cached:
        merged = dict(cached or {})
        if isinstance(result, dict):
            if not locked_citekey:
                merged.pop("citekey", None)
                merged["citekey_locked"] = False
            for key, value in result.items():
                if key in ("citekey", "citekey_locked"):
                    continue
                if value is not None and value != "" and value != []:
                    merged[key] = value
                elif key not in merged:
                    merged[key] = value
        existing_keys = collect_user_citekeys(current_user, exclude_doc_id=doc_id, research_only=True)
        bibliography = normalize_bibliography(
            merged,
            fallback_title=title,
            existing_keys=existing_keys,
            keep_locked_citekey=locked_citekey,
        )
    else:
        bibliography = empty

    persisted_meta = patch_document_metadata(doc_id, {"bibliography": bibliography})
    from routers.upload import sessions
    if doc_id in sessions and persisted_meta is not None:
        sessions[doc_id]["metadata"] = persisted_meta
    return bibliography


def _stale_bibliography_keys(doc: dict) -> tuple[str, ...]:
    """A new title invalidates only a bibliography that was looked up by title.

    One the user edited, locked, or imported from another tool is their data.
    """
    bibliography = (doc.get("metadata") or {}).get("bibliography")
    if isinstance(bibliography, dict) and (
        bibliography.get("citekey_locked") or bibliography.get("source") not in (None, "", "openalex")
    ):
        return ()
    return ("bibliography",)


@router.put("/library/{doc_id}/title")
async def update_doc_title(
    doc_id: str,
    body: DocumentTitleUpdateRequest,
    current_user: str = Depends(get_current_user),
):
    """Update a document title through an explicit, persistent write path."""
    doc = require_owned_document(doc_id, current_user)
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="제목을 입력해주세요.")
    if len(title) > 500:
        raise HTTPException(status_code=400, detail="제목은 500자 이하여야 합니다.")

    persisted_meta = patch_document_metadata(
        doc_id,
        {"title": title, "title_source": "manual"},
        remove_keys=_stale_bibliography_keys(doc),
    )

    from routers.upload import sessions
    if doc_id in sessions:
        sessions[doc_id]["metadata"] = persisted_meta

    return {"status": "success", "title": title, "metadata": persisted_meta}


@router.put("/library/{doc_id}/metadata")
async def update_doc_metadata(
    doc_id: str,
    payload: dict,
    request: Request,
    current_user: str = Depends(get_current_user)
):
    """문서의 메타데이터(예: 제목 등)를 업데이트합니다. 제목 변경 시 서지 정보 캐시를 초기화합니다."""
    doc = require_owned_document(doc_id, current_user)

    if request.scope.get('desktop_offline_user'):
        from services.library_sync import READING_METADATA
        if not set(payload) <= READING_METADATA:
            raise HTTPException(409, 'Only reading information can be changed in offline mode.')
    meta = doc.get("metadata") or {}
    old_title = meta.get("title")

    if "read_sessions" in payload and isinstance(payload["read_sessions"], list):
        from datetime import datetime
        existing_sessions = meta.get("read_sessions") or []
        new_sessions = payload["read_sessions"]
        combined = list(existing_sessions)
        
        for ns in new_sessions:
            if not isinstance(ns, dict):
                continue
            ns_ts = ns.get("timestamp")
            ns_end = ns.get("end_timestamp")
            ns_dur = ns.get("duration_seconds") or 0

            updated = False
            # 1) 동일한 timestamp(시작 시각)를 가진 기존 세션이 있다면 해당 세션 항목을 갱신 (In-place update)
            for i, es in enumerate(combined):
                if isinstance(es, dict) and es.get("timestamp") == ns_ts:
                    combined[i] = {**es, **ns}
                    updated = True
                    break
            
            # 2) 직전 세션의 end_timestamp와 새 세션의 timestamp 차이가 2분(120초) 이내라면 직전 세션에 병합 (Merge)
            if not updated and combined and isinstance(combined[-1], dict) and combined[-1].get("end_timestamp") and ns_ts:
                try:
                    last_end_dt = datetime.fromisoformat(combined[-1]["end_timestamp"].replace("Z", "+00:00"))
                    curr_start_dt = datetime.fromisoformat(ns_ts.replace("Z", "+00:00"))
                    gap_sec = (curr_start_dt - last_end_dt).total_seconds()
                    if 0 <= gap_sec <= 120:
                        prev_dur = combined[-1].get("duration_seconds") or 0
                        combined[-1]["end_timestamp"] = ns_end or ns_ts
                        combined[-1]["duration_seconds"] = prev_dur + ns_dur + int(gap_sec)
                        combined[-1]["end_page"] = max(combined[-1].get("end_page", 1), ns.get("end_page", 1))
                        combined[-1]["verified_pages"] = (combined[-1].get("verified_pages") or 1) + (ns.get("verified_pages") or 1)
                        updated = True
                except Exception:
                    pass
            
            if not updated and ns not in combined:
                combined.append(ns)

        payload_copy = dict(payload)
        payload_copy["read_sessions"] = combined[-100:]
        updates = payload_copy
    else:
        updates = payload

    if "title" in payload:
        updates = dict(updates)
        updates["title_source"] = "manual"

    if "title" in payload and payload["title"] != old_title:
        remove_keys = _stale_bibliography_keys(doc)
    else:
        remove_keys = ()

    persisted_meta = patch_document_metadata(doc_id, updates, remove_keys)

    # 활성 메모리 세션도 업데이트하여 정합성 유지
    from routers.upload import sessions
    if doc_id in sessions:


        sessions[doc_id]["metadata"] = persisted_meta

    return {"status": "success", "metadata": persisted_meta}



@router.patch("/library/{doc_id}/languages")
async def update_document_languages(
    doc_id: str,
    body: DocumentLanguagesUpdateRequest,
    current_user: str = Depends(get_current_user),
):
    doc = require_owned_document(doc_id, current_user)
    from services.languages import (
        api_language_error,
        api_reading_mode_error,
        normalize_document_language,
        normalize_reading_mode,
        resolve_output_language,
        resolve_reading_mode,
        resolve_source_language,
    )
    from services.db import db_get_language_settings, db_update_document_languages

    fields_set = body.model_fields_set
    if "source_language" in fields_set:
        try:
            source_language = normalize_document_language(body.source_language or "", allow_auto=True)
        except ValueError:
            raise HTTPException(status_code=400, detail=api_language_error(body.source_language or "", source=True))
    else:
        source_language = doc.get("source_language") or "auto"

    if "preferred_target_language" in fields_set:
        try:
            target_language = (
                normalize_document_language(body.preferred_target_language)
                if body.preferred_target_language is not None else None
            )
        except ValueError:
            raise HTTPException(status_code=400, detail=api_language_error(body.preferred_target_language or ""))
    else:
        target_language = doc.get("preferred_target_language")

    has_reading_mode = "reading_mode" in fields_set
    if has_reading_mode:
        try:
            requested_reading_mode = normalize_reading_mode(body.reading_mode, allow_none=True)
        except ValueError:
            raise HTTPException(status_code=400, detail=api_reading_mode_error(body.reading_mode))

    db_update_document_languages(doc_id, source_language, target_language)

    persisted_meta = None
    if has_reading_mode:
        if requested_reading_mode is None:
            persisted_meta = patch_document_metadata(doc_id, {}, remove_keys=("reading_mode",))
        else:
            persisted_meta = patch_document_metadata(doc_id, {"reading_mode": requested_reading_mode})

    updated_meta = persisted_meta if persisted_meta is not None else (doc.get("metadata") or {})
    try:
        stored_reading_mode = normalize_reading_mode(updated_meta.get("reading_mode"), allow_none=True)
    except ValueError:
        stored_reading_mode = None

    user_settings = db_get_language_settings(current_user)
    resolved_source_lang = resolve_source_language(doc, source_language)
    resolved_target_lang = resolve_output_language(
        scope="document",
        doc={**doc, "preferred_target_language": target_language},
        user_settings=user_settings,
    )
    effective_reading_mode = resolve_reading_mode(
        doc={**doc, "metadata": updated_meta},
        user_settings=user_settings,
        resolved_source_lang=resolved_source_lang,
        target_lang=resolved_target_lang,
    )

    from routers.upload import sessions
    if doc_id in sessions:
        sessions[doc_id]["source_language"] = source_language
        sessions[doc_id]["preferred_target_language"] = target_language
        if persisted_meta is not None:
            sessions[doc_id]["metadata"] = persisted_meta

    return {
        "source_language": source_language,
        "preferred_target_language": target_language,
        "reading_mode": stored_reading_mode,
        "effective_reading_mode": effective_reading_mode,
    }

@router.get("/library/{doc_id}/article")
async def get_article_manifest(doc_id: str, current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    if doc.get("content_kind") != "html_article":
        raise HTTPException(status_code=404, detail="웹 아티클이 아닙니다.")
    path = Path(doc["pdf_path"])
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="저장된 아티클을 찾을 수 없습니다.") from exc


@router.get("/library/{doc_id}/article/assets/{asset_name}")
async def get_article_asset(doc_id: str, asset_name: str, current_user: str = Depends(get_current_user)):
    doc = require_owned_document(doc_id, current_user)
    if doc.get("content_kind") != "html_article" or not re.fullmatch(r"[A-Za-z0-9._-]+", asset_name):
        raise HTTPException(status_code=404, detail="자산을 찾을 수 없습니다.")
    manifest_path = Path(doc["pdf_path"]).resolve()
    asset = (manifest_path.parent / "assets" / asset_name).resolve()
    assets_root = (manifest_path.parent / "assets").resolve()
    if asset.parent != assets_root or not asset.is_file():
        raise HTTPException(status_code=404, detail="자산을 찾을 수 없습니다.")
    media_type = mimetypes.guess_type(asset.name)[0] or "application/octet-stream"
    return FileResponse(asset, media_type=media_type, headers={"Cache-Control": "private, max-age=86400"})
