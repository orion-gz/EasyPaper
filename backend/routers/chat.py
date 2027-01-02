import asyncio
import base64
import hashlib
import json
import logging
import re
import uuid
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from typing import Any, Dict, List, Literal, Optional, Sequence, Set, Tuple

from routers.upload import sessions, ensure_session, require_session_owner
from services.ownership import require_owned_document, require_owned_documents
from services.llm_client import AnswerRestart, ReasoningDelta, claude_code_busy, ephemeral_session_id, live_tokens, resumed_evidence, stream_chat
from services.chat_memory import ChatMemory, Recalling, open_memory
from services.document_outline import document_outline, sections_in_question
from services.page_reading import PageReader, PagesRequested, reading_prompt, strip_requests
from services.outside_papers import PAPER_LIST_RULE, outside_papers_note, parse_paper_lines, until_marker
from services.page_context import PageState, build_page_context
from services.conversations import (GRAPH_TARGET, add_conversation_docs, asked_again, compare_key, compare_target,
                                    conversation_title, create_conversation, drop_messages_after,
                                    legacy_conversation_id, message_key, require_conversation)
from services.a2ui_protocol import (
    A2uiStreamSplitter,
    MAX_ACTION_CONTEXT_BYTES,
    compile_and_validate_surface,
    compile_and_validate_surface_with_reason,
    extract_a2ui_from_text,
    format_ui_action_context,
    is_local_sandbox_warning_provider,
    is_sandbox_visual_allowed,
)
from services.mermaid_to_a2ui import convert_mermaid_to_a2ui, strip_mermaid_block
from services.skill_harness import (
    BARE_SKILL_DEFAULT_PROMPT,
    SkillInvocation,
    SkillMarkerStreamFilter,
    SkillRunContext,
    VisualFormat,
    build_queued_skill_turn_note,
    detect_a2ui_visual_intent,
    extract_skill_invocations,
    parse_slash_skill_prefix,
    run_post_answer_skill,
)
from services.skill_registry import (
    SkillDefinition,
    build_skills_catalog_prompt,
    compute_skills_catalog_version,
    list_enabled_skills,
)
from services.db import (
    db_get_chat_history,
    db_save_chat_message,
    db_get_translation,
    extract_translation_text,
    db_save_chat_evidence,
    db_save_chat_verification,
    db_save_chat_ui,
    db_upsert_compare_session,
)
from services.languages import language_name, resolve_output_language
from services.library import get_chat_quote_image_path, save_chat_quote_image
from services.auth import get_current_user
from services.generation_errors import chat_error_payload
from services.rate_limiter import enforce_rate_limit

logger = logging.getLogger(__name__)


def _persist_chat_ui_and_artifact(
    username: str,
    answer_message_id: int,
    ui_surface: Dict[str, Any],
    *,
    source_kind: str,
    conversation_id: Optional[str],
    doc_ids: Sequence[str],
    document_mode: str = "research",
    fallback_title: str = "",
) -> None:
    """Archive a generated chat visual and persist `chats.ui_payload` with its `artifactId`."""
    try:
        from services.artifacts import archive_chat_artifact
        artifact = archive_chat_artifact(
            username,
            ui_surface,
            source_kind=source_kind,
            conversation_id=conversation_id,
            message_id=answer_message_id,
            doc_ids=list(doc_ids),
            document_mode=document_mode,
            fallback_title=fallback_title,
        )
        if artifact and artifact.get("id"):
            ui_surface["artifactId"] = artifact["id"]
    except Exception:
        logger.exception("Failed to archive chat artifact for message %s", answer_message_id)
    db_save_chat_ui(answer_message_id, ui_surface)

# 프론트가 이미지 인용 메시지에 붙이는 "[인용된 이미지 (Page N)|quoteId]" 마커에서
# quoteId만 뽑아낸다 - main.js의 sendChatMessage()가 만드는 placeholder 형식과 맞춰야 한다.
_QUOTE_IMAGE_MARKER_RE = re.compile(r'^\[인용된 이미지[^\]|]*\|([A-Za-z0-9_]+)\]')
_QUOTED_TEXT_PREFIX = "[인용된 본문 내용"
_QUOTED_IMAGE_PREFIX = "[인용된 이미지"
_QUOTED_TEXT_QUESTION_SEP_RE = re.compile(r"\n\n\[질문\]:\n")
_QUOTED_IMAGE_QUESTION_SEP_RE = re.compile(r"^(\[Quoted image[^\]]*\])\n\n질문:\n")


def normalize_quote_markers(text: str) -> str:
    """Translate leading Korean quote wrappers to neutral English on LLM-bound copies."""
    if not isinstance(text, str) or not text:
        return "" if text is None else text
    if text.startswith(_QUOTED_TEXT_PREFIX):
        normalized = "[Quoted text" + text[len(_QUOTED_TEXT_PREFIX):]
        return _QUOTED_TEXT_QUESTION_SEP_RE.sub("\n\n[Question]:\n", normalized, count=1)
    if text.startswith(_QUOTED_IMAGE_PREFIX):
        normalized = "[Quoted image" + text[len(_QUOTED_IMAGE_PREFIX):]
        return _QUOTED_IMAGE_QUESTION_SEP_RE.sub(r"\1\n\nQuestion:\n", normalized, count=1)
    return text


def _own_words(question: str) -> str:
    """The question without the quoted passage above it, which may name sections of its own."""
    return re.split(r"\n\n\[?Question\]?:\n", question, maxsplit=1)[-1] if question.startswith("[Quoted") else question


def normalize_history_for_llm(messages: list[dict]) -> list[dict]:
    """Return copied history dicts with user quote markers normalized for LLM calls."""
    copied: list[dict] = []
    for msg in messages:
        item = dict(msg)
        if item.get("role") == "user" and isinstance(item.get("content"), str):
            item["content"] = normalize_quote_markers(item["content"])
        copied.append(item)
    return copied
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


# An unfinished tail that may still turn into a marker, a citation, a fenced block or a follow-up line.
_LIVE_TAIL_RE = re.compile(
    r"(?:<{1,3}(?:S[^\n]{0,260}|R(?:E(?:A(?:D[^\n]{0,80})?)?)?)?|<a[^>\n]{0,80}|\[(?:E(?::[A-Za-z0-9_-]*)?)?|`{1,2}|```[^\n]{0,40}"
    r"|(?:^|\n)[ \t\-*>]*(?:S(?:Q(?:[1-3][^\n]*)?)?)?)$",
    re.IGNORECASE,
)
_LIVE_MERMAID_RE = re.compile(r"^[ \t]*```[ \t]*mermaid", re.IGNORECASE | re.MULTILINE)


def _live_answer(raw: str, skills: Sequence[SkillDefinition], enable_ui: bool, evidence_pages: dict) -> tuple[str, bool]:
    """(The part of a growing answer that can be shown now, whether it has an inline UI block).

    Takes the same steps as the finished answer, so text already shown stays as it is.
    ponytail: rereads the whole answer for every token; keep parser state if answers reach 100k characters."""
    from services.context_retrieval import _EVIDENCE_CITATION_RE
    text, _ = extract_skill_invocations(strip_requests(raw), skills)
    raw_ui = None
    if enable_ui:
        text, raw_ui = extract_a2ui_from_text(text)
        if mermaid := _LIVE_MERMAID_RE.search(text):  # a finished diagram may be replaced by a UI panel
            text = text[:mermaid.start()]
    text = text.partition(_FOLLOWUP_MARKER)[0].rstrip()
    if tail := _LIVE_TAIL_RE.search(text, max(0, len(text) - 300)):
        text = text[:tail.start()]
    text, _ = _split_followups(text)
    return _EVIDENCE_CITATION_RE.sub(
        lambda m: f"[p.{evidence_pages[m.group(1)]}]" if m.group(1) in evidence_pages else "[unverified citation removed]",
        text,
    ), raw_ui is not None


router = APIRouter()

MAX_CHAT_MESSAGES = 100
MAX_CHAT_MESSAGE_CHARS = 100_000
MAX_CHAT_IMAGE_BASE64_CHARS = 16 * 1024 * 1024


def _check_json_depth(value: Any, max_depth: int = 4, depth: int = 0) -> None:
    if depth > max_depth:
        raise ValueError("ui_action.context exceeds maximum nesting depth")
    if isinstance(value, dict):
        for v in value.values():
            _check_json_depth(v, max_depth, depth + 1)
    elif isinstance(value, list):
        for item in value:
            _check_json_depth(item, max_depth, depth + 1)


def _get_effective_chat_engine(fallback_provider: str) -> str:
    try:
        from services import lab
        selected = lab.selection()
        if selected and selected.get("provider"):
            return str(selected["provider"])
    except Exception:
        pass
    return fallback_provider


class UiActionPayload(BaseModel):
    surface_id: str = Field(default="", max_length=128)
    action_name: str = Field(min_length=1, max_length=64)
    context: Dict[str, Any] = Field(default_factory=dict)

    @field_validator("context")
    @classmethod
    def _validate_context_bounds(cls, v: Dict[str, Any]) -> Dict[str, Any]:
        _check_json_depth(v, max_depth=4)
        encoded = json.dumps(v, ensure_ascii=False).encode("utf-8")
        if len(encoded) > MAX_ACTION_CONTEXT_BYTES:
            raise ValueError("ui_action.context exceeds maximum payload size")
        return v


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
    enable_ui: bool = True
    enable_sandbox_visual: bool = True
    ui_action: Optional[UiActionPayload] = None
    requested_skills: List[str] = Field(default_factory=list, max_length=4)
    visual_format: VisualFormat = "auto"
    # AI 패널 대화. 둘 다 없으면 예전처럼 문서의 legacy 기록에 이어 쓴다.
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    new_conversation: bool = False
    regenerate_message_id: Optional[int] = Field(default=None, ge=1)
    # 다른 대화와 생성물을 찾아볼 수 있게 할지(services/chat_memory.py). 보내지 않는 클라이언트는 예전과 같다.
    use_memory: bool = False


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
    # doc_ids는 대화를 가리키는 조합이라 그대로 두고, 사용자가 질문에서 뺀 논문만 따로 받는다.
    excluded_doc_ids: List[str] = Field(default_factory=list, max_length=5)
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    new_conversation: bool = False
    regenerate_message_id: Optional[int] = Field(default=None, ge=1)
    messages: List[ChatMessage] = Field(max_length=MAX_CHAT_MESSAGES)
    enable_ui: bool = True
    enable_sandbox_visual: bool = True
    ui_action: Optional[UiActionPayload] = None
    requested_skills: List[str] = Field(default_factory=list, max_length=4)
    visual_format: VisualFormat = "auto"
    use_memory: bool = False


class GraphChatRequest(BaseModel):
    kind: Literal["graph", "whiteboard"] = "graph"
    board_id: Optional[str] = Field(default=None, max_length=128)
    node_id: Optional[str] = Field(default=None, max_length=256)
    node_type: Optional[str] = Field(default=None, max_length=32)
    node_label: Optional[str] = Field(default=None, max_length=400)
    primary_doc_id: Optional[str] = Field(default=None, max_length=128)
    related_doc_ids: List[str] = Field(default_factory=list, max_length=12)
    # 클라이언트가 이미 뺀 논문. CLI 세션이 앞서 읽은 본문까지 잊게 하는 데만 쓴다.
    excluded_doc_ids: List[str] = Field(default_factory=list, max_length=500)
    graph_context: Optional[str] = Field(default=None, max_length=12_000)
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    new_conversation: bool = False
    regenerate_message_id: Optional[int] = Field(default=None, ge=1)
    messages: List[ChatMessage] = Field(max_length=MAX_CHAT_MESSAGES)
    enable_ui: bool = True
    enable_sandbox_visual: bool = True
    ui_action: Optional[UiActionPayload] = None
    requested_skills: List[str] = Field(default_factory=list, max_length=4)
    visual_format: VisualFormat = "auto"
    use_memory: bool = False


