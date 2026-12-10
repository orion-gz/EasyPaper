import asyncio
import hashlib
import json
import re
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from typing import List, Optional, Literal

from routers.upload import sessions, ensure_session, require_session_owner
from services.ownership import require_owned_document, require_owned_documents
from services.llm_client import stream_chat, ephemeral_session_id, claude_code_busy
from services.conversations import conversation_title, create_conversation, get_conversation
from services.db import (
    db_save_chat_message,
    db_get_chat_history,
    db_get_translation,
    db_save_chat_evidence,
    db_save_chat_verification,
    db_list_assistant_chat_sessions,
    db_upsert_compare_session,
    db_list_compare_chat_sessions,
)
from services.library import save_chat_quote_image
from services.auth import get_current_user
from services.rate_limiter import enforce_rate_limit

# 프론트가 이미지 인용 메시지에 붙이는 "[인용된 이미지 (Page N)|quoteId]" 마커에서
# quoteId만 뽑아낸다 - main.js의 sendChatMessage()가 만드는 placeholder 형식과 맞춰야 한다.
_QUOTE_IMAGE_MARKER_RE = re.compile(r'^\[인용된 이미지[^\]|]*\|([A-Za-z0-9_]+)\]')
# 추천 질문은 본 답변 끝에 함께 받는다 - 답변마다 LLM을 한 번 더 부르지 않는다.
_FOLLOWUP_MARKER = "<<<SQ>>>"
_FOLLOWUP_LINE_RE = re.compile(r"^[\s\-*>]*SQ[1-3]\**\s*[:.)]\**\s*(.+)$", re.IGNORECASE)


def _followup_rules(document_mode: str, document_type: str) -> str:
    from services.document_policy import get_policy
    return (
        "\n\n[FOLLOW-UP QUESTIONS]\n"
        f"After the answer, output a line containing only {_FOLLOWUP_MARKER}, then exactly three distinct "
        "follow-up questions the reader could ask next, one per line, labelled SQ1:, SQ2:, SQ3:. "
        f"{get_policy(document_mode, document_type).question_rules} "
        "Each must be answerable from the document, extend rather than repeat the answer, use the language "
        "of the user's question, end with a question mark, and contain no evidence IDs."
    )


def _split_followups(answer: str) -> tuple[str, list[str]]:
    """답변 끝의 추천 질문 블록을 떼어 낸다. 표식을 빠뜨렸어도 끝에 붙은 SQ 줄은 잘라 낸다."""
    body, marker, tail = answer.rpartition(_FOLLOWUP_MARKER)
    lines = tail.splitlines()
    if not marker:
        lines = answer.splitlines()
        cut = len(lines)
        while cut and (not lines[cut - 1].strip() or _FOLLOWUP_LINE_RE.match(lines[cut - 1])):
            cut -= 1
        body, lines = "\n".join(lines[:cut]), lines[cut:]
    questions = [m.group(1).strip().rstrip("*").strip() for line in lines if (m := _FOLLOWUP_LINE_RE.match(line))]
    return body.rstrip(), questions[:3]


router = APIRouter()

MAX_CHAT_MESSAGES = 100
MAX_CHAT_MESSAGE_CHARS = 100_000
MAX_CHAT_IMAGE_BASE64_CHARS = 16 * 1024 * 1024


class ChatMessage(BaseModel):
    role: str = Field(max_length=32)
    content: str = Field(max_length=MAX_CHAT_MESSAGE_CHARS)

class ChatRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=128)
    messages: List[ChatMessage] = Field(max_length=MAX_CHAT_MESSAGES)
    # 캡처 모드로 첨부한 이미지의 raw base64(PNG, data URL 접두사 없음). 있으면
    # 이번 질문(messages의 마지막 user 메시지)에 실제로 첨부해 vision 지원
    # provider(openai/gemini/claude)가 캡처 영역을 직접 보고 답할 수 있게 한다.
    image_base64: Optional[str] = Field(default=None, max_length=MAX_CHAT_IMAGE_BASE64_CHARS)
    current_page: Optional[int] = Field(default=None, ge=1)
    selected_text: Optional[str] = Field(default=None, max_length=20_000)
    screen_context: Optional["ScreenContext"] = None
    verify_evidence: bool = False
    # AI 패널 대화. 둘 다 없으면 예전처럼 문서의 legacy 기록에 이어 쓴다.
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    new_conversation: bool = False


class ScreenContext(BaseModel):
    mode: Literal["viewer", "standalone"] = "viewer"
    page_num: Optional[int] = Field(default=None, ge=1)
    include_visual: Optional[bool] = None


ChatRequest.model_rebuild()

# ── 여러 논문 간 비교 채팅 ──────────────────────────────
MIN_COMPARE_DOCS = 2
MAX_COMPARE_DOCS = 5
# 논문 한 편당 컨텍스트가 너무 짧아지지 않도록, 전체 예산을 문서 수로 나눈다
# (단일 논문 채팅의 40,000자 예산보다 넉넉하게 잡되 무한정 늘리지는 않는다).
COMPARE_TOTAL_CONTEXT_CHARS = 60000

# ── Research Graph 노드 기반 AI 질문 ─────────────────────
MAX_GRAPH_CHAT_DOCS = 6
GRAPH_TOTAL_CONTEXT_CHARS = 58000

class CompareChatRequest(BaseModel):
    doc_ids: List[str]
    messages: List[ChatMessage] = Field(max_length=MAX_CHAT_MESSAGES)


