"""Unified detached background job runner, reconnectable SSE replay, and user notification bus."""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections import defaultdict, deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, AsyncGenerator, Awaitable, Callable, Optional, TypeVar

from fastapi.responses import StreamingResponse

logger = logging.getLogger(__name__)

T = TypeVar("T")

ACTIVE_STATUSES = frozenset({"queued", "running", "retry_wait"})
TERMINAL_STATUSES = frozenset({"succeeded", "partial_failed", "failed", "cancelled"})
_JOB_RETENTION_SECONDS = 900.0  # Keep finished stream replay buffers for 15 minutes
_MAX_FINISHED_JOBS_PER_USER = 120
_MAX_RECENT_EXTERNAL_PER_USER = 60
_MAX_BUFFERED_FRAMES = 40_000
_MAX_BUFFERED_BYTES = 8 * 1024 * 1024
_HEARTBEAT_SECONDS = 18.0


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_sse_frame(frame: str) -> tuple[str, Optional[dict[str, Any]]]:
    """Extract (event_name, json_payload_or_none) from a raw SSE frame string."""
    event_name = "message"
    data_lines: list[str] = []
    for raw_line in frame.splitlines():
        line = raw_line.strip()
        if not line or line.startswith(":"):
            continue
        if line.startswith("event:"):
            event_name = line[6:].strip() or "message"
        elif line.startswith("data:"):
            data_lines.append(line[5:].strip())
    if not data_lines:
        return event_name, None
    raw_data = "\n".join(data_lines)
    try:
        parsed = json.loads(raw_data)
    except (ValueError, TypeError):
        return event_name, None
    return event_name, parsed if isinstance(parsed, dict) else None


@dataclass
class BackgroundJob:
    id: str
    username: str
    kind: str
    status: str = "running"
    doc_id: Optional[str] = None
    title: str = ""
    meta: dict[str, Any] = field(default_factory=dict)
    error: Any = None
    created_at: str = field(default_factory=_now_iso)
    updated_at: str = field(default_factory=_now_iso)
    finished_at: Optional[str] = None
    dedupe_key: Optional[str] = None
    streamable: bool = False
    notify: bool = True
    notify_on_success: bool = True
    task: Optional[asyncio.Task] = None
    events: list[str] = field(default_factory=list)
    events_bytes: int = 0
    truncated: bool = False
    subscribers: list[asyncio.Queue[Optional[str]]] = field(default_factory=list)
    done_event: Optional[asyncio.Event] = None
    finished_mono: Optional[float] = None
    _terminal_notified: bool = False

    def to_public_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "status": self.status,
            "doc_id": self.doc_id,
            "title": self.title,
            "meta": {k: v for k, v in self.meta.items() if not str(k).startswith("_")},
            "error": self.error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "finished_at": self.finished_at,
            "streamable": self.streamable,
            "notify": self.notify,
            "notify_on_success": self.notify_on_success,
            "event_count": len(self.events),
            "truncated": self.truncated,
        }


# In-memory registries
_jobs: dict[str, BackgroundJob] = {}
_user_job_ids: dict[str, list[str]] = defaultdict(list)
_dedupe_active: dict[tuple[str, str], str] = {}
# username -> list of (event_loop, asyncio.Queue)
_user_subscribers: dict[str, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]] = defaultdict(list)
# Recent terminal external task notifications (document_tasks, reparse_previews, easy_english)
_recent_external: dict[str, deque[dict[str, Any]]] = defaultdict(lambda: deque(maxlen=_MAX_RECENT_EXTERNAL_PER_USER))
# Dedupe terminal notifications for external jobs: (job_id, status) -> monotonic_time
_external_terminal_seen: dict[tuple[str, str], float] = {}