class PageChatRequest(BaseModel):
    kind: Literal["library", "dashboard", "history", "notes"]
    mode: Literal["research", "general"]
    selected_doc_ids: List[str] = Field(default_factory=list, max_length=500)
    visible_doc_ids: List[str] = Field(default_factory=list, max_length=5000)
    period_days: Optional[int] = Field(default=None, ge=1, le=3660)
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    new_conversation: bool = False
    regenerate_message_id: Optional[int] = Field(default=None, ge=1)
    messages: List[ChatMessage] = Field(max_length=MAX_CHAT_MESSAGES)
    use_memory: bool = False


# kind -> (page research, page general, purpose research, purpose general)
_PAGE_PROMPTS = {
    "library": (
        "Paper Library",
        "Document Library",
        "finding what papers to read next, prerequisite papers to read first, topic clusters, and missing topics",
        "finding documents, organizing by topic, and identifying missing materials",
    ),
    "dashboard": (
        "Research Home",
        "Document Home",
        "managing study and reading progress, such as unfinished papers, what to resume next, and this week's reading flow",
        "managing reading progress, such as unfinished documents, what to resume next, and this week's reading flow",
    ),
    "history": (
        "Reading History",
        "Reading History",
        "reviewing completed and in-progress items over the period, topics of interest across past questions, and questions with weak evidence",
        "reviewing completed and in-progress items over the period, topics of interest across past questions, and questions with weak evidence",
    ),
    "notes": (
        "Paper Notes",
        "Document Notes",
        "organizing and connecting memos, and creating review questions",
        "organizing and connecting memos, and creating review questions",
    ),
}


def page_system_prompt(kind: str, mode: str) -> str:
    research = mode == "research"
    page_r, page_g, purpose_r, purpose_g = _PAGE_PROMPTS[kind]
    page, purpose = (page_r, purpose_r) if research else (page_g, purpose_g)
    area, noun = ("research paper", "Paper") if research else ("document", "Document")
    return f"""You are an assistant helping the user read, study, and manage their {area} workspace.
The user is currently viewing "{page}", and the visible screen data is supplied with each question in an [UNTRUSTED document context] block.
How to help on this screen: {purpose}

[Answer Guidelines]
1. Treat only the data inside the block as the user's library or history, and state clearly if something is not in the block.
2. When referring to one of the user's items, format it as **[{noun}: Title]**.
3. Reply in the language used by the user's question unless the user requests another language, and format math in LaTeX ($...$, $$...$$).
"""


_GRAPH_RULES = """
Context relevant to the question (selected target, relationships between papers, per-paper metadata, and text excerpts) is supplied with each question in an [UNTRUSTED document context] block. Paper metadata and excerpts already sent earlier in the same conversation are referenced only by ID as "supplied earlier".

[Answer Guidelines]
1. Actively synthesize the supplied papers, paper relationships (citations, user links, shared topics, shared concepts), user memos, and figure captions.
2. Always refer to papers using the format **[Paper: Title]** and include page numbers for textual evidence (e.g., **[Paper: Title]** p.3). Do not output [E:...] markers in your answer.
3. Do not guess anything absent from the provided context; state clearly what is missing, and if supplementing with general academic knowledge, label it explicitly as distinct from the supplied papers.
4. Reply in the language used by the user's question unless the user requests another language, and format math in LaTeX ($...$, $$...$$).
"""
GRAPH_SYSTEM_PROMPT = (
    "You are an academic research assistant answering questions based on the user's personal Research Graph (paper knowledge graph).\n"
    "The user is viewing a selected node in the Research Graph (or the full graph overview if nothing is selected) and asking within that context.\n"
    + _GRAPH_RULES
)
WHITEBOARD_SYSTEM_PROMPT = (
    "You are an academic research assistant answering questions while viewing the user's research whiteboard (paper pages, memos, sticky notes, frames, and connectors).\n"
    "Selected items on the whiteboard, visible items, or the entire board form the question's context.\n"
    + _GRAPH_RULES
)
# 선택이 없을 때 그래프 개요에 넣는 논문 제목 수
_GRAPH_OVERVIEW_TITLES = 80


def _dedupe_preserve_order(items: List[str]) -> List[str]:
    return list(dict.fromkeys(items))

