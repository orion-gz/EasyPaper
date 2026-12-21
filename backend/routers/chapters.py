"""Chapter boundaries and progressive document summaries."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from routers.upload import require_session_owner
from services.auth import get_current_user
from services.chapter_summaries import (
    active_chapter_task, detect_chapters, estimate_full_summary, find_chapter, get_cached_chapter_summary,
    get_cached_full_summary, invalidate_chapter_summary, invalidate_full_summary, latest_full_summary_task,
    start_chapter_summary, start_full_summary,
)
from services.languages import resolve_output_language
from services.ownership import require_owned_document

router = APIRouter()


class FullSummaryStartRequest(BaseModel):
    confirmed: bool = False
    target_lang: str | None = None


async def _context(doc_id: str, current_user: str) -> tuple[dict, dict, dict]:
    document = require_owned_document(doc_id, current_user)
    session = await asyncio.to_thread(require_session_owner, doc_id, current_user)
    detected = detect_chapters(document, session.get("pages", []), session.get("pdf_path", ""))
    return document, session, detected


def _language(document: dict, requested: str | None = None, username: str | None = None) -> str:
    return resolve_output_language(scope="document", requested=requested, doc=document, username=username)


def _require_chapters(detected: dict) -> list[dict]:
    if detected["status"] != "available":
        raise HTTPException(status_code=409, detail={
            "code": detected["reason"], "params": {},
            "fallback": "확인 가능한 목차 또는 장·절 헤더가 없습니다.",
        })
    return detected["chapters"]


@router.get("/library/{doc_id}/chapters")
async def list_document_chapters(doc_id: str, current_user: str = Depends(get_current_user)):
    document, _, detected = await _context(doc_id, current_user)
    target_lang = _language(document, username=current_user)
    chapters = []
    for chapter in detected["chapters"]:
        item = dict(chapter)
        if get_cached_chapter_summary(document, chapter, target_lang):
            item["summary_status"] = "completed"
        else:
            active = active_chapter_task(doc_id, chapter["id"])
            item["summary_status"] = active["status"] if active else "not_started"
        chapters.append(item)
    return {**detected, "chapters": chapters, "target_lang": target_lang}


@router.get("/library/{doc_id}/chapters/{chapter_id}/summary")
async def get_chapter_summary(doc_id: str, chapter_id: str, current_user: str = Depends(get_current_user)):
    document, session, detected = await _context(doc_id, current_user)
    chapter = find_chapter(_require_chapters(detected), chapter_id)
    if not chapter:
        raise HTTPException(status_code=404, detail="장을 찾을 수 없습니다.")
    target_lang = _language(document, username=current_user)
    cached = get_cached_chapter_summary(document, chapter, target_lang)
    if cached:
        return {"status": "completed", "summary": cached}
    task = start_chapter_summary(document, session["pages"], chapter, target_lang)
    return {"status": task["status"], "task_id": task["id"], "chapter": chapter}


@router.post("/library/{doc_id}/chapters/{chapter_id}/summary/regenerate")
async def regenerate_chapter_summary(doc_id: str, chapter_id: str, current_user: str = Depends(get_current_user)):
    document, session, detected = await _context(doc_id, current_user)
    chapter = find_chapter(_require_chapters(detected), chapter_id)
    if not chapter:
        raise HTTPException(status_code=404, detail="장을 찾을 수 없습니다.")
    target_lang = _language(document, username=current_user)
    invalidate_chapter_summary(document, chapter, target_lang)
    invalidate_full_summary(document, target_lang)
    task = start_chapter_summary(document, session["pages"], chapter, target_lang)
    return {"status": task["status"], "task_id": task["id"], "chapter": chapter}


@router.get("/library/{doc_id}/full-summary/estimate")
async def full_summary_estimate(doc_id: str, current_user: str = Depends(get_current_user)):
    document, session, detected = await _context(doc_id, current_user)
    chapters = _require_chapters(detected)
    return estimate_full_summary(document, session["pages"], chapters, _language(document, username=current_user))


@router.post("/library/{doc_id}/full-summary/start")
async def start_document_full_summary(doc_id: str, body: FullSummaryStartRequest, current_user: str = Depends(get_current_user)):
    if not body.confirmed:
        raise HTTPException(status_code=400, detail="정밀 전체 요약은 confirmed: true 확인이 필요합니다.")
    document, session, detected = await _context(doc_id, current_user)
    target_lang = _language(document, body.target_lang, username=current_user)
    cached = get_cached_full_summary(document, target_lang)
    if cached:
        return {"status": "completed", "summary": cached}
    task = start_full_summary(document, session["pages"], _require_chapters(detected), target_lang)
    return {"status": task["status"], "task_id": task["id"]}


@router.get("/library/{doc_id}/full-summary/status")
async def full_summary_status(doc_id: str, current_user: str = Depends(get_current_user)):
    document = require_owned_document(doc_id, current_user)
    task = latest_full_summary_task(doc_id)
    target_lang = _language(document, task["options"].get("target_lang") if task else None, username=current_user)
    cached = get_cached_full_summary(document, target_lang)
    if cached:
        return {"status": "completed", "summary": cached, "target_lang": target_lang}
    return {"status": task["status"] if task else "not_started", "task": task, "target_lang": target_lang}