def _prune_jobs(username: str) -> None:
    now_mono = time.monotonic()
    ids = _user_job_ids.get(username)
    if not ids:
        return
    finished: list[tuple[float, str]] = []
    kept: list[str] = []
    for job_id in ids:
        job = _jobs.get(job_id)
        if job is None:
            continue
        if job.status in ACTIVE_STATUSES:
            kept.append(job_id)
            continue
        age = now_mono - (job.finished_mono or now_mono)
        if age > _JOB_RETENTION_SECONDS:
            _jobs.pop(job_id, None)
            continue
        finished.append((job.finished_mono or now_mono, job_id))
        kept.append(job_id)
    if len(finished) > _MAX_FINISHED_JOBS_PER_USER:
        finished.sort(key=lambda item: item[0])
        overflow = {job_id for _, job_id in finished[: len(finished) - _MAX_FINISHED_JOBS_PER_USER]}
        kept = [job_id for job_id in kept if job_id not in overflow]
        for job_id in overflow:
            _jobs.pop(job_id, None)
    if kept:
        _user_job_ids[username] = kept
    else:
        _user_job_ids.pop(username, None)


def _broadcast_user_event(username: str, event: dict[str, Any]) -> None:
    """Thread-safe fan-out to all active global notification streams for `username`."""
    subscribers = list(_user_subscribers.get(username, ()))
    if not subscribers:
        return
    for loop, queue in subscribers:
        if loop.is_closed():
            continue
        try:
            loop.call_soon_threadsafe(_safe_queue_put, queue, event)
        except RuntimeError:
            # Loop closed between check and dispatch
            continue


def _safe_queue_put(queue: asyncio.Queue[dict[str, Any]], event: dict[str, Any]) -> None:
    try:
        queue.put_nowait(event)
    except asyncio.QueueFull:
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            pass


def _finalize_job(job: BackgroundJob, status: str, *, error: Any = None) -> None:
    if job.status in TERMINAL_STATUSES:
        return
    now = _now_iso()
    job.status = status
    if error is not None:
        job.error = error
    job.updated_at = now
    job.finished_at = now
    job.finished_mono = time.monotonic()
    if job.dedupe_key:
        dedupe = (job.username, job.dedupe_key)
        if _dedupe_active.get(dedupe) == job.id:
            _dedupe_active.pop(dedupe, None)
    for subscriber in list(job.subscribers):
        subscriber.put_nowait(None)
    if job.done_event is not None:
        job.done_event.set()
    if not job._terminal_notified:
        job._terminal_notified = True
        _broadcast_user_event(job.username, {"type": "job_update", "job": job.to_public_dict()})
    _prune_jobs(job.username)


def _append_frame(job: BackgroundJob, frame: str) -> None:
    frame_size = len(frame.encode("utf-8", errors="ignore"))
    if len(job.events) < _MAX_BUFFERED_FRAMES and job.events_bytes + frame_size <= _MAX_BUFFERED_BYTES:
        job.events.append(frame)
        job.events_bytes += frame_size
    else:
        job.truncated = True
    for subscriber in list(job.subscribers):
        subscriber.put_nowait(frame)


def start_detached_sse(
    username: str,
    kind: str,
    generator_factory: Callable[[], AsyncGenerator[str, None]],
    *,
    doc_id: Optional[str] = None,
    title: str = "",
    meta: Optional[dict[str, Any]] = None,
    dedupe_key: Optional[str] = None,
    on_frame: Optional[Callable[[str, BackgroundJob], None]] = None,
    notify: bool = True,
    notify_on_success: bool = True,
    job_id: Optional[str] = None,
) -> BackgroundJob:
    """Start an SSE producer in a detached asyncio.Task that survives client disconnect."""
    if dedupe_key:
        existing_id = _dedupe_active.get((username, dedupe_key))
        if existing_id:
            existing = _jobs.get(existing_id)
            if existing is not None and existing.status == "running" and existing.task and not existing.task.done():
                return existing
            _dedupe_active.pop((username, dedupe_key), None)

    job = BackgroundJob(
        id=job_id or str(uuid.uuid4()),
        username=username,
        kind=kind,
        status="running",
        doc_id=doc_id,
        title=title,
        meta=dict(meta or {}),
        dedupe_key=dedupe_key,
        streamable=True,
        notify=notify,
        notify_on_success=notify_on_success,
        done_event=asyncio.Event(),
    )
    _jobs[job.id] = job
    _user_job_ids[username].append(job.id)
    if dedupe_key:
        _dedupe_active[(username, dedupe_key)] = job.id

    _broadcast_user_event(username, {"type": "job_update", "job": job.to_public_dict()})

    async def _runner() -> None:
        gen = generator_factory()
        try:
            async for frame in gen:
                if on_frame is not None:
                    try:
                        on_frame(frame, job)
                    except Exception:
                        logger.debug("on_frame inspection failed for job %s", job.id, exc_info=True)
                _append_frame(job, frame)
            failed_flag = bool(job.meta.get("_failed")) or job.error is not None
            _finalize_job(job, "failed" if failed_flag else "succeeded")
        except asyncio.CancelledError:
            try:
                await gen.aclose()
            except Exception:
                pass
            from services.document_tasks import is_shutting_down
            if not is_shutting_down():
                _finalize_job(job, "cancelled")
            else:
                # Wake any connected readers on server shutdown without marking user-cancelled
                for subscriber in list(job.subscribers):
                    subscriber.put_nowait(None)
                if job.done_event is not None:
                    job.done_event.set()
            raise
        except Exception as exc:
            logger.exception("Detached SSE job %s (%s) crashed", job.id, job.kind)
            _finalize_job(job, "failed", error={"code": "generation_failed", "message": str(exc)[:500]})
        finally:
            try:
                await gen.aclose()
            except Exception:
                pass

    job.task = asyncio.create_task(_runner(), name=f"bg-sse:{kind}:{job.id[:8]}")
    return job


