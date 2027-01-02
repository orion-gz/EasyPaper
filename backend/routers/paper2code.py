"""REST & SSE API router for Paper2Code and dual-grounded isolated Code AI Chat."""
from __future__ import annotations

import asyncio
import difflib
import json
import os
import re
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, model_validator

import config
from config import get_chat_model, get_chat_provider
from routers.chat import _live_answer
from routers.upload import require_session_owner
from services import db, document_workers, lab, paper2code
from services.auth import get_current_user
from services.chat_memory import Recalling, open_memory
from services.context_retrieval import restore_evidence, retrieve_context, validate_evidence_citations
from services.conversations import (
    conversation_title, create_conversation, drop_messages_after, message_key, require_conversation,
)
from services.document_outline import document_outline, sections_in_question
from services.document_policy import build_assistant_prompt
from services.document_tasks import get_task
from services.llm_client import (OLLAMA_CONTEXT_BUDGET_CHARS, AnswerRestart, ReasoningDelta, ephemeral_session_id, get_sent_evidence, live_tokens,
                                 resumed_evidence, stream_with_override)
from services.ownership import require_owned_document as require_document_owner
from services.page_reading import PageReader, PagesRequested, reading_prompt, strip_requests
from services.processing_policy import ensure_processing_allowed, provider_is_local
from services.generation_errors import chat_error_payload
from services.rate_limiter import enforce_rate_limit

router = APIRouter()

_TERMINAL_EVENT_TYPES = frozenset({"complete", "failed", "cancelled"})
_MAX_CODE_CHARS = 200_000
_MAX_COMMENT_CHARS = 10_000
_MAX_QUESTION_CHARS = 20_000
_MAX_QUOTED_CODE_CHARS = 50_000
_MAX_DIFF_CHARS = 2_000
_MAX_CHAT_HISTORY_TURNS = 40


class CommentAnchorUpdate(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    line_start: int = Field(ge=1, le=100_000)
    line_end: int = Field(ge=1, le=100_000)

    @model_validator(mode="after")
    def _validate_range(self) -> "CommentAnchorUpdate":
        if self.line_end < self.line_start:
            raise ValueError("line_end must be greater than or equal to line_start")
        return self


class CodePatchRequest(BaseModel):
    user_code: Optional[str] = Field(default=None, max_length=_MAX_CODE_CHARS)
    reset: bool = False
    comment_anchors: Optional[List[CommentAnchorUpdate]] = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _validate_payload(self) -> "CodePatchRequest":
        if not self.reset and self.user_code is None:
            raise ValueError("user_code is required unless reset is true")
        return self


class GenerateRequest(BaseModel):
    provider: Optional[str] = Field(default=None, max_length=64)
    model: Optional[str] = Field(default=None, max_length=200)
    effort: Optional[str] = Field(default=None, max_length=32)
    language: Optional[str] = Field(default=None, max_length=32)
    framework: Optional[str] = Field(default=None, max_length=64)
    repo_url_override: Optional[str] = Field(default=None, max_length=512)
    force_ai_only: bool = False
    locale: Optional[str] = Field(default=None, max_length=32)


class FullExampleRequest(BaseModel):
    provider: Optional[str] = Field(default=None, max_length=64)
    model: Optional[str] = Field(default=None, max_length=200)
    effort: Optional[str] = Field(default=None, max_length=32)
    include_user_edits: bool = False
    locale: Optional[str] = Field(default=None, max_length=32)


class CommentCreateRequest(BaseModel):
    target_type: Literal["concept", "full_example"] = "concept"
    p2c_concept_id: Optional[str] = Field(default=None, max_length=128)
    concept_id: Optional[str] = Field(default=None, max_length=128)
    line_start: int = Field(ge=1, le=100_000)
    line_end: int = Field(ge=1, le=100_000)
    content: str = Field(min_length=1, max_length=_MAX_COMMENT_CHARS)

    @model_validator(mode="after")
    def _validate_fields(self) -> "CommentCreateRequest":
        if not self.content.strip():
            raise ValueError("comment content must not be empty")
        if self.line_end < self.line_start:
            raise ValueError("line_end must be greater than or equal to line_start")
        return self


class CommentUpdateRequest(BaseModel):
    content: Optional[str] = Field(default=None, max_length=_MAX_COMMENT_CHARS)
    line_start: Optional[int] = Field(default=None, ge=1, le=100_000)
    line_end: Optional[int] = Field(default=None, ge=1, le=100_000)

    @model_validator(mode="after")
    def _validate_fields(self) -> "CommentUpdateRequest":
        if self.content is not None and not self.content.strip():
            raise ValueError("comment content must not be empty")
        if self.line_start is not None and self.line_end is not None and self.line_end < self.line_start:
            raise ValueError("line_end must be greater than or equal to line_start")
        if self.content is None and self.line_start is None and self.line_end is None:
            raise ValueError("at least one field must be provided")
        return self


class CodeChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=_MAX_QUESTION_CHARS)
    target_type: Literal["concept", "full_example"] = "concept"
    concept_id: Optional[str] = Field(default=None, max_length=128)
    p2c_concept_id: Optional[str] = Field(default=None, max_length=128)
    quoted_code: Optional[str] = Field(default=None, max_length=_MAX_QUOTED_CODE_CHARS)
    quoted_line_start: Optional[int] = Field(default=None, ge=1, le=100_000)
    quoted_line_end: Optional[int] = Field(default=None, ge=1, le=100_000)
    provider: Optional[str] = Field(default=None, max_length=64)
    model: Optional[str] = Field(default=None, max_length=200)
    effort: Optional[str] = Field(default=None, max_length=32)
    current_page: Optional[int] = Field(default=None, ge=1, le=100_000)
    verify_evidence: bool = False
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    new_conversation: bool = False
    regenerate_message_id: Optional[int] = Field(default=None, ge=1)
    use_memory: bool = False  # 다른 대화와 생성물을 찾아볼 수 있게 할지(services/chat_memory.py)

    @model_validator(mode="after")
    def _validate_fields(self) -> "CodeChatRequest":
        if not self.question.strip():
            raise ValueError("question must not be empty")
        if (
            self.quoted_line_start is not None
            and self.quoted_line_end is not None
            and self.quoted_line_end < self.quoted_line_start
        ):
            raise ValueError("quoted_line_end must be greater than or equal to quoted_line_start")
        return self


