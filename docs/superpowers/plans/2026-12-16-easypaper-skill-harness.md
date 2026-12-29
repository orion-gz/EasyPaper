# EasyPaper Lightweight Skill Harness & A2UI Progressive Disclosure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace EasyPaper's unconditional 4,676-character A2UI system prompt with an extensible, provider-agnostic Progressive Disclosure skill harness (`a2ui` skill in `SKILL.md`), ephemeral skill execution, a zero-token Mermaid-to-`ArchitectureDiagram` fast-path, CLI Turn 2+ catalog/action fixes, and an explicit `/a2ui` + `[A2UI]` composer trigger in the AI Panel.

**Architecture:** Chat endpoints (`single`, `compare`, `graph`) inject only a compact `[AVAILABLE SKILLS]` catalog (~80–100 tokens) into `system_prompt` (with CLI session version catch-up via `provider_meta["skills_catalog_version"]`). When the LLM emits `<<<SKILL:a2ui|focus>>>` or the user triggers `/a2ui` / `[A2UI]`, the backend loads `backend/skills/a2ui/SKILL.md` and runs a single isolated `ephemeral_session_id` LLM call after the Markdown answer streams; if the model instead outputs a Mermaid `flowchart`/`graph`, a deterministic Python converter promotes it to an `ArchitectureDiagram` with zero extra tokens.

**Tech Stack:** Python 3.12 (FastAPI, Pydantic v2, stdlib only — no new deps), PyInstaller (`easypaper-backend.spec`), Vanilla ES Modules frontend (Node `node --test`, custom i18n validator `validate-locales.mjs`, Vite).

**Spec:** [2026-12-16-easypaper-skill-harness-design.md](../../specs/2026-12-16-easypaper-skill-harness-design.md)

**Test Runners (workspace-verified):**
- Backend: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest <test_path> -v`
- Frontend: `cd frontend && node --test <test_path>` (and `npm run validate:i18n`, `npm run test:unit`, `npm run build`)

## Global Constraints

- **No new third-party dependencies**: Parse `SKILL.md` YAML frontmatter with Python stdlib only (no PyYAML).
- **7 providers through unified `stream_chat()`**: API (`openai`, `gemini`, `claude`), local (`ollama`, `vllm`), and CLI (`claude_code`, `codex`, `antigravity`) must share one backend pipeline; never loosen CLI isolation flags or copy skill files into `LIBRARY_DIR/{session_id}`.
- **PyInstaller frozen packaging**: Bundle `backend/skills` into `datas` as `"skills"` and resolve via `EASYPAPER_SKILLS_DIR` → `Path(sys._MEIPASS) / "skills"` (when `sys.frozen`) → `backend/skills`.
- **Security & privacy invariants**: `local_only` documents force `allow_sandbox_visual = False`; server-side `allowed_doc_ids` (respecting `excluded_doc_ids` / `read_ids`), `total_pages_by_doc`, and `valid_evidence_ids` checks remain strictly enforced; frontend `sandboxBridgeContext.allowedDocIds` must be a `Set`.
- **Zero raw marker leaks**: Neither `<<<SKILL:...>>>`, `<<<SQ>>>`, nor `<a2ui>` may leak into visible chat bubbles, `suggested_questions`, or persisted assistant Markdown.
- **Backward compatibility**: Retain `build_a2ui_prompt_instructions()` as a renderer over `backend/skills/a2ui/SKILL.md` (preserving `MatrixHeatmap` exclusion in `general` mode and `SandboxVisual` exclusion when disallowed); inline `<a2ui>` on Turn 1 must still compile cleanly; `a2ui_protocol.py` `ArchitectureDiagram` fields `direction="TB"|"BT"|"LR"`, `stack`, and `span` must be documented in `SKILL.md`.
- **Frontend i18n validation**: Every key added to `frontend/src/locales/{en,ko}/chat.json` must also have an entry in `frontend/src/locales/developer-context.json` and be referenced by `t('chat:...')` so `npm run validate:i18n` passes.

## Review Focus

1. **Split-chunk `<<<SKILL:...>>>` markers and ordinary `<<<` text in live streams**: Tokens split mid-marker across arbitrary 1–5 char chunks must never leak partial marker text into streamed `answer` deltas, while non-marker `<<<` text (e.g., `x <<< 2`) must pass through intact — pinned in Task 3.
2. **Malformed or directory-mismatched `SKILL.md` files**: Missing closing `---`, missing `description`, invalid `name` pattern, or folder/name mismatch must log a warning and skip only that skill without crashing discovery or startup — pinned in Task 1.
3. **Ephemeral `a2ui` timeout, provider error, or uncompilable DSL after `a2ui_status: building`**: Must log a structured `logger.warning` distinguishing `no_a2ui_block` / `parse_failed` / `validation_rejected` / `timeout_or_error`, emit `event: a2ui_status` with `{"state": "idle"}` before `done`, clear the frontend building indicator, and preserve the streamed & persisted Markdown answer — pinned in Tasks 3, 5, and 7.
4. **Non-flowchart Mermaid (`sequenceDiagram`, `pie`) or single-node/malformed flowcharts**: `convert_mermaid_to_a2ui` must return `None` and leave original Markdown completely untouched (including in buffered `/chat/stream`) — pinned in Tasks 2 and 5.
5. **CLI legacy session catch-up, `fresh_prompt` non-duplication, `context_key` reset, and Turn 2+ `ui_action`**: Pre-existing CLI sessions without `skills_catalog_version` must receive `[AVAILABLE SKILLS]` once in `turn_header` (0 extra tokens next turn), `fresh_prompt` must not duplicate it, `context_key` resets must re-record the version, and Turn 2+ `ui_action` must travel in `turn_header` rather than dropped `system_prompt` — pinned in Tasks 4 and 5.

---

## File Structure

```text
backend/
├── skills/a2ui/SKILL.md                (Create — Task 1: Single English-named skill SSOT + verified examples)
├── services/skill_registry.py          (Create — Task 1: Discovery, stdlib frontmatter parser, catalog & a2ui renderer)
├── services/a2ui_protocol.py           (Modify — Task 1: Delegate build_a2ui_prompt_instructions; add compile reason helper)
├── packaging/easypaper-backend.spec    (Modify — Task 1: Add backend/skills to PyInstaller datas)
├── services/mermaid_to_a2ui.py         (Create — Task 2: Deterministic Mermaid flowchart -> ArchitectureDiagram)
├── services/skill_harness.py           (Create — Task 3: Slash/marker parsers, stream filter, ephemeral runner)
├── routers/skills.py                   (Create — Task 3: GET /api/skills authenticated endpoint)
├── main.py                             (Modify — Task 3: Register skills router)
├── services/llm_client.py              (Modify — Task 4: CLI skills_catalog_version tracking & 1-time catch-up)
├── routers/chat.py                     (Modify — Task 5: Integrate harness across single/compare/graph + ui_action fix)
└── tests/
    ├── test_skill_registry.py          (Create — Task 1)
    ├── test_mermaid_to_a2ui.py         (Create — Task 2)
    ├── test_skill_harness.py           (Create — Task 3)
    ├── test_per_turn_context.py        (Modify — Task 4)
    ├── test_grounded_screen_context.py (Modify — Task 5)
    ├── test_chat_compare.py            (Modify — Task 5)
    └── test_chat_graph.py              (Modify — Task 5)

frontend/
├── src/aiPanel/skillComposer.js        (Create — Task 6: Pure skill slash/toggle & sandboxBridgeContext helpers)
├── src/api.js                          (Modify — Task 6: fetchSkillsAPI + requested_skills in streamChatAPI)
├── src/aiPanel/documentAdapter.js      (Modify — Task 6: Forward requestedSkills)
├── src/aiPanel/compareAdapter.js       (Modify — Task 6: Forward requested_skills)
├── src/aiPanel/graphAdapter.js         (Modify — Task 6: Forward requested_skills)
├── src/aiPanel/aiPanel.js              (Modify — Task 7: [A2UI] toggle, skill chip, /a2ui input, idle status, Set/uiPrefs fixes)
├── src/styles/ai-panel.css             (Modify — Task 7: Toggle button & skill chip styling)
├── src/locales/en/chat.json            (Modify — Task 7: English skill UI keys)
├── src/locales/ko/chat.json            (Modify — Task 7: Korean skill UI keys)
├── src/locales/developer-context.json  (Modify — Task 7: Translator context for new chat keys)
└── tests/
    ├── skillComposer.test.js           (Create — Task 6)
    ├── aiPanelApi.test.js              (Modify — Task 6)
    └── aiPanelAdapters.test.js         (Modify — Task 6)