def stream_job_response(
    job: BackgroundJob,
    *,
    after: int = 0,
    headers: Optional[dict[str, str]] = None,
) -> StreamingResponse:
    """Attach a StreamingResponse to a detached SSE job; disconnect only unsubscribes."""
    start_idx = max(0, int(after))
    queue: asyncio.Queue[Optional[str]] = asyncio.Queue()
    backlog = list(job.events[start_idx:])
    already_finished = job.status in TERMINAL_STATUSES
    if not already_finished:
        job.subscribers.append(queue)

    async def _reader() -> AsyncGenerator[str, None]:
        try:
            for frame in backlog:
                yield frame
            if already_finished:
                return
            while True:
                try:
                    frame = await asyncio.wait_for(queue.get(), timeout=_HEARTBEAT_SECONDS)
                except asyncio.TimeoutError:
                    if job.status in TERMINAL_STATUSES and queue.empty():
                        return
                    yield ": keepalive\n\n"
                    continue
                if frame is None:
                    return
                yield frame
        finally:
            if queue in job.subscribers:
                job.subscribers.remove(queue)

    response_headers = {
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
        "Connection": "keep-alive",
        "X-Background-Job-Id": job.id,
        "Access-Control-Expose-Headers": "X-Background-Job-Id",
    }
    if headers:
        response_headers.update(headers)
    return StreamingResponse(_reader(), media_type="text/event-stream", headers=response_headers)


async def run_detached_coroutine(
    username: str,
    kind: str,
    coro_factory: Callable[[BackgroundJob], Awaitable[T]],
    *,
    doc_id: Optional[str] = None,
    title: str = "",
    meta: Optional[dict[str, Any]] = None,
    on_success: Optional[Callable[[T, BackgroundJob], None]] = None,
    notify: bool = True,
    notify_on_success: bool = True,
) -> T:
    """Run an async endpoint coroutine inside a shielded detached task.

    Connected callers receive the exact return value or exception; disconnected callers
    let the work finish cleanly in the background and trigger a completion notification.
    """
    job = BackgroundJob(
        id=str(uuid.uuid4()),
        username=username,
        kind=kind,
        status="running",
        doc_id=doc_id,
        title=title,
        meta=dict(meta or {}),
        streamable=False,
        notify=notify,
        notify_on_success=notify_on_success,
        done_event=asyncio.Event(),
    )
    _jobs[job.id] = job
    _user_job_ids[username].append(job.id)
    _broadcast_user_event(username, {"type": "job_update", "job": job.to_public_dict()})

    async def _runner() -> T:
        try:
            result = await coro_factory(job)
            if on_success is not None:
                try:
                    on_success(result, job)
                except Exception:
                    logger.debug("on_success hook failed for job %s", job.id, exc_info=True)
            _finalize_job(job, "succeeded")
            return result
        except asyncio.CancelledError:
            from services.document_tasks import is_shutting_down
            if not is_shutting_down():
                _finalize_job(job, "cancelled")
            raise
        except Exception as exc:
            detail = getattr(exc, "detail", None)
            if isinstance(detail, dict):
                err_payload = detail
            elif isinstance(detail, str) and detail:
                err_payload = {"message": detail}
            else:
                err_payload = {"message": str(exc)[:500]}
            _finalize_job(job, "failed", error=err_payload)
            raise

    task = asyncio.create_task(_runner(), name=f"bg-coro:{kind}:{job.id[:8]}")
    job.task = task

    def _consume_detached_exception(done_task: asyncio.Task) -> None:
        if done_task.cancelled():
            return
        try:
            done_task.exception()
        except Exception:
            pass

    task.add_done_callback(_consume_detached_exception)
    return await asyncio.shield(task)