def _sse(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _resolve_lab_selection() -> tuple[Optional[str], Optional[str]]:
    selected = lab.selection()
    if selected:
        raw_provider = (selected.get("provider") or "").strip().lower()
        active_provider = "openai" if raw_provider == "vllm" else raw_provider
        active_model = (selected.get("model") or "").strip() or None
        return (active_provider or None), active_model
    return (get_chat_provider() or "").strip().lower() or None, (get_chat_model() or "").strip() or None


def _require_doc(doc_id: str, current_user: str) -> dict:
    doc = require_document_owner(doc_id, current_user)
    document_workers.ensure_document_available(doc_id)
    return doc


def _require_research_mode(doc: dict) -> None:
    if (doc or {}).get("document_mode", "research") != "research":
        raise HTTPException(
            status_code=400,
            detail={
                "code": "paper2code_research_only",
                "params": {},
                "fallback": "Paper2Code is only supported for Research Mode documents.",
            },
        )


async def _require_research_session(doc_id: str, current_user: str) -> tuple[dict, dict]:
    doc = _require_doc(doc_id, current_user)
    _require_research_mode(doc)
    session = await asyncio.to_thread(require_session_owner, doc_id, current_user)
    merged = {**doc, **session, "id": doc_id}
    _require_research_mode(merged)
    return session, merged


def _resolve_request_locale(current_user: str, request: Request, explicit: Optional[str] = None) -> Optional[str]:
    cleaned = (explicit or "").strip()
    if cleaned:
        return cleaned
    try:
        settings = db.db_get_language_settings(current_user)
        ui_locale = str((settings or {}).get("ui_locale") or "").strip()
        if ui_locale:
            return ui_locale
    except Exception:
        pass
    accept_lang = (request.headers.get("accept-language") or "").split(",")[0].strip()
    primary = accept_lang.split(";")[0].split("-")[0].strip().lower()
    return primary or None


def _non_implementable_eligibility(doc_id: str, doc: dict, prose_language: str) -> dict:
    return {
        "doc_id": doc_id,
        "content_revision": int((doc or {}).get("content_revision") or 1),
        "status": "ready",
        "eligible": False,
        "domain_category": "non_implementable",
        "reason": "",
        "suggested_language": "python",
        "suggested_framework": "",
        "prose_language": prose_language,
        "detected_repos": [],
        "error": None,
    }


def _document_summary(doc: dict) -> dict:
    meta = doc.get("metadata") or {}
    return {
        "id": doc["id"],
        "title": str(meta.get("title") or doc.get("filename") or doc["id"]).strip(),
        "filename": doc.get("filename"),
        "total_pages": doc.get("total_pages"),
        "document_mode": doc.get("document_mode", "research"),
        "document_type": doc.get("document_type", "research_paper"),
        "content_revision": int(doc.get("content_revision") or 1),
        "preferred_target_language": doc.get("preferred_target_language"),
        "processing_policy": doc.get("processing_policy", "inherit"),
    }


def _has_paper2code_project(doc_id: str, proj: Optional[dict] = None) -> bool:
    project = proj if proj is not None else db.db_get_paper2code_project(doc_id)
    if not project:
        return False
    return project.get("status") == "ready" or bool(db.db_list_paper2code_concepts(doc_id))


def _apply_atomic_code_and_anchors(
    doc_id: str,
    *,
    target_type: str,
    concept_id: Optional[str],
    user_code: Optional[str],
    anchors: Optional[List[CommentAnchorUpdate]],
    reset: bool = False,
) -> None:
    """Persist edited/reset code and shifted comment anchors in one SQLite transaction."""
    now = db._p2c_now()
    with db.get_db() as conn:
        if target_type == "concept":
            row = conn.execute(
                "SELECT id, original_code FROM paper2code_concepts WHERE doc_id = ? AND id = ?",
                (doc_id, concept_id),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Concept not found.")
            effective_code = (row["original_code"] or "") if reset else (
                user_code if user_code is not None else (row["original_code"] or "")
            )
        else:
            row = conn.execute(
                "SELECT full_example_code FROM paper2code_projects WHERE doc_id = ?",
                (doc_id,),
            ).fetchone()
            if not row or row["full_example_code"] is None:
                raise HTTPException(status_code=404, detail="Full example not found.")
            effective_code = (row["full_example_code"] or "") if reset else (
                user_code if user_code is not None else (row["full_example_code"] or "")
            )

        for anchor in anchors or []:
            cmt = conn.execute(
                "SELECT target_type, p2c_concept_id FROM paper2code_comments WHERE doc_id = ? AND id = ?",
                (doc_id, anchor.id),
            ).fetchone()
            if not cmt:
                raise HTTPException(status_code=404, detail="Comment not found.")
            if cmt["target_type"] != target_type or (
                target_type == "concept" and cmt["p2c_concept_id"] != concept_id
            ):
                raise HTTPException(status_code=400, detail="Comment does not belong to this target.")

        if target_type == "concept":
            conn.execute(
                "UPDATE paper2code_concepts SET user_code = ?, updated_at = ? WHERE doc_id = ? AND id = ?",
                (user_code, now, doc_id, concept_id),
            )
        else:
            conn.execute(
                "UPDATE paper2code_projects SET full_example_user_code = ?, updated_at = ? WHERE doc_id = ?",
                (user_code, now, doc_id),
            )

        for anchor in anchors or []:
            conn.execute(
                "UPDATE paper2code_comments SET line_start = ?, line_end = ?, updated_at = ? WHERE doc_id = ? AND id = ?",
                (int(anchor.line_start), int(anchor.line_end), now, doc_id, anchor.id),
            )

        if reset and not anchors:
            max_line = max(1, len(effective_code.splitlines()))
            if target_type == "concept":
                target_comments = conn.execute(
                    "SELECT id, line_start, line_end FROM paper2code_comments "
                    "WHERE doc_id = ? AND target_type = 'concept' AND p2c_concept_id = ?",
                    (doc_id, concept_id),
                ).fetchall()
            else:
                target_comments = conn.execute(
                    "SELECT id, line_start, line_end FROM paper2code_comments "
                    "WHERE doc_id = ? AND target_type = 'full_example'",
                    (doc_id,),
                ).fetchall()
            for cmt in target_comments:
                orig_start = int(cmt["line_start"])
                orig_end = int(cmt["line_end"])
                clamped_start = max(1, min(orig_start, max_line))
                clamped_end = max(clamped_start, min(orig_end, max_line))
                if clamped_start != orig_start or clamped_end != orig_end:
                    conn.execute(
                        "UPDATE paper2code_comments SET line_start = ?, line_end = ?, updated_at = ? WHERE doc_id = ? AND id = ?",
                        (clamped_start, clamped_end, now, doc_id, cmt["id"]),
                    )
        conn.commit()


async def _stream_task_events(request: Request, doc_id: str) -> StreamingResponse:
    """Subscribe and prime the Paper2Code SSE stream before returning StreamingResponse."""
    stream = paper2code.subscribe_events(doc_id)
    try:
        first_event = await anext(stream)
    except StopAsyncIteration:
        first_event = None
    except Exception:
        await stream.aclose()
        raise

    async def event_generator():
        try:
            if first_event is not None:
                yield _sse(first_event.get("type") or "message", first_event)
                if first_event.get("type") in _TERMINAL_EVENT_TYPES:
                    return
            async for event in stream:
                if await request.is_disconnected():
                    break
                yield _sse(event.get("type") or "message", event)
                if event.get("type") in _TERMINAL_EVENT_TYPES:
                    break
        except Exception as exc:
            yield _sse("error", {"code": "paper2code_stream_failed", "message": str(exc)})
        finally:
            await stream.aclose()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


def _format_edit_diff(original_code: str, user_code: Optional[str]) -> str:
    if user_code is None or user_code == original_code:
        return "(unedited — matches original verified snippet)"
    diff_lines = list(
        difflib.unified_diff(
            (original_code or "").splitlines(),
            user_code.splitlines(),
            fromfile="original",
            tofile="user_edited",
            lineterm="",
            n=2,
        )
    )
    if not diff_lines:
        return "(edited by user)"
    joined = "\n".join(diff_lines)
    if len(joined) > _MAX_DIFF_CHARS:
        joined = joined[:_MAX_DIFF_CHARS] + "\n... (diff truncated)"
    return f"User modified the original code. Diff:\n{joined}"


def _format_verification_notes(notes: Any) -> str:
    if not isinstance(notes, list) or not notes:
        return "None"
    lines = []
    for note in notes[:12]:
        if isinstance(note, dict):
            sev = note.get("severity", "info")
            cat = note.get("category", "general")
            msg = str(note.get("message") or "").strip()
            if msg:
                lines.append(f"- [{sev}/{cat}] {msg}")
    return "\n".join(lines) or "None"


def _format_line_comments(comments: List[dict]) -> str:
    if not comments:
        return "None"
    lines = []
    for cmt in comments:
        start = int(cmt.get("line_start") or 1)
        end = int(cmt.get("line_end") or start)
        span = f"L{start}" if start == end else f"L{start}-L{end}"
        lines.append(f"- [{span}] {cmt.get('content', '').strip()}")
    return "\n".join(lines)


def _build_active_code_context(
    req: CodeChatRequest,
    project: Optional[dict],
    concepts: List[dict],
    comments: List[dict],
) -> tuple[str, dict, Optional[int], str]:
    """Assemble live code, edit diff, verification notes, line comments, quote, and concept index."""
    resolved_concept_id = (req.concept_id or req.p2c_concept_id or "").strip() or None
    active_concept = None
    if req.target_type == "concept":
        if resolved_concept_id:
            active_concept = next((c for c in concepts if c["id"] == resolved_concept_id), None)
            if active_concept is None:
                raise HTTPException(status_code=404, detail="Concept not found.")
        elif concepts:
            active_concept = concepts[0]
            resolved_concept_id = active_concept["id"]

    lang = (
        (project or {}).get("full_example_language")
        if req.target_type == "full_example"
        else (project or {}).get("language")
    ) or "python"
    framework = (project or {}).get("framework") or ""
    source_type = (project or {}).get("source_type") or "ai_generated"

    if req.target_type == "concept":
        if active_concept is not None:
            active_title = active_concept.get("title") or "Concept"
            original_code = active_concept.get("original_code") or ""
            user_code = active_concept.get("user_code")
            live_code = user_code if user_code is not None else original_code
            ver_status = active_concept.get("verification_status") or "verified"
            ver_notes = active_concept.get("verification_notes") or []
            target_comments = [
                c for c in comments
                if c.get("target_type") == "concept" and c.get("p2c_concept_id") == active_concept["id"]
            ]
            paper_anchor = (
                f"Section: {active_concept.get('paper_section') or 'N/A'} | "
                f"Page: {active_concept.get('paper_page_num') or 'N/A'} | "
                f"Equations: {', '.join(active_concept.get('paper_equations') or []) or 'None'}"
            )
            origin_parts = [f"source_type={source_type}"]
            if active_concept.get("source_file_path"):
                origin_parts.append(f"file={active_concept['source_file_path']}")
            if active_concept.get("github_permalink"):
                origin_parts.append(f"permalink={active_concept['github_permalink']}")
            origin_str = ", ".join(origin_parts)
            active_paper_page = req.current_page or active_concept.get("paper_page_num")
        else:
            active_title = "Paper2Code Project"
            original_code = ""
            user_code = None
            live_code = ""
            ver_status = "not_generated"
            ver_notes = []
            target_comments = []
            paper_anchor = "No concepts generated yet"
            origin_str = f"source_type={source_type}"
            active_paper_page = req.current_page
    else:
        active_title = "Full Runnable Example"
        original_code = (project or {}).get("full_example_code") or ""
        user_code = (project or {}).get("full_example_user_code")
        live_code = user_code if user_code is not None else original_code
        fe_ver = (project or {}).get("full_example_verification") or {}
        ver_status = fe_ver.get("status") or ("not_generated" if not original_code else "verified")
        ver_notes = fe_ver.get("notes") or []
        target_comments = [c for c in comments if c.get("target_type") == "full_example"]
        paper_anchor = "Full self-contained runnable example across paper concepts"
        origin_str = f"source_type={source_type}, repo={((project or {}).get('repo_url') or 'N/A')}"
        active_paper_page = req.current_page

    index_lines = []
    for idx, item in enumerate(concepts, start=1):
        marker = " (ACTIVE)" if active_concept and item["id"] == active_concept["id"] else ""
        edited = " [edited]" if item.get("user_code") is not None and item.get("user_code") != item.get("original_code") else ""
        index_lines.append(
            f"{idx}. {item['title']} (§{item.get('paper_section') or '?'}, p.{item.get('paper_page_num') or '?'}, "
            f"status={item.get('verification_status', 'verified')}){edited}{marker}"
        )
    if (project or {}).get("full_example_code"):
        fe_marker = " (ACTIVE)" if req.target_type == "full_example" else ""
        index_lines.append(f"- Full Runnable Example ({lang}){fe_marker}")

    quoted_block = "None"
    if (req.quoted_code or "").strip():
        q_start = req.quoted_line_start
        q_end = req.quoted_line_end or q_start
        span = f"L{q_start}" if (q_start and q_start == q_end) else (f"L{q_start}-L{q_end}" if q_start else "selection")
        quoted_block = f"[{span}]\n{req.quoted_code.strip()}"

    safe_code = re.sub(r"<\s*/\s*active_code\b", "< /active_code", live_code, flags=re.IGNORECASE)
    context_block = (
        "[ACTIVE CODE CONTEXT]\n"
        f"Target: {req.target_type} — {active_title}\n"
        f"Language/Framework: {lang}{f' · {framework}' if framework else ''} | Origin: {origin_str}\n"
        f"Paper Anchor: {paper_anchor}\n"
        f"Verification Status: {ver_status}\n"
        f"Verification Notes:\n{_format_verification_notes(ver_notes)}\n\n"
        f"Live Code:\n<active_code>\n{safe_code}\n</active_code>\n\n"
        f"Edit Summary vs Original:\n{_format_edit_diff(original_code, user_code)}\n\n"
        f"User Line Comments:\n{_format_line_comments(target_comments)}\n\n"
        f"Quoted Lines:\n{quoted_block}\n\n"
        f"Project Concept Index:\n{chr(10).join(index_lines) or '(No concepts generated yet)'}"
    )

    code_ref = {
        "target_type": req.target_type,
        "concept_id": resolved_concept_id if req.target_type == "concept" else None,
        "p2c_concept_id": resolved_concept_id if req.target_type == "concept" else None,
        "concept_title": active_title,
        "quoted_code": req.quoted_code,
        "line_start": req.quoted_line_start,
        "line_end": req.quoted_line_end,
    }
    return context_block, code_ref, active_paper_page, active_title


async def _semantic_verify_code_chat(
    answer: str,
    evidence: list[dict],
    doc_id: str,
    *,
    provider: Optional[str],
    model: Optional[str],
) -> dict:
    if not evidence:
        return {"mode": "structural_only", "status": "no_cited_evidence"}
    evidence_lines = [
        f"[{item.get('evidence_id')}] Page {item.get('page_num')}: {(item.get('quote') or '')[:1200]}"
        for item in evidence
    ]
    prompt = (
        "Check whether each paper-related factual claim in the answer is supported by the supplied evidence. "
        "Return a compact JSON object with status (supported, mixed, or unsupported) and issues.\n\n"
        f"ANSWER:\n{answer[:12000]}\n\nEVIDENCE:\n" + "\n\n".join(evidence_lines)
    )
    chunks: list[str] = []
    try:
        async for token in stream_with_override(
            "You are an evidence verification model. Do not use outside knowledge.",
            [{"role": "user", "content": prompt}],
            provider=provider,
            model=model,
            effort="low",
            session_id=ephemeral_session_id(doc_id),
            is_chat=False,
            usage_label="paper2code_chat_verify",
        ):
            chunks.append(token)
            if sum(len(chunk) for chunk in chunks) > 8000:
                break
        return {"mode": "semantic_model", "status": "completed", "result": "".join(chunks).strip()}
    except Exception as exc:
        return {"mode": "structural_only", "status": "semantic_unavailable", "detail": str(exc)[:300]}


@router.get("/paper2code/papers")
async def list_paper2code_papers(current_user: str = Depends(get_current_user)):
    """List current user's Research Mode documents enriched with eligibility & Paper2Code status."""
    docs = db.db_list_documents(current_user, document_mode="research")
    papers = []
    for doc in docs:
        doc_id = doc["id"]
        doc_rev = int(doc.get("content_revision") or 1)
        elig = db.db_get_paper2code_eligibility(doc_id)
        elig_current = elig if (elig and int(elig.get("content_revision") or 1) == doc_rev) else None
        proj = db.db_get_paper2code_project(doc_id)
        concepts = db.db_list_paper2code_concepts(doc_id) if proj else []
        summary = _document_summary(doc)
        papers.append({
            **summary,
            "doc_id": doc_id,
            "created_at": doc.get("created_at"),
            "has_project": bool(proj and (proj.get("status") == "ready" or bool(concepts))),
            "project_status": proj.get("status") if proj else None,
            "active_task_id": proj.get("active_task_id") if proj else None,
            "source_type": proj.get("source_type") if proj else None,
            "repo_url": proj.get("repo_url") if proj else None,
            "language": (proj.get("language") if proj else None) or (elig_current.get("suggested_language") if elig_current else None),
            "framework": (proj.get("framework") if proj else None) or (elig_current.get("suggested_framework") if elig_current else ""),
            "suggested_language": elig_current.get("suggested_language") if elig_current else "python",
            "suggested_framework": elig_current.get("suggested_framework") if elig_current else "",
            "eligibility_status": elig_current.get("status") if elig_current else "pending",
            "eligible": bool(elig_current.get("eligible")) if (elig_current and elig_current.get("status") == "ready") else None,
            "domain_category": elig_current.get("domain_category") if elig_current else "unknown",
            "detected_repos": elig_current.get("detected_repos") if elig_current else [],
            "concept_count": len(concepts),
            "is_stale": bool(proj and int(proj.get("content_revision") or 1) != doc_rev),
        })
    return {"papers": papers}


@router.get("/paper2code/{doc_id}/eligibility")
async def get_paper2code_eligibility(
    doc_id: str,
    request: Request,
    locale: Optional[str] = None,
    current_user: str = Depends(get_current_user),
):
    """Return cached Paper2Code eligibility for the active revision or start lightweight background check."""
    doc = _require_doc(doc_id, current_user)
    request_locale = _resolve_request_locale(current_user, request, locale)
    has_project = _has_paper2code_project(doc_id)
    if doc.get("document_mode", "research") != "research":
        payload = _non_implementable_eligibility(doc_id, doc, paper2code.resolve_prose_language(doc, request_locale))
        return {**payload, "has_project": has_project}

    rev = int(doc.get("content_revision") or 1)
    existing = db.db_get_paper2code_eligibility(doc_id)
    if existing and existing.get("content_revision") == rev and existing.get("status") == "ready":
        return {**existing, "has_project": has_project}

    session = await asyncio.to_thread(require_session_owner, doc_id, current_user)
    merged_doc = {**doc, **session, "id": doc_id}
    payload = paper2code.get_or_start_eligibility(
        doc_id,
        merged_doc,
        session.get("pages", []),
        session.get("pdf_path", ""),
        request_locale=request_locale,
    )
    return {**payload, "has_project": has_project}


@router.get("/paper2code/{doc_id}")
async def get_paper2code_project(
    doc_id: str,
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """Return full Paper2Code project state, ordered concepts, line comments, eligibility, and task progress."""
    doc = _require_doc(doc_id, current_user)
    proj = db.db_get_paper2code_project(doc_id)
    concepts = db.db_list_paper2code_concepts(doc_id)
    comments = db.db_list_paper2code_comments(doc_id)
    if doc.get("document_mode", "research") != "research":
        elig = _non_implementable_eligibility(
            doc_id, doc, paper2code.resolve_prose_language(doc, _resolve_request_locale(current_user, request)),
        )
    else:
        elig = db.db_get_paper2code_eligibility(doc_id)

    active_task = get_task(proj["active_task_id"]) if (proj and proj.get("active_task_id")) else None
    progress = None
    if (proj and proj.get("status") == "generating") or paper2code._is_doc_task_running(doc_id):
        snapshot, running_now = paper2code._build_snapshot_event(doc_id)
        if running_now or (proj and proj.get("active_task_id")):
            progress = snapshot

    doc_rev = int(doc.get("content_revision") or 1)
    return {
        "doc_id": doc_id,
        "document": _document_summary(doc),
        "eligibility": elig,
        "project": proj,
        "concepts": concepts,
        "comments": comments,
        "active_task": active_task,
        "progress": progress,
        "is_stale": bool(proj and int(proj.get("content_revision") or 1) != doc_rev),
    }


@router.post("/paper2code/{doc_id}/generate")
async def generate_paper2code_project(
    doc_id: str,
    request: Request,
    body: GenerateRequest = GenerateRequest(),
    current_user: str = Depends(get_current_user),
):
    """Start detached durable Paper2Code generation worker and stream live SSE progress."""
    session, merged_doc = await _require_research_session(doc_id, current_user)
    provider = (body.provider or "").strip().lower() or None
    model = (body.model or "").strip() or None
    effort = (body.effort or "").strip() or None
    language = (body.language or "").strip() or None
    repo_url_override = (body.repo_url_override or "").strip() or None

    if lab.settings()["enabled"]:
        effective_provider, effective_model = _resolve_lab_selection()
        effective_effort = None
    else:
        effective_provider, effective_model, effective_effort = provider, model, effort

    ensure_processing_allowed(merged_doc, "paper2code", provider=effective_provider)
    if paper2code._has_active_generation_task(doc_id):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "paper2code_generation_in_progress",
                "params": {},
                "fallback": "Paper2Code generation is already in progress for this document.",
            },
        )
    enforce_rate_limit("paper2code", current_user)

    request_locale = _resolve_request_locale(current_user, request, body.locale)
    paper2code.start_generation_task(
        doc_id,
        merged_doc,
        session.get("pages", []),
        session.get("pdf_path", ""),
        provider=effective_provider,
        model=effective_model,
        effort=effective_effort,
        language=language,
        framework=body.framework,
        repo_url_override=repo_url_override,
        force_ai_only=body.force_ai_only,
        request_locale=request_locale,
    )
    return await _stream_task_events(request, doc_id)


@router.post("/paper2code/{doc_id}/full-example")
async def generate_paper2code_full_example(
    doc_id: str,
    request: Request,
    body: FullExampleRequest = FullExampleRequest(),
    current_user: str = Depends(get_current_user),
):
    """Start detached durable full-example synthesis worker and stream live SSE progress."""
    session, merged_doc = await _require_research_session(doc_id, current_user)
    provider = (body.provider or "").strip().lower() or None
    model = (body.model or "").strip() or None
    effort = (body.effort or "").strip() or None

    proj = db.db_get_paper2code_project(doc_id)
    concepts = db.db_list_paper2code_concepts(doc_id)
    if lab.settings()["enabled"]:
        effective_provider, effective_model = _resolve_lab_selection()
        effective_effort = None
        ensure_processing_allowed(merged_doc, "paper2code", provider=effective_provider)
        if not proj or not concepts:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "paper2code_project_required",
                    "params": {},
                    "fallback": "Generate core concepts before creating a full runnable example.",
                },
            )
        task_provider = effective_provider
    else:
        effective_provider = provider or ((proj.get("provider") or "").strip() if (proj and concepts) else None) or None
        ensure_processing_allowed(merged_doc, "paper2code", provider=effective_provider)
        if not proj or not concepts:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "paper2code_project_required",
                    "params": {},
                    "fallback": "Generate core concepts before creating a full runnable example.",
                },
            )
        task_provider, effective_model, effective_effort = provider, model, effort

    if paper2code._has_active_generation_task(doc_id):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "paper2code_generation_in_progress",
                "params": {},
                "fallback": "Paper2Code generation is already in progress for this document.",
            },
        )
    enforce_rate_limit("paper2code", current_user)

    request_locale = _resolve_request_locale(current_user, request, body.locale)
    paper2code.start_full_example_task(
        doc_id,
        merged_doc,
        session.get("pages", []),
        provider=task_provider,
        model=effective_model,
        effort=effective_effort,
        include_user_edits=body.include_user_edits,
        request_locale=request_locale,
    )
    return await _stream_task_events(request, doc_id)


