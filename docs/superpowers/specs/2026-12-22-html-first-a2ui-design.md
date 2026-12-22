# EasyPaper HTML-First A2UI Visuals Design

**Date:** 2026-12-22
**Status:** Approved
**Scope:** Shift the `a2ui` ephemeral skill to HTML/SVG-first (`SandboxVisual`) when sandbox visuals are allowed, add direct `<visual>` / ```` ```html ```` parsing into validated `SandboxVisual` surfaces, align `SandboxVisual` iframe styling with EasyPaper's editorial design language, and capture side-by-side comparison screenshots against declarative A2UI widgets.

## 1. Intent & Why

LLMs generate rich diagrams, equations, and interactive explanations far more reliably in self-contained HTML/SVG/CSS than in custom 25-primitive Line DSL. EasyPaper already ships an isolated `SandboxVisual` iframe host (`sandbox="allow-scripts"`, opaque origin, offline CSP `connect-src 'none'`, `postMessage` bridge) enabled across all 7 providers on non-`local_only` documents. Previously, however, `SandboxVisual` was treated as a last resort wrapped inside triple-quoted Line DSL strings (`SandboxVisual(html="""...""", css="""...""", js="""...""")`), which caused escaping failures and left iframe content visually disconnected from EasyPaper's editorial A2UI aesthetic.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Keep the single `a2ui` skill, `/a2ui` trigger, `<<<SKILL:a2ui|...>>>` marker, and `chats.ui_payload` A2UI v1.0 schema unchanged.
- Make ephemeral `a2ui` execution **HTML-first** whenever `allow_sandbox_visual=True`: load `backend/skills/a2ui/HTML_VISUAL.md` and accept direct `<visual title="..." caption="..." height="...">...</visual>` or ```` ```html ... ``` ```` output, compiling it into a canonical `SandboxVisual` surface through existing security/size gates (`_is_sandbox_code_safe`, `compile_and_validate_surface_dict`).
- Preserve 100% fallback & compatibility:
  - When `allow_sandbox_visual=False` (`local_only` documents or user disabled Sandbox visuals in Settings), use the declarative `SKILL.md` Line DSL and never compile raw HTML into `SandboxVisual`.
  - When `allow_sandbox_visual=True` and the LLM still emits `<a2ui>...</a2ui>` Line DSL, fall back seamlessly to `extract_a2ui_from_text` + `compile_and_validate_surface_with_reason`.
  - Preserve `build_a2ui_prompt_instructions()` (`ephemeral=False`), zero-token Mermaid fast-path (`mermaid_to_a2ui.py`), and multilingual output-language directives (`output_language`).
- Align `SandboxVisual` iframe tokens, base editorial utility classes (`.ep-card`, `.ep-badge`, `.ep-cite`, `.ep-grid`, `.ep-row`, `.ep-stack`), declarative `[data-ep-page]` PDF page-jump delegation, `window.easypaper.jumpPage(...)`, and clean static-visual header chrome (hiding `Reset` when `js` is empty; omitting redundant badge text when `title` is present).

### Non-Goals
- Do not add a second skill (keep single `a2ui` skill).
- Do not remove existing declarative A2UI primitives or change DB schemas.
- Do not weaken `SandboxVisual` CSP, `sandbox="allow-scripts"`, or `_UNSAFE_SANDBOX_PATTERNS` security checks.

## 3. Approaches Considered

| Approach | Trade-offs | Decision |
|---|---|---|
| **A. HTML-first inside `a2ui` skill + direct `<visual>`/```` ```html ```` compiler (Chosen)** | Zero new skills/UI confusion, zero DB migrations, eliminates DSL triple-quote escaping bugs, preserves `local_only` declarative fallback and existing saved chats. | **Chosen** (User approved). |
| **B. Separate `html` skill alongside `a2ui`** | Violates single-skill simplicity, adds catalog tokens, and splits model intent between two visual skills. | Rejected. |
| **C. Keep Line DSL `SandboxVisual(...)` syntax and only edit prompt wording** | Models still break triple-quote escaping in HTML/CSS/JS and split markup awkwardly across 3 string args. | Rejected. |

## 4. Architecture Summary

1. **Skill Template (`backend/skills/a2ui/HTML_VISUAL.md` + `backend/services/skill_registry.py`)**:
   - `render_a2ui_skill_prompt(..., ephemeral=True, allow_sandbox_visual=True)` renders `HTML_VISUAL.md` with `{{SURFACE_HINT}}`, `{{ALLOWED_DOCS}}`, and `{{OUTPUT_LANGUAGE}}`.
   - `HTML_VISUAL.md` documents `<visual title="..." caption="..." height="...">...</visual>`, EasyPaper `--ep-*` tokens + `.ep-*` utility classes, `320px–700px` sidebar responsiveness, declarative `<button data-ep-page="N" class="ep-cite">p. N</button>` & `window.easypaper.jumpPage(...)`, strict offline rules, and 1 compiler/security-verified example.
2. **Direct HTML Visual Extraction & Compilation (`backend/services/a2ui_protocol.py` + `backend/services/skill_harness.py`)**:
   - `extract_html_visual_from_text(raw_text)` extracts `<visual ...>...</visual>` (preferred) or ```` ```html ... ``` ```` with optional `title`, `caption`, `height` attributes.
   - `compile_html_visual_surface_with_reason(...)` validates raw source against `_is_sandbox_code_safe` **before** splitting `<style>` → `css` and inline `<script>` → `js` (so external `<script src=...>` or `<iframe ...>` is strictly rejected, never silently stripped), strips outer `<!doctype>`/`<html>`/`<head>`/`<body>` wrappers cleanly, and validates via `compile_and_validate_surface_dict(..., allow_sandbox_visual=allow_sandbox_visual)`.
   - `run_post_answer_skill` tries direct HTML visual first when `ctx.allow_sandbox_visual` is `True`, falling back to `<a2ui>` Line DSL when no HTML block is present.
3. **Frontend Editorial Alignment (`frontend/src/a2ui/sandboxVisualHost.js` + `frontend/src/styles/a2ui.css`)**:
   - Export `--ep-border-subtle`, `--ep-well`, `--ep-hover`, `--ep-info`, `--ep-mono` in `readEasyPaperThemeTokens()`.
   - Provide lightweight editorial base CSS & `.ep-card`, `.ep-badge`, `.ep-cite`, `.ep-grid`, `.ep-row`, `.ep-stack`, `.ep-kv` classes inside `buildSandboxSrcdoc()` *before* user `${safeCss}`.
   - Add `window.easypaper.jumpPage(pageNum, docId, quote)` and delegated `[data-ep-page]` click handling inside `#__ep_root__` so zero-JS diagrams support PDF page jumps natively.
   - Hide `Reset` when `component.js` is blank; suppress redundant `.a2ui-sandbox-tag` when `component.title` is set; allow `Expand` up to `Math.min(Math.max(measuredHeight, 540), 960)`.