def publish_external_job(
    username: str,
    *,
    job_id: str,
    kind: str,
    status: str,
    doc_id: Optional[str] = None,
    title: str = "",
    meta: Optional[dict[str, Any]] = None,
    error: Any = None,
    notify: bool = True,
    notify_on_success: bool = True,
) -> Optional[dict[str, Any]]:
    """Publish a state transition for an externally managed task (document_tasks, reparse, easy_english)."""
    if not username or not job_id:
        return None
    now_mono = time.monotonic()
    if status in TERMINAL_STATUSES:
        # Prune stale dedupe keys
        if len(_external_terminal_seen) > 1000:
            cutoff = now_mono - _JOB_RETENTION_SECONDS
            for key, ts in list(_external_terminal_seen.items()):
                if ts < cutoff:
                    _external_terminal_seen.pop(key, None)
        dedupe_key = (job_id, status)
        if dedupe_key in _external_terminal_seen:
            return None
        _external_terminal_seen[dedupe_key] = now_mono

    now_iso = _now_iso()
    payload = {
        "id": job_id,
        "kind": kind,
        "status": status,
        "doc_id": doc_id,
        "title": title,
        "meta": dict(meta or {}),
        "error": error,
        "created_at": now_iso,
        "updated_at": now_iso,
        "finished_at": now_iso if status in TERMINAL_STATUSES else None,
        "streamable": False,
        "notify": notify,
        "notify_on_success": notify_on_success,
    }
    if status in TERMINAL_STATUSES:
        _recent_external[username].append(payload)
    _broadcast_user_event(username, {"type": "job_update", "job": payload})
    return payload


def notify_document_task_transition(task: dict[str, Any], prev_status: Optional[str]) -> None:
    """Emit a user notification event when a durable document_task changes status."""
    from services.document_tasks import is_shutting_down
    if is_shutting_down() or not task:
        return
    status = task.get("status")
    if not status or status == prev_status:
        return
    if status not in TERMINAL_STATUSES and status != "running":
        return

    doc_id = task.get("doc_id")
    kind = task.get("kind") or ""
    options = task.get("options") if isinstance(task.get("options"), dict) else {}
    username = options.get("username")
    title = options.get("title") or options.get("filename") or ""
    content_kind = None
    if doc_id:
        try:
            from services.db import db_get_document
            doc = db_get_document(doc_id)
            if doc:
                if doc.get("is_deleted"):
                    return
                username = doc.get("username") or username
                meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
                title = meta.get("title") or doc.get("filename") or title
                content_kind = doc.get("content_kind")
        except Exception:
            pass
    if not username:
        return

    # Internal background preprocessing steps shouldn't spam success notifications,
    # while failures remain visible if they break a user flow.
    quiet_success_kinds = {"classification", "paper2code_eligibility"}
    notify_on_success = kind not in quiet_success_kinds
    notify = kind != "paper2code_eligibility"

    total_pages = int(task.get("total_pages") or 0)
    completed_pages = len(task.get("completed_pages") or [])
    failed_pages = len(task.get("failed_pages") or [])
    meta_out: dict[str, Any] = {
        "task_id": task.get("id"),
        "total_pages": total_pages,
        "completed_pages": completed_pages,
        "failed_pages": failed_pages,
    }
    if content_kind:
        meta_out["content_kind"] = content_kind
    if options.get("chapter_id"):
        meta_out["chapter_id"] = options["chapter_id"]
    if options.get("chapter_title"):
        meta_out["chapter_title"] = options["chapter_title"]

    error = None
    if task.get("last_error_code"):
        error = {"code": task["last_error_code"]}

    publish_external_job(
        str(username),
        job_id=f"doc_task:{task['id']}",
        kind=kind,
        status=status,
        doc_id=doc_id,
        title=str(title or ""),
        meta=meta_out,
        error=error,
        notify=notify,
        notify_on_success=notify_on_success,
    )