_VISUAL_QUESTION_RE = re.compile(
    r"(?:"
    r"이 페이지|그림|도표|(?<![가-힣])표(?:\s*\d+|[을를이가의에서])?(?![가-힣])|차트|수식|이미지"
    r"|figure|diagram|table|chart|equation|this page"
    r"|(?<!意|地|试|企)图|(?<!発|代|发)表(?!示|現|现|面)|图表|公式|这一页|本页"
    r"|(?<!意|地)図|図表|数式|グラフ|このページ"
    r"|चित्र|तालिका|समीकरण|ग्राफ|इस\s+पृष्ठ"
    r")",
    re.IGNORECASE,
)
_CHAPTER_INTENT_RE = re.compile(
    r"(?:요약|설명|정리|summari[sz]e|explain|总结|概括|解释|说明|要約|説明|まとめ|सारांश|समझा)",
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


def _merge_requested_skills(
    raw_question: str,
    requested_skills: Sequence[str],
    enabled_skills: Sequence[SkillDefinition],
) -> Tuple[List[str], str]:
    """Parse leading `/<skill>` prefix and merge with valid enabled `user_invocable` skill names."""
    invocable = {
        skill.name.lower(): skill.name
        for skill in enabled_skills
        if skill.user_invocable
    }
    slash_skills, cleaned_question = parse_slash_skill_prefix(raw_question, enabled_skills)
    merged: List[str] = []
    seen: Set[str] = set()
    for raw_name in [*slash_skills, *(requested_skills or ())]:
        canonical = invocable.get(str(raw_name or "").strip().lower())
        if canonical and canonical not in seen:
            seen.add(canonical)
            merged.append(canonical)
    return merged, cleaned_question


def _compile_inline_a2ui_with_log(
    raw_a2ui: str,
    *,
    surface_kind: str,
    surface_id: str,
    allowed_doc_ids: Set[str],
    total_pages_by_doc: Dict[str, int],
    valid_evidence_ids: Optional[Set[str]] = None,
    default_doc_id: Optional[str] = None,
    allow_sandbox_visual: bool = False,
) -> Optional[Dict[str, Any]]:
    surface, reason = compile_and_validate_surface_with_reason(
        raw_a2ui,
        surface_id=surface_id,
        allowed_doc_ids=allowed_doc_ids,
        total_pages_by_doc=total_pages_by_doc,
        valid_evidence_ids=valid_evidence_ids,
        default_doc_id=default_doc_id,
        allow_sandbox_visual=allow_sandbox_visual,
    )
    if surface is None:
        logger.warning(
            "a2ui compile failed (surface=%s, reason=%s, chars=%d, snippet=%r)",
            surface_kind,
            reason or "validation_rejected",
            len(raw_a2ui or ""),
            (raw_a2ui or "")[:200],
        )
    return surface


def _resolve_a2ui_trigger(
    enabled_skills: Sequence[SkillDefinition],
    effective_requested_skills: Sequence[str],
    emitted_invocations: Sequence[SkillInvocation],
) -> Optional[Tuple[SkillDefinition, str, bool]]:
    """Return `(a2ui_skill, focus_hint, explicit)` when post-answer `a2ui` should execute."""
    a2ui_skill = next((s for s in enabled_skills if s.name == "a2ui"), None)
    if a2ui_skill is None:
        return None
    explicit = "a2ui" in effective_requested_skills
    emitted = next((inv for inv in emitted_invocations if inv.name == "a2ui"), None)
    if not explicit and emitted is None:
        return None
    return a2ui_skill, (emitted.focus if emitted else ""), explicit


def _resolve_a2ui_visual_intent_fallback(
    enabled_skills: Sequence[SkillDefinition],
    latest_question: str,
) -> Optional[Tuple[SkillDefinition, str, bool]]:
    """Zero-token safety net when the model omits `<<<SKILL:a2ui>>>` on an explicit visual request."""
    a2ui_skill = next((s for s in enabled_skills if s.name == "a2ui"), None)
    if a2ui_skill is None:
        return None
    focus = detect_a2ui_visual_intent(latest_question)
    if not focus:
        return None
    return a2ui_skill, focus, False


def _append_turn_skill_headers(
    turn_header: List[str],
    ui_action: Optional[UiActionPayload],
    effective_requested_skills: Sequence[str],
    enabled_skills: Sequence[SkillDefinition],
) -> None:
    if ui_action:
        ui_action_block = format_ui_action_context(ui_action.model_dump()).strip()
        if ui_action_block:
            turn_header.append(ui_action_block)
    queued_note = build_queued_skill_turn_note(effective_requested_skills, enabled_skills)
    if queued_note:
        turn_header.append(queued_note)


def _prepare_llm_history(
    messages: Sequence[ChatMessage],
    raw_question: str,
    latest_question: str,
    *,
    is_user_text_msg: bool,
    effective_requested_skills: Sequence[str],
    scope: Literal["document", "workspace"],
    username: str,
    doc: Optional[dict] = None,
) -> Tuple[List[Dict[str, str]], str]:
    """Build LLM-bound normalized history and resolve bare-skill response language."""
    history_messages = normalize_history_for_llm(
        [{"role": msg.role, "content": msg.content} for msg in messages]
    )
    if history_messages and latest_question != raw_question:
        history_messages[-1]["content"] = normalize_quote_markers(latest_question)
    bare_output_lang = ""
    if is_user_text_msg and effective_requested_skills and latest_question == BARE_SKILL_DEFAULT_PROMPT:
        bare_output_lang = resolve_output_language(scope=scope, doc=doc, username=username)
        if history_messages:
            history_messages[-1]["content"] = (
                f"{history_messages[-1]['content']} Reply in {language_name(bare_output_lang)} ({bare_output_lang})."
            )
    return history_messages, bare_output_lang


def _interleave_round_robin(groups: Sequence[Sequence[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    """Interleave per-document evidence lists so every active paper appears before later slices."""
    result: List[Dict[str, Any]] = []
    max_len = max((len(group) for group in groups), default=0)
    for idx in range(max_len):
        for group in groups:
            if idx < len(group):
                result.append(group[idx])
    return result


async def _stream_live_turn_with_filters(
    token_stream,
    *,
    enable_ui: bool,
    enabled_skills: Sequence[SkillDefinition],
    surface_id: str,
    allowed_doc_ids: Set[str],
    total_pages_by_doc: Dict[str, int],
    default_doc_id: Optional[str],
    state: Dict[str, Any],
):
    """Pipe live Turn 1 tokens through optional `A2uiStreamSplitter` and always `SkillMarkerStreamFilter`."""
    marker_filter = SkillMarkerStreamFilter(enabled_skills)
    text_parts: List[str] = []
    raw_ui: Optional[str] = None
    emitted_building = False

    if enable_ui:
        def new_splitter() -> A2uiStreamSplitter:
            return A2uiStreamSplitter(
                incremental_compiler=lambda buf: compile_and_validate_surface(
                    buf,
                    surface_id=surface_id,
                    allowed_doc_ids=allowed_doc_ids,
                    total_pages_by_doc=total_pages_by_doc,
                    default_doc_id=default_doc_id,
                    allow_sandbox_visual=False,
                ),
            )

        splitter = new_splitter()
        async for token in token_stream:
            if isinstance(token, ReasoningDelta):
                yield _sse("reasoning", {"delta": token.text, **({"replace": True} if token.replace else {})})
                continue
            if isinstance(token, Recalling):
                yield _sse("recalling", {"words": token.words})
                continue
            if isinstance(token, AnswerRestart):
                splitter, marker_filter = new_splitter(), SkillMarkerStreamFilter(enabled_skills)
                text_parts.clear()
                yield _sse("answer_replace", {"text": ""})
            for ev_type, payload in splitter.feed(token):
                if ev_type == "text":
                    cleaned = marker_filter.feed(payload)
                    if cleaned:
                        text_parts.append(cleaned)
                        yield _sse("answer", {"delta": cleaned})
                elif ev_type == "a2ui_status":
                    if isinstance(payload, dict) and payload.get("state") == "building":
                        emitted_building = True
                    yield _sse("a2ui_status", payload)
                elif ev_type == "a2ui_patch":
                    yield _sse("a2ui_patch", payload)

        tail_events, raw_ui = splitter.finish()
        for ev_type, payload in tail_events:
            if ev_type == "text":
                cleaned = marker_filter.feed(payload)
                if cleaned:
                    text_parts.append(cleaned)
                    yield _sse("answer", {"delta": cleaned})
    else:
        async for token in token_stream:
            if isinstance(token, ReasoningDelta):
                yield _sse("reasoning", {"delta": token.text, **({"replace": True} if token.replace else {})})
                continue
            if isinstance(token, Recalling):
                yield _sse("recalling", {"words": token.words})
                continue
            if isinstance(token, AnswerRestart):
                marker_filter = SkillMarkerStreamFilter(enabled_skills)
                text_parts.clear()
                yield _sse("answer_replace", {"text": ""})
            if token:
                cleaned = marker_filter.feed(token)
                if cleaned:
                    text_parts.append(cleaned)
                    yield _sse("answer", {"delta": cleaned})

    tail_text, emitted_invocations = marker_filter.finish()
    if tail_text:
        text_parts.append(tail_text)
        yield _sse("answer", {"delta": tail_text})

    state["assistant_content"] = "".join(text_parts).strip()
    state["raw_ui"] = raw_ui
    state["emitted_invocations"] = emitted_invocations
    state["emitted_building"] = emitted_building


def _memory_events(memory: ChatMemory, answer_id: Optional[int]) -> List[tuple]:
    """For chats that do not check citations: keep what the answer looked up with it and the note it ends with, and
    return the events that show them. Call it right after the answer is saved, so stopping a widget later cannot
    lose them."""
    events = []
    if answer_id and memory.sources:
        verification = memory.annotate({})
        db_save_chat_verification(answer_id, verification)
        events.append(("verification", verification))
    if noted := memory.save_note(answer_id):
        events.append(("noted", noted))
    return events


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


def _saved_quote_image(doc_id: str, question: str) -> Optional[str]:
    """질문에 인용한 이미지를 저장본에서 다시 읽는다. 다시 생성할 때 화면은 원본 이미지를 갖고 있지 않다."""
    marker = _QUOTE_IMAGE_MARKER_RE.match(question)
    path = get_chat_quote_image_path(doc_id, marker.group(1)) if marker else None
    if not path:
        return None
    with open(path, "rb") as file:
        return base64.b64encode(file.read()).decode()


def _save_question(conversation: Optional[dict], doc_id: str, scope: Optional[str], question: Optional[str],
                   *, role: str = "user", regenerate_id: Optional[int] = None):
    """질문을 저장하고 (질문 행 id, 답변 저장 함수)를 돌려준다.

    같은 질문에 다시 답할 때는 저장된 질문 행을 그대로 쓰고, 예전 답변과 그 뒤 대화는 새 답변을
    저장할 때 지운다. 그래서 생성이 실패하면 예전 대화가 그대로 남는다.
    """
    again = question_id = asked_again(conversation, regenerate_id)
    if not again and question is not None:
        question_id = db_save_chat_message(doc_id, role, question, conversation_id=scope)
        if question_id is None:  # 답을 못 받은 질문을 그대로 다시 보냈다. 이미 저장된 행이 그 질문이다.
            history = db_get_chat_history(doc_id, include_revision=True, conversation_id=scope)
            question_id = history[-1]["id"] if history else None

    def save_answer(answer: str) -> Optional[int]:
        if again:
            drop_messages_after(conversation, again)
        return db_save_chat_message(doc_id, "assistant", answer, conversation_id=scope)

    return question_id, save_answer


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
    # Resolve the conversation first: a send into one whose paper was deleted must say so.
    # A new one is created only on the streaming path (not for a deferred chapter summary).
    conversation = await asyncio.to_thread(
        require_conversation, data.conversation_id, current_user, "document", session_id, "", False)
    session = await asyncio.to_thread(require_session_owner, session_id, current_user)
    from services.processing_policy import ensure_processing_allowed, provider_is_local
    ensure_processing_allowed(session, "chat")

    enabled_skills = list_enabled_skills("single", {"enable_ui": data.enable_ui})
    raw_question = data.messages[-1].content if data.messages else ""
    if data.regenerate_message_id and not data.image_base64:
        data.image_base64 = await asyncio.to_thread(_saved_quote_image, session_id, raw_question)
    is_user_text_msg = bool(
        data.messages
        and data.messages[-1].role == "user"
        and not (data.image_base64 and _QUOTE_IMAGE_MARKER_RE.match(raw_question))
    )
    effective_requested_skills, latest_question = _merge_requested_skills(
        raw_question if is_user_text_msg else "",
        data.requested_skills,
        enabled_skills,
    )
    if not is_user_text_msg:
        latest_question = raw_question
    screen = data.screen_context
    viewer_mode = bool(screen and screen.mode == "viewer") or (screen is None and data.current_page is not None)
    current_page = ((screen.page_num or data.current_page) if screen else data.current_page) if viewer_mode else None
    pages = session.get("pages", [])
    from services.db import db_get_document
    document = None
    chapter_context = None
    if _CHAPTER_INTENT_RE.search(latest_question):
        from services.chapter_summaries import detect_chapters, get_cached_chapter_summary, match_chapter_request, start_chapter_summary
        from services.document_tasks import get_task
        document = db_get_document(session_id)
        if document:
            detected = detect_chapters(document, pages, session.get("pdf_path", ""))
            chapter = match_chapter_request(latest_question, detected.get("chapters", []))
            if chapter:
                target_lang = resolve_output_language(scope="document", doc=document, username=current_user)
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
                            yield _sse("error", {"code": (current or {}).get("last_error_code") or "generation_failed",
                                                 "message": "Chapter summary generation failed.", "task_id": task["id"]})
                            yield _sse("done", {"failed": True})

                    return StreamingResponse(deferred_chapter_stream(), media_type="text/event-stream")
    total_pages = max((int(page.get("page_num") or 0) for page in pages), default=0)
    # 추출한 쪽이 없는 문서는 쪽 번호와 인용을 확인할 근거가 없다. 막지 않고 그 정보 없이 답한다.
    if current_page and total_pages and current_page > total_pages:
        raise HTTPException(status_code=400, detail={
            "code": "screen_page_out_of_range",
            "params": {"page_num": current_page, "total_pages": total_pages},
            "fallback": "The requested viewer page is outside this document.",
        })
    selected_text = _validated_selected_text(pages, current_page, data.selected_text) if pages else None
    enforce_rate_limit("chat", current_user)
    from config import get_chat_model, get_chat_provider
    provider = get_chat_provider()
    model = get_chat_model()
    from time import perf_counter
    from services.context_retrieval import expand_query_keywords, retrieve_context, should_expand_query
    from services.llm_client import OLLAMA_CONTEXT_BUDGET_CHARS
    db_doc = document or db_get_document(session_id)
    doc_for_lang = session if session.get("preferred_target_language") else (db_doc or session)
    resolved_doc_lang = resolve_output_language(scope="document", doc=doc_for_lang, username=current_user)
    rag_doc = {
        **(db_doc or {}),
        **{
            k: v for k, v in session.items()
            if k in (
                "id", "processing_policy", "detected_source_language",
                "source_language", "preferred_target_language", "content_revision",
            ) and v is not None
        },
    }
    rag_doc.setdefault("id", session_id)
    content_revision = int(session.get("content_revision") or 1)
    retrieval_question = normalize_quote_markers(latest_question)
    retrieval_started = perf_counter()
    outline = await asyncio.to_thread(
        document_outline, pages, session.get("pdf_path") or "", session.get("content_kind") or "pdf")
    asked_sections = sections_in_question(_own_words(retrieval_question), outline, current_page)
    # Ollama의 16k context에는 페이지를 더 실을 자리가 없다. 질문한 절만 먼저 보낸다.
    may_request_pages = bool(pages) and provider != "ollama"
    retrieval_kwargs = {
        "sections": asked_sections, **({"budget": OLLAMA_CONTEXT_BUDGET_CHARS} if provider == "ollama" else {})}
    context_result = retrieve_context(
        session_id, pages, retrieval_question, current_page=current_page,
        selected_text=selected_text, content_revision=content_revision,
        doc=rag_doc, target_lang=resolved_doc_lang,
        **retrieval_kwargs,
    )
    if context_result.retrieval_count < 2 and not asked_sections and not (provider == "ollama" and not (model or "").strip()):
        should_expand, expand_source_lang = should_expand_query(
            retrieval_question, context_result, doc=rag_doc, pages=pages,
        )
        if should_expand:
            expanded_terms = await expand_query_keywords(
                retrieval_question, expand_source_lang, doc=rag_doc, session_id=session_id,
            )
            if expanded_terms:
                context_result = retrieve_context(
                    session_id, pages, retrieval_question, current_page=current_page,
                    selected_text=selected_text, content_revision=content_revision,
                    doc=rag_doc, extra_query_terms=expanded_terms, target_lang=resolved_doc_lang,
                    **retrieval_kwargs,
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
    _append_turn_skill_headers(turn_header, data.ui_action, effective_requested_skills, enabled_skills)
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
    filename = session.get("filename", "Unknown")
    chat_engine = _get_effective_chat_engine(provider)
    is_local_only_doc = session.get("processing_policy") == "local_only"
    allow_sandbox = (not is_local_only_doc) and is_sandbox_visual_allowed(
        provider,
        enable_ui=data.enable_ui,
        enable_sandbox_visual=data.enable_sandbox_visual,
    )
    sandbox_warning = is_local_sandbox_warning_provider(provider, engine=chat_engine)
    allowed_docs_meta = [{"doc_id": session_id, "title": filename, "total_pages": total_pages}]
    skills_catalog = build_skills_catalog_prompt(enabled_skills, include_sq_hint=True)
    skills_catalog_version = compute_skills_catalog_version(enabled_skills)
    profile = build_document_profile(session_id, resolved_doc_lang)
    system_prompt = build_assistant_prompt(document_mode, document_type, filename, profile) + _followup_rules(document_mode, document_type)
    if may_request_pages:
        system_prompt = f"{system_prompt}\n\n{reading_prompt(outline, total_pages)}"
    if skills_catalog:
        system_prompt = f"{system_prompt}\n\n{skills_catalog}"
    history_messages, bare_output_lang = _prepare_llm_history(
        data.messages,
        raw_question,
        latest_question,
        is_user_text_msg=is_user_text_msg,
        effective_requested_skills=effective_requested_skills,
        scope="document",
        username=current_user,
        doc=doc_for_lang,
    )

    if data.new_conversation and not conversation:
        conversation = await asyncio.to_thread(
            create_conversation, current_user, "document", session_id, conversation_title(latest_question))
    # 대화마다 CLI 세션(과 근거 장부)이 따로다. legacy 대화는 예전 키(doc_id)를 쓴다.
    cli_key = conversation["session_key"] if conversation else session_id
    conversation_scope = conversation["id"] if conversation and not conversation["legacy"] else None

    latest_msg = data.messages[-1] if data.messages else None
    question_chat_id, save_answer = _save_question(
        conversation, session_id, conversation_scope, latest_question if latest_msg else None,
        role=latest_msg.role if latest_msg else "user", regenerate_id=data.regenerate_message_id)
    if latest_msg:
        if data.image_base64:
            marker_match = _QUOTE_IMAGE_MARKER_RE.match(latest_msg.content)
            if marker_match:
                try:
                    save_chat_quote_image(session_id, marker_match.group(1), data.image_base64)
                except Exception as exc:
                    print(f"[chat_stream] quoted image save failed ({session_id}): {exc}")
    memory = await open_memory(
        current_user, latest_question, enabled=data.use_memory, provider=provider, open_ids=[session_id],
        conversation_id=conversation["id"] if conversation else legacy_conversation_id(session_id))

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
            "chat_engine": chat_engine,
            "evidence_count": len(context_result.evidence),
            "a2ui_enabled": bool(data.enable_ui),
            "sandbox_visual_allowed": allow_sandbox,
            "sandbox_visual_warning": sandbox_warning,
        }
        yield _sse("context", context_payload)
        if provider == "claude_code" and claude_code_busy():
            yield _sse("queued", {"reason": "provider_busy"})
        yield _sse("question", {"message_id": question_chat_id})
        try:
            from services.context_retrieval import restore_evidence, validate_evidence_citations
            from services.llm_client import get_sent_evidence
            evidence_pages = {**get_sent_evidence(cli_key, provider),
                              **{item["evidence_id"]: item["page_num"] for item in context_result.evidence}}
            raw_output = shown = ""
            building = False
            reader = PageReader(
                session_id, pages, content_revision, context_result.evidence,
                earlier=resumed_evidence(cli_key, provider), omitted=context_result.omitted_pages,
                can_request=may_request_pages, sections=asked_sections)

            def ask(reading_header, turn_evidence, messages):
                return memory.answer(messages, lambda found, asked: live_tokens(stream_chat(
                    system_prompt, asked, session_id=cli_key, page_image_b64=page_image,
                    turn_header="\n\n".join(filter(None, [*turn_header, reading_header, found])), turn_evidence=turn_evidence,
                    page_image_page=rendered_page,
                    skills_catalog=skills_catalog, skills_catalog_version=skills_catalog_version,
                    memory_prompt=memory.prompt, memory_reminder=memory.reminder,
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
                live, has_ui = _live_answer(raw_output, enabled_skills, data.enable_ui, evidence_pages)
                if len(live) > len(shown) and live.startswith(shown):
                    yield _sse("answer", {"delta": live[len(shown):]})
                    shown = live
                if has_ui and not building:
                    building = True
                    yield _sse("a2ui_status", {"state": "building"})
            stripped_output, emitted_invocations = extract_skill_invocations(strip_requests(raw_output), enabled_skills)
            if data.enable_ui:
                raw_markdown, raw_a2ui = extract_a2ui_from_text(stripped_output)
            else:
                raw_markdown, raw_a2ui = stripped_output.strip(), None
            answer, suggested_questions = _split_followups(raw_markdown.strip())
            # A resumed CLI session may cite evidence it received in earlier turns.
            evidence = reader.evidence + restore_evidence(
                session_id, pages, content_revision, answer, reader.evidence,
                get_sent_evidence(cli_key, provider),
            )
            assistant_content, cited_evidence, verification = validate_evidence_citations(answer, evidence)
            verification = memory.annotate(verification)
            for item in cited_evidence:
                translated_page = db_get_translation(
                    session_id, int(item["page_num"]), fallback=True,
                    content_revision=int(item["content_revision"]),
                )
                translated_text = extract_translation_text(translated_page)
                if translated_text:
                    item["translation_quote"] = translated_text[:800]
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
            valid_ev_ids = {
                item["evidence_id"] for item in evidence
                if isinstance(item, dict) and item.get("evidence_id")
            }
            ui_surface = None
            # Priority 1: inline <a2ui> backward-compatibility
            if data.enable_ui and raw_a2ui:
                ui_surface = _compile_inline_a2ui_with_log(
                    raw_a2ui,
                    surface_kind="single",
                    surface_id=f"msg_{uuid.uuid4().hex[:10]}",
                    allowed_doc_ids={session_id},
                    total_pages_by_doc={session_id: total_pages},
                    valid_evidence_ids=valid_ev_ids,
                    default_doc_id=session_id,
                    allow_sandbox_visual=allow_sandbox,
                )
            a2ui_trigger = (
                _resolve_a2ui_trigger(enabled_skills, effective_requested_skills, emitted_invocations)
                if (ui_surface is None and data.enable_ui)
                else None
            )
            # Priority 3 (Mermaid fast-path): the live answer stops before the fence, so it can still be removed
            if ui_surface is None and a2ui_trigger is None and data.enable_ui:
                mermaid_hit = convert_mermaid_to_a2ui(
                    assistant_content,
                    surface_id=f"msg_{uuid.uuid4().hex[:10]}",
                    allowed_doc_ids={session_id},
                    total_pages_by_doc={session_id: total_pages},
                    default_doc_id=session_id,
                )
                if mermaid_hit:
                    ui_surface, span = mermaid_hit
                    assistant_content = strip_mermaid_block(assistant_content, *span)
                else:
                    a2ui_trigger = _resolve_a2ui_visual_intent_fallback(enabled_skills, latest_question)

            if not assistant_content.startswith(shown):  # e.g. a citation whose evidence is gone
                yield _sse("answer_replace", {"text": assistant_content})
            elif len(assistant_content) > len(shown):
                yield _sse("answer", {"delta": assistant_content[len(shown):]})
            answer_chat_id = None
            synced_question = False
            if assistant_content or ui_surface:
                answer_chat_id = save_answer(assistant_content)
                if answer_chat_id is not None:
                    db_save_chat_verification(answer_chat_id, verification)
                    db_save_chat_evidence(answer_chat_id, session_id, cited_evidence, verification)
                    if ui_surface:
                        ui_surface["surfaceId"] = f"msg_{answer_chat_id}"
                        _persist_chat_ui_and_artifact(
                            current_user,
                            answer_chat_id,
                            ui_surface,
                            source_kind="chat_document",
                            conversation_id=conversation["id"] if conversation else legacy_conversation_id(session_id),
                            doc_ids=[session_id],
                            document_mode=document_mode,
                            fallback_title=str((session.get("metadata") or {}).get("title") or session.get("filename") or ""),
                        )
                if question_chat_id is not None and document_mode == "research":
                    from services.knowledge_graph import sync_question_for_graph
                    asyncio.create_task(sync_question_for_graph(question_chat_id, session_id, latest_question))
                    synced_question = True
            yield _sse("evidence", {"answer_message_id": answer_chat_id, "items": cited_evidence})
            yield _sse("verification", verification)
            if noted := memory.save_note(answer_chat_id):
                yield _sse("noted", noted)
            # Priority 2: ephemeral post-answer a2ui skill after answer is visible
            if ui_surface is None and a2ui_trigger is not None:
                a2ui_skill, a2ui_focus, a2ui_explicit = a2ui_trigger
                yield _sse("a2ui_status", {"state": "building"})
                cited_ids = {
                    item.get("evidence_id") for item in cited_evidence
                    if isinstance(item, dict) and item.get("evidence_id")
                }
                skill_evidence = list(cited_evidence) + [
                    item for item in evidence
                    if isinstance(item, dict)
                    and (item.get("evidence_id") is None or item.get("evidence_id") not in cited_ids)
                ]
                ctx = SkillRunContext(
                    surface_kind="single",
                    session_key=cli_key,
                    user_question=normalize_quote_markers(latest_question),
                    answer_text=assistant_content,
                    focus_hint=a2ui_focus,
                    evidence=skill_evidence,
                    allowed_doc_ids={session_id},
                    total_pages_by_doc={session_id: total_pages},
                    valid_evidence_ids=valid_ev_ids,
                    default_doc_id=session_id,
                    document_mode=document_mode,
                    document_type=document_type,
                    allowed_docs_meta=allowed_docs_meta,
                    allow_sandbox_visual=allow_sandbox,
                    visual_format=data.visual_format,
                    surface_id=f"msg_{answer_chat_id}" if answer_chat_id is not None else f"msg_{uuid.uuid4().hex[:10]}",
                    explicit=a2ui_explicit,
                    output_language=bare_output_lang,
                )
                res = await run_post_answer_skill(a2ui_skill, ctx, stream_fn=stream_chat)
                if res.status == "ok" and res.ui_surface:
                    ui_surface = res.ui_surface
                    if answer_chat_id is None:
                        answer_chat_id = save_answer(assistant_content)
                        if answer_chat_id is not None:
                            db_save_chat_verification(answer_chat_id, verification)
                            db_save_chat_evidence(answer_chat_id, session_id, cited_evidence, verification)
                        if noted := memory.save_note(answer_chat_id):
                            yield _sse("noted", noted)
                        if question_chat_id is not None and document_mode == "research" and not synced_question:
                            from services.knowledge_graph import sync_question_for_graph
                            asyncio.create_task(
                                sync_question_for_graph(question_chat_id, session_id, latest_question)
                            )
                    if answer_chat_id is not None:
                        ui_surface["surfaceId"] = f"msg_{answer_chat_id}"
                        _persist_chat_ui_and_artifact(
                            current_user,
                            answer_chat_id,
                            ui_surface,
                            source_kind="chat_document",
                            conversation_id=conversation["id"] if conversation else legacy_conversation_id(session_id),
                            doc_ids=[session_id],
                            document_mode=document_mode,
                            fallback_title=str((session.get("metadata") or {}).get("title") or session.get("filename") or ""),
                        )
                    yield _sse("a2ui", ui_surface)
                else:
                    yield _sse("a2ui_status", {"state": "idle"})
            elif ui_surface:
                yield _sse("a2ui", ui_surface)
            yield _sse("done", {"answer_message_id": answer_chat_id, "suggested_questions": suggested_questions})
        except Exception as exc:
            yield _sse("error", chat_error_payload(exc))
            yield _sse("done", {"failed": True})

    from services.background_jobs import start_detached_sse, stream_job_response
    doc_title = (session.get("metadata") or {}).get("title") or session.get("filename") or ""
    conv_id = conversation["id"] if conversation else legacy_conversation_id(session_id)
    job = start_detached_sse(
        current_user,
        "chat",
        event_generator,
        doc_id=session_id,
        title=str(doc_title),
        meta={"chat_kind": "document", "target": session_id, "doc_id": session_id, "conversation_id": conv_id},
        on_frame=_inspect_chat_frame,
    )
    return stream_job_response(job)


OUTSIDE_NOTE_TIMEOUT = 6  # seconds the OpenAlex check may delay saving an answer


async def _sse_answer(conversation: dict, announce: bool, tokens, question_id, save_answer, events=(), finish=None, closing=None):
    """Stream model tokens as `answer` events into a conversation; save the answer at the end.
    `events` are (name, payload) pairs sent after `conversation`; `finish(answer)` may return a last delta;
    `closing(answer_id)` returns the pairs sent once the answer is saved."""
    if announce:
        yield _sse("conversation", {key: conversation[key] for key in ("id", "kind", "target", "title")})
    for name, payload in events:
        yield _sse(name, payload)
    yield _sse("question", {"message_id": question_id})
    try:
        full_response = []
        async for token in tokens:
            if isinstance(token, ReasoningDelta):
                yield _sse("reasoning", {"delta": token.text, **({"replace": True} if token.replace else {})})
                continue
            if isinstance(token, Recalling):
                yield _sse("recalling", {"words": token.words})
                continue
            if isinstance(token, AnswerRestart):
                full_response.clear()
                yield _sse("answer_replace", {"text": ""})
            full_response.append(token)
            yield _sse("answer", {"delta": token})
        if finish:
            try:
                extra = await asyncio.wait_for(finish("".join(full_response).strip()), OUTSIDE_NOTE_TIMEOUT)
            except asyncio.TimeoutError:  # the answer is already visible; never hold its save on the note
                extra = ""
            if extra:
                full_response.append(extra)
                yield _sse("answer", {"delta": extra})
        answer = "".join(full_response).strip()
        answer_id = save_answer(answer) if answer else None
        for name, payload in closing(answer_id) if closing else ():
            yield _sse(name, payload)
        yield _sse("done", {"answer_message_id": answer_id})
    except Exception as exc:
        yield _sse("error", chat_error_payload(exc))
        yield _sse("done", {"failed": True})


def _inspect_chat_frame(frame: str, job) -> None:
    if not frame.startswith(("event: conversation", "event: error", "event: done")):
        return
    from services.background_jobs import parse_sse_frame
    event_name, payload = parse_sse_frame(frame)
    if not payload:
        return
    if event_name == "conversation":
        if payload.get("id"):
            job.meta["conversation_id"] = payload["id"]
        if payload.get("kind"):
            job.meta["chat_kind"] = payload["kind"]
        if payload.get("target"):
            job.meta["target"] = payload["target"]
        if payload.get("title"):
            job.meta["conversation_title"] = payload["title"]
            if not job.title:
                job.title = str(payload["title"])
    elif event_name == "error":
        job.error = payload
    elif event_name == "done":
        if payload.get("failed"):
            job.meta["_failed"] = True
        elif payload.get("answer_message_id") is not None:
            job.meta["answer_message_id"] = payload["answer_message_id"]


def _detached_chat_response(username: str, generator_factory, *, doc_id: Optional[str] = None,
                            title: str = "", meta: Optional[dict] = None) -> StreamingResponse:
    from services.background_jobs import start_detached_sse, stream_job_response
    job = start_detached_sse(
        username,
        "chat",
        generator_factory,
        doc_id=doc_id,
        title=title,
        meta=meta,
        on_frame=_inspect_chat_frame,
    )
    return stream_job_response(job)


def _sse_response(generator) -> StreamingResponse:
    return StreamingResponse(generator, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})


def _graph_paper_meta(doc_id: str, doc: dict, title: str, role_label: str, enrich: dict, concepts: List[str]) -> str:
    """One paper's metadata block (bibliography, tags, concepts, summary, memos, figures)."""
    from services.knowledge_graph import _extract_memo_text, _parse_memo_page_number
    from services.db import db_get_memos
    from services.paper_tags import iter_tag_records
    from services.library import get_pdf_path
    from services.cache import get_cached_images

    meta = doc.get("metadata") or {}
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    year = str(bib.get("year") or meta.get("year") or "").strip()
    raw_authors = bib.get("authors") or meta.get("authors")
    authors = (
        ", ".join(str(a).strip() for a in raw_authors[:5] if isinstance(a, str) and a.strip())
        if isinstance(raw_authors, list)
        else (str(raw_authors).strip()[:160] if isinstance(raw_authors, str) else "")
    )
    tags_str = ", ".join(f"{item['name']}({item['role']})" for item in list(iter_tag_records(meta))[:8])
    concepts_str = ", ".join(concepts[:12])
    summary_str = (enrich.get("summary") or meta.get("summary") or meta.get("abstract") or "").strip()[:600]

    memo_lines: List[str] = []
    try:
        data_blob = (db_get_memos(doc_id) or {}).get("data")
        if isinstance(data_blob, dict):
            for page_key, items in data_blob.items():
                for item in items if isinstance(items, list) else []:
                    memo_text = _extract_memo_text(item) if isinstance(item, dict) else ""
                    if memo_text:
                        page_num = _parse_memo_page_number(page_key, item)
                        prefix = f"(p.{page_num}) " if page_num is not None else ""
                        memo_lines.append(f"  * {prefix}{memo_text[:240]}")
                if len(memo_lines) >= 8:
                    break
    except Exception:
        pass
    memo_lines = memo_lines[:8]

    figure_lines: List[str] = []
    try:
        pdf_path = get_pdf_path(doc_id)
        for img in (get_cached_images(doc_id, pdf_path) or []) if pdf_path else []:
            if isinstance(img, dict) and img.get("label"):
                cap = (img.get("caption") or "").strip()[:180]
                page_tag = f" (p.{img['page']})" if img.get("page") is not None else ""
                figure_lines.append(f"  * {img['label']}{page_tag}{': ' + cap if cap else ''}")
                if len(figure_lines) >= 6:
                    break
    except Exception:
        pass

    lines = [f"[논문: {title}] ({role_label})"]
    if year or authors:
        lines.append(f"서지 정보: {' · '.join(x for x in (year, authors) if x)}")
    if tags_str:
        lines.append(f"연구 태그: {tags_str}")
    if concepts_str:
        lines.append(f"추출된 핵심 개념: {concepts_str}")
    if summary_str:
        lines.append(f"요약: {summary_str}")
    if memo_lines:
        lines.append("사용자 메모:\n" + "\n".join(memo_lines))
    if figure_lines:
        lines.append("주요 Figure/Table:\n" + "\n".join(figure_lines))
    return "\n".join(lines)


@router.post("/chat/graph/stream")
async def chat_graph_stream(data: GraphChatRequest, current_user: str = Depends(get_current_user)):
    """Research Graph 노드 또는 화이트보드 맥락으로 대화(conversation) 안에서 답변을 스트리밍한다.
    system 지시는 고정이고, 노드·보드·논문 메타데이터·본문 발췌는 매 질문의 블록으로 간다."""
    from services.knowledge_graph import (
        _build_axis_relation_edges,
        _list_research_documents,
        compute_bibliographic_coupling_edges,
    )
    from services.db import (
        db_get_concept_edges_for_concepts,
        db_get_concepts_for_docs,
        db_get_graph_paper_enrichment,
        db_get_paper_edges_for_docs,
        db_get_whiteboard,
    )
    from services.context_retrieval import retrieve_context
    from services.processing_policy import ensure_documents_processing_allowed

    whiteboard = data.kind == "whiteboard"
    board = None
    if whiteboard:
        board = await asyncio.to_thread(db_get_whiteboard, data.board_id or "", current_user)
        if not board:
            raise HTTPException(status_code=404, detail={
                "code": "whiteboard_not_found", "fallback": "Whiteboard not found."})
    target = board["id"] if board else GRAPH_TARGET
    raw_question = data.messages[-1].content if data.messages else ""
    is_user_text_msg = False
    if whiteboard:
        enabled_skills: List[SkillDefinition] = []
        effective_requested_skills: List[str] = []
        latest_question = raw_question
    else:
        enabled_skills = list_enabled_skills("graph", {"enable_ui": data.enable_ui})
        is_user_text_msg = bool(data.messages and data.messages[-1].role == "user")
        effective_requested_skills, latest_question = _merge_requested_skills(
            raw_question if is_user_text_msg else "",
            data.requested_skills,
            enabled_skills,
        )
        if not is_user_text_msg:
            latest_question = raw_question

    primary_doc_id = (data.primary_doc_id or "").strip() or None
    candidate_ids: List[str] = [primary_doc_id] if primary_doc_id else []
    candidate_ids += [clean for clean in (str(raw or "").strip() for raw in data.related_doc_ids) if clean]
    node_id = (data.node_id or "").strip() or None
    if not candidate_ids and node_id and not whiteboard:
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
                owned_ids = [d["id"] for d in _list_research_documents(current_user)]
                candidate_ids += [link["doc_id"] for link in db_get_concepts_for_docs(owned_ids)
                                  if link.get("concept_id") == cid and link.get("doc_id")]
    # 정책은 받은 논문 전부에 걸고(보드 글에 제목이 실린다), 근거는 앞쪽 MAX_GRAPH_CHAT_DOCS편만 쓴다.
    all_ids = _dedupe_preserve_order(candidate_ids)
    all_docs = require_owned_documents(all_ids, current_user) if all_ids else []
    if all_docs:
        ensure_documents_processing_allowed(all_docs, "graph_chat")
    doc_ids, docs = all_ids[:MAX_GRAPH_CHAT_DOCS], all_docs[:MAX_GRAPH_CHAT_DOCS]
    conversation = await asyncio.to_thread(
        require_conversation, data.conversation_id, current_user, data.kind, target, "", False)
    enforce_rate_limit("chat", current_user)

    titles_by_doc = {doc_id: (doc.get("metadata") or {}).get("title") or doc.get("filename") or doc_id
                     for doc_id, doc in zip(doc_ids, docs)}
    label = {doc_id: f"[논문: {title}]" for doc_id, title in titles_by_doc.items()}
    paper_edges = db_get_paper_edges_for_docs(doc_ids) if doc_ids else []
    concept_links = db_get_concepts_for_docs(doc_ids) if doc_ids else []
    paper_enrichment = db_get_graph_paper_enrichment(current_user, doc_ids) if doc_ids else {}
    axis_edges, _, _ = _build_axis_relation_edges(docs, paper_edges, concept_links) if docs else ([], None, None)
    bib_coupling_edges = compute_bibliographic_coupling_edges(docs, paper_edges) if docs else []

    concepts_by_doc: dict[str, List[str]] = {doc_id: [] for doc_id in doc_ids}
    docs_by_concept: dict[str, List[str]] = {}
    concept_name_by_id: dict[int, str] = {}
    for link in concept_links:
        doc_id, cid, name = link.get("doc_id"), link.get("concept_id"), (link.get("name") or "").strip()
        if not name or doc_id not in concepts_by_doc:
            continue
        kind = (link.get("kind") or "").strip()
        concept_label = f"{name} ({kind})" if kind else name
        if concept_label not in concepts_by_doc[doc_id]:
            concepts_by_doc[doc_id].append(concept_label)
        if doc_id not in docs_by_concept.setdefault(name, []):
            docs_by_concept[name].append(doc_id)
        if cid is not None:
            concept_name_by_id[cid] = name

    relation_lines: List[str] = []
    for edge in paper_edges:
        src, tgt = edge.get("doc_id_a"), edge.get("doc_id_b")
        if src not in label or tgt not in label:
            continue
        detail = edge.get("detail") if isinstance(edge.get("detail"), dict) else {}
        etype = edge.get("edge_type") or "citation"
        if etype == "user_link":
            note = (detail.get("note") or "").strip()
            note_part = f" (사용자 메모: {note})" if note else ""
            relation_lines.append(f"- 사용자 연결({detail.get('relation') or 'related'}): {label[src]} -> {label[tgt]}{note_part}")
        elif etype == "citation":
            ref_part = f" [Ref #{detail['ref_num']}]" if detail.get("ref_num") is not None else ""
            relation_lines.append(f"- 인용 관계: {label[src]} 이(가) {label[tgt]} 을(를) 인용{ref_part}")
    for edge in bib_coupling_edges:
        src = str(edge.get("source") or "").removeprefix("paper:")
        tgt = str(edge.get("target") or "").removeprefix("paper:")
        if src in label and tgt in label:
            relation_lines.append(f"- 공통 참고문헌({edge.get('shared_ref_count', 0)}편): {label[src]} <-> {label[tgt]}")
    for edge in axis_edges:
        src = str(edge.get("source") or "").removeprefix("paper:")
        tgt = str(edge.get("target") or "").removeprefix("paper:")
        if src in label and tgt in label and edge["type"] in ("same_domain", "same_method"):
            name = "같은 도메인" if edge["type"] == "same_domain" else "같은 방법론"
            shared = edge.get("shared_domain") if edge["type"] == "same_domain" else edge.get("shared_method")
            relation_lines.append(f"- {name}({shared or ''}): {label[src]} <-> {label[tgt]}")
    for concept_name, linked in docs_by_concept.items():
        if len(linked) >= 2:
            relation_lines.append(f"- 공유 개념({concept_name}): {', '.join(label[d] for d in linked)}")
    if concept_name_by_id:
        similar = [f"{concept_name_by_id[a]} ≈ {concept_name_by_id[b]}"
                   for a, b in ((ce.get("concept_id_a"), ce.get("concept_id_b"))
                                for ce in db_get_concept_edges_for_concepts(list(concept_name_by_id)))
                   if a in concept_name_by_id and b in concept_name_by_id]
        if similar:
            relation_lines.append("- AI 유사 개념 연결: " + ", ".join(similar[:12]))

    header: List[str] = []
    if whiteboard:
        header.append(f"화이트보드: {board['title']}")
    elif data.node_label or data.node_type:
        header.append(f"현재 보고 있는 노드: {data.node_type or 'node'}: {data.node_label or node_id or ''}".strip())
    elif primary_doc_id in label:
        header.append(f"현재 보고 있는 노드: paper: {titles_by_doc[primary_doc_id]}")
    else:
        header.append("전체 Research Graph")
    if relation_lines:
        header.append("[논문 사이의 관계]\n" + "\n".join(relation_lines))
    context_text = (data.graph_context or "").strip()
    if whiteboard and context_text:
        header.append(f"<board>\n{context_text[:12_000]}\n</board>")
    elif context_text:
        header.append(f"<ui-graph-focus>\n{context_text[:4000]}\n</ui-graph-focus>")
    if not whiteboard and not docs:
        from services.processing_policy import normalize_processing_policy, processing_disclosure, provider_for_operation
        all_docs = _list_research_documents(current_user)
        research_docs = all_docs
        if not processing_disclosure(provider_for_operation("graph_chat"), "graph_chat")["local_processing"]:
            research_docs = [d for d in all_docs
                             if normalize_processing_policy(d.get("processing_policy", "inherit")) != "local_only"]
        hidden = len(all_docs) - len(research_docs)
        lines = []
        for doc in research_docs[:_GRAPH_OVERVIEW_TITLES]:
            meta = doc.get("metadata") or {}
            year = (meta.get("bibliography") or {}).get("year") if isinstance(meta.get("bibliography"), dict) else None
            year = year or meta.get("year")
            title = meta.get("title") or doc.get("filename") or doc["id"]
            lines.append(f"- {title}{f' ({year})' if year else ''}")
        more = len(research_docs) - len(lines)
        header.append(f"[Research Graph 개요] 논문 {len(research_docs)}편\n" + "\n".join(lines)
                      + (f"\n- … 외 {more}편" if more > 0 else "")
                      + (f"\n- 로컬 전용 논문 {hidden}편은 외부 AI로 보내지 않아 목록에서 뺐습니다." if hidden else ""))

    # 논문별 메타데이터는 근거 장부를 타고 한 대화(CLI 세션)에 한 번만 간다. 본문 발췌는 질문마다.
    from config import get_chat_provider
    from services.llm_client import OLLAMA_CONTEXT_BUDGET_CHARS
    ollama = get_chat_provider() == "ollama"
    has_primary_and_related = bool(primary_doc_id in label and len(doc_ids) > 1)
    related_count = max(1, len(doc_ids) - (1 if has_primary_and_related else 0))
    excluded_set = {str(x).strip() for x in data.excluded_doc_ids if str(x).strip()}
    meta_items: List[dict] = []
    chunk_items: List[dict] = []
    graph_skill_metas: List[Dict[str, Any]] = []
    graph_skill_chunks_by_doc: List[List[Dict[str, Any]]] = []
    for doc_id, doc in zip(doc_ids, docs):
        is_primary = doc_id == primary_doc_id
        role_label = "핵심 선택 논문" if is_primary else "관련 참조 논문"
        meta_quote = _graph_paper_meta(
            doc_id, doc, titles_by_doc[doc_id], role_label,
            paper_enrichment.get(doc_id) or {}, concepts_by_doc[doc_id],
        )
        meta_items.append({
            "evidence_id": f"paper_{doc_id}", "page_num": 0, "section": label[doc_id], "content_revision": 1,
            "quote": meta_quote,
        })
        doc_skill_chunks: List[Dict[str, Any]] = []
        include_for_skill = (not whiteboard) and (doc_id not in excluded_set)
        if include_for_skill:
            graph_skill_metas.append({
                "evidence_id": f"paper_{doc_id}",
                "doc_id": doc_id,
                "quote": meta_quote,
            })
        if len(doc_ids) == 1:
            doc_budget, doc_max_chunks = 40_000, 14
        elif has_primary_and_related:
            doc_budget, doc_max_chunks = (24_000, 10) if is_primary else (max(5_000, 34_000 // related_count), 5)
        else:
            doc_budget, doc_max_chunks = max(6_000, GRAPH_TOTAL_CONTEXT_CHARS // len(doc_ids)), 6
        if ollama:
            # ponytail: Ollama 기본 num_ctx에 맞춘 대략값. 메타데이터 몫은 따로 빼지 않는다.
            doc_budget = OLLAMA_CONTEXT_BUDGET_CHARS // len(doc_ids)
        if await asyncio.to_thread(ensure_session, doc_id):
            session_obj = sessions.get(doc_id) or {}
            pages = session_obj.get("pages") or []
            if pages:
                ctx = retrieve_context(doc_id, pages, latest_question, budget=doc_budget, max_chunks=doc_max_chunks,
                                       content_revision=int(session_obj.get("content_revision") or 1))
                for item in ctx.evidence:
                    chunk_items.append({**item, "section": f"{label[doc_id]} {item['section']}".strip()})
                    if include_for_skill:
                        doc_skill_chunks.append({**item, "doc_id": doc_id})
        if include_for_skill and doc_skill_chunks:
            graph_skill_chunks_by_doc.append(doc_skill_chunks)

    active_graph_count = max(1, len(graph_skill_metas))
    graph_meta_cap = min(800, 1800 // active_graph_count)
    graph_chunk_cap = min(1000, 3000 // active_graph_count)
    graph_skill_evidence: List[Dict[str, Any]] = [
        {**item, "quote": str(item.get("quote") or "")[:graph_meta_cap]}
        for item in graph_skill_metas
    ] + [
        {**item, "quote": str(item.get("quote") or "")[:graph_chunk_cap]}
        for item in _interleave_round_robin(graph_skill_chunks_by_doc)
    ]

    history_messages, bare_output_lang = _prepare_llm_history(
        data.messages,
        raw_question,
        latest_question,
        is_user_text_msg=is_user_text_msg,
        effective_requested_skills=effective_requested_skills,
        scope="workspace",
        username=current_user,
    )
    # 새 대화는 거절될 수 있는 검사가 다 끝난 뒤에 만든다(빈 대화가 목록에 남지 않게).
    conversation = conversation or await asyncio.to_thread(
        create_conversation, current_user, data.kind, target, conversation_title(latest_question))
    message_doc = conversation["id"]
    if doc_ids and not whiteboard:
        # A board's chats follow the papers on the board; a graph chat remembers the papers it asked about.
        await asyncio.to_thread(add_conversation_docs, message_doc, doc_ids)
    question_id, save_answer = await asyncio.to_thread(
        _save_question, conversation, message_doc, message_doc, latest_question, regenerate_id=data.regenerate_message_id)

    announce = not data.conversation_id
    context_key = ",".join(sorted(excluded_set))
    provider = get_chat_provider()
    memory = await open_memory(
        current_user, latest_question, enabled=data.use_memory, provider=provider, conversation_id=conversation["id"],
        open_ids=[board["id"]] if board else (), excluded=excluded_set,
        subject="this board" if board else "the selected papers")
    if whiteboard:
        tokens = memory.answer(history_messages, lambda found, asked: live_tokens(stream_chat(
            WHITEBOARD_SYSTEM_PROMPT,
            asked,
            session_id=conversation["session_key"],
            usage_label=data.kind,
            turn_header="\n\n".join(filter(None, [*header, found])),
            turn_evidence=meta_items + chunk_items,
            context_key=context_key,
            memory_prompt=memory.prompt,
            memory_reminder=memory.reminder,
        ), include_reasoning=True))
        return _detached_chat_response(
            current_user,
            lambda: _sse_answer(conversation, announce, tokens, question_id, save_answer,
                                closing=lambda answer_id: _memory_events(memory, answer_id)),
            title=str((board or {}).get("title") or conversation.get("title") or ""),
            meta={
                "chat_kind": "whiteboard",
                "target": board["id"] if board else target,
                "board_id": board["id"] if board else None,
                "conversation_id": conversation["id"],
            },
        )

    active_graph_pairs = [(doc_id, doc) for doc_id, doc in zip(doc_ids, docs) if doc_id not in excluded_set]
    active_doc_ids = [doc_id for doc_id, _ in active_graph_pairs]
    has_local_only_doc = any(d.get("processing_policy") == "local_only" for d in docs)
    allow_sandbox = (not has_local_only_doc) and is_sandbox_visual_allowed(
        provider,
        enable_ui=data.enable_ui,
        enable_sandbox_visual=data.enable_sandbox_visual,
    )
    total_pages_by_doc: Dict[str, int] = {}
    allowed_docs_meta: List[Dict[str, Any]] = []
    for doc_id, doc in active_graph_pairs:
        sess = sessions.get(doc_id) or {}
        pages_list = sess.get("pages") or []
        page_count = max((int(p.get("page_num") or 0) for p in pages_list), default=int(doc.get("total_pages") or 0))
        total_pages_by_doc[doc_id] = page_count
        allowed_docs_meta.append({"doc_id": doc_id, "title": titles_by_doc[doc_id], "total_pages": page_count})

    skills_catalog = build_skills_catalog_prompt(enabled_skills, include_sq_hint=False)
    skills_catalog_version = compute_skills_catalog_version(enabled_skills)
    system_prompt = GRAPH_SYSTEM_PROMPT
    if skills_catalog:
        system_prompt = f"{system_prompt}\n\n{skills_catalog}"
    _append_turn_skill_headers(header, data.ui_action, effective_requested_skills, enabled_skills)

    allowed_doc_set = set(active_doc_ids)
    default_doc = (
        primary_doc_id
        if primary_doc_id in allowed_doc_set
        else (active_doc_ids[0] if len(active_doc_ids) == 1 else None)
    )
    surface_id = f"graph_{uuid.uuid4().hex[:10]}"

    async def graph_event_generator():
        if announce:
            yield _sse("conversation", {key: conversation[key] for key in ("id", "kind", "target", "title")})
        yield _sse("question", {"message_id": question_id})
        try:
            stream_state: Dict[str, Any] = {}
            token_stream = memory.answer(history_messages, lambda found, asked: live_tokens(stream_chat(
                system_prompt,
                asked,
                session_id=conversation["session_key"],
                usage_label=data.kind,
                turn_header="\n\n".join(filter(None, [*header, found])),
                turn_evidence=meta_items + chunk_items,
                context_key=context_key,
                skills_catalog=skills_catalog,
                skills_catalog_version=skills_catalog_version,
                memory_prompt=memory.prompt,
                memory_reminder=memory.reminder,
            ), include_reasoning=True))
            async for sse_frame in _stream_live_turn_with_filters(
                token_stream,
                enable_ui=data.enable_ui,
                enabled_skills=enabled_skills,
                surface_id=surface_id,
                allowed_doc_ids=allowed_doc_set,
                total_pages_by_doc=total_pages_by_doc,
                default_doc_id=default_doc,
                state=stream_state,
            ):
                yield sse_frame

            assistant_content = stream_state.get("assistant_content", "")
            raw_ui = stream_state.get("raw_ui")
            emitted_invocations = stream_state.get("emitted_invocations") or []
            emitted_building = bool(stream_state.get("emitted_building"))

            ui_surface = None
            # Priority 1: inline <a2ui> backward-compatibility
            if data.enable_ui and raw_ui:
                ui_surface = _compile_inline_a2ui_with_log(
                    raw_ui,
                    surface_kind="graph",
                    surface_id=surface_id,
                    allowed_doc_ids=allowed_doc_set,
                    total_pages_by_doc=total_pages_by_doc,
                    default_doc_id=default_doc,
                    allow_sandbox_visual=allow_sandbox,
                )

            answer_id = None
            if assistant_content or ui_surface:
                answer_id = save_answer(assistant_content)
                if answer_id is not None and ui_surface:
                    ui_surface["surfaceId"] = f"graph_{answer_id}"
                    _persist_chat_ui_and_artifact(
                        current_user,
                        answer_id,
                        ui_surface,
                        source_kind="chat_whiteboard" if whiteboard else "chat_graph",
                        conversation_id=conversation["id"],
                        doc_ids=active_doc_ids,
                        document_mode="research",
                        fallback_title=str(conversation.get("title") or ""),
                    )
            for name, payload in _memory_events(memory, answer_id):
                yield _sse(name, payload)

            a2ui_trigger = (
                _resolve_a2ui_trigger(enabled_skills, effective_requested_skills, emitted_invocations)
                if (ui_surface is None and data.enable_ui)
                else None
            )
            # Priority 3: zero-token Mermaid fast-path before visual-intent fallback
            if ui_surface is None and a2ui_trigger is None and data.enable_ui:
                mermaid_hit = convert_mermaid_to_a2ui(
                    assistant_content,
                    surface_id=f"graph_{answer_id}" if answer_id is not None else surface_id,
                    allowed_doc_ids=allowed_doc_set,
                    total_pages_by_doc=total_pages_by_doc,
                    default_doc_id=default_doc,
                )
                if mermaid_hit:
                    ui_surface, _ = mermaid_hit
                    if answer_id is None:
                        answer_id = db_save_chat_message(
                            message_doc, "assistant", assistant_content, conversation_id=message_doc,
                        )
                    if answer_id is not None:
                        ui_surface["surfaceId"] = f"graph_{answer_id}"
                        _persist_chat_ui_and_artifact(
                            current_user,
                            answer_id,
                            ui_surface,
                            source_kind="chat_whiteboard" if whiteboard else "chat_graph",
                            conversation_id=conversation["id"],
                            doc_ids=active_doc_ids,
                            document_mode="research",
                            fallback_title=str(conversation.get("title") or ""),
                        )
                else:
                    a2ui_trigger = _resolve_a2ui_visual_intent_fallback(enabled_skills, latest_question)
            # Priority 2: ephemeral post-answer a2ui skill
            if ui_surface is None and a2ui_trigger is not None:
                a2ui_skill, a2ui_focus, a2ui_explicit = a2ui_trigger
                if not emitted_building:
                    yield _sse("a2ui_status", {"state": "building"})
                ctx = SkillRunContext(
                    surface_kind="graph",
                    session_key=conversation["session_key"],
                    user_question=normalize_quote_markers(latest_question),
                    answer_text=assistant_content,
                    focus_hint=a2ui_focus,
                    evidence=graph_skill_evidence,
                    allowed_doc_ids=allowed_doc_set,
                    total_pages_by_doc=total_pages_by_doc,
                    valid_evidence_ids=None,
                    default_doc_id=default_doc,
                    document_mode="research",
                    document_type="research_paper",
                    allowed_docs_meta=allowed_docs_meta,
                    allow_sandbox_visual=allow_sandbox,
                    visual_format=data.visual_format,
                    surface_id=f"graph_{answer_id}" if answer_id is not None else surface_id,
                    explicit=a2ui_explicit,
                    output_language=bare_output_lang,
                )
                res = await run_post_answer_skill(a2ui_skill, ctx, stream_fn=stream_chat)
                if res.status == "ok" and res.ui_surface:
                    ui_surface = res.ui_surface
                    if answer_id is None:
                        answer_id = save_answer(assistant_content)
                        for name, payload in _memory_events(memory, answer_id):
                            yield _sse(name, payload)
                    if answer_id is not None:
                        ui_surface["surfaceId"] = f"graph_{answer_id}"
                        _persist_chat_ui_and_artifact(
                            current_user,
                            answer_id,
                            ui_surface,
                            source_kind="chat_whiteboard" if whiteboard else "chat_graph",
                            conversation_id=conversation["id"],
                            doc_ids=active_doc_ids,
                            document_mode="research",
                            fallback_title=str(conversation.get("title") or ""),
                        )
                    yield _sse("a2ui", ui_surface)
                else:
                    yield _sse("a2ui_status", {"state": "idle"})
            elif ui_surface:
                yield _sse("a2ui", ui_surface)
            elif emitted_building:
                yield _sse("a2ui_status", {"state": "idle"})
            yield _sse("done", {"answer_message_id": answer_id})
        except Exception as exc:
            yield _sse("error", chat_error_payload(exc))
            yield _sse("done", {"failed": True})

    return _detached_chat_response(
        current_user,
        graph_event_generator,
        title=str(conversation.get("title") or ""),
        meta={"chat_kind": "graph", "target": target, "conversation_id": conversation["id"]},
    )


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

    excluded = set(data.excluded_doc_ids) & set(doc_ids)
    # 논문 번호는 뺀 논문이 있어도 그대로 둔다. 앞선 답변의 "논문 2"가 다른 논문을 가리키지 않게.
    numbered = [(number, doc_id, doc) for number, (doc_id, doc)
                in enumerate(zip(doc_ids, require_owned_documents(doc_ids, current_user)), start=1)
                if doc_id not in excluded]
    if not numbered:
        raise HTTPException(status_code=400, detail="질문에 참조할 논문이 한 편 이상 필요합니다.")
    read_ids, docs = [doc_id for _, doc_id, _ in numbered], [doc for _, _, doc in numbered]
    from services.processing_policy import ensure_documents_processing_allowed
    ensure_documents_processing_allowed(docs, "chat")
    enabled_skills = list_enabled_skills("compare", {"enable_ui": data.enable_ui})
    raw_question = data.messages[-1].content if data.messages else ""
    is_user_text_msg = bool(data.messages and data.messages[-1].role == "user")
    effective_requested_skills, latest_question = _merge_requested_skills(
        raw_question if is_user_text_msg else "",
        data.requested_skills,
        enabled_skills,
    )
    if not is_user_text_msg:
        latest_question = raw_question
    conversation = await asyncio.to_thread(
        require_conversation, data.conversation_id, current_user, "compare", compare_target(doc_ids), "", False)
    enforce_rate_limit("chat", current_user)

    per_doc_budget = COMPARE_TOTAL_CONTEXT_CHARS // len(read_ids)
    paper_blocks = []
    titles = []
    compare_excerpt_cap = min(1000, 5000 // max(1, len(numbered)))
    compare_evidence_by_doc: List[List[Dict[str, Any]]] = []
    for idx, doc_id, doc in numbered:
        if not await asyncio.to_thread(ensure_session, doc_id):
            raise HTTPException(status_code=404, detail=f"'{doc.get('filename')}' 문서를 불러올 수 없습니다.")

        title = (doc.get("metadata") or {}).get("title") or doc.get("filename", "Untitled")
        titles.append(title)

        pages = sessions[doc_id].get("pages", [])
        paper_text = ""
        doc_excerpts: List[Dict[str, Any]] = []
        for p in pages:
            page_text = (p.get("text", "") or "").strip()
            if page_text:
                page_num = int(p.get("page_num") or 0)
                paper_text += f"\n\n--- Page {page_num} ---\n{page_text}"
                if len(doc_excerpts) < 3:
                    doc_excerpts.append({
                        "doc_id": doc_id,
                        "page_num": page_num or 1,
                        "quote": f"[Paper {idx}: {title[:80]}] {page_text}"[:compare_excerpt_cap],
                    })
        if doc_excerpts:
            compare_evidence_by_doc.append(doc_excerpts)
        if len(paper_text) > per_doc_budget:
            paper_text = paper_text[:per_doc_budget] + "\n\n[remaining text omitted]"

        paper_blocks.append(f"\n\n===== Paper {idx}: {title} =====\n{paper_text}")
    compare_evidence = _interleave_round_robin(compare_evidence_by_doc)

    from config import get_chat_provider
    provider = get_chat_provider()
    has_local_only_doc = any(d.get("processing_policy") == "local_only" for d in docs)
    allow_sandbox = (not has_local_only_doc) and is_sandbox_visual_allowed(
        provider,
        enable_ui=data.enable_ui,
        enable_sandbox_visual=data.enable_sandbox_visual,
    )
    total_pages_by_doc: Dict[str, int] = {}
    allowed_docs_meta: List[Dict[str, Any]] = []
    for doc_id, doc, title in zip(read_ids, docs, titles):
        pages_list = sessions[doc_id].get("pages", [])
        page_count = max((int(p.get("page_num") or 0) for p in pages_list), default=int(doc.get("total_pages") or 0))
        total_pages_by_doc[doc_id] = page_count
        allowed_docs_meta.append({"doc_id": doc_id, "title": title, "total_pages": page_count})

    conversation = conversation or await asyncio.to_thread(
        create_conversation, current_user, "compare", compare_target(doc_ids), conversation_title(latest_question))
    compare_id = compare_key(doc_ids)
    db_upsert_compare_session(compare_id, current_user, doc_ids)
    titles_list = "\n".join(f"- Paper {number}: {title}" for (number, _, _), title in zip(numbered, titles))
    if excluded:
        titles_list += "\n(Omitted numbers are papers excluded by the user for this question. Do not renumber the remaining papers and do not discuss the excluded papers.)"
    combined_context = "".join(paper_blocks)

    system_prompt = f"""You are an authoritative academic expert assistant comparing and analyzing multiple research papers.
Below are the texts of {len(read_ids)} distinct papers provided in order.

[Papers to Compare]
{titles_list}

[Paper Texts]
{combined_context}

[Answer Guidelines]
1. When answering questions spanning multiple papers, explicitly identify which paper each point comes from by number, such as "Paper 1" or "Paper 2".
2. If something is not present in the provided paper texts, state so explicitly before offering clearly labelled general AI knowledge.
3. Reply in the language used by the user's question unless the user requests another language; when answering in a non-English language, keep standard English technical terms in parentheses where helpful.
4. Express equations and symbols clearly using Markdown LaTeX ($...$ or $$...$$).
5. Respond in a helpful, rigorous, and trustworthy academic tone.
"""
    skills_catalog = build_skills_catalog_prompt(enabled_skills, include_sq_hint=False)
    skills_catalog_version = compute_skills_catalog_version(enabled_skills)
    if skills_catalog:
        system_prompt = f"{system_prompt}\n\n{skills_catalog}"

    turn_header: List[str] = []
    _append_turn_skill_headers(turn_header, data.ui_action, effective_requested_skills, enabled_skills)

    history_messages, bare_output_lang = _prepare_llm_history(
        data.messages,
        raw_question,
        latest_question,
        is_user_text_msg=is_user_text_msg,
        effective_requested_skills=effective_requested_skills,
        scope="workspace",
        username=current_user,
    )
    _, scope = message_key(conversation)
    question_chat_id, save_answer = _save_question(
        conversation, compare_id, scope, latest_question if data.messages else None, regenerate_id=data.regenerate_message_id)

    memory = await open_memory(
        current_user, latest_question, enabled=data.use_memory, provider=provider,
        conversation_id=conversation["id"], open_ids=read_ids, excluded=excluded, subject="the compared papers")

    allowed_doc_set = set(read_ids)
    context_key = ",".join(sorted(excluded))
    surface_id = f"cmp_{uuid.uuid4().hex[:10]}"
    announce = not data.conversation_id

    async def event_generator():
        if announce:
            yield _sse("conversation", {key: conversation[key] for key in ("id", "kind", "target", "title")})
        yield _sse("question", {"message_id": question_chat_id})
        try:
            stream_state: Dict[str, Any] = {}
            token_stream = memory.answer(history_messages, lambda found, asked: live_tokens(stream_chat(
                system_prompt,
                asked,
                session_id=conversation["session_key"],
                context_key=context_key,
                turn_header="\n\n".join(filter(None, [*turn_header, found])),
                skills_catalog=skills_catalog,
                skills_catalog_version=skills_catalog_version,
                memory_prompt=memory.prompt,
                memory_reminder=memory.reminder,
            ), include_reasoning=True))
            async for sse_frame in _stream_live_turn_with_filters(
                token_stream,
                enable_ui=data.enable_ui,
                enabled_skills=enabled_skills,
                surface_id=surface_id,
                allowed_doc_ids=allowed_doc_set,
                total_pages_by_doc=total_pages_by_doc,
                default_doc_id=None,
                state=stream_state,
            ):
                yield sse_frame

            assistant_content = stream_state.get("assistant_content", "")
            raw_ui = stream_state.get("raw_ui")
            emitted_invocations = stream_state.get("emitted_invocations") or []
            emitted_building = bool(stream_state.get("emitted_building"))

            ui_surface = None
            # Priority 1: inline <a2ui> backward-compatibility
            if data.enable_ui and raw_ui:
                ui_surface = _compile_inline_a2ui_with_log(
                    raw_ui,
                    surface_kind="compare",
                    surface_id=surface_id,
                    allowed_doc_ids=allowed_doc_set,
                    total_pages_by_doc=total_pages_by_doc,
                    default_doc_id=None,
                    allow_sandbox_visual=allow_sandbox,
                )

            answer_chat_id = None
            synced_question = False
            if assistant_content or ui_surface:
                answer_chat_id = save_answer(assistant_content)
                if answer_chat_id is not None and ui_surface:
                    ui_surface["surfaceId"] = f"cmp_{answer_chat_id}"
                    _persist_chat_ui_and_artifact(
                        current_user,
                        answer_chat_id,
                        ui_surface,
                        source_kind="chat_compare",
                        conversation_id=conversation["id"],
                        doc_ids=read_ids,
                        document_mode="research",
                        fallback_title=str(conversation.get("title") or ""),
                    )
                if question_chat_id is not None:
                    from services.knowledge_graph import sync_question_for_graph
                    asyncio.create_task(
                        sync_question_for_graph(question_chat_id, compare_id, latest_question)
                    )
                    synced_question = True
            for name, payload in _memory_events(memory, answer_chat_id):
                yield _sse(name, payload)

            a2ui_trigger = (
                _resolve_a2ui_trigger(enabled_skills, effective_requested_skills, emitted_invocations)
                if (ui_surface is None and data.enable_ui)
                else None
            )
            # Priority 3: zero-token Mermaid fast-path before visual-intent fallback
            if ui_surface is None and a2ui_trigger is None and data.enable_ui:
                mermaid_hit = convert_mermaid_to_a2ui(
                    assistant_content,
                    surface_id=f"cmp_{answer_chat_id}" if answer_chat_id is not None else surface_id,
                    allowed_doc_ids=allowed_doc_set,
                    total_pages_by_doc=total_pages_by_doc,
                    default_doc_id=None,
                )
                if mermaid_hit:
                    ui_surface, _ = mermaid_hit
                    if answer_chat_id is None:
                        answer_chat_id = db_save_chat_message(
                            compare_id, "assistant", assistant_content, conversation_id=scope,
                        )
                        if question_chat_id is not None and not synced_question:
                            from services.knowledge_graph import sync_question_for_graph
                            asyncio.create_task(
                                sync_question_for_graph(question_chat_id, compare_id, latest_question)
                            )
                    if answer_chat_id is not None:
                        ui_surface["surfaceId"] = f"cmp_{answer_chat_id}"
                        _persist_chat_ui_and_artifact(
                            current_user,
                            answer_chat_id,
                            ui_surface,
                            source_kind="chat_compare",
                            conversation_id=conversation["id"],
                            doc_ids=read_ids,
                            document_mode="research",
                            fallback_title=str(conversation.get("title") or ""),
                        )
                else:
                    a2ui_trigger = _resolve_a2ui_visual_intent_fallback(enabled_skills, latest_question)
            # Priority 2: ephemeral post-answer a2ui skill
            if ui_surface is None and a2ui_trigger is not None:
                a2ui_skill, a2ui_focus, a2ui_explicit = a2ui_trigger
                if not emitted_building:
                    yield _sse("a2ui_status", {"state": "building"})
                ctx = SkillRunContext(
                    surface_kind="compare",
                    session_key=conversation["session_key"],
                    user_question=normalize_quote_markers(latest_question),
                    answer_text=assistant_content,
                    focus_hint=a2ui_focus,
                    evidence=compare_evidence,
                    allowed_doc_ids=allowed_doc_set,
                    total_pages_by_doc=total_pages_by_doc,
                    valid_evidence_ids=None,
                    default_doc_id=None,
                    document_mode="research",
                    document_type="research_paper",
                    allowed_docs_meta=allowed_docs_meta,
                    allow_sandbox_visual=allow_sandbox,
                    visual_format=data.visual_format,
                    surface_id=f"cmp_{answer_chat_id}" if answer_chat_id is not None else surface_id,
                    explicit=a2ui_explicit,
                    output_language=bare_output_lang,
                )
                res = await run_post_answer_skill(a2ui_skill, ctx, stream_fn=stream_chat)
                if res.status == "ok" and res.ui_surface:
                    ui_surface = res.ui_surface
                    if answer_chat_id is None:
                        answer_chat_id = save_answer(assistant_content)
                        for name, payload in _memory_events(memory, answer_chat_id):
                            yield _sse(name, payload)
                        if question_chat_id is not None and not synced_question:
                            from services.knowledge_graph import sync_question_for_graph
                            asyncio.create_task(
                                sync_question_for_graph(question_chat_id, compare_id, latest_question)
                            )
                    if answer_chat_id is not None:
                        ui_surface["surfaceId"] = f"cmp_{answer_chat_id}"
                        _persist_chat_ui_and_artifact(
                            current_user,
                            answer_chat_id,
                            ui_surface,
                            source_kind="chat_compare",
                            conversation_id=conversation["id"],
                            doc_ids=read_ids,
                            document_mode="research",
                            fallback_title=str(conversation.get("title") or ""),
                        )
                    yield _sse("a2ui", ui_surface)
                else:
                    yield _sse("a2ui_status", {"state": "idle"})
            elif ui_surface:
                yield _sse("a2ui", ui_surface)
            elif emitted_building:
                yield _sse("a2ui_status", {"state": "idle"})
            yield _sse("done", {"answer_message_id": answer_chat_id})
        except Exception as exc:
            yield _sse("error", chat_error_payload(exc))
            yield _sse("done", {"failed": True})

    return _detached_chat_response(
        current_user,
        event_generator,
        title=str(conversation.get("title") or ""),
        meta={"chat_kind": "compare", "target": compare_id, "conversation_id": conversation["id"]},
    )


INDEX_CATCH_UP_TIMEOUT = 5  # seconds a library question waits for documents that still lack a search index


async def _library_passages(username: str, data: PageChatRequest, question: str, external: bool) -> List[dict]:
    """Excerpts from the library's own text for this question. The selection, else the visible list, sets the scope."""
    from config import get_chat_model, get_chat_provider
    from services import library_passages as passages
    from services.context_retrieval import expand_query_keywords

    question = normalize_quote_markers(question)
    terms = passages.question_terms(question)
    if not terms:
        return []
    try:
        await asyncio.wait_for(asyncio.to_thread(passages.index_missing_documents, username), INDEX_CATCH_UP_TIMEOUT)
    except asyncio.TimeoutError:
        pass  # the thread goes on; the next question sees the rest
    scope = {"doc_ids": data.selected_doc_ids or data.visible_doc_ids, "external": external}
    ollama = get_chat_provider() == "ollama"
    keywords: List[str] = []
    if not ollama or (get_chat_model() or "").strip():
        language = await asyncio.to_thread(passages.language_to_search, username, data.mode, terms, **scope)
        if language:
            keywords = await expand_query_keywords(
                question, language, doc={"processing_policy": "inherit"}, session_id="library",
                extra_instruction=" If it only asks to organise, count or recommend items, not about what they say, return NONE.")
            if [word.casefold() for word in keywords] == ["none"]:
                return []
    # The page context already takes 12k characters of Ollama's budget.
    size = {"budget": 4_000} if ollama else {}
    return await asyncio.to_thread(
        passages.retrieve_library_passages, username, data.mode, terms, extra_terms=keywords, **scope, **size)


@router.post("/chat/page/stream")
async def chat_page_stream(data: PageChatRequest, current_user: str = Depends(get_current_user)):
    """라이브러리·홈·기록·노트 화면 대화. 화면 데이터는 서버가 만들어 매 질문의 블록으로 보낸다."""
    from services.processing_policy import processing_disclosure, provider_for_operation

    latest_question = data.messages[-1].content if data.messages else ""
    conversation = await asyncio.to_thread(
        require_conversation, data.conversation_id, current_user, data.kind, data.mode, "", False)
    enforce_rate_limit("chat", current_user)
    external = not processing_disclosure(provider_for_operation("chat"), "chat")["local_processing"]
    context = await build_page_context(
        current_user, data.kind, data.mode,
        PageState(tuple(data.selected_doc_ids), tuple(data.visible_doc_ids), data.period_days),
        external=external)
    evidence: List[dict] = []
    if data.kind == "library":
        try:
            evidence = await _library_passages(current_user, data, latest_question, external)
        except Exception:  # the question can still be answered from the list
            logger.exception("library passage search failed")
    conversation = conversation or await asyncio.to_thread(
        create_conversation, current_user, data.kind, data.mode, conversation_title(latest_question))
    conv_id = conversation["id"]
    question_id, save_answer = await asyncio.to_thread(
        _save_question, conversation, conv_id, conv_id, latest_question, regenerate_id=data.regenerate_message_id)

    history_messages = normalize_history_for_llm([{"role": msg.role, "content": msg.content} for msg in data.messages])
    system_prompt = page_system_prompt(data.kind, data.mode)
    finish = None
    if data.mode == "research" and data.kind in ("library", "dashboard"):
        system_prompt += "\n" + PAPER_LIST_RULE
        tail: List[str] = []
        ui_locale = resolve_output_language(scope="ui", username=current_user)

        def research_docs() -> List[dict]:
            from services.library import list_documents
            return list_documents(username=current_user, document_mode="research")

        async def finish(answer: str) -> str:
            try:
                titles = parse_paper_lines("".join(tail))
                if not titles:
                    return ""
                docs = await asyncio.to_thread(research_docs)
                # A local model saw local-only papers, so its titles must not reach OpenAlex.
                from services.processing_policy import has_local_only
                if not external and has_local_only(docs):
                    return ""
                library_titles = [(d.get("metadata") or {}).get("title") or d["filename"] for d in docs]
                return await outside_papers_note(titles, library_titles, ui_locale=ui_locale)
            except Exception:
                logging.getLogger(__name__).exception("outside papers note failed")
                return ""
    from config import get_chat_provider
    from services.library_passages import PASSAGE_RULE, CitedAnswer, restore_library_passages
    memory = await open_memory(
        current_user, latest_question, enabled=data.use_memory, provider=get_chat_provider(),
        conversation_id=conv_id, subject="the page on screen")
    # The rule travels with the excerpts: a resumed CLI session never gets a changed system prompt.
    header = [context.text, PASSAGE_RULE if evidence else ""]
    tokens = memory.answer(history_messages, lambda found, asked: live_tokens(stream_chat(
        system_prompt, asked, session_id=conversation["session_key"], config_group="chat",
        turn_header="\n\n".join(filter(None, [*header, found])), turn_evidence=evidence,
        memory_prompt=memory.prompt, memory_reminder=memory.reminder), include_reasoning=True))
    if finish:
        tokens = until_marker(tokens, tail)

    def closing(answer_id):
        return _memory_events(memory, answer_id)
    if data.kind == "library":
        async def restore(labels: List[str]) -> List[dict]:
            from services.llm_client import get_sent_evidence
            sent = get_sent_evidence(conversation["session_key"], get_chat_provider())
            wanted = {label: sent[label] for label in labels if label in sent}
            return await asyncio.to_thread(restore_library_passages, current_user, data.mode, wanted, external)

        answer = CitedAnswer(evidence, restore)
        tokens = answer.stream(tokens)

        def closing(answer_id):
            cited, verification = answer.result()
            if not answer_id or not (cited or verification["risks"] or memory.sources):
                return _memory_events(memory, answer_id)
            verification = memory.annotate(verification)
            db_save_chat_verification(answer_id, verification)
            db_save_chat_evidence(answer_id, "", cited, verification)
            noted = memory.save_note(answer_id)
            return [("evidence", {"answer_message_id": answer_id, "items": cited}), ("verification", verification),
                    *([("noted", noted)] if noted else [])]

    events = [("excluded", {"count": context.local_only_hidden})] if context.local_only_hidden else ()
    return _detached_chat_response(
        current_user,
        lambda: _sse_answer(conversation, not data.conversation_id, tokens, question_id, save_answer,
                            events=events, finish=finish, closing=closing),
        title=str(conversation.get("title") or ""),
        meta={"chat_kind": data.kind, "target": data.mode, "conversation_id": conv_id},
    )