class GraphChatRequest(BaseModel):
    node_id: Optional[str] = Field(default=None, max_length=256)
    node_type: Optional[str] = Field(default=None, max_length=32)
    node_label: Optional[str] = Field(default=None, max_length=400)
    primary_doc_id: Optional[str] = Field(default=None, max_length=128)
    related_doc_ids: List[str] = Field(default_factory=list, max_length=12)
    graph_context: Optional[str] = Field(default=None, max_length=12_000)
    thread_id: Optional[str] = Field(default=None, max_length=64)
    messages: List[ChatMessage] = Field(max_length=MAX_CHAT_MESSAGES)


def _build_graph_chat_session_id(
    username: str,
    node_id: Optional[str],
    doc_ids: List[str],
    thread_id: Optional[str] = None,
) -> str:
    """Research Graph 우측 사이드바 AI 질문용 세션 ID를 생성한다.
    선택한 노드·참조 논문 집합·스레드 ID가 바뀌면 새 세션 ID가 되어 CLI
    provider에서도 최신 그래프 컨텍스트가 반영되도록 보장한다."""
    key = f"{username}:{node_id or 'overview'}:{thread_id or ''}:{','.join(doc_ids)}"
    return "graph_" + hashlib.sha256(key.encode()).hexdigest()[:20]


def _build_compare_id(doc_ids: List[str]) -> str:
    """문서 ID 조합에서 결정론적인 비교 세션 ID를 만든다 - 같은 조합을 어떤
    순서로 선택하든 동일한 채팅 기록/CLI 대화 세션을 재사용하기 위함."""
    key = ":".join(sorted(doc_ids))
    return "cmp_" + hashlib.sha256(key.encode()).hexdigest()[:20]

def _dedupe_preserve_order(items: List[str]) -> List[str]:
    return list(dict.fromkeys(items))

_VISUAL_QUESTION_RE = re.compile(
    r"(?:이 페이지|그림|도표|(?<![가-힣])표(?:\s*\d+|[을를이가의에서])?(?![가-힣])|차트|수식|이미지|figure|diagram|table|chart|equation|this page)",
    re.IGNORECASE,
)
_MAX_RENDERED_PAGE_IMAGE_CHARS = 12 * 1024 * 1024


def _provider_supports_vision(provider: str, model: str) -> bool:
    provider = (provider or "").lower()
    if provider in {"openai", "gemini", "claude", "antigravity", "claude_code", "codex"}:
        return True
    if provider != "ollama":
        return False
    normalized_model = (model or "").lower().replace("-", "").replace("_", "")
    return any(name in normalized_model for name in ("llava", "gemma3", "qwen2.5vl", "qwen25vl", "minicpmv", "bakllava"))