```

---

### Task 1: Skill Registry, `backend/skills/a2ui/SKILL.md`, `a2ui_protocol.py` Integration & PyInstaller Bundle

**Files:**
- Create: `backend/skills/a2ui/SKILL.md`
- Create: `backend/services/skill_registry.py`
- Modify: `backend/services/a2ui_protocol.py:247-345,2272-2310`
- Modify: `backend/packaging/easypaper-backend.spec:41-60`
- Test: `backend/tests/test_skill_registry.py`

**Interfaces:**
- Consumes: `services.a2ui_protocol.compile_and_validate_surface`, `services.a2ui_protocol.extract_a2ui_from_text`
- Produces:
  - `SkillDefinition(name: str, description: str, mode: Literal["post_answer", "pre_answer", "backend_action"], surfaces: Tuple[str, ...], user_invocable: bool, setting_flag: Optional[str], body: str, path: Path)` in `services.skill_registry`
  - `get_skills_root() -> Path`
  - `discover_skills(skills_dir: Optional[Path] = None, *, use_cache: bool = True) -> Dict[str, SkillDefinition]`
  - `get_skill(name: str, skills_dir: Optional[Path] = None) -> Optional[SkillDefinition]`
  - `list_enabled_skills(surface: str, flags: Optional[Dict[str, bool]] = None, *, skills_dir: Optional[Path] = None) -> List[SkillDefinition]`
  - `build_skills_catalog_prompt(skills: Sequence[SkillDefinition], *, include_sq_hint: bool = False) -> str`
  - `compute_skills_catalog_version(skills: Sequence[SkillDefinition]) -> str` (8-char SHA-256 hex digest, or `""` when empty)
  - `render_a2ui_skill_prompt(surface_kind: str = "single", *, document_mode: str = "research", document_type: str = "research_paper", allow_sandbox_visual: bool = False, allowed_docs: Optional[List[Dict[str, Any]]] = None, ephemeral: bool = False) -> str`
  - `compile_and_validate_surface_with_reason(...) -> Tuple[Optional[Dict[str, Any]], Optional[str]]` in `services.a2ui_protocol` (returns `(surface, None)` on success or `(None, "empty" | "parse_failed" | "validation_rejected")`)

- [ ] **Step 1: Write failing tests in `backend/tests/test_skill_registry.py`**

```python
import logging
import re
import sys
from pathlib import Path
from unittest.mock import patch

from services.a2ui_protocol import (
    build_a2ui_prompt_instructions,
    compile_and_validate_surface,
    compile_and_validate_surface_with_reason,
)
from services.skill_registry import (
    build_skills_catalog_prompt,
    compute_skills_catalog_version,
    discover_skills,
    get_skills_root,
    list_enabled_skills,
    render_a2ui_skill_prompt,
)


def test_discovers_builtin_a2ui_skill_and_compiles_embedded_examples():
    skills = discover_skills(use_cache=False)
    assert list(skills.keys()) == ["a2ui"]
    a2ui = skills["a2ui"]
    assert a2ui.name == "a2ui"
    assert a2ui.mode == "post_answer"
    assert a2ui.surfaces == ("single", "compare", "graph")
    assert a2ui.user_invocable is True
    assert a2ui.setting_flag == "enable_ui"

    blocks = re.findall(r"<a2ui>([\s\S]*?)</a2ui>", a2ui.body, flags=re.IGNORECASE)
    assert len(blocks) >= 2
    for idx, block in enumerate(blocks):
        surface = compile_and_validate_surface(
            block,
            surface_id=f"example_{idx}",
            allowed_doc_ids={"doc1"},
            total_pages_by_doc={"doc1": 10},
            default_doc_id="doc1",
            allow_sandbox_visual=False,
        )
        assert surface is not None, f"SKILL.md example #{idx} failed compilation"


def test_list_enabled_skills_respects_surface_and_setting_flag():
    assert [s.name for s in list_enabled_skills("single", {"enable_ui": True})] == ["a2ui"]
    assert list_enabled_skills("single", {"enable_ui": False}) == []
    assert list_enabled_skills("whiteboard", {"enable_ui": True}) == []


def test_catalog_prompt_is_compact_and_version_digest_is_deterministic():
    skills = list_enabled_skills("single", {"enable_ui": True})
    catalog_sq = build_skills_catalog_prompt(skills, include_sq_hint=True)
    catalog_plain = build_skills_catalog_prompt(skills, include_sq_hint=False)
    assert "[AVAILABLE SKILLS]" in catalog_sq
    assert "<<<SKILL:name|short focus>>>" in catalog_sq
    assert "<<<SQ>>>" in catalog_sq
    assert "<<<SQ>>>" not in catalog_plain
    assert len(catalog_sq) < 750
    v1 = compute_skills_catalog_version(skills)
    assert len(v1) == 8 and v1 == compute_skills_catalog_version(skills)
    assert compute_skills_catalog_version([]) == ""
    assert build_skills_catalog_prompt([]) == ""


def test_skips_malformed_or_mismatched_skill_files_with_warning(tmp_path, caplog):
    (tmp_path / "good").mkdir()
    (tmp_path / "good" / "SKILL.md").write_text(
        "---\nname: good\ndescription: Valid skill.\nmode: pre_answer\nsurfaces: [single]\n---\nBody\n",
        encoding="utf-8",
    )
    (tmp_path / "mismatch").mkdir()
    (tmp_path / "mismatch" / "SKILL.md").write_text(
        "---\nname: other\ndescription: Wrong dir.\n---\nBody\n", encoding="utf-8",
    )
    (tmp_path / "unclosed").mkdir()
    (tmp_path / "unclosed" / "SKILL.md").write_text("---\nname: unclosed\ndescription: Missing end\n", encoding="utf-8")
    (tmp_path / "nodesc").mkdir()
    (tmp_path / "nodesc" / "SKILL.md").write_text("---\nname: nodesc\n---\nBody\n", encoding="utf-8")

    with caplog.at_level(logging.WARNING):
        found = discover_skills(tmp_path, use_cache=False)
    assert list(found.keys()) == ["good"]
    assert found["good"].mode == "pre_answer"
    assert found["good"].surfaces == ("single",)
    assert len(caplog.records) >= 3


def test_get_skills_root_resolves_env_and_frozen_meipass(tmp_path, monkeypatch):
    monkeypatch.setenv("EASYPAPER_SKILLS_DIR", str(tmp_path))
    assert get_skills_root() == tmp_path
    monkeypatch.delenv("EASYPAPER_SKILLS_DIR")
    with patch.object(sys, "frozen", True, create=True), patch.object(sys, "_MEIPASS", str(tmp_path), create=True):
        assert get_skills_root() == tmp_path / "skills"


def test_render_a2ui_skill_prompt_and_compile_reasons():
    prompt = build_a2ui_prompt_instructions("single", document_mode="research", allow_sandbox_visual=False)
    assert '"BT"' in prompt and "stack" in prompt and "SandboxVisual" not in prompt
    general = build_a2ui_prompt_instructions("single", document_mode="general", allow_sandbox_visual=False)
    assert "MatrixHeatmap" not in general
    eph = render_a2ui_skill_prompt("single", ephemeral=True)
    assert "Output ONLY ONE valid `<a2ui>...</a2ui>` block" in eph

    assert compile_and_validate_surface_with_reason(
        "", surface_id="s", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    ) == (None, "empty")
    assert compile_and_validate_surface_with_reason(
        "not valid dsl {{{", surface_id="s", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    ) == (None, "parse_failed")
    assert compile_and_validate_surface_with_reason(
        'root = UnknownWidget(title="x")', surface_id="s", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    ) == (None, "validation_rejected")


def test_pyinstaller_spec_bundles_skills_directory():
    spec_text = (Path(__file__).resolve().parent.parent / "packaging" / "easypaper-backend.spec").read_text(encoding="utf-8")
    assert '"skills"), "skills")' in spec_text
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_skill_registry.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'services.skill_registry'` (or `ImportError` on `compile_and_validate_surface_with_reason`).

- [ ] **Step 3: Create `backend/skills/a2ui/SKILL.md`**

Create `backend/skills/a2ui/SKILL.md` with exact frontmatter from spec §5.2:
- `name: a2ui`
- `description: Render interactive visual widgets (architecture diagrams, formula explorers with sliders, algorithm steppers, charts, heatmaps, comparison tables, timelines, quizzes, checklists, custom sandboxes). Prefer this over Mermaid or ASCII art whenever a visual or interactive widget helps the reader.`
- `mode: post_answer`
- `surfaces: [single, compare, graph]`
- `user_invocable: true`
- `setting_flag: enable_ui`

Body structure:
- `{{MODE_DIRECTIVE}}` placeholder (filled by `render_a2ui_skill_prompt`: when `ephemeral=True` → `"Output ONLY ONE valid `<a2ui>...</a2ui>` block. Do not repeat the Markdown explanation or output `<<<SQ>>>`."`; when `ephemeral=False` → standalone Markdown-first + `<<<SQ>>>` + `<a2ui>` last order rule).
- Explicit **NO Mermaid / NO ASCII art** rule.
- Compact Line DSL syntax rules (`$var = ...`, `id = Type(...)`, layout/display/input/reader primitives, local/agent actions) with placeholders `{{SPECIALIZED_PRIMITIVES}}`, `{{SURFACE_HINT}}`, `{{ALLOWED_DOCS}}`, `{{SANDBOX_BLOCK}}`.
  - IMPORTANT: Keep `MatrixHeatmap` exclusively inside `{{SPECIALIZED_PRIMITIVES}}` (only for `research` single) and `SandboxVisual` exclusively inside `{{SANDBOX_BLOCK}}` (only when `allow_sandbox_visual=True`) so existing `test_a2ui_protocol.py` assertions stay green.
- **2 compiler-verified `<a2ui>...</a2ui>` few-shot examples**:
  1. `ArchitectureDiagram` using `direction="BT"`, `nodes` with `id`, `label`, `shape`, `kind`, `stack="h"`, `span=true`, `page_num`, and `edges` including `style="dashed"`.
  2. Composite `Column` + `Card` + `Grid([m1, m2])` + `Metric` + `CitationChip` demonstrating `root` first and forward references.

- [ ] **Step 4: Implement `backend/services/skill_registry.py`, update `backend/services/a2ui_protocol.py`, and update `backend/packaging/easypaper-backend.spec`**

1. In `backend/services/skill_registry.py`:
   - Implement stdlib frontmatter parser `_parse_frontmatter(raw_text: str) -> Tuple[Optional[Dict[str, Any]], str]` handling `---` delimiters, `key: value`, quoted strings, `true`/`false`/`null`, and inline lists `[a, b, c]` or `- item` lists (no PyYAML).
   - Validate `name` against `^[a-z][a-z0-9_-]{0,31}$` and `name == skill_path.parent.name`, non-empty `description`, `mode in {"post_answer", "pre_answer", "backend_action"}`. On malformed file, `logger.warning(...)` and skip.
   - Implement `get_skills_root()`, `discover_skills()`, `get_skill()`, `list_enabled_skills()`, `build_skills_catalog_prompt()` (exact wording from spec §5.3), `compute_skills_catalog_version()` (first 8 hex chars of SHA-256 over canonical JSON of `[(s.name, s.description) for s in skills]`), and `render_a2ui_skill_prompt(...)` filling `{{MODE_DIRECTIVE}}`, `{{SPECIALIZED_PRIMITIVES}}`, `{{SURFACE_HINT}}`, `{{ALLOWED_DOCS}}`, `{{SANDBOX_BLOCK}}` (preserving exact `ArchitectureDiagram` `direction="TB"|"BT"|"LR"`, `stack=true|"h"|"×N"`, `span=true` guidance and `SandboxVisual` `var(--ep-...)` tokens).
2. In `backend/services/a2ui_protocol.py`:
   - Delegate `build_a2ui_prompt_instructions(...)` to `services.skill_registry.render_a2ui_skill_prompt(..., ephemeral=False)` (keep its exact function signature).
   - Add `compile_and_validate_surface_with_reason(raw_block, *, surface_id, allowed_doc_ids, total_pages_by_doc, valid_evidence_ids=None, default_doc_id=None, allow_sandbox_visual=False) -> Tuple[Optional[Dict[str, Any]], Optional[str]]`, and make `compile_and_validate_surface(...)` return `compile_and_validate_surface_with_reason(...)[0]`.
3. In `backend/packaging/easypaper-backend.spec`:
   - Add `(os.path.join(BACKEND_DIR, "skills"), "skills"),` to `datas` right after `translation_prompt.txt`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_skill_registry.py tests/test_a2ui_protocol.py -v`
