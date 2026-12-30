"""Unified background jobs snapshot, global event stream, reconnect stream, and cancel API."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse

from services.auth import get_current_user
from services import background_jobs
from services.document_tasks import list_user_tasks

router = APIRouter()


@router.get("/background-jobs")
async def get_background_jobs(current_user: str = Depends(get_current_user)):
    """List in-memory detached background jobs and active durable document tasks for the current user."""
    jobs = background_jobs.list_user_jobs(current_user, include_finished=True)
    doc_tasks = await asyncio.to_thread(list_user_tasks, current_user)
    return {"jobs": jobs, "document_tasks": doc_tasks}


@router.get("/background-jobs/events")
async def stream_background_job_events(current_user: str = Depends(get_current_user)):
    """Global user-scoped SSE stream of background job transitions (start, complete, fail, cancel)."""
    return StreamingResponse(
        background_jobs.subscribe_user_events(current_user),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


@router.get("/background-jobs/{job_id}/events")
async def stream_single_background_job(
    job_id: str,
    after: int = Query(default=0, ge=0),
    current_user: str = Depends(get_current_user),
):
    """Reconnect to or replay a detached SSE background job without interrupting it on disconnect."""
    job = background_jobs.get_job(job_id, current_user)
    if job is None or not job.streamable:
        raise HTTPException(status_code=404, detail="백그라운드 작업을 찾을 수 없습니다.")
    return background_jobs.stream_job_response(job, after=after)


@router.post("/background-jobs/{job_id}/cancel")
async def cancel_background_job(job_id: str, current_user: str = Depends(get_current_user)):
    """Explicitly cancel a running background job owned by the current user."""
    job = await background_jobs.cancel_job(job_id, current_user)
    if job is None:
        raise HTTPException(status_code=404, detail="백그라운드 작업을 찾을 수 없습니다.")
    return job
