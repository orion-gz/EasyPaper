"""Progressive-disclosure skill registry, stdlib YAML frontmatter parser, and A2UI renderer."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import sys
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

SkillMode = Literal["post_answer", "pre_answer", "backend_action"]

_SKILL_NAME_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
_YAML_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*$")
_VALID_MODES = frozenset({"post_answer", "pre_answer", "backend_action"})
_DEFAULT_SURFACES: Tuple[str, ...] = ("single", "compare", "graph")

_SKILL_CACHE: Dict[Path, Dict[str, "SkillDefinition"]] = {}


@dataclass(frozen=True)
class SkillDefinition:
    name: str
    description: str
    mode: SkillMode
    surfaces: Tuple[str, ...]
    user_invocable: bool
    setting_flag: Optional[str]
    body: str
    path: Path


def get_skills_root() -> Path:
    """Resolve the skills root directory across env override, PyInstaller frozen bundle, and dev tree."""
    env_dir = (os.getenv("EASYPAPER_SKILLS_DIR") or "").strip()
    if env_dir:
        return Path(env_dir)
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            return Path(meipass) / "skills"
    return Path(__file__).resolve().parent.parent / "skills"


def _unquote_scalar(token: str) -> Optional[str]:
    """Strip matching single or double quotes from a YAML scalar token."""
    if len(token) < 2:
        return None
    quote = token[0]
    if quote not in ('"', "'") or token[-1] != quote:
        return None
    inner = token[1:-1]
    if quote == '"':
        inner = inner.replace('\\"', '"').replace("\\\\", "\\")
    else:
        inner = inner.replace("''", "'")
    return inner


def _parse_scalar(raw: str) -> Any:
    """Parse a minimal YAML scalar (quoted string, bool, null, or unquoted string)."""
    val = raw.strip()
    if not val:
        return None
    if val[0] in ('"', "'"):
        unquoted = _unquote_scalar(val)
        if unquoted is None:
            raise ValueError(f"Unclosed quoted string: {val!r}")
        return unquoted
    lowered = val.lower()
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    if lowered in ("null", "~"):
        return None
    return val


def _parse_inline_list(raw: str) -> List[Any]:
    """Parse a YAML inline list like `[single, compare, graph]` without PyYAML."""
    inner = raw[1:-1].strip()
    if not inner:
        return []
    items: List[str] = []
    buf: List[str] = []
    in_quote: Optional[str] = None
    escaped = False
    for ch in inner:
        if escaped:
            buf.append(ch)
            escaped = False
            continue
        if in_quote == '"' and ch == "\\":
            buf.append(ch)
            escaped = True
            continue
        if ch in ('"', "'"):
            if in_quote is None:
                in_quote = ch
            elif in_quote == ch:
                in_quote = None
            buf.append(ch)
            continue
        if ch == "," and in_quote is None:
            token = "".join(buf).strip()
            if not token:
                raise ValueError("Empty element in inline YAML list")
            items.append(token)
            buf = []
            continue
        buf.append(ch)
    if in_quote is not None:
        raise ValueError("Unclosed quote inside inline YAML list")
    tail = "".join(buf).strip()
    if tail:
        items.append(tail)
    return [_parse_scalar(item) for item in items]


def _parse_frontmatter(raw_text: str) -> Tuple[Optional[Dict[str, Any]], str]:
    """Parse `---` YAML frontmatter using Python stdlib only.

    Returns `(metadata_dict, body)` or `(None, raw_text)` when malformed/unclosed.
    """
    text = raw_text.lstrip("\ufeff")
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        return None, raw_text

    end_idx: Optional[int] = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return None, raw_text

    meta: Dict[str, Any] = {}
    pending_list_key: Optional[str] = None
    pending_empty_key: Optional[str] = None

    try:
        for raw_line in lines[1:end_idx]:
            stripped = raw_line.strip()
            if not stripped or stripped.startswith("#"):
                continue

            if stripped.startswith("- ") or stripped == "-":
                target_key = pending_list_key or pending_empty_key
                if not target_key:
                    return None, raw_text
                if pending_empty_key:
                    meta[target_key] = []
                    pending_list_key = target_key
                    pending_empty_key = None
                item_raw = stripped[1:].strip()
                if not item_raw:
                    return None, raw_text
                meta[target_key].append(_parse_scalar(item_raw))
                continue

            if pending_empty_key:
                meta[pending_empty_key] = None
                pending_empty_key = None
            pending_list_key = None

            if ":" not in raw_line or raw_line[0].isspace():
                return None, raw_text
            key_part, val_part = raw_line.split(":", 1)
            key = key_part.strip()
            if not _YAML_KEY_RE.match(key):
                return None, raw_text

            val_str = val_part.strip()
            if not val_str:
                pending_empty_key = key
                continue
            if val_str.startswith("["):
                if not val_str.endswith("]"):
                    return None, raw_text
                meta[key] = _parse_inline_list(val_str)
                continue
            meta[key] = _parse_scalar(val_str)

        if pending_empty_key:
            meta[pending_empty_key] = None
    except ValueError:
        return None, raw_text

    body = "".join(lines[end_idx + 1 :]).lstrip("\r\n")
    return meta, body


def _validate_skill(meta: Dict[str, Any], body: str, skill_path: Path) -> Optional[SkillDefinition]:
    """Validate parsed SKILL.md metadata against the frontmatter contract."""
    name = meta.get("name")
    if not isinstance(name, str) or not _SKILL_NAME_RE.match(name):
        logger.warning("Skipping skill %s: invalid or missing 'name' (%r)", skill_path, name)
        return None
    if name != skill_path.parent.name:
        logger.warning(
            "Skipping skill %s: frontmatter name %r does not match directory %r",
            skill_path,
            name,
            skill_path.parent.name,
        )
        return None

    description = meta.get("description")
    if not isinstance(description, str) or not description.strip():
        logger.warning("Skipping skill %s: missing or empty 'description'", skill_path)
        return None

    raw_mode = meta.get("mode", "post_answer")
    if raw_mode is None:
        raw_mode = "post_answer"
    if not isinstance(raw_mode, str) or raw_mode not in _VALID_MODES:
        logger.warning("Skipping skill %s: invalid 'mode' (%r)", skill_path, raw_mode)
        return None

    raw_surfaces = meta.get("surfaces")
    if raw_surfaces is None:
        surfaces = _DEFAULT_SURFACES
    elif isinstance(raw_surfaces, list):
        cleaned = tuple(s.strip().lower() for s in raw_surfaces if isinstance(s, str) and s.strip())
        if not cleaned or len(cleaned) != len(raw_surfaces):
            logger.warning("Skipping skill %s: invalid 'surfaces' entries (%r)", skill_path, raw_surfaces)
            return None
        surfaces = cleaned
    else:
        logger.warning("Skipping skill %s: 'surfaces' must be a list (%r)", skill_path, raw_surfaces)
        return None

    raw_user_invocable = meta.get("user_invocable", True)
    if raw_user_invocable is None:
        raw_user_invocable = True
    if not isinstance(raw_user_invocable, bool):
        logger.warning("Skipping skill %s: 'user_invocable' must be boolean (%r)", skill_path, raw_user_invocable)
        return None

    raw_flag = meta.get("setting_flag", None)
    if raw_flag is None:
        setting_flag: Optional[str] = None
    elif isinstance(raw_flag, str) and raw_flag.strip():
        setting_flag = raw_flag.strip()
    else:
        logger.warning("Skipping skill %s: invalid 'setting_flag' (%r)", skill_path, raw_flag)
        return None

    return SkillDefinition(
        name=name,
        description=description.strip(),
        mode=raw_mode,  # type: ignore[arg-type]
        surfaces=surfaces,
        user_invocable=raw_user_invocable,
        setting_flag=setting_flag,
        body=body,
        path=skill_path,
    )


def discover_skills(
    skills_dir: Optional[Path] = None,
    *,
    use_cache: bool = True,
) -> Dict[str, SkillDefinition]:
    """Discover and validate `*/SKILL.md` definitions under the skills root directory."""
    root = skills_dir if skills_dir is not None else get_skills_root()
    try:
        cache_key = root.resolve()
    except OSError:
        cache_key = root

    if use_cache and cache_key in _SKILL_CACHE:
        return dict(_SKILL_CACHE[cache_key])

    discovered: Dict[str, SkillDefinition] = {}
    if not root.is_dir():
        return discovered

    for entry in sorted(root.iterdir(), key=lambda p: p.name):
        if not entry.is_dir():
            continue
        skill_path = entry / "SKILL.md"
        if not skill_path.is_file():
            continue
        try:
            raw_text = skill_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            logger.warning("Skipping skill %s: failed to read (%s)", skill_path, exc)
            continue

        meta, body = _parse_frontmatter(raw_text)
        if meta is None:
            logger.warning("Skipping skill %s: malformed or unclosed YAML frontmatter", skill_path)
            continue

        skill = _validate_skill(meta, body, skill_path)
        if skill is None:
            continue
        discovered[skill.name] = skill

    _SKILL_CACHE[cache_key] = discovered
    return dict(discovered)


def get_skill(name: str, skills_dir: Optional[Path] = None) -> Optional[SkillDefinition]:
    """Return a single discovered skill by name, or None."""
    norm = (name or "").strip()
    if not norm:
        return None
    return discover_skills(skills_dir).get(norm)


def list_enabled_skills(
    surface: str,
    flags: Optional[Dict[str, bool]] = None,
    *,
    skills_dir: Optional[Path] = None,
) -> List[SkillDefinition]:
    """Return skills enabled for the target surface and boolean feature flags."""
    norm_surface = (surface or "").strip().lower()
    if not norm_surface:
        return []
    enabled: List[SkillDefinition] = []
    for skill in discover_skills(skills_dir).values():
        if norm_surface not in skill.surfaces:
            continue
        if skill.setting_flag and flags is not None and not flags.get(skill.setting_flag, False):
            continue
        enabled.append(skill)
    return enabled


def build_skills_catalog_prompt(
    skills: Sequence[SkillDefinition],
    *,
    include_sq_hint: bool = False,
) -> str:
    """Build the compact `[AVAILABLE SKILLS]` catalog block for Step 1 system prompts."""
    if not skills:
        return ""
    sq_part = " (after <<<SQ>>> if follow-up questions are present)" if include_sq_hint else ""
    has_a2ui = any(s.name == "a2ui" for s in skills)
    if has_a2ui:
        trigger_rule = (
            "Whenever the user asks to draw, diagram, visualize, plot, simulate, compare visually, "
            "quiz, or build visual intuition (architectures, attention/token flows, math/geometry, "
            "memory/hardware, charts, timelines), you MUST append ONE marker line at the very end"
            f"{sq_part} instead of Mermaid (```mermaid), ASCII art or HTML code:"
        )
    else:
        trigger_rule = (
            "If a skill genuinely helps this turn, append ONE marker line at the very end of your response"
            f"{sq_part}:"
        )
    lines = [
        "[AVAILABLE SKILLS]",
        trigger_rule,
        "<<<SKILL:name|short focus>>>",
        "Omit the marker for plain factual or short text answers.",
        "Available skills:",
    ]
    for skill in skills:
        lines.append(f"- {skill.name}: {skill.description}")
    return "\n".join(lines)


def compute_skills_catalog_version(skills: Sequence[SkillDefinition]) -> str:
    """Compute a deterministic 8-char SHA-256 hex digest over active skill names & descriptions."""
    if not skills:
        return ""
    canonical = json.dumps(
        [[s.name, s.description] for s in sorted(skills, key=lambda item: item.name)],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:8]


def _load_builtin_a2ui_body() -> str:
    """Load the `a2ui` skill body from the resolved skills dir or built-in fallback."""
    skill = get_skill("a2ui")
    if skill is not None:
        return skill.body
    fallback_path = Path(__file__).resolve().parent.parent / "skills" / "a2ui" / "SKILL.md"
    if fallback_path.is_file():
        meta, body = _parse_frontmatter(fallback_path.read_text(encoding="utf-8"))
        if meta is not None:
            return body
    raise FileNotFoundError("Built-in a2ui/SKILL.md could not be loaded")


def _load_builtin_html_visual_body() -> str:
    """Load the HTML-first visual template alongside `a2ui/SKILL.md`."""
    candidates = [
        get_skills_root() / "a2ui" / "HTML_VISUAL.md",
        Path(__file__).resolve().parent.parent / "skills" / "a2ui" / "HTML_VISUAL.md",
    ]
    for path in candidates:
        if path.is_file():
            return path.read_text(encoding="utf-8").strip()
    raise FileNotFoundError("Built-in a2ui/HTML_VISUAL.md could not be loaded")


def format_output_language_directive(output_language: str) -> str:
    """Build an explicit widget output-language directive when a target tag is provided."""
    out_lang = (output_language or "").strip()
    if not out_lang:
        return ""
    try:
        from services.languages import language_name
        lang_label = f"{language_name(out_lang)} ({out_lang})"
    except ValueError:
        lang_label = out_lang
    return f" Required widget output language: {lang_label}."


def render_a2ui_skill_prompt(
    surface_kind: str = "single",
    *,
    document_mode: str = "research",
    document_type: str = "research_paper",
    allow_sandbox_visual: bool = False,
    allowed_docs: Optional[List[Dict[str, Any]]] = None,
    ephemeral: bool = False,
    output_language: str = "",
) -> str:
    """Render `backend/skills/a2ui/SKILL.md` for standalone or ephemeral execution."""
    if surface_kind == "compare":
        use_hint = (
            "Prefer CompareDiff, Table, LineScatterChart, Metric, BarChart, Timeline, Tabs, CitationChip, "
            "and Button(jump_page/open_document/ask_followup) when comparing papers, assumptions, trade-offs, or metrics."
        )
        specialized_block = """  * Comparison & Visual Primitives:
    - CompareDiff(title, leftTitle, rightTitle, leftTone, rightTone, items=[{aspect, left, right, left_doc_id, left_page_num, right_doc_id, right_page_num}], caption)
    - LineScatterChart(title, mode="line"|"scatter"|"both", xScale="linear"|"log", xLabel, yLabel, series=[{label, color, dashed, points=[{x, y, label, highlight, doc_id, page_num}]}], caption)
    - Timeline(title, events=[{date, title, summary, badge, highlight, doc_id, page_num}], caption)
    - ArchitectureDiagram(title, direction="TB"|"BT"|"LR", nodes=[{id, label, shape, kind, badge, stack, span, detail, page_num, doc_id}], edges=[{from, to, label, style}], caption)"""
    elif surface_kind == "graph":
        use_hint = (
            "Prefer Timeline (for research lineage), CompareDiff, Table, Card, Tabs, Metric, CitationChip, "
            "and Button(open_document/compare_docs/ask_followup) when synthesizing relationships, citations, or concepts across graph papers."
        )
        specialized_block = """  * Graph Synthesis Primitives:
    - Timeline(title, events=[{date, title, summary, badge, highlight, doc_id, page_num}], caption)
    - CompareDiff(title, leftTitle, rightTitle, leftTone, rightTone, items=[{aspect, left, right, left_doc_id, left_page_num, right_doc_id, right_page_num}], caption)
    - LineScatterChart(title, mode="line"|"scatter"|"both", xScale="linear"|"log", xLabel, yLabel, series=[{label, color, dashed, points=[{x, y, label, highlight, doc_id, page_num}]}], caption)"""
    elif document_mode == "general":
        use_hint = (
            f"For general document ({document_type}), prefer AlgorithmStepper for step-by-step procedures, "
            "Timeline for schedules/revisions, CompareDiff for option/clause contrasts, CheckBox/Collapsible checklists, "
            "Table for options/rules, Metric/BarChart for figures, ChoiceGroup for quizzes or forms, and CitationChip/Button."
        )
        specialized_block = """  * Structured Document Primitives:
    - AlgorithmStepper(title, steps=[{title, code, detail, state=[{name, value}], page_num, doc_id}], caption)
    - Timeline(title, events=[{date, title, summary, badge, highlight, doc_id, page_num}], caption)
    - CompareDiff(title, leftTitle, rightTitle, leftTone, rightTone, items=[{aspect, left, right, left_doc_id, left_page_num, right_doc_id, right_page_num}], caption)
    - FormulaExplorer(title, latex, terms=[{symbol, name, role, color, page_num, doc_id}], params=[{name, label, min, max, step, defaultValue, unit}], curves=[{label, expr, color, dashed}], xRange=[min, max], xLabel, yLabel, page_num, doc_id)"""
    else:
        use_hint = (
            f"For research document ({document_type}), prefer ArchitectureDiagram for model/pipeline architectures, "
            "FormulaExplorer for equations & parameter curves, AlgorithmStepper for algorithms/pseudocode, "
            "LineScatterChart for training/scaling/Pareto curves, MatrixHeatmap for attention/confusion/2D ablation grids, "
            "CompareDiff for baseline vs proposed trade-offs, Timeline for related work lineage, and Metric/BarChart/Table/ChoiceGroup/CitationChip."
        )
        specialized_block = """  * Scientific & Research Primitives:
    - ArchitectureDiagram(title, direction="TB"|"BT"|"LR", nodes=[{id, label, shape, kind="input"|"module"|"attention"|"loss"|"data"|"output", badge, stack=true|"h"|"×N", span=true, detail, page_num, doc_id}], edges=[{from, to, label, style="solid"|"dashed"}], caption)
      (Use `direction="BT"` for bottom-to-top ML papers and `stack=true` or `stack="h"`/`"×N"` for 2.5D layered parallel heads/repeated blocks with an optional right-side brace count.)
    - FormulaExplorer(title, latex, terms=[{symbol, name, role, color, page_num, doc_id}], params=[{name, label, min, max, step, defaultValue, unit}], curves=[{label, expr, color, dashed}], xRange=[min, max], xLabel, yLabel, page_num, doc_id)
      (Curve `expr` uses `x`, param names, `+ - * / ^`, and `sin/cos/tan/exp/log/ln/sqrt/abs/tanh/sigmoid/relu/min/max/pi/e`.)
    - AlgorithmStepper(title, steps=[{title, code, detail, state=[{name, value}], page_num, doc_id}], caption)
    - LineScatterChart(title, mode="line"|"scatter"|"both", xScale="linear"|"log", xLabel, yLabel, series=[{label, color, dashed, points=[{x, y, label, highlight, doc_id, page_num}]}], caption)
    - MatrixHeatmap(title, rows=[...], cols=[...], values=[[...]], unit, tone="accent"|"info"|"success"|"warning", showValues, page_num, doc_id, caption)
    - CompareDiff(title, leftTitle, rightTitle, leftTone, rightTone, items=[{aspect, left, right, left_doc_id, left_page_num, right_doc_id, right_page_num}], caption)
    - Timeline(title, events=[{date, title, summary, badge, highlight, doc_id, page_num}], caption)"""

    docs_block = ""
    if allowed_docs:
        lines = []
        for item in allowed_docs[:8]:
            did = str(item.get("doc_id") or "").strip()
            title = str(item.get("title") or did).strip()[:80]
            pages = item.get("total_pages")
            page_part = f", {pages}p" if pages else ""
            if did:
                lines.append(f'  - doc_id="{did}" ({title}{page_part})')
        if lines:
            docs_block = "\nAllowed doc_id values:\n" + "\n".join(lines)

    if ephemeral and allow_sandbox_visual:
        if surface_kind == "compare":
            html_hint = (
                "For multi-paper comparison, design a thesis-first side-by-side interactive visual contrasting the papers' mechanisms, "
                "assumptions, or trade-offs on `<canvas>` (`window.easypaper.viz.setupCanvas` + `theme()`) or inline `<svg>` (`animateSvgFlow`) "
                "driven by a shared control, and include `data-ep-doc` + `data-ep-page` on `.ep-cite` buttons."
            )
        elif surface_kind == "graph":
            html_hint = (
                "For research-graph synthesis, design a thesis-first interactive lineage, causal evolution, or comparative visual "
                "using `<canvas>` (`window.easypaper.viz.setupCanvas` + `theme()`) or inline `<svg>` (`animateSvgFlow`), "
                "and include `data-ep-doc` + `data-ep-page` on `.ep-cite` buttons."
            )
        elif document_mode == "general":
            html_hint = (
                f"For general document ({document_type}), design a thesis-first interactive visual (animated process flow, scenario calculator, "
                "timeline, or option comparison using `<canvas>` `window.easypaper.viz.setupCanvas` + `theme()` or inline `<svg>` `animateSvgFlow`) "
                "with `.ep-cite` page-jump buttons."
            )
        else:
            html_hint = (
                f"For research document ({document_type}), design a thesis-first interactive visual around the paper's actual claim, bottleneck, or mechanism: "
                "use custom `<canvas>` (`window.easypaper.viz.setupCanvas` + `theme()`) or inline SVG (`animateSvgFlow`) paired with whichever standalone I/O components fit best "
                "(segmented switches, `<select>`, checkboxes, text/number inputs, step/play controls, clickable canvas/SVG, sliders, live `<output>` KPIs, `.ep-bar` bars, `.ep-table` tables, `.ep-log` traces — never `<form>`, never flat card stacks or generic box templates) "
                "with EasyPaper `--ep-*` tokens and `.ep-cite` page-jump buttons."
            )
        html_template = _load_builtin_html_visual_body()
        rendered_html = (
            html_template.replace("{{SURFACE_HINT}}", html_hint)
            .replace("{{ALLOWED_DOCS}}", docs_block)
            .replace("{{OUTPUT_LANGUAGE}}", format_output_language_directive(output_language))
        )
        return f"\n{rendered_html}" if not rendered_html.startswith("\n") else rendered_html

    sandbox_block = ""
    if allow_sandbox_visual:
        sandbox_block = """