Expected: ALL tests in both files PASS (including all 32 pre-existing `test_a2ui_protocol.py` tests).

- [ ] **Step 6: Commit**

```bash
git add backend/skills/a2ui/SKILL.md backend/services/skill_registry.py backend/services/a2ui_protocol.py backend/packaging/easypaper-backend.spec backend/tests/test_skill_registry.py
git commit -m "feat(skills): add progressive-disclosure skill registry and a2ui SKILL.md"
```

---

### Task 2: Zero-Token Mermaid → `ArchitectureDiagram` Converter (`mermaid_to_a2ui.py`)

**Files:**
- Create: `backend/services/mermaid_to_a2ui.py`
- Test: `backend/tests/test_mermaid_to_a2ui.py`

**Interfaces:**
- Consumes: `services.a2ui_protocol.compile_and_validate_surface_dict`, `MAX_ARCH_NODES`, `MAX_ARCH_EDGES`
- Produces:
  - `extract_first_mermaid_flowchart(markdown: str) -> Optional[Tuple[int, int, str]]`
  - `strip_mermaid_block(markdown: str, start: int, end: int) -> str`
  - `convert_mermaid_to_a2ui(markdown: str, *, surface_id: str, allowed_doc_ids: Set[str], total_pages_by_doc: Dict[str, int], default_doc_id: Optional[str] = None) -> Optional[Tuple[Dict[str, Any], Tuple[int, int]]]`

- [ ] **Step 1: Write failing tests in `backend/tests/test_mermaid_to_a2ui.py`**

```python
from services.mermaid_to_a2ui import (
    convert_mermaid_to_a2ui,
    extract_first_mermaid_flowchart,
    strip_mermaid_block,
)


def test_converts_flowchart_with_labels_dashed_edges_chains_and_subgraphs():
    md = (
        "Here is the model structure:\n\n"
        "```mermaid\n"
        "flowchart TD\n"
        "  %% comment line\n"
        "  subgraph Vision Encoder\n"
        '    A["Input Image<br/>[B, 3, H, W]"] --> B(Multi-Head Attention)\n'
        "  end\n"
        "  B -->|Fused features| C[FFN Module] --> D([Output Logits])\n"
        "  A -. residual .-> C\n"
        "  C -.-> E{Cross-Entropy Loss}\n"
        "```\n\n"
        "Summary paragraph."
    )
    res = convert_mermaid_to_a2ui(
        md,
        surface_id="m_1",
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 5},
        default_doc_id="doc1",
    )
    assert res is not None
    surface, span = res
    arch = surface["components"][0]
    assert arch["type"] == "ArchitectureDiagram"
    assert arch["direction"] == "TB"
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert set(by_id) == {"A", "B", "C", "D", "E"}
    assert "<br" not in by_id["A"]["label"]
    assert by_id["A"]["kind"] == "input"
    assert by_id["B"]["kind"] == "attention"
    assert by_id["B"].get("badge") == "Vision Encoder"
    assert by_id["D"]["kind"] == "output"
    assert by_id["E"]["kind"] == "loss"
    edges = {(e["from"], e["to"]): e for e in arch["edges"]}
    assert edges[("B", "C")]["label"] == "Fused features"
    assert edges[("B", "C")]["style"] == "solid"
    assert edges[("A", "C")]["style"] == "dashed"
    assert edges[("A", "C")]["label"] == "residual"
    assert edges[("C", "E")]["style"] == "dashed"

    stripped = strip_mermaid_block(md, *span)
    assert "```mermaid" not in stripped
    assert "Here is the model structure:" in stripped
    assert "Summary paragraph." in stripped


def test_maps_bt_and_lr_directions_and_supports_graph_keyword():
    md_bt = "```mermaid\ngraph BT\n  X[Token Embed] -- QKV --> Y[Decoder Head]\n```"
    surface_bt, _ = convert_mermaid_to_a2ui(
        md_bt, surface_id="m_bt", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    )
    assert surface_bt["components"][0]["direction"] == "BT"

    md_rl = "```mermaid\nflowchart RL\n  X[Encoder] ==> Y[Output]\n```"
    surface_rl, _ = convert_mermaid_to_a2ui(
        md_rl, surface_id="m_rl", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    )
    assert surface_rl["components"][0]["direction"] == "LR"