@router.get("/paper2code/{doc_id}/events")
async def stream_paper2code_events(
    doc_id: str,
    request: Request,
    current_user: str = Depends(get_current_user),
):
    """Reconnectable SSE progress stream for an active or finished Paper2Code task."""
    _require_doc(doc_id, current_user)
    return await _stream_task_events(request, doc_id)


@router.post("/paper2code/{doc_id}/cancel")
async def cancel_paper2code_task(doc_id: str, current_user: str = Depends(get_current_user)):
    """Cancel an in-flight Paper2Code generation or full-example task."""
    _require_doc(doc_id, current_user)
    cancelled = paper2code.cancel_active_task(doc_id)
    return {"status": "cancelled" if cancelled else "idle", "cancelled": cancelled, "doc_id": doc_id}


@router.patch("/paper2code/{doc_id}/concepts/{concept_id}")
async def patch_paper2code_concept_code(
    doc_id: str,
    concept_id: str,
    body: CodePatchRequest,
    current_user: str = Depends(get_current_user),
):
    """Atomically save or reset concept user_code and shifted line-comment anchors."""
    _require_doc(doc_id, current_user)
    next_code = None if body.reset else body.user_code
    _apply_atomic_code_and_anchors(
        doc_id,
        target_type="concept",
        concept_id=concept_id,
        user_code=next_code,
        anchors=body.comment_anchors,
        reset=body.reset,
    )
    updated = next((c for c in db.db_list_paper2code_concepts(doc_id) if c["id"] == concept_id), None)
    if not updated:
        raise HTTPException(status_code=404, detail="Concept not found.")
    comments = [
        c for c in db.db_list_paper2code_comments(doc_id)
        if c.get("target_type") == "concept" and c.get("p2c_concept_id") == concept_id
    ]
    return {**updated, "comments": comments}


