"""Extensible progressive-disclosure skill harness, marker filter, and ephemeral runner."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import logging
import re
from typing import Any, AsyncIterator, Callable, Dict, List, Literal, Optional, Sequence, Set, Tuple

from services.a2ui_protocol import (
    compile_and_validate_surface_with_reason,
    compile_html_visual_surface_with_reason,
    extract_a2ui_from_text,
    extract_html_visual_from_text,
)
from services.llm_client import ephemeral_session_id, stream_chat
from services.skill_registry import (
    SkillDefinition,
    format_output_language_directive,
    render_a2ui_skill_prompt,
)

logger = logging.getLogger(__name__)

BARE_SKILL_DEFAULT_PROMPT = "Visualize the key structure or concepts from the current context."

_A2UI_QUEUED_TURN_NOTE = (
    "[Skill queued: a2ui] An interactive A2UI widget will be generated automatically "
    "after your explanation. Write a clear, concise Markdown/LaTeX explanation and "
    "do NOT draw Mermaid or ASCII diagrams."
)

_EPHEMERAL_A2UI_CLOSING_DIRECTIVE = (
    "Output ONLY ONE valid <a2ui>...</a2ui> block. "
    "Do not repeat the Markdown explanation or output <<<SQ>>>. "
    "Write all widget titles, labels, captions, and text in the language of [Assistant Answer] / [User Question]."
)

_EPHEMERAL_HTML_CLOSING_DIRECTIVE = (
    'Output ONLY ONE block: either `<a2ui>...</a2ui>` (preferred for `ArchitectureDiagram` model diagrams, tables, or quizzes) '
    'or a self-contained `<visual title="...">...</visual>` HTML/SVG block (preferred for bespoke visual explainers, token arcs, geometry, memory tiling, or live simulators; `$$...$$`/`$...$` KaTeX supported). '
    "Do not repeat the Markdown explanation or output <<<SQ>>>. "
    "Write all visual titles, labels, captions, and text in the language of [Assistant Answer] / [User Question]."
)

_SLASH_PREFIX_RE = re.compile(
    r"^\s*/([a-z][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$",
    re.IGNORECASE,
)

_SKILL_MARKER_LINE_FULL_RE = re.compile(
    r"^[ \t\-*]*<<<SKILL:([a-z][a-z0-9_-]{0,31})(?:\|([^>\r\n]{0,200}))?>>>[ \t]*\r?\n?$",
    re.IGNORECASE | re.ASCII,
)

_SKILL_MARKER_INLINE_RE = re.compile(
    r"<<<SKILL:([a-z][a-z0-9_-]{0,31})(?:\|([^>\r\n]{0,200}))?>>>",
    re.IGNORECASE | re.ASCII,
)

_SKILL_MARKER_ANY_RE = re.compile(
    r"(?:^[ \t\-*]*<<<SKILL:([a-z][a-z0-9_-]{0,31})(?:\|([^>\r\n]{0,200}))?>>>[ \t]*(?:\r?\n|$))"
    r"|(?:<<<SKILL:([a-z][a-z0-9_-]{0,31})(?:\|([^>\r\n]{0,200}))?>>>)",
    re.MULTILINE | re.IGNORECASE | re.ASCII,
)

_MARKER_HEAD = "<<<SKILL:"
_MARKER_HEAD_RE = re.compile(r"<<<SKILL:", re.IGNORECASE | re.ASCII)
_MARKER_CLOSE = ">>>"
_LEADING_LINE_CHARS = frozenset(" \t-*")
_MAX_LEADING_PREFIX = 16
_MAX_IN_PROGRESS_MARKER = 260

_MAX_QUESTION_CHARS = 1500
_MAX_FOCUS_CHARS = 240
_MAX_ANSWER_CHARS = 6000
_MAX_EVIDENCE_QUOTE_CHARS = 1000
_MAX_EVIDENCE_TOTAL_CHARS = 6000


@dataclass
class SkillInvocation:
    name: str
    focus: str = ""
    explicit: bool = False


@dataclass
class SkillRunContext:
    surface_kind: str
    session_key: str
    user_question: str
    answer_text: str
    focus_hint: str = ""
    evidence: List[Dict[str, Any]] = field(default_factory=list)
    allowed_doc_ids: Set[str] = field(default_factory=set)
    total_pages_by_doc: Dict[str, int] = field(default_factory=dict)
    valid_evidence_ids: Optional[Set[str]] = None
    default_doc_id: Optional[str] = None
    document_mode: str = "research"
    document_type: str = "research_paper"
    allowed_docs_meta: List[Dict[str, Any]] = field(default_factory=list)
    allow_sandbox_visual: bool = False
    surface_id: str = ""
    explicit: bool = False
    output_language: str = ""


@dataclass
class SkillResult:
    skill_name: str
    status: Literal["ok", "skipped", "failed"]
    ui_surface: Optional[Dict[str, Any]] = None
    extra_sse_events: List[Tuple[str, Dict[str, Any]]] = field(default_factory=list)
    failure_reason: Optional[str] = None


def parse_slash_skill_prefix(
    text: str,
    available_skills: Sequence[SkillDefinition],
) -> Tuple[List[str], str]:
    """Parse a leading `/<skill>` command against enabled `user_invocable` skills."""
    if not isinstance(text, str) or not text or not available_skills:
        return [], text if isinstance(text, str) else ""

    invocable = {
        skill.name.lower(): skill.name
        for skill in available_skills
        if skill.user_invocable
    }
    if not invocable:
        return [], text

    match = _SLASH_PREFIX_RE.match(text)
    if not match:
        return [], text

    canonical = invocable.get(match.group(1).lower())
    if not canonical:
        return [], text

    remainder = (match.group(2) or "").strip()
    if not remainder:
        remainder = BARE_SKILL_DEFAULT_PROMPT
    return [canonical], remainder


def extract_skill_invocations(
    text: str,
    available_skills: Sequence[SkillDefinition],
) -> Tuple[str, List[SkillInvocation]]:
    """Strip all `<<<SKILL:...>>>` markers and capture enabled skill invocations in order."""
    if not isinstance(text, str) or not text:
        return "", []

    enabled = {skill.name.lower(): skill.name for skill in available_skills}
    invocations: List[SkillInvocation] = []
    seen: Set[str] = set()

    def _replace(match: re.Match[str]) -> str:
        raw_name = match.group(1) or match.group(3) or ""
        raw_focus = match.group(2) if match.group(1) is not None else match.group(4)
        canonical = enabled.get(raw_name.lower())
        if canonical and canonical not in seen:
            seen.add(canonical)
            invocations.append(
                SkillInvocation(
                    name=canonical,
                    focus=(raw_focus or "").strip(),
                    explicit=False,
                )
            )
        return ""

    cleaned = _SKILL_MARKER_ANY_RE.sub(_replace, text)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned, invocations


class SkillMarkerStreamFilter:
    """Streaming filter that strips `<<<SKILL:...>>>` markers across arbitrary chunk splits.

    Holds back only the minimal trailing prefix that could be the start of a marker line
    (including optional leading whitespace/`-`/`*`) or inline `<<<SKILL:` marker while
    preserving ordinary `<<<` text intact.
    """

    def __init__(self, available_skills: Sequence[SkillDefinition]) -> None:
        self._enabled: Dict[str, str] = {
            skill.name.lower(): skill.name for skill in available_skills
        }
        self._buf: str = ""
        self._at_line_start: bool = True
        self._invocations: List[SkillInvocation] = []
        self._seen: Set[str] = set()

    def _record_invocation(self, raw_name: str, raw_focus: Optional[str]) -> None:
        canonical = self._enabled.get(raw_name.lower())
        if canonical and canonical not in self._seen:
            self._seen.add(canonical)
            self._invocations.append(
                SkillInvocation(
                    name=canonical,
                    focus=(raw_focus or "").strip(),
                    explicit=False,
                )
            )

    def _strip_inline_markers(self, text: str) -> str:
        def _replace(match: re.Match[str]) -> str:
            self._record_invocation(match.group(1), match.group(2))
            return ""

        return _SKILL_MARKER_INLINE_RE.sub(_replace, text)

    def _process_complete_line(self, line: str, at_line_start: bool) -> str:
        if at_line_start:
            full = _SKILL_MARKER_LINE_FULL_RE.fullmatch(line)
            if full:
                self._record_invocation(full.group(1), full.group(2))
                return ""
        return self._strip_inline_markers(line)

    @staticmethod
    def _should_hold_line_start(buf: str) -> bool:
        """Return True if an incomplete line at line-start can still match a marker line."""
        lead_len = 0
        n = len(buf)
        while lead_len < n and buf[lead_len] in _LEADING_LINE_CHARS:
            lead_len += 1

        if lead_len > _MAX_LEADING_PREFIX:
            return False
        if lead_len == n:
            return True

        rest = buf[lead_len:]
        if len(rest) < len(_MARKER_HEAD):
            return rest.isascii() and _MARKER_HEAD.startswith(rest.upper())
        head = rest[: len(_MARKER_HEAD)]
        if not (head.isascii() and head.upper() == _MARKER_HEAD):
            return False
        if len(rest) > _MAX_IN_PROGRESS_MARKER:
            return False

        close_idx = rest.find(_MARKER_CLOSE, len(_MARKER_HEAD))
        if close_idx == -1:
            return True
        after_close = rest[close_idx + len(_MARKER_CLOSE) :]
        return after_close.strip(" \t\r") == ""

    @staticmethod
    def _inline_marker_holdback(buf: str) -> int:
        """Return trailing character count in `buf` that could start or continue `<<<SKILL:`."""
        hold = 0

        last_head_idx = -1
        for match in _MARKER_HEAD_RE.finditer(buf):
            last_head_idx = match.start()
        if last_head_idx != -1 and (len(buf) - last_head_idx) <= _MAX_IN_PROGRESS_MARKER:
            hold = len(buf) - last_head_idx

        max_prefix = min(len(buf), len(_MARKER_HEAD) - 1)
        for k in range(max_prefix, 0, -1):
            suffix = buf[-k:]
            if suffix.isascii() and suffix.upper() == _MARKER_HEAD[:k]:
                if k > hold:
                    hold = k
                break
        return hold

    def feed(self, chunk: str) -> str:
        if not chunk:
            return ""
        self._buf += chunk
        out_parts: List[str] = []

        while "\n" in self._buf:
            nl_idx = self._buf.index("\n")
            line = self._buf[: nl_idx + 1]
            self._buf = self._buf[nl_idx + 1 :]
            cleaned = self._process_complete_line(line, self._at_line_start)
            if cleaned:
                out_parts.append(cleaned)
            self._at_line_start = True

        if not self._buf:
            return "".join(out_parts)

        if self._at_line_start and self._should_hold_line_start(self._buf):
            return "".join(out_parts)

        self._buf = self._strip_inline_markers(self._buf)
        if not self._buf:
            return "".join(out_parts)

        hold = self._inline_marker_holdback(self._buf)
        emit_len = len(self._buf) - hold
        if emit_len > 0:
            out_parts.append(self._buf[:emit_len])
            self._buf = self._buf[emit_len:]
            self._at_line_start = False

        return "".join(out_parts)

    def finish(self) -> Tuple[str, List[SkillInvocation]]:
        tail = ""
        if self._buf:
            tail = self._process_complete_line(self._buf, self._at_line_start)
            self._buf = ""
        self._at_line_start = True
        return tail, list(self._invocations)


def build_queued_skill_turn_note(
    requested_skills: Sequence[str],
    available_skills: Sequence[SkillDefinition],
) -> str:
    """Build per-turn `turn_header` notes for explicitly requested skills."""
    if not requested_skills or not available_skills:
        return ""

    by_name = {skill.name.lower(): skill for skill in available_skills}
    notes: List[str] = []
    seen: Set[str] = set()

    for raw_name in requested_skills:
        key = (raw_name or "").strip().lower()
        if not key or key in seen:
            continue
        skill = by_name.get(key)
        if skill is None:
            continue
        seen.add(key)

        if skill.mode == "post_answer":
            if skill.name == "a2ui":
                notes.append(_A2UI_QUEUED_TURN_NOTE)
            else:
                notes.append(
                    f"[Skill queued: {skill.name}] This skill will run automatically after your explanation."
                )
        elif skill.mode == "pre_answer":
            body = skill.body.strip()
            if body:
                notes.append(f"[Skill instructions: {skill.name}]\n{body}")

    return "\n\n".join(notes)


def _format_evidence_line(item: Dict[str, Any], *, include_doc_id: bool) -> str:
    quote = str(item.get("quote") or item.get("text") or item.get("content") or "").strip()
    if not quote:
        return ""
    quote = quote[:_MAX_EVIDENCE_QUOTE_CHARS]
    evidence_id = str(item.get("evidence_id") or "").strip()
    page_num = item.get("page_num")
    doc_id = str(item.get("doc_id") or "").strip() if include_doc_id else ""

    prefix_parts: List[str] = []
    if evidence_id:
        prefix_parts.append(f"[{evidence_id}]")
    if doc_id:
        prefix_parts.append(f"doc_id={doc_id}")
    if page_num is not None and str(page_num).strip() != "":
        prefix_parts.append(f"Page {page_num}")

    prefix = " ".join(prefix_parts)
    return f"{prefix}: {quote}" if prefix else quote


def _is_evidence_cited(evidence_id: str, answer_text: str) -> bool:
    if not evidence_id or not answer_text:
        return False
    return re.search(rf"(?<![A-Za-z0-9_]){re.escape(evidence_id)}(?![A-Za-z0-9_])", answer_text) is not None


def _format_bounded_evidence(ctx: SkillRunContext) -> str:
    if not ctx.evidence:
        return ""

    answer_text = ctx.answer_text or ""
    include_doc_id = ctx.surface_kind in ("compare", "graph") or len(ctx.allowed_doc_ids) > 1
    valid_items = [item for item in ctx.evidence if isinstance(item, dict)]

    # Prioritize evidence items explicitly cited in the assistant's answer while
    # preserving relative order within cited and uncited groups.
    ordered = sorted(
        valid_items,
        key=lambda item: (
            0
            if _is_evidence_cited(str(item.get("evidence_id") or "").strip(), answer_text)
            else 1
        ),
    )

    lines: List[str] = []
    used = 0
    for item in ordered:
        line = _format_evidence_line(item, include_doc_id=include_doc_id)
        if not line:
            continue
        sep_len = 1 if lines else 0
        remaining = _MAX_EVIDENCE_TOTAL_CHARS - used - sep_len
        if remaining <= 0:
            break
        if len(line) > remaining:
            if not lines or remaining >= 24:
                lines.append(line[:remaining])
            break
        lines.append(line)
        used += sep_len + len(line)

    return "\n".join(lines)


def _build_a2ui_ephemeral_user_prompt(ctx: SkillRunContext) -> str:
    sections: List[str] = [
        f"[User Question]\n{(ctx.user_question or '').strip()[:_MAX_QUESTION_CHARS]}",
    ]
    focus_clean = (ctx.focus_hint or "").strip()[:_MAX_FOCUS_CHARS]
    if focus_clean:
        sections.append(f"[Skill Focus]\n{focus_clean}")

    sections.append(
        f"[Assistant Answer (already shown to the user)]\n"
        f"{(ctx.answer_text or '').strip()[:_MAX_ANSWER_CHARS]}"
    )

    evidence_block = _format_bounded_evidence(ctx)
    if evidence_block:
        sections.append(f"[Supporting Evidence]\n{evidence_block}")

    base_closing = (
        _EPHEMERAL_HTML_CLOSING_DIRECTIVE
        if ctx.allow_sandbox_visual
        else _EPHEMERAL_A2UI_CLOSING_DIRECTIVE
    )
    closing = f"{base_closing}{format_output_language_directive(ctx.output_language)}"
    sections.append(closing)
    return "\n\n".join(sections)


async def run_post_answer_skill(
    skill: SkillDefinition,
    ctx: SkillRunContext,
    *,
    stream_fn: Optional[Callable[..., AsyncIterator[str]]] = None,
    timeout_seconds: float = 60.0,
) -> SkillResult:
    """Execute a `post_answer` skill ephemerally without mutating main conversation history."""
    if skill.mode != "post_answer" or skill.name != "a2ui":
        return SkillResult(
            skill_name=skill.name,
            status="skipped",
            failure_reason="unsupported_skill",
        )

    active_stream_fn = stream_fn or stream_chat
    try:
        sys_prompt = render_a2ui_skill_prompt(
            ctx.surface_kind,
            document_mode=ctx.document_mode,
            document_type=ctx.document_type,
            allow_sandbox_visual=ctx.allow_sandbox_visual,
            allowed_docs=ctx.allowed_docs_meta or None,
            ephemeral=True,
            output_language=ctx.output_language,
        )
        user_prompt = _build_a2ui_ephemeral_user_prompt(ctx)
        eph_session = ephemeral_session_id(ctx.session_key or "_anonymous")

        async def _collect() -> str:
            chunks: List[str] = []
            async for token in active_stream_fn(
                sys_prompt,
                [{"role": "user", "content": user_prompt}],
                session_id=eph_session,
                config_group="chat",
                usage_label="a2ui_skill",
            ):
                if token:
                    chunks.append(str(token))
            return "".join(chunks)

        raw = await asyncio.wait_for(_collect(), timeout=timeout_seconds)
    except Exception as exc:
        logger.warning(
            "a2ui ephemeral skill failed (surface=%s, reason=timeout_or_error, error=%r)",
            ctx.surface_kind,
            exc,
        )
        return SkillResult(
            skill_name="a2ui",
            status="failed",
            failure_reason="timeout_or_error",
        )

    if ctx.allow_sandbox_visual:
        _, raw_html = extract_html_visual_from_text(raw)
        if raw_html:
            surface, reason = compile_html_visual_surface_with_reason(
                raw,
                surface_id=ctx.surface_id or "a2ui_skill",
                allowed_doc_ids=ctx.allowed_doc_ids,
                total_pages_by_doc=ctx.total_pages_by_doc,
                valid_evidence_ids=ctx.valid_evidence_ids,
                default_doc_id=ctx.default_doc_id,
                allow_sandbox_visual=True,
            )
            if surface is None:
                failure_reason = reason or "validation_rejected"
                logger.warning(
                    "a2ui html visual compile failed (surface=%s, reason=%s, chars=%d, snippet=%r)",
                    ctx.surface_kind,
                    failure_reason,
                    len(raw_html),
                    raw_html[:200],
                )
                return SkillResult(
                    skill_name="a2ui",
                    status="failed",
                    failure_reason=failure_reason,
                )
            return SkillResult(
                skill_name="a2ui",
                status="ok",
                ui_surface=surface,
            )

    _, raw_a2ui = extract_a2ui_from_text(raw)
    if not raw_a2ui:
        logger.warning(
            "a2ui ephemeral skill failed (surface=%s, reason=no_a2ui_block, chars=%d, snippet=%r)",
            ctx.surface_kind,
            len(raw),
            raw[:200],
        )
        return SkillResult(
            skill_name="a2ui",
            status="failed",
            failure_reason="no_a2ui_block",
        )

    surface, reason = compile_and_validate_surface_with_reason(
        raw_a2ui,
        surface_id=ctx.surface_id or "a2ui_skill",
        allowed_doc_ids=ctx.allowed_doc_ids,
        total_pages_by_doc=ctx.total_pages_by_doc,
        valid_evidence_ids=ctx.valid_evidence_ids,
        default_doc_id=ctx.default_doc_id,
        allow_sandbox_visual=ctx.allow_sandbox_visual,
    )
    if surface is None:
        failure_reason = reason or "validation_rejected"
        logger.warning(
            "a2ui compile failed (surface=%s, reason=%s, chars=%d, snippet=%r)",
            ctx.surface_kind,
            failure_reason,
            len(raw_a2ui),
            raw_a2ui[:200],
        )
        return SkillResult(
            skill_name="a2ui",
            status="failed",
            failure_reason=failure_reason,
        )

    return SkillResult(
        skill_name="a2ui",
        status="ok",
        ui_surface=surface,
    )