def test_returns_none_for_non_flowchart_single_node_or_malformed_mermaid():
    seq = "```mermaid\nsequenceDiagram\n  Alice->>Bob: Hello\n```"
    assert extract_first_mermaid_flowchart(seq) is None
    assert convert_mermaid_to_a2ui(seq, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    pie = '```mermaid\npie\n  "A" : 60\n  "B" : 40\n```'
    assert convert_mermaid_to_a2ui(pie, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    single_node = "```mermaid\nflowchart TD\n  A[Only One Node]\n```"
    assert convert_mermaid_to_a2ui(single_node, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    self_loop = "```mermaid\nflowchart TD\n  A[Self] --> A\n```"
    assert convert_mermaid_to_a2ui(self_loop, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_mermaid_to_a2ui.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'services.mermaid_to_a2ui'`.

- [ ] **Step 3: Implement `backend/services/mermaid_to_a2ui.py`**

Implement:
- `extract_first_mermaid_flowchart(markdown)`: scan ```` ```mermaid ... ``` ```` blocks (case-insensitive); inspect first non-empty non-`%%` line; accept only `^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?\b`.
- Flowchart line parser handling:
  - Direction mapping (`TD`/`TB` → `"TB"`, `BT` → `"BT"`, `LR`/`RL` → `"LR"`).
  - `subgraph` stack (`subgraph id [Title]` / `subgraph "Title"` / `subgraph Title`, closed by `end`) attaching innermost subgraph title as node `badge` (when non-empty).
  - Skipping Mermaid styling/directives (`%%`, `style `, `classDef `, `class `, `linkStyle `, `click `, `direction `).
  - Node declarations & inline node tokens (`id[Label]`, `id("Label")`, `id([Label])`, `id{Label}`, `id((Label))`, `id[[Label]]`, `id[(Label)]`, bare `id`), stripping `<br/>` into `" — "` and unquoting labels, inferring `kind` (`input`/`output`/`attention`/`loss`/`data`/`module`).
  - Edge connectors including chained statements (`A --> B --> C`) and labeled edges (`-->|label|`, `-- label -->`, `-.->`, `-. label .->`, `==>`), mapping dotted connectors to `style="dashed"`.
  - Cap nodes at `MAX_ARCH_NODES` and edges at `MAX_ARCH_EDGES`; require `>= 2` valid nodes and `>= 1` valid edge after `compile_and_validate_surface_dict(...)`.
- `strip_mermaid_block(markdown, start, end)`: splice out `[start:end]`, collapse `\n{3,}` to `\n\n`, `.strip()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_mermaid_to_a2ui.py -v`
Expected: ALL tests PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/services/mermaid_to_a2ui.py backend/tests/test_mermaid_to_a2ui.py
git commit -m "feat(a2ui): add deterministic zero-token mermaid flowchart converter"
```

---

### Task 3: Extensible Skill Harness (`skill_harness.py`) & `GET /api/skills` Router

**Files:**
- Create: `backend/services/skill_harness.py`
- Create: `backend/routers/skills.py`
- Modify: `backend/main.py:55-64,165-182`
- Test: `backend/tests/test_skill_harness.py`

**Interfaces:**
- Consumes:
  - `services.skill_registry`: `SkillDefinition`, `discover_skills`, `render_a2ui_skill_prompt`
  - `services.a2ui_protocol`: `extract_a2ui_from_text`, `compile_and_validate_surface_with_reason`
  - `services.llm_client`: `stream_chat`, `ephemeral_session_id`
- Produces:
  - `SkillInvocation(name: str, focus: str = "", explicit: bool = False)`
  - `SkillRunContext(...)` (exact dataclass fields from spec §5.5)
  - `SkillResult(skill_name: str, status: Literal["ok", "skipped", "failed"], ui_surface: Optional[Dict[str, Any]] = None, extra_sse_events: List[Tuple[str, Dict[str, Any]]] = ..., failure_reason: Optional[str] = None)`
  - `BARE_SKILL_DEFAULT_PROMPT = "Visualize the key structure or concepts from the current context."`
  - `parse_slash_skill_prefix(text: str, available_skills: Sequence[SkillDefinition]) -> Tuple[List[str], str]`
  - `extract_skill_invocations(text: str, available_skills: Sequence[SkillDefinition]) -> Tuple[str, List[SkillInvocation]]`
  - `SkillMarkerStreamFilter(available_skills: Sequence[SkillDefinition])` with `.feed(chunk: str) -> str` and `.finish() -> Tuple[str, List[SkillInvocation]]`
  - `build_queued_skill_turn_note(requested_skills: Sequence[str], available_skills: Sequence[SkillDefinition]) -> str` (emits `[Skill queued: a2ui]` note for `post_answer` `a2ui` AND injects `SKILL.md` body for any future `mode == "pre_answer"` skill)
  - `async def run_post_answer_skill(skill: SkillDefinition, ctx: SkillRunContext, *, stream_fn=None, timeout_seconds: float = 60.0) -> SkillResult`
  - `GET /api/skills` in `backend/routers/skills.py` returning `{"skills": [{name, description, surfaces, user_invocable, setting_flag}]}` (authenticated via `Depends(get_current_user)`)

- [ ] **Step 1: Write failing tests in `backend/tests/test_skill_harness.py`**

```python
import asyncio
import logging

import pytest

from services.skill_harness import (
    BARE_SKILL_DEFAULT_PROMPT,
    SkillMarkerStreamFilter,
    SkillRunContext,
    build_queued_skill_turn_note,
    extract_skill_invocations,
    parse_slash_skill_prefix,
    run_post_answer_skill,
)
from services.skill_registry import SkillDefinition, list_enabled_skills


def test_parse_slash_skill_prefix_handles_prompt_bare_slash_case_and_unknown():
    skills = list_enabled_skills("single", {"enable_ui": True})
    assert parse_slash_skill_prefix("/a2ui 모델 구조 그려줘", skills) == (["a2ui"], "모델 구조 그려줘")
    assert parse_slash_skill_prefix("  /A2UI   Draw encoder ", skills) == (["a2ui"], "Draw encoder")
    assert parse_slash_skill_prefix("/a2ui", skills) == (["a2ui"], BARE_SKILL_DEFAULT_PROMPT)
    assert parse_slash_skill_prefix("/unknown foo", skills) == ([], "/unknown foo")
    assert parse_slash_skill_prefix("plain question", skills) == ([], "plain question")
    # Disabled/empty skill list leaves text untouched
    assert parse_slash_skill_prefix("/a2ui foo", []) == ([], "/a2ui foo")


def test_extract_skill_invocations_strips_markers_with_and_without_focus():
    skills = list_enabled_skills("single", {"enable_ui": True})
    raw = "Answer body.\n<<<SKILL:a2ui|CrossModal 4-stage encoder>>>\n"
    clean, invs = extract_skill_invocations(raw, skills)
    assert clean == "Answer body."
    assert len(invs) == 1 and invs[0].name == "a2ui" and invs[0].focus == "CrossModal 4-stage encoder"

    raw_no_focus = "Answer.\n- <<<SKILL:A2UI>>>\n<<<SKILL:unknown|x>>>"
    clean2, invs2 = extract_skill_invocations(raw_no_focus, skills)
    assert "<<<SKILL:" not in clean2
    assert len(invs2) == 1 and invs2[0].name == "a2ui" and invs2[0].focus == ""


def test_stream_filter_strips_split_markers_and_preserves_normal_angle_brackets():
    skills = list_enabled_skills("single", {"enable_ui": True})
    flt = SkillMarkerStreamFilter(skills)
    chunks = ["Hello ", "x <<< 2", " world\n<", "<<", "SK", "ILL:a2ui|", "enc", "oder>>>", "\n"]
    out = "".join(flt.feed(c) for c in chunks)
    tail, invs = flt.finish()
    full_text = out + tail
    assert "x <<< 2" in full_text
    assert "<<<SKILL:" not in full_text
    assert len(invs) == 1 and invs[0].name == "a2ui" and invs[0].focus == "encoder"


def test_queued_skill_turn_note_handles_a2ui_and_pre_answer_hook(tmp_path):
    a2ui_skills = list_enabled_skills("single", {"enable_ui": True})
    note = build_queued_skill_turn_note(["a2ui"], a2ui_skills)
    assert "[Skill queued: a2ui]" in note and "Mermaid" in note

    pre_skill = SkillDefinition(
        name="eli5",
        description="Explain simply.",
        mode="pre_answer",
        surfaces=("single",),
        user_invocable=True,
        setting_flag=None,
        body="Use simple analogies.",
        path=tmp_path / "SKILL.md",
    )
    pre_note = build_queued_skill_turn_note(["eli5"], [pre_skill])
    assert "Use simple analogies." in pre_note


@pytest.mark.asyncio
async def test_run_post_answer_skill_executes_ephemerally_and_validates_a2ui():
    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    seen = {}

    async def fake_stream(system_prompt, history_messages, session_id=None, config_group="chat", usage_label=None, **_kw):
        seen.update(system=system_prompt, user=history_messages[-1]["content"], session_id=session_id,
                    config_group=config_group, usage_label=usage_label)
        yield (
            "<a2ui>\n"
            'root = ArchitectureDiagram(title="Net", direction="BT", '
            'nodes=[{id:"a", label:"In", kind:"input", page_num:1}, {id:"b", label:"Out", kind:"output"}], '
            'edges=[{from:"a", to:"b"}])\n'
            "</a2ui>"
        )

    ctx = SkillRunContext(
        surface_kind="single",
        session_key="conv_abc",
        user_question="Draw the model",
        answer_text="It has In -> Out.",
        focus_hint="Net architecture",
        evidence=[{"evidence_id": "ev_1", "page_num": 1, "quote": "Model architecture details."}],
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 5},
        valid_evidence_ids={"ev_1"},
        default_doc_id="doc1",
        allow_sandbox_visual=False,
        surface_id="msg_tmp",
        explicit=True,
    )
    res = await run_post_answer_skill(skill, ctx, stream_fn=fake_stream)
    assert res.status == "ok" and res.ui_surface is not None
    assert res.ui_surface["components"][0]["type"] == "ArchitectureDiagram"
    assert seen["session_id"] == "conv_abc/ephemeral"
    assert seen["config_group"] == "chat"
    assert seen["usage_label"] == "a2ui_skill"
    assert "SandboxVisual" not in seen["system"]
    assert "[Skill Focus]" in seen["user"] and "ev_1" in seen["user"]


@pytest.mark.asyncio
async def test_run_post_answer_skill_logs_warning_on_failure_and_timeout(caplog):
    skill = list_enabled_skills("single", {"enable_ui": True})[0]
    ctx = SkillRunContext(
        surface_kind="single", session_key="doc1", user_question="q", answer_text="a",
        allowed_doc_ids={"doc1"}, total_pages_by_doc={"doc1": 1}, surface_id="msg_1",
    )

    async def no_block(*_a, **_kw):
        yield "Just plain text without tags"

    with caplog.at_level(logging.WARNING):
        res1 = await run_post_answer_skill(skill, ctx, stream_fn=no_block)
    assert res1.status == "failed" and res1.failure_reason == "no_a2ui_block"
    assert any("no_a2ui_block" in r.message for r in caplog.records)

    async def slow_stream(*_a, **_kw):
        await asyncio.sleep(5)
        yield "<a2ui>root = Text('late')</a2ui>"

    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res2 = await run_post_answer_skill(skill, ctx, stream_fn=slow_stream, timeout_seconds=0.05)
    assert res2.status == "failed" and res2.failure_reason == "timeout_or_error"
    assert any("a2ui" in r.message.lower() for r in caplog.records)


def test_get_skills_endpoint_returns_user_invocable_skills(test_client):
    res = test_client.get("/api/skills")
    assert res.status_code == 200
    skills = res.json()["skills"]
    assert any(s["name"] == "a2ui" and s["user_invocable"] is True and s["setting_flag"] == "enable_ui" for s in skills)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_skill_harness.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'services.skill_harness'`.

- [ ] **Step 3: Implement `backend/services/skill_harness.py`, `backend/routers/skills.py`, and register in `backend/main.py`**

1. In `backend/services/skill_harness.py`:
   - Define `SkillInvocation`, `SkillRunContext`, `SkillResult` dataclasses matching spec §5.5.
   - Implement `parse_slash_skill_prefix`: match `^\s*/([a-z][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$` (case-insensitive) against enabled `user_invocable` skills; if remainder is empty, substitute `BARE_SKILL_DEFAULT_PROMPT`.
   - Implement `extract_skill_invocations`: use `^[\s\-*]*<<<SKILL:([a-z][a-z0-9_-]{0,31})(?:\|([^>\n]{0,200}))?>>>\s*$` (multiline, case-insensitive). Strip ALL matched `<<<SKILL:...>>>` lines from the returned text (so unknown skill markers also never leak!), while recording invocations only for enabled skill names (deduplicated by name, preserving order).
   - Implement `SkillMarkerStreamFilter`:
     - Buffer partial lines/prefixes safely: maintain a rolling buffer; whenever a newline arrives or buffer exceeds marker prefix (`<<<SKILL:` / optional leading ` -*`), flush completed non-marker lines immediately; hold back any trailing tail that could be the start of a marker line (including up to 16 chars of prefix or an in-progress `<<<SKILL:` line up to 260 chars until `>>>` or `\n`); on `finish()`, run `extract_skill_invocations` over remaining buffer and return `(final_clean_text, invocations)`.
   - Implement `build_queued_skill_turn_note(requested_skills, available_skills)`:
     - For `a2ui` (`mode == "post_answer"`): return exact spec §5.4 note: `"[Skill queued: a2ui] An interactive A2UI widget will be generated automatically after your explanation. Write a clear, concise Markdown/LaTeX explanation and do NOT draw Mermaid or ASCII diagrams."`
     - For any skill with `mode == "pre_answer"`: append `[Skill instructions: {skill.name}]\n{skill.body}` (clean future extension hook).
   - Implement `run_post_answer_skill(skill, ctx, *, stream_fn=None, timeout_seconds=60.0)`:
     - Default `stream_fn` to `services.llm_client.stream_chat`.
     - For `skill.name == "a2ui"`:
       - Build system prompt via `render_a2ui_skill_prompt(..., ephemeral=True)`.
       - Build bounded user prompt: `[User Question]` (`ctx.user_question[:1500]`), optional `[Skill Focus]` (`ctx.focus_hint[:240]`), `[Assistant Answer (already shown to the user)]` (`ctx.answer_text[:6000]`), `[Supporting Evidence]` (prioritizing items from `ctx.evidence`, formatted as `[{evidence_id}] Page {page_num}: {quote[:1000]}`, capped at 6,000 chars total), and closing directive `"Output ONLY ONE valid <a2ui>...</a2ui> block. Do not repeat the Markdown explanation or output <<<SQ>>>."`.
       - Stream via `asyncio.wait_for(_collect(), timeout=timeout_seconds)` calling `stream_fn(sys_prompt, [{"role": "user", "content": user_prompt}], session_id=ephemeral_session_id(ctx.session_key), config_group="chat", usage_label="a2ui_skill")`.
       - On timeout or exception: `logger.warning("a2ui ephemeral skill failed (surface=%s, reason=timeout_or_error, error=%r)", ctx.surface_kind, exc)` and return `SkillResult("a2ui", "failed", failure_reason="timeout_or_error")`.
       - Extract `<a2ui>` via `extract_a2ui_from_text(raw)`; if `None`, log warning with `reason="no_a2ui_block"` and return `SkillResult("a2ui", "failed", failure_reason="no_a2ui_block")`.
       - Validate via `compile_and_validate_surface_with_reason(...)`; if `None`, log `logger.warning("a2ui compile failed (surface=%s, reason=%s, chars=%d, snippet=%r)", ctx.surface_kind, reason, len(raw_a2ui), raw_a2ui[:200])` and return `SkillResult("a2ui", "failed", failure_reason=reason)`.
       - Return `SkillResult("a2ui", "ok", ui_surface=surface)`.
2. Create `backend/routers/skills.py`:
   - `@router.get("/skills")` returning `{"skills": [...]}` for all discovered `user_invocable` skills (`name`, `description`, `surfaces`, `user_invocable`, `setting_flag`).
3. Register in `backend/main.py`:
   - Import `from routers import skills as skills_router` and `app.include_router(skills_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Skills"])`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_skill_harness.py -v`
Expected: ALL tests PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/services/skill_harness.py backend/routers/skills.py backend/main.py backend/tests/test_skill_harness.py
git commit -m "feat(skills): add skill harness runner, stream filter, and /api/skills endpoint"
```

---

### Task 4: CLI Session Catalog Versioning in `llm_client.py`

**Files:**
- Modify: `backend/services/llm_client.py:1179-1285`
- Test: `backend/tests/test_per_turn_context.py`

**Interfaces:**
- Consumes: existing `get_provider_session_meta`, `_update_provider_meta`, `_chat_context_already_sent`, `reset_cli_session` in `services.llm_client`
- Produces:
  - Extended `stream_chat(..., skills_catalog: str = "", skills_catalog_version: str = "")` signature (backward-compatible defaults)
  - `provider_meta["skills_catalog_version"]` persisted alongside `context_key` on CLI sessions

- [ ] **Step 1: Write failing tests in `backend/tests/test_per_turn_context.py`**

Append tests to `backend/tests/test_per_turn_context.py`:

```python
def test_cli_skills_catalog_version_catchup_and_zero_repeat_cost(isolated_dirs, monkeypatch):
    seen = _fake_cli(monkeypatch)
    catalog_v1 = "[AVAILABLE SKILLS]\n- a2ui: widgets"
    catalog_v2 = "[AVAILABLE SKILLS]\n- a2ui: widgets\n- eli5: simple"

    def ask(system, *, catalog="", version="", context_key=""):
        async def run():
            return [t async for t in llm_client.stream_chat(
                system, [{"role": "user", "content": "Q?"}], session_id="doc",
                turn_header="Page 1.", context_key=context_key,
                skills_catalog=catalog, skills_catalog_version=version,
            )]
        asyncio.run(run())
        return seen[-1]

    # Legacy Turn 1 without skills catalog
    p1, _ = ask("LEGACY-SYSTEM")
    assert "[AVAILABLE SKILLS]" not in p1
    assert not (llm_client.get_provider_session_meta("doc", "claude_code") or {}).get("skills_catalog_version")

    # Turn 2 resumes legacy session -> receives v1 catalog ONCE in turn_header; fresh_prompt does NOT duplicate it
    p2, p2_fresh = ask("SYSTEM-WITH-CAT\n" + catalog_v1, catalog=catalog_v1, version="v1111111")
    assert p2.count("[AVAILABLE SKILLS]") == 1
    assert p2_fresh.count("[AVAILABLE SKILLS]") == 1
    assert llm_client.get_provider_session_meta("doc", "claude_code")["skills_catalog_version"] == "v1111111"

    # Turn 3 with same version -> 0 extra catalog tokens
    p3, _ = ask("SYSTEM-WITH-CAT\n" + catalog_v1, catalog=catalog_v1, version="v1111111")
    assert "[AVAILABLE SKILLS]" not in p3

    # Turn 4 with bumped version -> re-injects updated catalog once
    p4, _ = ask("SYSTEM-WITH-CAT\n" + catalog_v2, catalog=catalog_v2, version="v2222222")
    assert "- eli5: simple" in p4
    assert llm_client.get_provider_session_meta("doc", "claude_code")["skills_catalog_version"] == "v2222222"

    # context_key reset restarts CLI session and records skills_catalog_version on the new session
    from services import library
    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    p5, p5_fresh = ask("SYSTEM-WITH-CAT\n" + catalog_v2, catalog=catalog_v2, version="v2222222", context_key="excluded-b")
    assert p5_fresh is None
    assert p5.count("[AVAILABLE SKILLS]") == 1
    assert llm_client.get_provider_session_meta("doc", "claude_code")["skills_catalog_version"] == "v2222222"
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_per_turn_context.py::test_cli_skills_catalog_version_catchup_and_zero_repeat_cost -v`
Expected: FAIL with `TypeError: stream_chat() got an unexpected keyword argument 'skills_catalog'`.

- [ ] **Step 3: Implement `skills_catalog` & `skills_catalog_version` handling in `backend/services/llm_client.py`**

In `stream_chat()` (`backend/services/llm_client.py:1179-1285`):
- Add parameters `skills_catalog: str = ""` and `skills_catalog_version: str = ""`.
- In the `if provider in _CLI_PROVIDERS:` branch:
  - Compute `needs_catalog_catchup = (not include_full_context) and bool(skills_catalog_version) and bool(skills_catalog) and (provider_meta.get("skills_catalog_version") != skills_catalog_version)`.
  - Inside `cli_prompt(full: bool, already_sent: dict) -> str`:
    - When `full` is `False` and `needs_catalog_catchup` is `True`, combine `turn_header` and `skills_catalog` (separated by `"\n\n"` if both non-empty).
    - When `full` is `True` (`include_full_context` or `fresh_prompt`), pass original `turn_header` without `skills_catalog` (because `system_prompt` already contains `[AVAILABLE SKILLS]`).
  - After the stream finishes (next to `if context_key:` around line 1276):
    - If `skills_catalog_version`: `_update_provider_meta(session_id, provider, lambda meta: meta.__setitem__("skills_catalog_version", skills_catalog_version))`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_per_turn_context.py tests/test_llm_session_meta.py -v`
Expected: ALL tests PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/services/llm_client.py backend/tests/test_per_turn_context.py
git commit -m "feat(llm): track CLI skills_catalog_version for one-time legacy catch-up"
```

---

### Task 5: Integrate Skill Harness, `ui_action` Turn-Header Fix & Mermaid Fast-Path into `backend/routers/chat.py`

**Files:**
- Modify: `backend/routers/chat.py:19-40,124-195,338-610,714-1215`
- Modify: `backend/tests/test_grounded_screen_context.py:408-560` (+ new tests)
- Modify: `backend/tests/test_chat_compare.py` (+ new tests)
- Modify: `backend/tests/test_chat_graph.py` (+ new tests)

**Interfaces:**
- Consumes:
  - `services.skill_registry`: `list_enabled_skills`, `build_skills_catalog_prompt`, `compute_skills_catalog_version`
  - `services.skill_harness`: `SkillRunContext`, `SkillMarkerStreamFilter`, `parse_slash_skill_prefix`, `extract_skill_invocations`, `build_queued_skill_turn_note`, `run_post_answer_skill`
  - `services.mermaid_to_a2ui`: `convert_mermaid_to_a2ui`, `strip_mermaid_block`
  - `services.a2ui_protocol`: `compile_and_validate_surface_with_reason`, `extract_a2ui_from_text`, `format_ui_action_context`, `A2uiStreamSplitter`
  - `services.llm_client`: `stream_chat(..., skills_catalog=..., skills_catalog_version=...)`
- Produces:
  - `requested_skills: List[str] = Field(default_factory=list, max_length=4)` on `ChatRequest`, `CompareChatRequest`, `GraphChatRequest`
  - SSE sequence for ephemeral `a2ui` turns: `answer` deltas → `a2ui_status: {"state": "building"}` → (`a2ui` payload OR `a2ui_status: {"state": "idle"}`) → `done`

- [ ] **Step 1: Update & write failing tests across `test_grounded_screen_context.py`, `test_chat_compare.py`, and `test_chat_graph.py`**

1. Update existing assertions in `backend/tests/test_grounded_screen_context.py`:
   - `test_chat_stream_emits_and_persists_a2ui_dsl_and_injects_ui_action`: capture `turn_header` alongside `system_prompt`; assert `"[USER UI ACTION]"` and `"submit_form"` are in `turn_header` (not `system_prompt`) and `[AVAILABLE SKILLS]` is in `system_prompt`.
   - `test_chat_stream_ollama_allows_sandbox_visual_with_local_warning_and_respects_toggle` & `test_chat_stream_local_only_document_disables_sandbox_visual_even_on_ollama`: assert Turn 1 `system_prompt` contains `[AVAILABLE SKILLS]` (and NOT raw `SandboxVisual` DSL), while inline `<a2ui>` backward-compat still enforces `allow_sandbox_visual`.
2. Add new tests in `backend/tests/test_grounded_screen_context.py`:
   - `test_chat_stream_skill_marker_triggers_ephemeral_a2ui_and_strips_marker`: Turn 1 emits Markdown + `<<<SQ>>>` + `<<<SKILL:a2ui|Encoder architecture>>>`; verify `len(calls) == 2`, Turn 1 `system_prompt` has `[AVAILABLE SKILLS]` (< 750 chars added, no full `ArchitectureDiagram(`), Turn 2 uses `ephemeral_session_id` + `usage_label="a2ui_skill"`, `answer` & `suggested_questions` & DB contain zero `<<<SKILL:` leaks, events include `a2ui_status: building` → `a2ui` → `done`, and `db_get_chat_history` persists `ui`.
   - `test_chat_stream_explicit_slash_a2ui_and_requested_skills_force_ephemeral_and_handle_sandbox_policy`: Send `"/a2ui 모델 구조 그려줘"` (verifies `/a2ui` stripped from saved user message, `[Skill queued: a2ui]` in `turn_header`, ephemeral call runs even without Turn 1 marker, and `local_only` omits `SandboxVisual` from ephemeral system prompt).
   - `test_chat_stream_ephemeral_a2ui_failure_emits_idle_status_and_preserves_answer`: Ephemeral call returns text without `<a2ui>` → emits `a2ui_status: building` then `a2ui_status: idle` before `done`, answer persisted cleanly, warning logged.
   - `test_chat_stream_mermaid_fast_path_promotes_flowchart_and_strips_raw_fence`: Turn 1 emits Markdown + ```` ```mermaid\nflowchart TD\nA[Input]-->B[Output]\n``` ```` with no `<<<SKILL:` → 0 second LLM call, `a2ui` event has `ArchitectureDiagram`, raw ```` ```mermaid ```` fence stripped from `answer` and DB; non-flowchart `sequenceDiagram` leaves Markdown untouched and emits no `a2ui`.
   - `test_chat_stream_cli_turn2_delivers_ui_action_in_turn_header`: Using `_fake_cli` on `claude_code`, Turn 2 with `ui_action` delivers `[USER UI ACTION]` into the Turn 2 CLI prompt.
3. Add new tests in `backend/tests/test_chat_compare.py`:
   - `test_compare_stream_skill_marker_strips_live_stream_and_respects_excluded_doc_ids`: Turn 1 streams split chunks containing `<<<SKILL:a2ui|Compare diff>>>` with `excluded_doc_ids=["cmp-doc-b"]` → marker never leaks in `answer` deltas, ephemeral call's system prompt lists only `cmp-doc-a` & `cmp-doc-c` (not `cmp-doc-b`), `a2ui_status: building` → `a2ui` emitted & persisted, and `ui_action` goes via `turn_header`.
   - `test_compare_stream_mermaid_fast_path_emits_diagram_without_mutating_streamed_text`: Turn 1 streams Mermaid flowchart → `a2ui` `ArchitectureDiagram` emitted with 0 extra calls while streamed text stays intact.
4. Add new tests in `backend/tests/test_chat_graph.py`:
   - `test_graph_stream_explicit_requested_skills_and_ui_action_in_turn_header`: `requested_skills: ["a2ui"]` + `ui_action` → Turn 1 has `[AVAILABLE SKILLS]` in `system_prompt` and `[USER UI ACTION]` + `[Skill queued: a2ui]` in `turn_header`; Turn 2 runs ephemerally (`usage_label="a2ui_skill"`) and persists `ui_payload`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_grounded_screen_context.py tests/test_chat_compare.py tests/test_chat_graph.py -v`
Expected: New/updated tests FAIL.

- [ ] **Step 3: Refactor `/chat/stream`, `/chat/compare/stream`, and `/chat/graph/stream` in `backend/routers/chat.py`**

Key implementation rules (keep shared logic in small local helpers inside `chat.py` to stay DRY):
1. Add `requested_skills: List[str] = Field(default_factory=list, max_length=4)` to `ChatRequest`, `CompareChatRequest`, and `GraphChatRequest`.
2. Add a small helper `_merge_requested_skills(raw_question, requested_skills, enabled_skills) -> Tuple[List[str], str]`:
   - Calls `parse_slash_skill_prefix(raw_question, enabled_skills)` and merges with normalized valid names from `requested_skills` (deduplicated, ignoring unknown/disabled skill names).
   - Apply BEFORE `retrieve_context` / saving user message / building `history_messages` (updating `history_messages[-1]["content"]` and saved `latest_question` when the slash prefix was stripped; keep image quote messages intact).
3. Add a small helper `_compile_inline_a2ui_with_log(raw_a2ui, *, surface_kind, surface_id, allowed_doc_ids, total_pages_by_doc, valid_evidence_ids=None, default_doc_id=None, allow_sandbox_visual=False)` that wraps `compile_and_validate_surface_with_reason` and logs `logger.warning("a2ui compile failed (surface=%s, reason=%s, chars=%d, snippet=%r)", ...)` whenever `surface is None`.
4. Across all 3 endpoints (`single`, `compare`, `graph` when `not whiteboard`):
   - Compute `enabled_skills = list_enabled_skills(surface_kind, {"enable_ui": data.enable_ui})`.
   - Compute `skills_catalog = build_skills_catalog_prompt(enabled_skills, include_sq_hint=(surface_kind == "single"))` and `skills_catalog_version = compute_skills_catalog_version(enabled_skills)`.
   - Append `skills_catalog` to `system_prompt` (replacing `build_a2ui_prompt_instructions(...)`).
   - Move `format_ui_action_context(data.ui_action.model_dump())` from `system_prompt` into `turn_header` (in `compare`, introduce `turn_header: List[str] = []` and pass `turn_header="\n\n".join(turn_header)` to `stream_chat`).
   - Append `build_queued_skill_turn_note(effective_requested_skills, enabled_skills)` to `turn_header` when non-empty.
   - Pass `skills_catalog=skills_catalog, skills_catalog_version=skills_catalog_version` to Turn 1 `stream_chat(...)`.
5. Resolution priority & streaming in `/chat/stream` (buffered):
   - Extract `<<<SKILL:...>>>` via `extract_skill_invocations(raw_output, enabled_skills)` BEFORE `extract_a2ui_from_text(...)` and `_split_followups(...)` (so markers never leak into `assistant_content` or `suggested_questions`).
   - Priority 1: If `data.enable_ui and raw_a2ui`, compile via `_compile_inline_a2ui_with_log(...)`.
   - Determine `a2ui_invocation`: check if `"a2ui"` is in `effective_requested_skills` or emitted invocations (when `ui_surface is None` and `data.enable_ui`).
   - Priority 3 (pre-stream Mermaid check): If `ui_surface is None and a2ui_invocation is None and data.enable_ui`: call `convert_mermaid_to_a2ui(assistant_content, ...)`; if it returns `(surface, span)`, set `ui_surface = surface` and strip the raw fence via `assistant_content = strip_mermaid_block(assistant_content, *span)`.
   - Stream `answer` deltas, save assistant message (`answer_chat_id`), verification, and evidence (and `ui_surface` if already available from Priority 1 or 3).
   - Emit `evidence` and `verification` events.
   - Priority 2 (ephemeral `a2ui` after `answer` is visible): If `ui_surface is None and a2ui_invocation is not None`:
     - `yield _sse("a2ui_status", {"state": "building"})`
     - Call `run_post_answer_skill(a2ui_skill, ctx, stream_fn=stream_chat)` (with `evidence=cited_evidence + [e for e in evidence if e not in cited_evidence]`).
     - If `res.status == "ok" and res.ui_surface`: set `surfaceId = f"msg_{answer_chat_id}"` (creating assistant message first if `answer_chat_id is None`), persist via `db_save_chat_ui(answer_chat_id, ui_surface)`, `yield _sse("a2ui", ui_surface)`.
     - Else: `yield _sse("a2ui_status", {"state": "idle"})`.
   - Else if `ui_surface`: `yield _sse("a2ui", ui_surface)`.
   - `yield _sse("done", ...)`.
6. Resolution priority & live streaming in `/chat/compare/stream` and `/chat/graph/stream` (`not whiteboard`):
   - Always pipe Turn 1 text through `A2uiStreamSplitter` → `SkillMarkerStreamFilter(enabled_skills)` (when `data.enable_ui`) so live `answer` deltas never leak `<a2ui>` or `<<<SKILL:...>>>` markers.
   - On stream finish: flush `splitter.finish()` text through `marker_filter.feed(...)`, then call `tail_text, emitted_invocations = marker_filter.finish()` and emit any non-empty `tail_text`.
   - Priority 1: compile `raw_ui` via `_compile_inline_a2ui_with_log(...)`.
   - Save `assistant_content` to DB (`answer_id`).
   - Priority 2: if `ui_surface is None` and `a2ui` triggered (explicit or emitted), emit `a2ui_status: building`, run `run_post_answer_skill(a2ui_skill, ctx, stream_fn=stream_chat)` (passing `allowed_doc_set`, `total_pages_by_doc`, `allowed_docs_meta` strictly from non-excluded `read_ids`/`doc_ids`, and compact paper excerpts/evidence); on ok, update `surfaceId`, persist via `db_save_chat_ui`, yield `a2ui`; on fail, yield `a2ui_status: idle`.
   - Priority 3: else if `ui_surface is None and data.enable_ui`: call `convert_mermaid_to_a2ui(assistant_content, ...)` WITHOUT mutating streamed text; if hit, update `surfaceId`, persist via `db_save_chat_ui`, yield `a2ui`.
   - Note: In `chat_graph_stream`, remove the old Turn 1 `header.append("Allowed doc_id values:...")` block because `allowed_docs_meta` is now passed directly into the Step 3 ephemeral `a2ui` call.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_grounded_screen_context.py tests/test_chat_compare.py tests/test_chat_graph.py tests/test_a2ui_protocol.py tests/test_skill_registry.py tests/test_skill_harness.py tests/test_mermaid_to_a2ui.py tests/test_per_turn_context.py -v`
Expected: ALL tests PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/routers/chat.py backend/tests/test_grounded_screen_context.py backend/tests/test_chat_compare.py backend/tests/test_chat_graph.py
git commit -m "feat(chat): integrate progressive-disclosure skill harness across single, compare, and graph chat"
```

---

### Task 6: Frontend Skill API, Adapter Forwarding & Pure Skill/Sandbox Helpers

**Files:**
- Create: `frontend/src/aiPanel/skillComposer.js`
- Modify: `frontend/src/api.js:760-776,888-901`
- Modify: `frontend/src/aiPanel/documentAdapter.js:29-41`
- Modify: `frontend/src/aiPanel/compareAdapter.js:22-33`
- Modify: `frontend/src/aiPanel/graphAdapter.js:42-59`
- Create: `frontend/tests/skillComposer.test.js`
- Modify: `frontend/tests/aiPanelApi.test.js`
- Modify: `frontend/tests/aiPanelAdapters.test.js`

**Interfaces:**
- Consumes: `GET /api/skills` response `{ skills: [...] }`, adapter `docs()` / `getContext()`
- Produces:
  - `fetchSkillsAPI() -> Promise<Array<{name, description, surfaces, user_invocable, setting_flag}>>` in `frontend/src/api.js`
  - `streamChatAPI` forwards `requested_skills` when `context.requestedSkills` is non-empty
  - `documentAdapter`, `compareAdapter`, `graphAdapter` forward `requestedSkills` / `requested_skills`
  - `frontend/src/aiPanel/skillComposer.js`:
    - `DEFAULT_SKILLS`
    - `surfaceForTargetKind(kind: string | null) -> 'single' | 'compare' | 'graph' | null`
    - `availableSkillsForTarget(skills, targetKind, uiPrefs) -> Array`
    - `extractInlineSlashSkillTrigger(inputValue, availableSkills) -> { skillName: string, remainder: string } | null`
    - `resolveSubmissionSkills(text, activeSkills, availableSkills) -> { requestedSkills: string[], text: string, activateOnly: boolean }`
    - `buildSandboxBridgeContext({ target, adapter, contextOptions, totalPages }) -> { allowedDocIds: Set<string>, totalPagesByDoc: Record<string, number>, defaultDocId: string | null }`

- [ ] **Step 1: Write failing tests in `frontend/tests/skillComposer.test.js`, `frontend/tests/aiPanelApi.test.js`, and `frontend/tests/aiPanelAdapters.test.js`**

1. Create `frontend/tests/skillComposer.test.js`:

```javascript
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_SKILLS,
  availableSkillsForTarget,
  buildSandboxBridgeContext,
  extractInlineSlashSkillTrigger,
  resolveSubmissionSkills,
  surfaceForTargetKind,
} from '../src/aiPanel/skillComposer.js'
import { sanitizeSandboxBridgeAction } from '../src/a2ui/sandboxVisualHost.js'

test('surfaceForTargetKind and availableSkillsForTarget gate surfaces and enableUi setting', () => {
  assert.equal(surfaceForTargetKind('document'), 'single')
  assert.equal(surfaceForTargetKind('compare'), 'compare')
  assert.equal(surfaceForTargetKind('graph'), 'graph')
  assert.equal(surfaceForTargetKind('whiteboard'), null)
  assert.equal(surfaceForTargetKind('library'), null)

  assert.deepEqual(
    availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: true }).map(s => s.name),
    ['a2ui'],
  )
  assert.deepEqual(availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: false }), [])
  assert.deepEqual(availableSkillsForTarget(DEFAULT_SKILLS, 'whiteboard', { enableUi: true }), [])
})

test('extractInlineSlashSkillTrigger activates chip on trailing whitespace only', () => {
  const avail = availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: true })
  assert.equal(extractInlineSlashSkillTrigger('/a2ui', avail), null)
  assert.deepEqual(extractInlineSlashSkillTrigger('/a2ui ', avail), { skillName: 'a2ui', remainder: '' })
  assert.deepEqual(extractInlineSlashSkillTrigger('/A2UI draw net', avail), { skillName: 'a2ui', remainder: 'draw net' })
  assert.equal(extractInlineSlashSkillTrigger('/other ', avail), null)
})

test('resolveSubmissionSkills merges active chip and slash prefix and handles bare /a2ui', () => {
  const avail = availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: true })
  assert.deepEqual(
    resolveSubmissionSkills('/a2ui 모델 구조 그려줘', new Set(), avail),
    { requestedSkills: ['a2ui'], text: '모델 구조 그려줘', activateOnly: false },
  )
  assert.deepEqual(
    resolveSubmissionSkills('/a2ui', new Set(), avail),
    { requestedSkills: ['a2ui'], text: '', activateOnly: true },
  )
  assert.deepEqual(
    resolveSubmissionSkills('Draw it', new Set(['a2ui']), avail),
    { requestedSkills: ['a2ui'], text: 'Draw it', activateOnly: false },
  )
  assert.deepEqual(
    resolveSubmissionSkills('Draw it', new Set(['a2ui']), []),
    { requestedSkills: [], text: 'Draw it', activateOnly: false },
  )
})

test('buildSandboxBridgeContext always returns a Set enforcing compare/graph exclusions and off-screen strict deny', () => {
  const docCtx = buildSandboxBridgeContext({
    target: { kind: 'document', id: 'd1' },
    adapter: { getContext: () => ({ docId: 'd1' }) },
    contextOptions: { onScreen: true, excluded: new Set() },
    totalPages: 12,
  })
  assert.ok(docCtx.allowedDocIds instanceof Set)
  assert.deepEqual([...docCtx.allowedDocIds], ['d1'])
  assert.equal(docCtx.defaultDocId, 'd1')
  assert.deepEqual(docCtx.totalPagesByDoc, { d1: 12 })

  const cmpCtx = buildSandboxBridgeContext({
    target: { kind: 'compare', id: 'd1,d2' },
    adapter: { docs: () => [{ id: 'd1', title: 'One' }], getContext: () => ({}) },
    contextOptions: { onScreen: true, excluded: new Set(['d2']) },
    totalPages: 0,
  })
  assert.ok(cmpCtx.allowedDocIds instanceof Set)
  assert.deepEqual([...cmpCtx.allowedDocIds], ['d1'])
  assert.equal(cmpCtx.defaultDocId, null)
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', doc_id: 'd2', page_num: 1 }, cmpCtx), null)

  const offscreenGraphCtx = buildSandboxBridgeContext({
    target: { kind: 'graph', id: 'graph' },
    adapter: { docs: () => [], getContext: () => ({}) },
    contextOptions: { onScreen: false, excluded: new Set() },
    totalPages: 0,
  })
  assert.ok(offscreenGraphCtx.allowedDocIds instanceof Set)
  assert.equal(offscreenGraphCtx.allowedDocIds.size, 0)
  assert.equal(
    sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', doc_id: 'any', page_num: 1 }, offscreenGraphCtx),
    null,
  )
})
```

2. Add tests to `frontend/tests/aiPanelApi.test.js`:
   - `fetchSkillsAPI()` calls `/api/skills` and returns the `skills` array.
   - `streamChatAPI` sends `requested_skills: ['a2ui']` when `context.requestedSkills` is provided and omits it when empty.
3. Add test to `frontend/tests/aiPanelAdapters.test.js`:
   - `documentAdapter`, `compareAdapter`, and `graphAdapter` forward `requested_skills` in their stream request bodies when `context.requestedSkills = ['a2ui']`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && node --test tests/skillComposer.test.js tests/aiPanelApi.test.js tests/aiPanelAdapters.test.js`
Expected: FAIL (`Cannot find module '../src/aiPanel/skillComposer.js'`, missing `fetchSkillsAPI`).

- [ ] **Step 3: Implement `frontend/src/aiPanel/skillComposer.js`, `frontend/src/api.js`, and adapter forwarding**

1. Create `frontend/src/aiPanel/skillComposer.js` implementing all 6 exports cleanly matching spec §5.6 (for `compare`, prefer `adapter?.docs?.(target, contextOptions)` and fall back to `target.id.split(',').filter(Boolean)` only if `adapter?.docs` is unavailable; for `graph`, use `adapter?.docs?.(target, contextOptions) || []` and `defaultDocId = ctx.primaryDocId || null`, returning an empty `new Set()` when off-screen/no docs selected).
2. Update `frontend/src/api.js`:
   - Export `fetchSkillsAPI()` fetching `${API_BASE}/skills` with `{ cache: 'no-store' }`, returning `Array.isArray(data?.skills) ? data.skills : []`.
   - In `streamChatAPI(...)`, include `requested_skills: Array.isArray(context.requestedSkills) && context.requestedSkills.length ? context.requestedSkills : undefined`.
3. Forward `requestedSkills` / `requested_skills` in `documentAdapter.js`, `compareAdapter.js`, and `graphAdapter.js`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && node --test tests/skillComposer.test.js tests/aiPanelApi.test.js tests/aiPanelAdapters.test.js`
Expected: ALL tests PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/aiPanel/skillComposer.js frontend/src/api.js frontend/src/aiPanel/documentAdapter.js frontend/src/aiPanel/compareAdapter.js frontend/src/aiPanel/graphAdapter.js frontend/tests/skillComposer.test.js frontend/tests/aiPanelApi.test.js frontend/tests/aiPanelAdapters.test.js
git commit -m "feat(frontend): add skills API, adapter requested_skills forwarding, and pure skill/sandbox helpers"
```

---

### Task 7: AI Panel `[A2UI]` Toggle, Skill Chip, Slash Input, `a2ui_status: idle`, Bug Fixes, CSS & i18n

**Files:**
- Modify: `frontend/src/aiPanel/aiPanel.js:1-155,449-505,565-610,705-845,915-980`
- Modify: `frontend/src/styles/ai-panel.css:95-129`
- Modify: `frontend/src/locales/en/chat.json`
- Modify: `frontend/src/locales/ko/chat.json`
- Modify: `frontend/src/locales/developer-context.json`

**Interfaces:**
- Consumes:
  - `fetchSkillsAPI` from `../api.js`
  - `DEFAULT_SKILLS`, `availableSkillsForTarget`, `buildSandboxBridgeContext`, `extractInlineSlashSkillTrigger`, `resolveSubmissionSkills` from `./skillComposer.js`
- Produces:
  - Composer button `#${idp}-skill-a2ui` (`.ai-panel-skill-toggle`, `aria-pressed`, `hidden` when unsupported/disabled)
  - Dismissible skill chip `.ai-panel-chip.ai-panel-skill` inside `#${idp}-chips` coexisting with `.ai-panel-quote` / `.ai-panel-scope` / `.ai-panel-doc`
  - Clean `a2ui_status` `'idle'` handling, `Set`-typed `sandboxBridgeContext`, and `uiPrefs` propagation in `regenerate()` / `retryLast()`

- [ ] **Step 1: Add i18n keys to `en/chat.json`, `ko/chat.json`, and `developer-context.json`**

Add 3 keys to both `frontend/src/locales/en/chat.json` and `frontend/src/locales/ko/chat.json`, plus matching entries in `frontend/src/locales/developer-context.json`:
- `composer.a2uiToggle`: EN `"Force interactive A2UI widget for next message (/a2ui)"` / KO `"다음 답변에 A2UI 인터랙티브 위젯 생성 (/a2ui)"`
- `composer.a2uiRemove`: EN `"Remove A2UI skill"` / KO `"A2UI 스킬 해제"`
- `composer.a2uiLabel`: EN `"A2UI"` / KO `"A2UI"`

- [ ] **Step 2: Wire `[A2UI]` toggle, skill chip, slash trigger, `a2ui_status: idle`, and bug fixes in `frontend/src/aiPanel/aiPanel.js`**

1. Import `fetchSkillsAPI` from `../api.js` and the helpers from `./skillComposer.js`.
2. State inside `installAiPanel`:
   - `let catalogSkills = DEFAULT_SKILLS`
   - `const activeSkills = new Set()`
   - Fetch once on init (non-blocking): `void fetchSkillsAPI().then(list => { if (list?.length) { catalogSkills = list; renderChips() } }, () => {})`.
   - Clear `activeSkills.clear()` inside `focusTarget()`, `newConversation()`, and `reset()`.
3. Markup inside `.chat-input-actions` (right before `#${idp}-expand`):
   - `<button type="button" id="${idp}-skill-a2ui" class="ai-panel-skill-toggle" aria-pressed="false" hidden>${icon('layoutGrid', 13)}<span></span></button>`
   - Update its label/title/aria-label inside `applyLabels()` using `t('chat:composer.a2uiLabel')` and `t('chat:composer.a2uiToggle')`.
   - Click handler: toggles `'a2ui'` in `activeSkills`, calls `renderChips()`, focuses `input`.
4. Helper `availableSkillsForCurrent(target)` returning `target && adapterFor(target) ? availableSkillsForTarget(catalogSkills, target.kind, a2uiPrefsFor(target)) : []`.
5. Guard `a2uiPrefsFor(target)`: if `!target || !adapterFor(target)` return `{ enableUi: false, enableSandboxVisual: false }`.
6. Update `renderChips()`:
   - Determine `available = availableSkillsForCurrent(target)` and toggle `skillToggleButton.hidden = !available.some(s => s.name === 'a2ui')` and `skillToggleButton.setAttribute('aria-pressed', String(activeSkills.has('a2ui')))`.
   - For each `skill` in `available` that is in `activeSkills`, prepend a chip `span.ai-panel-chip.ai-panel-skill` with `icon('layoutGrid', 12)`, label `skill.name.toUpperCase()`, and remove button (`aria-label = t('chat:composer.a2uiRemove')`) that deletes `skill.name` from `activeSkills`, calls `renderChips()`, and focuses `input`.
7. Update `input` listener:
   - After `autosize()`, check `extractInlineSlashSkillTrigger(input.value, availableSkillsForCurrent(state.get().target))`; if matched, add `skillName` to `activeSkills`, set `input.value = remainder`, call `autosize()` and `renderChips()`.
8. Update `send()`:
   - When `promptOverride == null`: resolve `const resolved = resolveSubmissionSkills(text, activeSkills, availableSkillsForCurrent(target))`.
   - If `resolved.activateOnly`: add all `resolved.requestedSkills` to `activeSkills`, set `input.value = ''`, `autosize()`, `renderChips()`, and `return` (do not send an empty user message).
   - Use `resolved.text` as the message text and pass `requestedSkills: resolved.requestedSkills` in `context` (when non-empty).
   - Clear `activeSkills.clear()` after dispatching (one-shot reset).
9. Update `onEvent`:
   - Handle `a2ui_status` for both states: when `payload?.state === 'building'` set `pending.uiBuilding = true` and call `updatePending(record, target)`; when `payload?.state === 'idle'` set `pending.uiBuilding = false` and call `updatePending(record, target)`.
10. Fix `mountA2uiIntoBubble`:
    - Replace inline `sandboxBridgeContext` literal with `buildSandboxBridgeContext({ target, adapter, contextOptions: contextOptions(target), totalPages })`.
11. Fix `regenerate(record, index)` and `retryLast(record)`:
    - Merge `...a2uiPrefsFor(view.target)` into the `context` object passed to `stream(...)`.

- [ ] **Step 3: Style `.ai-panel-skill-toggle` and `.ai-panel-skill` in `frontend/src/styles/ai-panel.css`**

Add clean, compact styles matching `.chat-input-expand-btn` and `.ai-panel-chip`:
- `.ai-panel-skill-toggle`: inline-flex height `28px`, padding `0 8px`, gap `4px`, font-size `11px`, font-weight `600`, transparent bg, `1px solid var(--border)`, `border-radius: var(--radius-sm)`, `color: var(--text-secondary)`, hover highlight, `[hidden] { display: none; }`, `[aria-pressed="true"]` accented border/background/color using `var(--control-accent)` and `color-mix(...)`.
- `.ai-panel-skill`: accented border/text tint distinguishing active skill chips from `.ai-panel-doc` chips, with always-visible `.ai-panel-chip-remove`.

- [ ] **Step 4: Run full frontend validation, unit tests, production build, and backend verification suite**

Run:
1. `cd frontend && npm run validate:i18n && npm run test:unit && npm run build`
   Expected: Locale validator passes with 0 errors, all Node unit tests pass, Vite production build succeeds cleanly.
2. `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_skill_registry.py tests/test_mermaid_to_a2ui.py tests/test_skill_harness.py tests/test_a2ui_protocol.py tests/test_per_turn_context.py tests/test_llm_session_meta.py tests/test_grounded_screen_context.py tests/test_chat_compare.py tests/test_chat_graph.py tests/test_chat_page.py -v`
   Expected: ALL backend tests PASS with 0 failures.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/aiPanel/aiPanel.js frontend/src/styles/ai-panel.css frontend/src/locales/en/chat.json frontend/src/locales/ko/chat.json frontend/src/locales/developer-context.json
git commit -m "feat(ai-panel): add /a2ui skill toggle, chip, idle status handling, and sandbox/uiPrefs fixes"
```