Optional interactive visualization widget (use ONLY when a custom plot or live simulator genuinely beats built-in scientific/data primitives; max 1 per answer):
- SandboxVisual(title="...", html=\"\"\"...\"\"\", css=\"\"\"...\"\"\", js=\"\"\"...\"\"\", height=300, fallbackText="...")
  * Must be 100% self-contained (NO external URLs, NO CDN scripts, NO fetch/network calls, NO location/navigation).
  * Use EasyPaper CSS variables: var(--ep-bg), var(--ep-surface), var(--ep-text), var(--ep-text-secondary), var(--ep-border), var(--ep-accent), var(--ep-on-accent).
  * You may use `window.easypaper.viz.setupCanvas`, `animateSvgFlow`, `theme()`, `window.easypaper.emitAction({scope:"local", name:"jump_page", page_num:5})`, or `window.easypaper.resize()`."""

    if ephemeral:
        mode_directive = (
            "Output ONLY ONE valid `<a2ui>...</a2ui>` block. "
            "Do not repeat the Markdown explanation or output `<<<SQ>>>`. "
            "Write all widget titles, labels, captions, and text in the language of `[Assistant Answer]` / `[User Question]`."
        )
    else:
        mode_directive = (
            "Always write a clear, complete Markdown/LaTeX answer first (followed by `<<<SQ>>>` if follow-up questions apply), "
            "then append ONE `<a2ui>...</a2ui>` block at the very end of your response. "
            "Do NOT add `<a2ui>` for simple short answers. "
            "Write all widget titles, labels, captions, and text in the same language as your answer and the user's question."
        )

    mode_directive = f"{mode_directive}{format_output_language_directive(output_language)}"

    template = _load_builtin_a2ui_body()
    rendered = (
        template.replace("{{MODE_DIRECTIVE}}", mode_directive)
        .replace("{{SPECIALIZED_PRIMITIVES}}", specialized_block)
        .replace("{{SURFACE_HINT}}", use_hint)
        .replace("{{ALLOWED_DOCS}}", docs_block)
        .replace("{{SANDBOX_BLOCK}}", sandbox_block)
    )
    return f"\n{rendered}" if not rendered.startswith("\n") else rendered