def _sse(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _validated_selected_text(
    pages: list[dict], current_page: int | None, selected_text: str | None,
) -> str | None:
    if not (selected_text or "").strip():
        return None
    if not current_page:
        raise HTTPException(status_code=400, detail={
            "code": "selected_text_requires_viewer_page",
            "params": {},
            "fallback": "Selected text requires an active viewer page.",
        })
    from services.context_retrieval import resolve_page_selected_text
    canonical = resolve_page_selected_text(pages, current_page, selected_text)
    if canonical is None:
        raise HTTPException(status_code=400, detail={
            "code": "selected_text_not_on_page",
            "params": {"page_num": current_page},
            "fallback": "Selected text was not found on the current document page.",
        })
    return canonical


async def _semantic_verify_answer(answer: str, evidence: list[dict], session_id: str) -> dict:
    if not evidence:
        return {"mode": "structural_only", "status": "no_cited_evidence"}
    evidence_lines = []
    for item in evidence:
        evidence_id = item.get("evidence_id")
        page_num = item.get("page_num")
        quote = item.get("quote") or ""
        evidence_lines.append(f"[{evidence_id}] Page {page_num}: {quote[:1200]}")
    evidence_text = "\n\n".join(evidence_lines)
    prompt = (
        "Check whether each factual claim in the answer is supported by the supplied evidence. "
        "Return a compact JSON object with status (supported, mixed, or unsupported) and issues.\n\n"
        f"ANSWER:\n{answer[:12000]}\n\nEVIDENCE:\n{evidence_text}"
    )
    chunks = []
    try:
        async for token in stream_chat(
            "You are an evidence verification model. Do not use outside knowledge.",
            [{"role": "user", "content": prompt}],
            # 검증은 매번 독립적이라 이전 검증 내용을 쌓아 둘 필요가 없다.
            session_id=ephemeral_session_id(session_id),
            usage_label="evidence_verification",
        ):
            chunks.append(token)
            if sum(len(chunk) for chunk in chunks) > 8000:
                break
        return {"mode": "semantic_model", "status": "completed", "result": "".join(chunks).strip()}
    except Exception as exc:
        return {"mode": "structural_only", "status": "semantic_unavailable", "detail": str(exc)[:300]}


@router.post("/chat/stream")
async def chat_stream(data: ChatRequest, current_user: str = Depends(get_current_user)):
    session_id = data.session_id
    conversation = None
    # Resolve the conversation first: a send into one whose paper was deleted must say so.
    if data.conversation_id:
        conversation = await asyncio.to_thread(get_conversation, data.conversation_id, current_user)
        if not conversation:
            raise HTTPException(status_code=404, detail={
                "code": "conversation_not_found", "fallback": "Conversation not found."})
        if conversation["kind"] != "document" or conversation["target"] != session_id:
            raise HTTPException(status_code=400, detail={
                "code": "conversation_target_mismatch", "fallback": "Conversation belongs to another target."})
    session = await asyncio.to_thread(require_session_owner, session_id, current_user)
    from services.processing_policy import ensure_processing_allowed, provider_is_local
    ensure_processing_allowed(session, "chat")

    latest_question = data.messages[-1].content if data.messages else ""
    screen = data.screen_context
    viewer_mode = bool(screen and screen.mode == "viewer") or (screen is None and data.current_page is not None)
    current_page = ((screen.page_num or data.current_page) if screen else data.current_page) if viewer_mode else None
    pages = session.get("pages", [])
    chapter_context = None
    if re.search(r"(?:요약|설명|정리|summari[sz]e|explain)", latest_question, re.IGNORECASE):
        from services.chapter_summaries import detect_chapters, get_cached_chapter_summary, match_chapter_request, start_chapter_summary
        from services.db import db_get_document
        from services.document_tasks import get_task
        document = db_get_document(session_id)
        if document:
            detected = detect_chapters(document, pages, session.get("pdf_path", ""))
            chapter = match_chapter_request(latest_question, detected.get("chapters", []))
            if chapter:
                target_lang = document.get("preferred_target_language") or "ko"
                chapter_context = get_cached_chapter_summary(document, chapter, target_lang)
                if not chapter_context:
                    task = start_chapter_summary(document, pages, chapter, target_lang)

                    async def deferred_chapter_stream():
                        last_status = None
                        while True:
                            current = get_task(task["id"])
                            task_status = current["status"] if current else "failed"
                            if task_status != last_status:
                                yield _sse("chapter_summary", {
                                    "status": task_status, "task_id": task["id"], "chapter": chapter,
                                })
                                last_status = task_status
                            if task_status not in {"queued", "running", "retry_wait"}:
                                break
                            await asyncio.sleep(0.75)
                        if task_status == "succeeded":
                            yield _sse("done", {"deferred": True, "retry_original": True})
                        else:
                            yield _sse("error", {"message": "Chapter summary generation failed.", "task_id": task["id"]})
                            yield _sse("done", {"failed": True})

                    return StreamingResponse(deferred_chapter_stream(), media_type="text/event-stream")
    total_pages = max((int(page.get("page_num") or 0) for page in pages), default=0)
    if current_page and current_page > total_pages:
        raise HTTPException(status_code=400, detail={
            "code": "screen_page_out_of_range",
            "params": {"page_num": current_page, "total_pages": total_pages},
            "fallback": "The requested viewer page is outside this document.",
        })
    selected_text = _validated_selected_text(pages, current_page, data.selected_text)
    enforce_rate_limit("chat", current_user)
    from config import get_chat_model, get_chat_provider
    provider = get_chat_provider()
    model = get_chat_model()
    from time import perf_counter
    from services.context_retrieval import retrieve_context
    from services.llm_client import OLLAMA_CONTEXT_BUDGET_CHARS
    content_revision = int(session.get("content_revision") or 1)
    retrieval_started = perf_counter()
    context_result = retrieve_context(
        session_id, pages, latest_question, current_page=current_page,
        selected_text=selected_text, content_revision=content_revision,
        **({"budget": OLLAMA_CONTEXT_BUDGET_CHARS} if provider == "ollama" else {}),
    )
    turn_header = []
    if current_page:
        turn_header.append(f"The reader is viewing page {current_page}.")
    if chapter_context:
        chapter = chapter_context.get("chapter", {})
        turn_header.append(
            f"[CACHED CHAPTER SUMMARY: {chapter.get('title', '')}, pages "
            f"{chapter.get('start_page', '?')}-{chapter.get('end_page', '?')}]\n"
            f"{chapter_context.get('summary', '')}"
        )
    from services.observability import record_document_mode_event
    document_mode = session.get("document_mode", "research")
    document_type = session.get("document_type", "research_paper")
    record_document_mode_event(
        current_user, "chat_retrieval", document_mode, document_type,
        duration_ms=round((perf_counter() - retrieval_started) * 1000),
        numeric_value=context_result.retrieval_count, status=context_result.strategy,
    )

    visual_requested = bool(screen and screen.include_visual is True)
    visual_auto = bool(screen and screen.include_visual is None and _VISUAL_QUESTION_RE.search(latest_question))
    should_attach_visual = viewer_mode and bool(current_page) and (visual_requested or visual_auto)
    page_image = data.image_base64
    rendered_page = None
    visual_included = bool(page_image)
    visual_reason = "quoted_image" if page_image else None
    if should_attach_visual and not page_image:
        if not _provider_supports_vision(provider, model):
            visual_reason = "vision_not_supported"
        else:
            from services.pdf_parser import render_page_image_base64
            rendered = await asyncio.to_thread(
                render_page_image_base64, session["pdf_path"], int(current_page), 1.25,
            )
            if rendered and len(rendered) <= _MAX_RENDERED_PAGE_IMAGE_CHARS:
                page_image = rendered
                rendered_page = int(current_page)
                visual_included = True
                visual_reason = "manual" if visual_requested else "visual_question"
            else:
                visual_reason = "image_too_large" if rendered else "render_failed"

    from services.document_policy import build_assistant_prompt
    from services.primer import build_document_profile
    filename = session.get("filename", "알 수 없음")
    profile = build_document_profile(session_id, session.get("preferred_target_language") or "ko")
    system_prompt = build_assistant_prompt(document_mode, document_type, filename, profile) + _followup_rules(document_mode, document_type)
    history_messages = [{"role": msg.role, "content": msg.content} for msg in data.messages]

    if data.new_conversation and not conversation:
        conversation = await asyncio.to_thread(
            create_conversation, current_user, "document", session_id, conversation_title(latest_question))
    # 대화마다 CLI 세션(과 근거 장부)이 따로다. legacy 대화는 예전 키(doc_id)를 쓴다.
    cli_key = conversation["session_key"] if conversation else session_id
    conversation_scope = conversation["id"] if conversation and not conversation["legacy"] else None

    question_chat_id = None
    if data.messages:
        latest_msg = data.messages[-1]
        question_chat_id = db_save_chat_message(
            session_id, latest_msg.role, latest_msg.content, conversation_id=conversation_scope)
        if data.image_base64:
            marker_match = _QUOTE_IMAGE_MARKER_RE.match(latest_msg.content)
            if marker_match:
                try:
                    save_chat_quote_image(session_id, marker_match.group(1), data.image_base64)
                except Exception as exc:
                    print(f"[chat_stream] quoted image save failed ({session_id}): {exc}")

    async def event_generator():
        if data.new_conversation and conversation:
            yield _sse("conversation", {key: conversation[key] for key in ("id", "kind", "target", "title")})
        context_payload = {
            "mode": "viewer" if viewer_mode else "standalone",
            "page_num": current_page,
            "current_page_text_included": bool(viewer_mode and current_page in context_result.evidence_pages),
            "visual_included": visual_included,
            "visual_reason": visual_reason,
            "provider": provider,
            "evidence_count": len(context_result.evidence),
        }
        yield _sse("context", context_payload)
        if provider == "claude_code" and claude_code_busy():
            yield _sse("queued", {"reason": "provider_busy"})
        try:
            full_response = []
            async for token in stream_chat(
                system_prompt, history_messages, session_id=cli_key, page_image_b64=page_image,
                turn_header="\n\n".join(turn_header), turn_evidence=context_result.evidence,
                page_image_page=rendered_page,
            ):
                full_response.append(token)
            from services.context_retrieval import restore_evidence, validate_evidence_citations
            from services.llm_client import get_sent_evidence
            answer, suggested_questions = _split_followups("".join(full_response).strip())
            # A resumed CLI session may cite evidence it received in earlier turns.
            evidence = list(context_result.evidence) + restore_evidence(
                session_id, pages, content_revision, answer, context_result.evidence,
                get_sent_evidence(cli_key, provider),
            )
            assistant_content, cited_evidence, verification = validate_evidence_citations(answer, evidence)
            for item in cited_evidence:
                translated_page = db_get_translation(
                    session_id, int(item["page_num"]), fallback=True,
                    content_revision=int(item["content_revision"]),
                )
                if translated_page:
                    item["translation_quote"] = translated_page.strip()[:800]
            verify_requested = data.verify_evidence or bool(verification["risks"]) or bool(
                re.search(r"근거\s*검증|verify\s+(?:the\s+)?evidence", latest_question, re.IGNORECASE)
            )
            if verify_requested:
                local_only = session.get("processing_policy") == "local_only"
                if local_only and (not provider_is_local(provider) or not model):
                    verification["semantic"] = {
                        "mode": "structural_only",
                        "status": "no_allowed_local_verifier",
                    }
                else:
                    verification["semantic"] = await _semantic_verify_answer(
                        assistant_content, cited_evidence, session_id,
                    )
            else:
                verification["semantic"] = {"mode": "not_run", "status": "not_required"}
            record_document_mode_event(
                current_user, "chat_citation", document_mode, document_type,
                status=verification["status"], numeric_value=len(verification["risks"]),
            )
            for offset in range(0, len(assistant_content), 240):
                yield _sse("answer", {"delta": assistant_content[offset:offset + 240]})
            answer_chat_id = None
            if assistant_content:
                answer_chat_id = db_save_chat_message(
                    session_id, "assistant", assistant_content, conversation_id=conversation_scope)
                if answer_chat_id is not None:
                    db_save_chat_verification(answer_chat_id, verification)
                    db_save_chat_evidence(answer_chat_id, session_id, cited_evidence, verification)
                if question_chat_id is not None and document_mode == "research":
                    from services.knowledge_graph import sync_question_for_graph
                    asyncio.create_task(sync_question_for_graph(question_chat_id, session_id, latest_msg.content))
            yield _sse("evidence", {"answer_message_id": answer_chat_id, "items": cited_evidence})
            yield _sse("verification", verification)
            yield _sse("done", {"answer_message_id": answer_chat_id, "suggested_questions": suggested_questions})
        except Exception as exc:
            yield _sse("error", {"code": "chat_stream_failed", "message": str(exc)})
            yield _sse("done", {"failed": True})

    return StreamingResponse(
        event_generator(), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


@router.post("/chat/graph/stream")
async def chat_graph_stream(data: GraphChatRequest, current_user: str = Depends(get_current_user)):
    """Research Graph 우측 사이드바에서 선택한 노드와 연결된 관련 논문·개념·
    태그·메모·Figure·인용/사용자 연결 데이터를 함께 참조해 답변을 스트리밍한다."""
    from services.knowledge_graph import (
        _build_axis_relation_edges,
        _extract_memo_text,
        _list_research_documents,
        _parse_memo_page_number,
        compute_bibliographic_coupling_edges,
    )
    from services.db import (
        db_get_concept_edges_for_concepts,
        db_get_concepts_for_docs,
        db_get_graph_paper_enrichment,
        db_get_memos,
        db_get_paper_edges_for_docs,
    )
    from services.paper_tags import iter_tag_records
    from services.library import get_pdf_path
    from services.cache import get_cached_images
    from services.context_retrieval import retrieve_context
    from services.processing_policy import ensure_documents_processing_allowed

    primary_doc_id = (data.primary_doc_id or "").strip() or None
    candidate_ids: List[str] = []
    if primary_doc_id:
        candidate_ids.append(primary_doc_id)
    for raw_id in data.related_doc_ids or []:
        clean = str(raw_id or "").strip()
        if clean:
            candidate_ids.append(clean)

    node_id = (data.node_id or "").strip() or None
    if not candidate_ids and node_id:
        if node_id.startswith("paper:"):
            extracted = node_id.split(":", 1)[1].strip()
            if extracted:
                primary_doc_id = extracted
                candidate_ids.append(extracted)
        elif node_id.startswith("concept:"):
            try:
                cid = int(node_id.split(":", 1)[1])
            except ValueError:
                cid = None
            if cid is not None:
                owned_docs = _list_research_documents(current_user)
                owned_ids = [d["id"] for d in owned_docs]
                for link in db_get_concepts_for_docs(owned_ids):
                    if link.get("concept_id") == cid and link.get("doc_id"):
                        candidate_ids.append(link["doc_id"])

    if not candidate_ids:
        owned_docs = _list_research_documents(current_user)
        candidate_ids = [d["id"] for d in owned_docs[:5]]

    doc_ids = _dedupe_preserve_order(candidate_ids)[:MAX_GRAPH_CHAT_DOCS]
    if not doc_ids:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "graph_chat_no_papers",
                "params": {},
                "fallback": "There are no research papers available to reference in the graph.",
            },
        )

    docs = require_owned_documents(doc_ids, current_user)
    ensure_documents_processing_allowed(docs, "graph_chat")
    enforce_rate_limit("chat", current_user)

    latest_question = data.messages[-1].content if data.messages else ""
    paper_enrichment = db_get_graph_paper_enrichment(current_user, doc_ids)
    paper_edges = db_get_paper_edges_for_docs(doc_ids)
    concept_links = db_get_concepts_for_docs(doc_ids)
    axis_edges, _, _ = _build_axis_relation_edges(docs, paper_edges, concept_links)
    bib_coupling_edges = compute_bibliographic_coupling_edges(docs, paper_edges)

    titles_by_doc: dict[str, str] = {}
    doc_index_by_id: dict[str, int] = {}
    for idx, (doc_id, doc) in enumerate(zip(doc_ids, docs), start=1):
        meta = doc.get("metadata") or {}
        titles_by_doc[doc_id] = meta.get("title") or doc.get("filename") or doc_id
        doc_index_by_id[doc_id] = idx

    concepts_by_doc: dict[str, List[str]] = {doc_id: [] for doc_id in doc_ids}
    docs_by_concept: dict[str, List[str]] = {}
    concept_name_by_id: dict[int, str] = {}
    for link in concept_links:
        doc_id = link.get("doc_id")
        cid = link.get("concept_id")
        name = (link.get("name") or "").strip()
        if not name or doc_id not in concepts_by_doc:
            continue
        kind = (link.get("kind") or "").strip()
        label = f"{name} ({kind})" if kind else name
        if label not in concepts_by_doc[doc_id]:
            concepts_by_doc[doc_id].append(label)
        docs_by_concept.setdefault(name, [])
        if doc_id not in docs_by_concept[name]:
            docs_by_concept[name].append(doc_id)
        if cid is not None:
            concept_name_by_id[cid] = name

    similar_pairs: List[str] = []
    if concept_name_by_id:
        for ce in db_get_concept_edges_for_concepts(list(concept_name_by_id.keys())):
            a_name = concept_name_by_id.get(ce.get("concept_id_a"))
            b_name = concept_name_by_id.get(ce.get("concept_id_b"))
            if a_name and b_name:
                similar_pairs.append(f"{a_name} ≈ {b_name}")

    relation_lines: List[str] = []
    for edge in paper_edges:
        src = edge.get("doc_id_a")
        tgt = edge.get("doc_id_b")
        if src not in doc_index_by_id or tgt not in doc_index_by_id:
            continue
        detail = edge.get("detail") if isinstance(edge.get("detail"), dict) else {}
        etype = edge.get("edge_type") or "citation"
        if etype in {"dismissed_link", "verified_relation"}:
            continue
        src_label = f"[논문 {doc_index_by_id[src]}] {titles_by_doc[src]}"
        tgt_label = f"[논문 {doc_index_by_id[tgt]}] {titles_by_doc[tgt]}"
        if etype == "user_link":
            rel = detail.get("relation") or "related"
            note = (detail.get("note") or "").strip()
            note_part = f" (사용자 메모: {note})" if note else ""
            relation_lines.append(f"- 사용자 연결({rel}): {src_label} -> {tgt_label}{note_part}")
        elif etype == "citation":
            ref_num = detail.get("ref_num")
            ref_part = f" [Ref #{ref_num}]" if ref_num is not None else ""
            relation_lines.append(f"- 인용 관계: {src_label} 이(가) {tgt_label} 을(를) 인용{ref_part}")

    for edge in bib_coupling_edges:
        src = str(edge.get("source") or "").removeprefix("paper:")
        tgt = str(edge.get("target") or "").removeprefix("paper:")
        if src in doc_index_by_id and tgt in doc_index_by_id:
            ref_cnt = edge.get("shared_ref_count", 0)
            relation_lines.append(
                f"- 공통 참고문헌({ref_cnt}편): [논문 {doc_index_by_id[src]}] {titles_by_doc[src]} <-> "
                f"[논문 {doc_index_by_id[tgt]}] {titles_by_doc[tgt]}"
            )

    for edge in axis_edges:
        src = str(edge.get("source") or "").removeprefix("paper:")
        tgt = str(edge.get("target") or "").removeprefix("paper:")
        if src in doc_index_by_id and tgt in doc_index_by_id:
            if edge["type"] == "same_domain":
                lbl = edge.get("shared_domain") or ""
                relation_lines.append(
                    f"- 같은 도메인({lbl}): [논문 {doc_index_by_id[src]}] {titles_by_doc[src]} <-> "
                    f"[논문 {doc_index_by_id[tgt]}] {titles_by_doc[tgt]}"
                )
            elif edge["type"] == "same_method":
                lbl = edge.get("shared_method") or ""
                relation_lines.append(
                    f"- 같은 방법론({lbl}): [논문 {doc_index_by_id[src]}] {titles_by_doc[src]} <-> "
                    f"[논문 {doc_index_by_id[tgt]}] {titles_by_doc[tgt]}"
                )

    for concept_name, linked_doc_ids in docs_by_concept.items():
        if len(linked_doc_ids) >= 2:
            refs = ", ".join(f"논문 {doc_index_by_id[d]}" for d in linked_doc_ids if d in doc_index_by_id)
            relation_lines.append(f"- 공유 개념({concept_name}): {refs}")

    if similar_pairs:
        relation_lines.append("- AI 유사 개념 연결: " + ", ".join(similar_pairs[:12]))

    # 논문별 본문 컨텍스트 예산 배분: 핵심 선택 논문에 더 큰 비중을 두고 관련 논문도 질문 기반으로 발췌한다.
    has_primary_and_related = bool(primary_doc_id and primary_doc_id in doc_index_by_id and len(doc_ids) > 1)
    related_count = max(1, len(doc_ids) - (1 if has_primary_and_related else 0))

    from config import get_graph_provider
    from services.llm_client import OLLAMA_CONTEXT_BUDGET_CHARS
    ollama = get_graph_provider() == "ollama"
    paper_blocks: List[str] = []
    titles_summary: List[str] = []
    turn_evidence: List[dict] = []
    for idx, (doc_id, doc) in enumerate(zip(doc_ids, docs), start=1):
        is_primary = bool(primary_doc_id and doc_id == primary_doc_id)
        role_label = "핵심 선택 논문" if is_primary else "관련 참조 논문"
        title = titles_by_doc[doc_id]
        titles_summary.append(f"- [논문 {idx}] ({role_label}) {title}")

        meta = doc.get("metadata") or {}
        enrich = paper_enrichment.get(doc_id) or {}
        bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
        year = str(bib.get("year") or meta.get("year") or "").strip()
        raw_authors = bib.get("authors") or meta.get("authors")
        authors = (
            ", ".join(str(a).strip() for a in raw_authors[:5] if isinstance(a, str) and a.strip())
            if isinstance(raw_authors, list)
            else (str(raw_authors).strip()[:160] if isinstance(raw_authors, str) else "")
        )

        tag_items = list(iter_tag_records(meta))
        tags_str = ", ".join(f"{item['name']}({item['role']})" for item in tag_items[:8])
        concepts_str = ", ".join(concepts_by_doc.get(doc_id, [])[:12])
        summary_str = (enrich.get("summary") or meta.get("summary") or meta.get("abstract") or "").strip()[:600]

        memo_lines: List[str] = []
        try:
            mirrored = db_get_memos(doc_id)
            data_blob = mirrored.get("data") if isinstance(mirrored, dict) else None
            if isinstance(data_blob, dict):
                for page_key, items in data_blob.items():
                    if not isinstance(items, list):
                        continue
                    for item in items:
                        if not isinstance(item, dict):
                            continue
                        memo_text = _extract_memo_text(item)
                        if not memo_text:
                            continue
                        page_num = _parse_memo_page_number(page_key, item)
                        prefix = f"(p.{page_num}) " if page_num is not None else ""
                        memo_lines.append(f"  * {prefix}{memo_text[:240]}")
                        if len(memo_lines) >= 8:
                            break
                    if len(memo_lines) >= 8:
                        break
        except Exception:
            pass

        figure_lines: List[str] = []
        try:
            pdf_path = get_pdf_path(doc_id)
            if pdf_path:
                cached_imgs = get_cached_images(doc_id, pdf_path) or []
                for img in cached_imgs:
                    if not isinstance(img, dict) or not img.get("label"):
                        continue
                    cap = (img.get("caption") or "").strip()[:180]
                    page_num = img.get("page")
                    page_tag = f" (p.{page_num})" if page_num is not None else ""
                    figure_lines.append(f"  * {img['label']}{page_tag}{': ' + cap if cap else ''}")
                    if len(figure_lines) >= 6:
                        break
        except Exception:
            pass

        if len(doc_ids) == 1:
            doc_budget, doc_max_chunks = 40_000, 14
        elif has_primary_and_related:
            if is_primary:
                doc_budget, doc_max_chunks = 24_000, 10
            else:
                doc_budget = max(5_000, 34_000 // related_count)
                doc_max_chunks = 5
        else:
            doc_budget = max(6_000, GRAPH_TOTAL_CONTEXT_CHARS // len(doc_ids))
            doc_max_chunks = 6
        if ollama:
            # ponytail: Ollama 기본 num_ctx에 맞춘 대략값. 메타데이터 몫은 따로 빼지 않는다.
            doc_budget = OLLAMA_CONTEXT_BUDGET_CHARS // len(doc_ids)

        # 질문마다 달라지는 본문 발췌는 system이 아니라 이번 질문에 붙인다(stream_chat turn_evidence).
        # 그래야 system이 고정되어 캐시되고, CLI 세션도 2번째 질문부터 새 발췌를 받는다.
        if await asyncio.to_thread(ensure_session, doc_id):
            session_obj = sessions.get(doc_id) or {}
            pages = session_obj.get("pages") or []
            if pages:
                ctx = retrieve_context(
                    doc_id,
                    pages,
                    latest_question,
                    budget=doc_budget,
                    max_chunks=doc_max_chunks,
                    content_revision=int(session_obj.get("content_revision") or 1),
                )
                turn_evidence += [
                    {**item, "section": f"[논문 {idx}] {item['section']}".strip()} for item in ctx.evidence
                ]

        meta_lines = [f"===== [논문 {idx}] ({role_label}) {title} ====="]
        if year or authors:
            meta_lines.append(f"서지 정보: {' · '.join(x for x in (year, authors) if x)}")
        if tags_str:
            meta_lines.append(f"연구 태그: {tags_str}")
        if concepts_str:
            meta_lines.append(f"추출된 핵심 개념: {concepts_str}")
        if summary_str:
            meta_lines.append(f"요약: {summary_str}")
        if memo_lines:
            meta_lines.append("사용자 메모:\n" + "\n".join(memo_lines))
        if figure_lines:
            meta_lines.append("주요 Figure/Table:\n" + "\n".join(figure_lines))
        paper_blocks.append("\n".join(meta_lines))

    focus_desc = "전체 Research Graph"
    if data.node_label or data.node_type:
        focus_desc = f"{data.node_type or 'node'}: {data.node_label or node_id or ''}".strip()
    elif primary_doc_id and primary_doc_id in titles_by_doc:
        focus_desc = f"paper: {titles_by_doc[primary_doc_id]}"

    relations_block = "\n".join(relation_lines) if relation_lines else "- 현재 참조 논문들 사이에 기록된 직접 연결이 없습니다."
    ui_focus_block = ""
    if data.graph_context and data.graph_context.strip():
        ui_focus_block = (
            "\n\n[현재 그래프 UI 포커스 참고 정보 (보조 메타데이터)]\n"
            f"<ui-graph-focus>\n{data.graph_context.strip()[:4000]}\n</ui-graph-focus>"
        )

    system_prompt = f"""당신은 사용자의 개인 Research Graph(논문 지식 그래프)를 기반으로 연구 질문에 답하는 학술 어시스턴트입니다.
사용자는 현재 Research Graph에서 [{focus_desc}] 노드를 보고 있으며, 아래에 해당 논문과 연결된 관련 논문들의 개념·태그·메모·Figure·인용/사용자 연결 관계가 제공됩니다.
질문과 관련된 논문 본문 발췌는 매 질문과 함께 [E:id] Page N · [논문 N] 형식의 블록으로 제공됩니다.

[참조 중인 논문 목록]
{chr(10).join(titles_summary)}

[그래프 관계 및 연결 구조]
{relations_block}{ui_focus_block}

[논문별 상세 데이터]
{chr(10).join(paper_blocks)}

[답변 가이드라인]
1. 제공된 핵심 논문, 관련 논문, 그래프 관계(인용/사용자 연결/공유 주제/공유 개념), 사용자 메모, Figure 캡션을 적극 종합해 답변하세요.
2. 사실을 서술하거나 비교할 때는 반드시 어느 논문·데이터 출처인지 명확히 밝히세요(예: **[논문 1] 제목** p.3, 사용자 메모 p.3, 인용 관계 등). [E:...] 표시는 답변에 쓰지 마세요.
3. 핵심 선택 논문을 중심으로 관련 논문들과의 차이점·연결성·선행 배경을 직관적으로 연결해 설명하세요.
4. 제공된 컨텍스트에 없는 내용은 추측하지 말고 없다고 명시한 뒤, 필요 시 일반 학술 지식으로 보충함을 구분해 안내하세요.
5. 사용자가 질문한 언어(한국어 질문이면 한국어, 영어 질문이면 영어)로 답변하고, 수식은 LaTeX($...$, $$...$$)로 표기하세요.
"""

    graph_session_id = _build_graph_chat_session_id(
        current_user, node_id, doc_ids, thread_id=data.thread_id
    )
    history_messages = [{"role": msg.role, "content": msg.content} for msg in data.messages]

    async def event_generator():
        yield " "
        try:
            async for token in stream_chat(
                system_prompt,
                history_messages,
                session_id=graph_session_id,
                config_group="graph",
                turn_evidence=turn_evidence,
            ):
                yield token
        except Exception as e:
            yield f"\n[오류 발생: {str(e)}]"

    return StreamingResponse(
        event_generator(),
        media_type="text/plain",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


# 아래 두 엔드포인트(/chat/compare/*)는 "/chat/{session_id}/history"보다
# 반드시 먼저 등록해야 한다 - 그렇지 않으면 "compare"가 session_id 경로
# 파라미터로 잡아먹혀 이 라우트에 절대 도달하지 못한다.
@router.post("/chat/compare/stream")
async def chat_compare_stream(data: CompareChatRequest, current_user: str = Depends(get_current_user)):
    """여러 논문을 함께 컨텍스트로 제공해, 논문 간 비교/종합 질문에 답하는
    스트리밍 채팅입니다.
    """
    doc_ids = _dedupe_preserve_order(data.doc_ids)
    if len(doc_ids) < MIN_COMPARE_DOCS or len(doc_ids) > MAX_COMPARE_DOCS:
        raise HTTPException(
            status_code=400,
            detail=f"비교 채팅은 논문을 {MIN_COMPARE_DOCS}~{MAX_COMPARE_DOCS}편 선택해야 합니다.",
        )

    docs = require_owned_documents(doc_ids, current_user)
    from services.processing_policy import ensure_documents_processing_allowed
    ensure_documents_processing_allowed(docs, "chat")
    enforce_rate_limit("chat", current_user)

    per_doc_budget = COMPARE_TOTAL_CONTEXT_CHARS // len(doc_ids)
    paper_blocks = []
    titles = []
    for idx, (doc_id, doc) in enumerate(zip(doc_ids, docs), start=1):
        if not await asyncio.to_thread(ensure_session, doc_id):
            raise HTTPException(status_code=404, detail=f"'{doc.get('filename')}' 문서를 불러올 수 없습니다.")

        title = (doc.get("metadata") or {}).get("title") or doc.get("filename", "제목 없음")
        titles.append(title)

        pages = sessions[doc_id].get("pages", [])
        paper_text = ""
        for p in pages:
            page_text = (p.get("text", "") or "").strip()
            if page_text:
                paper_text += f"\n\n--- Page {p.get('page_num', 0)} ---\n{page_text}"
        if len(paper_text) > per_doc_budget:
            paper_text = paper_text[:per_doc_budget] + "\n\n[이하 본문 생략]"

        paper_blocks.append(f"\n\n===== 논문 {idx}: {title} =====\n{paper_text}")

    compare_id = _build_compare_id(doc_ids)
    db_upsert_compare_session(compare_id, current_user, doc_ids)
    titles_list = "\n".join(f"- 논문 {i}: {t}" for i, t in enumerate(titles, start=1))
    combined_context = "".join(paper_blocks)

    system_prompt = f"""당신은 여러 학술 논문을 비교 분석하는 세계 최고 권위 전문가(Expert Assistant)입니다.
아래에 서로 다른 {len(doc_ids)}편의 논문 본문이 순서대로 제공됩니다.

[비교 대상 논문 목록]
{titles_list}

[논문 본문 컨텍스트]
{combined_context}

[답변 가이드라인]
1. 여러 논문에 걸친 질문에는 반드시 "논문 1", "논문 2"처럼 번호로 어느 논문의 내용인지 명시하며 비교/대조하세요.
2. 제공된 논문 본문에 없는 내용이라면 그렇게 명시하고, 일반적인 AI 지식으로 부가 설명을 덧붙이세요.
3. 한국어로 답변하되, 전문 학술 용어는 원어와 번역을 함께 병기하세요(예: 심층 학습(Deep Learning)).
4. 수식이나 기호가 포함된 경우 Markdown 수식(LaTeX: $ 또는 $$) 형식으로 명확히 표현하세요.
5. 친절하고 신뢰감 있는 학술 전문가 톤앤매너로 답변하세요.
"""

    history_messages = [{"role": msg.role, "content": msg.content} for msg in data.messages]

    question_chat_id = None
    if data.messages:
        latest_msg = data.messages[-1]
        question_chat_id = db_save_chat_message(compare_id, latest_msg.role, latest_msg.content)

    async def event_generator():
        yield " "
        full_response = []
        try:
            async for token in stream_chat(system_prompt, history_messages, session_id=compare_id):
                full_response.append(token)
                yield token

            assistant_content = "".join(full_response).strip()
            if assistant_content:
                db_save_chat_message(compare_id, "assistant", assistant_content)
                if question_chat_id is not None:
                    from services.knowledge_graph import sync_question_for_graph
                    asyncio.create_task(
                        sync_question_for_graph(question_chat_id, compare_id, latest_msg.content)
                    )
        except Exception as e:
            yield f"\n[오류 발생: {str(e)}]"

    return StreamingResponse(
        event_generator(),
        media_type="text/plain",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        }
    )


@router.get("/chat/compare/history")
async def get_compare_chat_history(doc_ids: str, current_user: str = Depends(get_current_user)):
    """콤마로 구분된 문서 ID 조합에 대한 비교 채팅 히스토리를 반환합니다."""
    ids = _dedupe_preserve_order([d.strip() for d in doc_ids.split(",") if d.strip()])
    if len(ids) < MIN_COMPARE_DOCS or len(ids) > MAX_COMPARE_DOCS:
        raise HTTPException(
            status_code=400,
            detail=f"비교 채팅은 논문을 {MIN_COMPARE_DOCS}~{MAX_COMPARE_DOCS}편 선택해야 합니다.",
        )
    require_owned_documents(ids, current_user)
    compare_id = _build_compare_id(ids)
    history = db_get_chat_history(compare_id)
    return {"history": history, "compare_id": compare_id}


@router.get("/chat/sessions")
async def get_chat_sessions(document_mode: Optional[str] = None, current_user: str = Depends(get_current_user)):
    """현재 사용자가 AI 어시스턴트(단일 논문) 기능으로 나눈 채팅 세션 목록을
    최근 대화 순으로 반환합니다."""
    sessions = db_list_assistant_chat_sessions(current_user, document_mode=document_mode)
    return {"sessions": sessions}


@router.get("/chat/compare-sessions")
async def get_compare_chat_sessions(current_user: str = Depends(get_current_user)):
    """현재 사용자가 논문 비교 기능으로 나눈 채팅 세션 목록을 최근 대화 순으로
    반환합니다."""
    sessions = db_list_compare_chat_sessions(current_user)
    return {"sessions": sessions}


@router.get("/chat/{session_id}/history")
async def get_chat_history(session_id: str, current_user: str = Depends(get_current_user)):
    """특정 문서의 이전 채팅 히스토리를 반환합니다."""
    owner = sessions.get(session_id)
    if owner:
        if owner.get('username') != current_user:
            raise HTTPException(status_code=404, detail="세션을 찾을 수 없습니다.")
    else:
        require_owned_document(session_id, current_user)
    history = db_get_chat_history(session_id, include_revision=True)
    return {"history": history}
