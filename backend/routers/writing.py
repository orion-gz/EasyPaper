"""Writing assistant: evidence for a claim, citation checks and related-work drafts."""
import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator

from routers.bibliography import _doc_to_export_entry
from routers.chat import _sse
from services import writing_assist
from services.auth import get_current_user
from services.db import db_list_documents
from services.languages import normalize_document_language, resolve_output_language
from services.processing_policy import ensure_documents_processing_allowed
from services.rate_limiter import enforce_rate_limit

logger = logging.getLogger(__name__)
router = APIRouter()


class EvidenceRequest(BaseModel):
    claim: str = Field(min_length=1, max_length=1000)


class CheckRequest(BaseModel):
    text: str = Field(min_length=1, max_length=40_000)


class DraftRequest(BaseModel):
    doc_ids: list[str] = Field(min_length=writing_assist.MIN_DRAFT_DOCS, max_length=writing_assist.MAX_DRAFT_DOCS)
    focus: str = Field(default="", max_length=2000)
    language: str = "en"

    @field_validator("doc_ids")
    @classmethod
    def _distinct(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Each paper may be selected once")
        return value

    @field_validator("language")
    @classmethod
    def _known_language(cls, value: str) -> str:
        return normalize_document_language(value)


def _library_papers(username: str) -> list[dict]:
    """The user's papers with the citation keys the library-wide BibTeX export gives them."""
    used_keys: set[str] = set()
    papers = []
    for doc in db_list_documents(username, document_mode="research"):
        entry = _doc_to_export_entry(doc, used_keys)
        papers.append({"doc": doc, "title": entry["title"], "authors": entry["authors"], "year": entry["year"],
                       "citekey": entry["citekey"], "entry": entry})
    return papers


def _stream(events, *, username: str, tool: str, title: str = "", extra_meta: dict | None = None) -> StreamingResponse:
    from services.background_jobs import parse_sse_frame, start_detached_sse, stream_job_response

    async def frames():
        try:
            async for name, payload in events:
                yield _sse(name, payload)
        except Exception as exc:
            logger.exception("Writing assistant failed")
            yield _sse("error", {"code": "failed", "message": str(exc)[:500]})

    def _inspect_writing_frame(frame: str, job) -> None:
        if not frame.startswith(("event: error", "event: candidates", "event: claims", "event: sentence")):
            return
        event_name, payload = parse_sse_frame(frame)
        if not payload:
            return
        if event_name == "error":
            job.error = payload
            job.meta["_failed"] = True
        elif event_name in ("candidates", "claims"):
            job.meta["item_count"] = len(payload.get("items") or [])
        elif event_name == "sentence":
            job.meta["sentence_count"] = int(job.meta.get("sentence_count") or 0) + 1

    meta = {"tool": tool, **(extra_meta or {})}
    job = start_detached_sse(
        username,
        "writing",
        frames,
        title=title,
        meta=meta,
        on_frame=_inspect_writing_frame,
    )
    return stream_job_response(job)


@router.post("/writing/evidence")
async def evidence(body: EvidenceRequest, current_user: str = Depends(get_current_user)):
    claim = body.claim.strip()
    if not claim:
        raise HTTPException(status_code=422, detail="Enter a sentence to look up.")
    enforce_rate_limit("chat", current_user)
    papers = await asyncio.to_thread(_library_papers, current_user)
    language = resolve_output_language(scope="workspace", username=current_user)
    return _stream(writing_assist.find_evidence(claim, papers, language), username=current_user, tool="evidence", title=claim[:80])


@router.post("/writing/check")
async def check(body: CheckRequest, current_user: str = Depends(get_current_user)):
    enforce_rate_limit("chat", current_user)
    papers = await asyncio.to_thread(_library_papers, current_user)
    language = resolve_output_language(scope="workspace", username=current_user)
    return _stream(writing_assist.check_citations(body.text, papers, language), username=current_user, tool="check")


@router.post("/writing/draft")
async def draft(body: DraftRequest, current_user: str = Depends(get_current_user)):
    by_id = {paper["doc"]["id"]: paper for paper in await asyncio.to_thread(_library_papers, current_user)}
    if any(doc_id not in by_id for doc_id in body.doc_ids):
        raise HTTPException(status_code=404, detail="문서를 찾을 수 없습니다.")
    papers = [by_id[doc_id] for doc_id in body.doc_ids]
    ensure_documents_processing_allowed([paper["doc"] for paper in papers], "chat")
    enforce_rate_limit("chat", current_user)
    focus = body.focus.strip()
    return _stream(
        writing_assist.draft_related_work(papers, focus, body.language),
        username=current_user,
        tool="draft",
        title=focus[:80],
        extra_meta={"paper_count": len(papers)},
    )