def get_job(job_id: str, username: str) -> Optional[BackgroundJob]:
    job = _jobs.get(job_id)
    if job is None or job.username != username:
        return None
    return job


def list_user_jobs(username: str, *, include_finished: bool = True) -> list[dict[str, Any]]:
    _prune_jobs(username)
    items: list[dict[str, Any]] = []
    for job_id in _user_job_ids.get(username, ()):
        job = _jobs.get(job_id)
        if job is None:
            continue
        if not include_finished and job.status not in ACTIVE_STATUSES:
            continue
        items.append(job.to_public_dict())
    items.sort(key=lambda item: (0 if item["status"] in ACTIVE_STATUSES else 1, item["updated_at"]), reverse=False)
    # Sort active first, newest first within each bucket
    active = [item for item in items if item["status"] in ACTIVE_STATUSES]
    done = [item for item in items if item["status"] not in ACTIVE_STATUSES]
    active.sort(key=lambda item: item["updated_at"], reverse=True)
    done.sort(key=lambda item: item["updated_at"], reverse=True)
    return active + done


async def cancel_job(job_id: str, username: str) -> Optional[dict[str, Any]]:
    job = get_job(job_id, username)
    if job is None:
        return None
    if job.status in TERMINAL_STATUSES:
        return job.to_public_dict()
    task = job.task
    if task is not None and not task.done():
        task.cancel()
        try:
            await asyncio.gather(task, return_exceptions=True)
        except Exception:
            pass
    if job.status not in TERMINAL_STATUSES:
        _finalize_job(job, "cancelled")
    return job.to_public_dict()


def workers_for_document(doc_id: str) -> set[asyncio.Task]:
    tasks: set[asyncio.Task] = set()
    for job in list(_jobs.values()):
        if job.doc_id == doc_id and job.status in ACTIVE_STATUSES and job.task and not job.task.done():
            tasks.add(job.task)
    return tasks


def has_active_jobs(username: str) -> bool:
    for job_id in _user_job_ids.get(username, ()):
        job = _jobs.get(job_id)
        if job is not None and job.status in ACTIVE_STATUSES and job.task and not job.task.done():
            return True
    return False


def cancel_user_jobs(username: str) -> set[asyncio.Task]:
    tasks: set[asyncio.Task] = set()
    for job_id in list(_user_job_ids.get(username, ())):
        job = _jobs.get(job_id)
        if job is not None and job.status in ACTIVE_STATUSES and job.task and not job.task.done():
            job.task.cancel()
            tasks.add(job.task)
    return tasks


async def shutdown() -> None:
    tasks: list[asyncio.Task] = []
    for job in list(_jobs.values()):
        if job.task and not job.task.done():
            job.task.cancel()
            tasks.append(job.task)
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


async def subscribe_user_events(username: str) -> AsyncGenerator[str, None]:
    """Yield SSE frames for the user's global background job notification stream."""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=256)
    entry = (loop, queue)
    _user_subscribers[username].append(entry)
    try:
        snapshot = {
            "jobs": list_user_jobs(username, include_finished=True)[:40],
        }
        yield f"event: snapshot\ndata: {json.dumps(snapshot, ensure_ascii=False)}\n\n"
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=_HEARTBEAT_SECONDS)
            except asyncio.TimeoutError:
                yield ": keepalive\n\n"
                continue
            event_type = str(event.get("type") or "job_update")
            yield f"event: {event_type}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n"
    finally:
        subs = _user_subscribers.get(username)
        if subs and entry in subs:
            subs.remove(entry)
            if not subs:
                _user_subscribers.pop(username, None)


def reset_for_tests() -> None:
    """Clear in-memory job registries between isolated test runs."""
    for job in list(_jobs.values()):
        if job.task and not job.task.done():
            job.task.cancel()
    _jobs.clear()
    _user_job_ids.clear()
    _dedupe_active.clear()
    _user_subscribers.clear()
    _recent_external.clear()
    _external_terminal_seen.clear()