@router.patch("/paper2code/{doc_id}/full-example")
async def patch_paper2code_full_example_code(
    doc_id: str,
    body: CodePatchRequest,
    current_user: str = Depends(get_current_user),
):
    """Atomically save or reset full_example_user_code and shifted line-comment anchors."""
    _require_doc(doc_id, current_user)
    next_code = None if body.reset else body.user_code
    _apply_atomic_code_and_anchors(
        doc_id,
        target_type="full_example",
        concept_id=None,
        user_code=next_code,
        anchors=body.comment_anchors,
        reset=body.reset,
    )
    updated = db.db_get_paper2code_project(doc_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Project not found.")
    comments = [c for c in db.db_list_paper2code_comments(doc_id) if c.get("target_type") == "full_example"]
    return {**updated, "comments": comments}


@router.post("/paper2code/{doc_id}/comments")
async def create_paper2code_comment(
    doc_id: str,
    body: CommentCreateRequest,
    current_user: str = Depends(get_current_user),
):
    """Create a line-anchored study comment on a concept or full example."""
    _require_doc(doc_id, current_user)
    resolved_concept_id = (body.p2c_concept_id or body.concept_id or "").strip() or None
    if body.target_type == "concept":
        if not resolved_concept_id:
            raise HTTPException(status_code=400, detail="p2c_concept_id is required for concept comments.")
        concepts = db.db_list_paper2code_concepts(doc_id)
        if not any(c["id"] == resolved_concept_id for c in concepts):
            raise HTTPException(status_code=404, detail="Concept not found.")
    else:
        proj = db.db_get_paper2code_project(doc_id)
        if not proj or proj.get("full_example_code") is None:
            raise HTTPException(status_code=404, detail="Full example not found.")
        resolved_concept_id = None

    return db.db_create_paper2code_comment(
        doc_id,
        body.target_type,
        resolved_concept_id,
        body.line_start,
        body.line_end,
        body.content.strip(),
    )


@router.patch("/paper2code/{doc_id}/comments/{comment_id}")
async def update_paper2code_comment(
    doc_id: str,
    comment_id: str,
    body: CommentUpdateRequest,
    current_user: str = Depends(get_current_user),
):
    """Update a Paper2Code comment's text or line range."""
    _require_doc(doc_id, current_user)
    existing = next((c for c in db.db_list_paper2code_comments(doc_id) if c["id"] == comment_id), None)
    if not existing:
        raise HTTPException(status_code=404, detail="Comment not found.")

    merged_start = body.line_start if body.line_start is not None else int(existing["line_start"])
    merged_end = body.line_end if body.line_end is not None else int(existing["line_end"])
    if merged_end < merged_start:
        raise HTTPException(status_code=422, detail="line_end must be greater than or equal to line_start.")

    updated = db.db_update_paper2code_comment(
        doc_id,
        comment_id,
        content=body.content.strip() if body.content is not None else None,
        line_start=body.line_start,
        line_end=body.line_end,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Comment not found.")
    return updated


@router.delete("/paper2code/{doc_id}/comments/{comment_id}")
async def delete_paper2code_comment(
    doc_id: str,
    comment_id: str,
    current_user: str = Depends(get_current_user),
):
    """Delete a Paper2Code line comment belonging to doc_id."""
    _require_doc(doc_id, current_user)
    if not db.db_delete_paper2code_comment(doc_id, comment_id):
        raise HTTPException(status_code=404, detail="Comment not found.")
    return {"status": "deleted", "id": comment_id}


@router.post("/paper2code/{doc_id}/chat/stream")
async def stream_paper2code_chat(
    doc_id: str,
    req: CodeChatRequest,
    current_user: str = Depends(get_current_user),
):
    """Stream dual-grounded (paper + live edited code & comments) AI chat isolated from general `chats`."""
    session, merged_doc = await _require_research_session(doc_id, current_user)

    lab_enabled = bool(lab.settings()["enabled"])
    req_provider = (req.provider or "").strip().lower() or None
    req_model = (req.model or "").strip() or None
    req_effort = (req.effort or "").strip() or None
    if lab_enabled:
        effective_provider, lab_model = _resolve_lab_selection()
    else:
        effective_provider = req_provider or get_chat_provider()
        lab_model = None
    ensure_processing_allowed(merged_doc, "paper2code", provider=effective_provider)
    conversation = await asyncio.to_thread(
        require_conversation, req.conversation_id, current_user, "paper2code", doc_id, "", False)
    enforce_rate_limit("chat", current_user)

    project = db.db_get_paper2code_project(doc_id)
    concepts = db.db_list_paper2code_concepts(doc_id)
    comments = db.db_list_paper2code_comments(doc_id)
    prior_rows = db.db_list_paper2code_chats(doc_id, conversation_id=message_key(conversation)[1]) if conversation else []
    # 같은 질문에 다시 답할 때는 저장된 질문을 그대로 쓴다. 그 질문이 가리킨 코드와 인용도 함께 되살린다.
    asked = next((row for row in prior_rows
                  if row["id"] == req.regenerate_message_id and row["role"] == "user"), None)
    if asked:
        prior_rows = [row for row in prior_rows if row["id"] < asked["id"]]
        ref = asked["code_ref"] or {}
        req = req.model_copy(update={"quoted_code": ref.get("quoted_code"), "quoted_line_start": ref.get("line_start"),
                                     "quoted_line_end": ref.get("line_end")})
        if ref.get("target_type") == "full_example" or any(item["id"] == ref.get("concept_id") for item in concepts):
            req = req.model_copy(update={"target_type": ref["target_type"], "concept_id": ref.get("concept_id"),
                                         "p2c_concept_id": None})
    code_ctx_block, code_ref, active_paper_page, _ = _build_active_code_context(req, project, concepts, comments)

    pages = session.get("pages", [])
    total_pages = max((int(page.get("page_num") or 0) for page in pages), default=0)
    retrieval_page = active_paper_page if (active_paper_page and 1 <= active_paper_page <= total_pages) else None
    content_revision = int(session.get("content_revision") or 1)
    clean_question = req.question.strip()

    outline = await asyncio.to_thread(
        document_outline, pages, session.get("pdf_path") or "", session.get("content_kind") or "pdf")
    asked_sections = sections_in_question(clean_question, outline, retrieval_page)
    may_request_pages = bool(pages) and effective_provider != "ollama"
    context_result = retrieve_context(
        doc_id,
        pages,
        clean_question,
        current_page=retrieval_page,
        content_revision=content_revision,
        sections=asked_sections,
        **({"budget": OLLAMA_CONTEXT_BUDGET_CHARS} if effective_provider == "ollama" else {}),
    )

    # 새 대화는 거절될 수 있는 검사가 다 끝난 뒤에 만든다(빈 대화가 목록에 남지 않게).
    conversation = conversation or await asyncio.to_thread(
        create_conversation, current_user, "paper2code", doc_id, conversation_title(req.question))
    _, scope = message_key(conversation)
    session_key = conversation["session_key"]

    filename = session.get("filename") or merged_doc.get("filename") or doc_id
    document_mode = merged_doc.get("document_mode", "research")
    document_type = merged_doc.get("document_type", "research_paper")
    # Evidence rides in live_user_turn below; the system prompt stays fixed per document.
    from services.languages import resolve_output_language
    from services.primer import build_document_profile
    profile = build_document_profile(
        doc_id,
        resolve_output_language(scope="document", doc=merged_doc, username=current_user),
    )
    system_prompt = build_assistant_prompt(document_mode, document_type, filename, profile)
    system_prompt += (
        "\n\n[PAPER2CODE ASSISTANT RULES]\n"
        "Ground your response in BOTH the live [ACTIVE CODE CONTEXT] (including user edits, diff, verification notes, "
        "line comments, and quoted lines) AND the paper evidence blocks. "
        "Clearly distinguish the paper's stated algorithm/equations from any user edits or practical implementation details."
    )
    if may_request_pages:
        system_prompt += f"\n\n{reading_prompt(outline, total_pages)}"

    prior_messages = [{"role": row["role"], "content": row["content"]} for row in prior_rows[-_MAX_CHAT_HISTORY_TURNS:]]

    # Live code state and paper evidence ride on the latest user turn (turn_header/turn_evidence), so resumed
    # CLI sessions get up-to-date edits each turn and only the evidence they have not seen yet.
    history_messages = prior_messages + [{"role": "user", "content": f"Question:\n{clean_question}"}]

    # Persist only the clean user question + code_ref exclusively in `paper2code_chats` (never `chats`).
    question_id = (asked or db.db_save_paper2code_chat(
        doc_id, "user", clean_question, code_ref=code_ref, conversation_id=scope))["id"]

    active_provider = effective_provider
    active_model = lab_model if lab_enabled else (req_model or (get_chat_model() if not req_provider else None))
    memory = await open_memory(current_user, clean_question, enabled=req.use_memory, provider=active_provider,
                               conversation_id=conversation["id"], open_ids=[doc_id])

    async def event_generator():
        if not req.conversation_id:
            yield _sse("conversation", {key: conversation[key] for key in ("id", "kind", "target", "title")})
        yield _sse("context", {
            "mode": "paper2code",
            "target_type": req.target_type,
            "concept_id": code_ref.get("concept_id"),
            "page_num": retrieval_page,
            "provider": active_provider,
            "model": active_model,
            "evidence_count": len(context_result.evidence),
        })
        yield _sse("question", {"message_id": question_id})
        try:
            evidence_pages = {**get_sent_evidence(session_key, active_provider),
                              **{item["evidence_id"]: item["page_num"] for item in context_result.evidence}}
            raw_output = shown = ""
            reader = PageReader(
                doc_id, pages, content_revision, context_result.evidence,
                earlier=resumed_evidence(session_key, active_provider), omitted=context_result.omitted_pages,
                can_request=may_request_pages, sections=asked_sections)

            def ask(reading_header, turn_evidence, messages):
                return memory.answer(messages, lambda found, asked_messages: live_tokens(stream_with_override(
                    system_prompt,
                    asked_messages,
                    provider=req_provider,
                    model=req_model,
                    effort=req_effort,
                    session_id=session_key,
                    is_chat=True,
                    usage_label="paper2code_chat",
                    turn_header="\n\n".join(filter(None, [code_ctx_block, reading_header, found])),
                    turn_evidence=turn_evidence,
                    memory_prompt=memory.prompt,
                    memory_reminder=memory.reminder,
                ), include_reasoning=True), pages=reader.may_request)

            async for token in reader.answer(history_messages, ask):
                if isinstance(token, ReasoningDelta):
                    yield _sse("reasoning", {"delta": token.text, **({"replace": True} if token.replace else {})})
                    continue
                if isinstance(token, PagesRequested):
                    evidence_pages.update({item["evidence_id"]: item["page_num"] for item in reader.evidence})
                    yield _sse("reading", {"pages": token.pages})
                    continue
                if isinstance(token, Recalling):
                    yield _sse("recalling", {"words": token.words})
                    continue
                if isinstance(token, AnswerRestart):
                    raw_output = shown = ""
                    yield _sse("answer_replace", {"text": ""})
                raw_output += token
                live, _ = _live_answer(raw_output, (), False, evidence_pages)
                if len(live) > len(shown) and live.startswith(shown):
                    yield _sse("answer", {"delta": live[len(shown):]})
                    shown = live

            answer = strip_requests(raw_output).strip()
            # A resumed CLI session may cite evidence it received in earlier turns.
            evidence = reader.evidence + restore_evidence(
                doc_id, pages, content_revision, answer, reader.evidence,
                get_sent_evidence(session_key, active_provider),
            )
            assistant_content, cited_evidence, verification = validate_evidence_citations(answer, evidence)
            verification = memory.annotate(verification)
            for item in cited_evidence:
                translated_page = db.db_get_translation(
                    doc_id,
                    int(item["page_num"]),
                    fallback=True,
                    content_revision=int(item.get("content_revision") or content_revision),
                )
                translated_text = db.extract_translation_text(translated_page)
                if translated_text:
                    item["translation_quote"] = translated_text[:800]

            if req.verify_evidence:
                local_only = merged_doc.get("processing_policy") == "local_only"
                if local_only and (not provider_is_local(active_provider) or not active_model):
                    verification["semantic"] = {
                        "mode": "structural_only",
                        "status": "no_allowed_local_verifier",
                    }
                else:
                    verification["semantic"] = await _semantic_verify_code_chat(
                        assistant_content,
                        cited_evidence,
                        doc_id,
                        provider=req_provider,
                        model=req_model,
                    )
            else:
                verification["semantic"] = {"mode": "not_run", "status": "not_required"}

            if not assistant_content.startswith(shown):  # e.g. a citation whose evidence is gone
                yield _sse("answer_replace", {"text": assistant_content})
            elif len(assistant_content) > len(shown):
                yield _sse("answer", {"delta": assistant_content[len(shown):]})

            answer_msg = None
            if assistant_content:
                if asked:
                    drop_messages_after(conversation, question_id)
                answer_msg = db.db_save_paper2code_chat(
                    doc_id,
                    "assistant",
                    assistant_content,
                    code_ref=code_ref,
                    evidence_verification={**verification, "items": cited_evidence},
                    conversation_id=scope,
                )
            answer_message_id = answer_msg["id"] if answer_msg else None
            yield _sse("evidence", {"answer_message_id": answer_message_id, "items": cited_evidence})
            yield _sse("verification", verification)
            if noted := memory.save_note(answer_message_id):
                yield _sse("noted", noted)
            yield _sse("done", {"answer_message_id": answer_message_id})
        except Exception as exc:
            yield _sse("error", chat_error_payload(exc))
            yield _sse("done", {"failed": True})

    from routers.chat import _detached_chat_response
    doc_title = (merged_doc.get("metadata") or {}).get("title") or filename
    return _detached_chat_response(
        current_user,
        event_generator,
        doc_id=doc_id,
        title=str(doc_title),
        meta={
            "chat_kind": "paper2code",
            "target": doc_id,
            "doc_id": doc_id,
            "conversation_id": conversation["id"],
        },
    )
