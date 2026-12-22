# EasyPaper HTML-First A2UI Visuals Implementation Plan

**Goal:** Shift EasyPaper's ephemeral `a2ui` skill to HTML/SVG-first (`SandboxVisual`) when allowed, parse direct `<visual>` / ```` ```html ```` responses through existing security gates, align iframe styling with EasyPaper's editorial design system, and capture side-by-side comparison screenshots against declarative A2UI widgets.

**Spec:** [2026-12-22-html-first-a2ui-design.md](../specs/2026-12-22-html-first-a2ui-design.md)

## Global Constraints
- **No new third-party dependencies**: Pure Python stdlib + existing FastAPI/ES modules.
- **Security invariants intact**: Never loosen `_UNSAFE_SANDBOX_PATTERNS`, `MAX_SANDBOX_*` caps, `sandbox="allow-scripts"`, or offline CSP `connect-src 'none'`; `local_only` and `allow_sandbox_visual=False` must reject raw HTML compilation and stay on declarative A2UI primitives.
- **Multilingual & backward compatibility**: Preserve `output_language` directives (`format_output_language_directive`), `build_a2ui_prompt_instructions()` (`ephemeral=False`), `[Supporting Evidence]\n...\n\nOutput ONLY ONE` prompt structure, and all existing `test_a2ui_protocol.py` / `sandboxVisualHost.test.js` contracts.

## Tasks

### Task 1: Backend HTML-First Template, Direct HTML-to-`SandboxVisual` Compiler & Skill Harness Integration
- Create `backend/skills/a2ui/HTML_VISUAL.md` (with verified `<visual>...</visual>` example).
- Modify `backend/services/a2ui_protocol.py`: add `extract_html_visual_from_text(...)` and `compile_html_visual_surface_with_reason(...)`.
- Modify `backend/services/skill_registry.py`: load `HTML_VISUAL.md` in `render_a2ui_skill_prompt` when `ephemeral=True and allow_sandbox_visual=True`.
- Modify `backend/services/skill_harness.py`: emit HTML-first closing directive when `ctx.allow_sandbox_visual` is `True`; try direct HTML visual first in `run_post_answer_skill` with seamless `<a2ui>` Line DSL fallback.
- TDD tests in `backend/tests/test_a2ui_protocol.py`, `backend/tests/test_skill_registry.py`, `backend/tests/test_skill_harness.py`, `backend/tests/test_grounded_screen_context.py`.

### Task 2: Frontend `SandboxVisual` Editorial Token & Chrome Alignment
- Modify `frontend/src/a2ui/sandboxVisualHost.js`: add `--ep-border-subtle`, `--ep-well`, `--ep-hover`, `--ep-info`, `--ep-mono` tokens, base editorial `.ep-*` utility styles, `window.easypaper.jumpPage(...)`, declarative `[data-ep-page]` click delegation, conditional `Reset` button (only when `js` non-empty), clean title chrome, and smart `Expand` height (`<= 960px`).
- Modify `frontend/src/styles/a2ui.css`: align `.a2ui-sandbox-header` / `.a2ui-sandbox-title` with `.a2ui-widget-head`.
- TDD tests in `frontend/tests/sandboxVisualHost.test.js` and E2E coverage in `frontend/tests/e2e/chat-a2ui.spec.js`.

### Task 3: Full Verification & Side-by-Side Comparison Screenshots
- Run backend strict pytest suite, frontend `validate:i18n`, `test:unit`, `build`, and Playwright `chat-a2ui.spec.js`.
- Capture real side-by-side Playwright PNG screenshots in EasyPaper's AI Assistant panel (`#ai-panel`) comparing existing declarative A2UI (`ArchitectureDiagram` + `FormulaExplorer`) vs new HTML-first `SandboxVisual` on the same paper topic (Light & Dark themes), and display them inline via `::orca-visual`.
