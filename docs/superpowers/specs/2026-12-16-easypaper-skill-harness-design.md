# EasyPaper Lightweight Skill Harness & A2UI Progressive Disclosure Design

**Date:** 2026-12-16  
**Status:** Draft (Pending Approval)  
**Scope:** Backend extensible skill harness (`backend/skills/`, `skill_registry.py`, `skill_harness.py`), A2UI skill (`a2ui`), Mermaid-to-`ArchitectureDiagram` zero-token converter, chat router integration (`single`, `compare`, `graph`), and AI Panel explicit `/a2ui` trigger UI.

---

## 1. Intent & Why

EasyPaper already ships an Option B A2UI v1.0 hybrid widget stack (25 declarative primitives including `ArchitectureDiagram`, `FormulaExplorer`, `AlgorithmStepper`, `MatrixHeatmap`, `LineScatterChart`, `CompareDiff`, `Timeline`, plus `SandboxVisual`). However, in real usage, asking *"모델 구조를 그림으로 그려줘"* ("draw the model architecture") produced an unrendered ```` ```mermaid ```` code block instead of an interactive `ArchitectureDiagram` widget.

Root-cause investigation revealed four compounding issues:
1. **Prompt bloat with weak framing**: `build_a2ui_prompt_instructions()` injects **4,676 characters (~1,200–1,400 tokens)** into *every* chat session unconditionally, yet frames A2UI as `OPTIONAL` / `"ONLY when ... Do NOT add ..."`, omits any Mermaid/ASCII replacement rule, provides **zero few-shot examples**, and conflicts with `[FOLLOW-UP QUESTIONS]` (`<<<SQ>>>`) over what appears at the end of the response.
2. **CLI session prompt caching**: For CLI providers (`claude_code`, `codex`, `antigravity`), `stream_chat()` only sends `system_prompt` on Turn 1 (`include_full_context = not _chat_context_already_sent(...)`). Resumed conversations created before A2UI was added never receive A2UI instructions at all, and Turn 2+ drops `ui_action` context because it was appended to `system_prompt`.
3. **Silent compilation drops**: When `compile_and_validate_surface()` returns `None`, `chat.py` silently discards the widget with no diagnostic log.
4. **Architectural fragmentation**: EasyPaper already has multiple ad-hoc marker/post-processing flows (`<<<SQ>>>`, `<<<PAPERS>>>` in `outside_papers.py`, `_semantic_verify_answer` in `chat.py`, `<a2ui>` in `a2ui_protocol.py`) with no shared skill abstraction.

Instead of paying ~1,300 tokens on every chat session (90%+ of which are plain-text Q&A), we want a **lightweight, provider-agnostic skill harness** modeled after Progressive Disclosure:
- Every session pays only a **~60–90 token skill catalog** (`name` + 1-line `description`).
- Full `SKILL.md` instructions are loaded **only when triggered** (either autonomously by the LLM or explicitly by the user) inside an **ephemeral** call that never bloats the main conversation history.
- Future EasyPaper capabilities (evidence verification, OpenAlex paper checks, whiteboard draft builder, Paper2Code handoff, `/critique` or `/eli5` prompt modes, memo/flashcard extraction) can plug into the same registry and contract without rewriting chat routers.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Eliminate per-session prompt waste**: Replace the unconditional 4,676-char A2UI spec in `system_prompt` with a compact `[AVAILABLE SKILLS]` catalog (~60–90 tokens for `a2ui`).
- **Make A2UI reliably trigger across all 7 providers** (`openai`, `gemini`, `claude`, `ollama`/`vllm`, `claude_code`, `codex`, `antigravity`), including CLI Turn 2+ and pre-existing conversations.
- **Keep main conversation history clean**: Run post-answer `SKILL.md` execution in an isolated `ephemeral_session_id` call so full skill specs and raw `<a2ui>` DSL never accumulate in CLI `--resume` sessions or API message histories.
- **Support both implicit and explicit invocation**:
  - Implicit: LLM emits a standard marker `<<<SKILL:a2ui|focus>>>` at the end of its answer when a widget helps.
  - Explicit: User invokes `/a2ui <question>` in the composer or clicks the `[A2UI]` toggle button.
  - Zero-token fast-path safety net: If the LLM still outputs a ```` ```mermaid ```` (`flowchart` / `graph`) diagram and no A2UI surface was emitted, deterministically compile it into an `ArchitectureDiagram` widget in Python (0 extra tokens, 0 extra LLM calls).
- **Design for extensibility with YAGNI discipline**: Ship **one simple English-named skill (`a2ui`)** now, while establishing clean boundaries (`backend/skills/*/SKILL.md`, `requested_skills: list[str]`, `SkillDefinition`, `SkillRunContext`, `SkillResult`, `mode` discriminator) for future skills.
- **Fix adjacent A2UI bugs discovered during investigation**: CLI Turn 2+ `ui_action` delivery, compile-failure warning logs, `aiPanel.js` `allowedDocIds` `Set` mismatch, and `regenerate`/`retryLast` preference propagation.

### Non-Goals
- Do **not** build a multi-step agent loop, filesystem/shell tool execution, or arbitrary user-uploaded skill installation.
- Do **not** migrate existing `outside_papers.py`, `_semantic_verify_answer`, `whiteboard_ai_builder.py`, or `paper2code.py` into skills in this iteration (only ensure the harness boundaries can accommodate them later).
- Do **not** wire A2UI into whiteboard, page (`library`/`dashboard`/`history`/`notes`), or Paper2Code chat endpoints yet (stay on `single`, `compare`, and `graph` surfaces, while keeping the harness interface surface-agnostic).
- Do **not** add a new third-party dependency (e.g., PyYAML) — parse YAML frontmatter with Python stdlib.

### Anti-Goals
- **No brittle keyword-regex intent classifier** deciding when to inject A2UI. The LLM itself (via the compact skill catalog) or the user (via `/a2ui`) decides.
- **No reliance on external CLI native skill loaders** (`claude` `--plugin-dir`, `codex`/`agy` `.agents/skills/`).
- **No leaking raw markers (`<<<SKILL:...>>>`, `<<<SQ>>>`, `<a2ui>`)** into visible chat bubbles or saved assistant Markdown.
- **No regressions to security/privacy gates**: `local_only` documents must still block `SandboxVisual` and external providers; ownership (`allowed_doc_ids`), page bounds (`total_pages_by_doc`), and `valid_evidence_ids` checks remain strictly enforced server-side.

---

## 3. Constraints

1. **7 LLM providers via unified `stream_chat()`**: API (`openai`, `gemini`, `claude`), local (`ollama`, `vllm`), and CLI (`claude_code`, `codex`, `antigravity`). All must behave identically through `backend/services/llm_client.py`.
2. **CLI process isolation**: CLI providers run in per-document isolated `cwd = LIBRARY_DIR/{session_id}` with restricted tools (`--tools Read`, `--disable-slash-commands`, `--sandbox`, `sandbox_mode=read-only`) to defend against PDF prompt injection. This harness must **not** loosen CLI permissions or copy skill files into user document folders.
3. **Ephemeral execution already exists**: `llm_client.ephemeral_session_id(key)` runs `--no-session-persistence` + `DISABLE_PROMPT_CACHING=1` on Claude Code, `--ephemeral` on Codex, ephemeral conversation cleanup on Antigravity, and stateless calls on API/Ollama.
4. **Tauri / PyInstaller packaging**: `backend/packaging/easypaper-backend.spec` uses an explicit `datas=[...]` list. `backend/skills/` must be bundled into `datas` and resolved via `sys._MEIPASS` when frozen.
5. **Latest `origin/main` A2UI & AI Panel updates (`1209f2f`, `8386c30`)**:
   - `a2ui_protocol.py` (`1209f2f`) supports `ArchitectureDiagram` `direction="TB"|"BT"|"LR"`, `stack=true|"h"|"×N"`, and `span=true`. `backend/skills/a2ui/SKILL.md` must document and showcase these fields.
   - `chat.py` / `llm_client.py` / `aiPanel.js` (`8386c30`) added removable reference-document chips in `#ai-panel-chips`, `excluded_doc_ids` on `CompareChatRequest` and `GraphChatRequest`, `read_ids` filtering in `chat_compare_stream`, and `context_key` CLI session resets in `stream_chat()`. Skill execution must respect `read_ids` / `excluded_doc_ids` and coexist cleanly with `context_key` and reference-doc chips.
6. **Backward compatibility**:
   - Existing `enable_ui` / `enable_sandbox_visual` request fields and `disableInteractiveChatWidgets` / `disableSandboxChatVisuals` mode settings keep exact semantics.
   - Existing callers/tests that import `build_a2ui_prompt_instructions()` or mock `stream_chat` returning inline `<a2ui>...</a2ui>` directly on Turn 1 must continue to work cleanly.
   - `chats.ui_payload` DB column and SSE event names (`a2ui_status`, `a2ui_patch`, `a2ui`, `done`) remain backward compatible.

---

## 4. Approaches Considered

| Approach | Summary | Empirical / Design Trade-offs | Decision |
|---|---|---|---|
| **1. Always-on full prompt + examples** | Keep full 25-primitive DSL + few-shot examples in every `system_prompt` (+ per-turn CLI reminders). | Wastes ~1,300–1,600 tokens on *every* chat session (including plain Q&A) and bloats CLI multi-turn transcripts. | Rejected (token waste). |
| **2. Native CLI `SKILL.md` + API prompt fallback** | Share one `SKILL.md` via `--plugin-dir` (`claude`) and `.agents/skills/` (`codex`, `agy`); separate path for API/Ollama. | **Empirically spiked across all 3 CLIs (2026-12-16)**: `claude` worked (14.5s, 18 builtin skills also loaded); `agy` required non-symlink physical copies into *every* non-git `session_cwd` and leaked 39 user global skills; `codex` saw the skill in its list but **never read `SKILL.md`**, hallucinating invalid `<a2ui> Screen { ... }` syntax or emitting Mermaid, plus leaked 25+ global skills. Also split maintenance into two pipelines. | Rejected (failed spike on `codex` & `agy` isolation). |
| **3. Regex keyword router + 1-pass injection** | Remove A2UI from `system_prompt`; inject `SKILL.md` only when Korean/English keywords match. | Misses indirect requests (*"한눈에 보기 쉽게 정리해줘"*), requires maintaining multilingual regexes, and still accumulates `SKILL.md` in CLI session history once triggered. | Rejected (brittle & pollutes session). |
| **4. App-Level Progressive-Disclosure Skill Harness + Ephemeral Execution + Mermaid Fast-Path (Chosen)** | Inject only a ~60–90 token `[AVAILABLE SKILLS]` catalog; LLM emits `<<<SKILL:name|focus>>>` or user invokes `/a2ui`; backend reads `SKILL.md` and executes a single ephemeral (`ephemeral_session_id`) call; deterministic Mermaid→`ArchitectureDiagram` converter handles fallback diagrams at 0 tokens. | Cuts normal-turn cost by ~95% (~1,300 → ~60–90 tokens), 0 main-session history bloat, identical across all 7 providers, cleanly extensible to future skills, and 0-token/0-call instant conversion if a model outputs Mermaid. Trade-off: 1 extra ephemeral call only on turns where a rich non-Mermaid A2UI widget is generated (while user is already reading the streamed Markdown answer). | **Chosen** (User approved). |

---

## 5. Architecture & Detailed Design

### 5.1 Directory & Module Layout

```text
backend/
├── skills/
│   └── a2ui/
│       └── SKILL.md                  # Single English-named skill (SSOT)
├── services/
│   ├── skill_registry.py             # Discovery, stdlib YAML frontmatter parser, catalog builder
│   ├── skill_harness.py              # Marker parser, stream filter, SkillRunContext/SkillResult, runner
│   ├── mermaid_to_a2ui.py            # Deterministic Mermaid flowchart/graph -> ArchitectureDiagram
│   ├── a2ui_protocol.py              # Existing compiler/validator; build_a2ui_prompt_instructions delegates to SKILL.md
│   └── llm_client.py                 # CLI skills_catalog_version tracking in provider session meta
├── routers/
│   ├── chat.py                       # single / compare / graph integration + ui_action in turn_header + compile logs
│   └── skills.py                     # GET /api/skills (returns user-invocable skill metadata for frontend)
└── packaging/
    └── easypaper-backend.spec        # Bundle backend/skills -> skills in PyInstaller datas

frontend/src/
├── api.js                            # fetchSkillsAPI() + pass requested_skills in stream payloads
├── aiPanel/
│   ├── aiPanel.js                    # /a2ui slash parsing, [A2UI] composer toggle & chip, Set/uiPrefs fixes
│   ├── documentAdapter.js            # Forward requestedSkills
│   ├── compareAdapter.js             # Forward requested_skills
│   └── graphAdapter.js               # Forward requested_skills
├── styles/ai-panel.css               # Styling for skill toggle button & active skill chip
└── locales/{ko,en}/chat.json         # i18n strings for skill toggle/chip
```

---

### 5.2 Skill Definition & Registry (`backend/skills/*/SKILL.md` + `skill_registry.py`)

#### Standard `SKILL.md` Frontmatter Contract
Each skill lives at `backend/skills/<name>/SKILL.md` with YAML frontmatter parsed via a minimal stdlib parser (no PyYAML dependency):

```yaml
---
name: a2ui
description: Render interactive visual widgets (architecture diagrams, formula explorers with sliders, algorithm steppers, charts, heatmaps, comparison tables, timelines, quizzes, checklists, custom sandboxes). Prefer this over Mermaid or ASCII art whenever a visual or interactive widget helps the reader.
mode: post_answer
surfaces: [single, compare, graph]
user_invocable: true
setting_flag: enable_ui
---
```

Supported frontmatter fields (validated on load; malformed files log a warning and are skipped without crashing startup):
- `name` (`str`, required): Lowercase ASCII identifier (`^[a-z][a-z0-9_-]{0,31}$`). Must match parent directory name.
- `description` (`str`, required): 1–2 sentence catalog description injected into Step 1 `[AVAILABLE SKILLS]`.
- `mode` (`Literal["post_answer", "pre_answer", "backend_action"]`, default `"post_answer"`):
  - `post_answer`: Executed *after* the main assistant answer completes (used by `a2ui` now).
  - `pre_answer`: Reserved for future prompt-style skills (e.g., `/critique`, `/eli5`) that inject their `SKILL.md` body into `turn_header` before the 1st-pass answer (0 extra calls). The dispatcher accepts this mode via a clean hook point, though no `pre_answer` skill ships in v1.
  - `backend_action`: Reserved for future non-LLM backend handlers (e.g., OpenAlex lookup, memo save).
- `surfaces` (`list[str]`, default `["single", "compare", "graph"]`): Chat surfaces where the skill is active.
- `user_invocable` (`bool`, default `true`): Whether users can trigger it via `/<name>` or composer UI.
- `setting_flag` (`str | None`, default `None`): Optional request/settings gate checked before exposing the skill (e.g., `enable_ui`).

#### Frozen / Dev Path Resolution
`skill_registry.py` resolves the skills root directory in order:
1. `os.getenv("EASYPAPER_SKILLS_DIR")` (optional override for tests/deployments)
2. `Path(sys._MEIPASS) / "skills"` when `getattr(sys, "frozen", False)` is true
3. `Path(__file__).resolve().parent.parent / "skills"` (dev / Docker)

`backend/packaging/easypaper-backend.spec` adds `(os.path.join(BACKEND_DIR, "skills"), "skills")` to `datas`.

#### Single Shipped Skill: `backend/skills/a2ui/SKILL.md`
- **User-decided**: Single English-named skill (`a2ui`), simple and readable.
- Body contents:
  - Explicit rules: **NO Mermaid / NO ASCII art**; output ONLY ONE `<a2ui>...</a2ui>` block (no duplicate prose when running in ephemeral mode; or after Markdown/LaTeX + `<<<SQ>>>` if called standalone).
  - Compact syntax specification for all 25 primitives, explicitly preserving `ArchitectureDiagram` `direction="TB"|"BT"|"LR"`, `stack=true|"h"|"×N"`, and `span=true`.
  - **2 concise, compiler-verified few-shot examples** embedded in `SKILL.md`:
    1. `ArchitectureDiagram` (showing `direction="BT"`, `nodes` with `shape`/`kind`/`stack`/`page_num`, and `edges` including `style="dashed"`).
    2. Compact composite `Column` + `Card`/`Metric`/`CitationChip` (or `FormulaExplorer`) showing `root` + forward reference syntax.
  - Template placeholders (`{{SURFACE_HINT}}`, `{{SPECIALIZED_PRIMITIVES}}`, `{{ALLOWED_DOCS}}`, `{{SANDBOX_BLOCK}}`) filled dynamically by `render_a2ui_skill_prompt(...)` (which `build_a2ui_prompt_instructions()` also delegates to for backward compatibility).

---

### 5.3 Step 1: Compact Catalog Injection & CLI Session Catch-Up

#### Catalog Block (injected into `system_prompt` when >= 1 skill is enabled)
Replaces the current 4,676-char A2UI block in `system_prompt` on `/chat/stream`, `/chat/compare/stream`, and `/chat/graph/stream`:

```text
[AVAILABLE SKILLS]
If a skill genuinely helps this turn, append ONE marker line at the very end of your response (after <<<SQ>>> if follow-up questions are present):
<<<SKILL:name|short focus>>>
Do NOT draw Mermaid (```mermaid) or ASCII diagrams when the `a2ui` skill applies; instead explain concisely in Markdown and emit the skill marker. Omit the marker for simple short answers.
Available skills:
- a2ui: Render interactive visual widgets (architecture diagrams, formula explorers with sliders, algorithm steppers, charts, heatmaps, comparison tables, timelines, quizzes, checklists, custom sandboxes). Prefer this over Mermaid or ASCII art whenever a visual or interactive widget helps the reader.
```

*(For `compare` and `graph` surfaces where `<<<SQ>>>` is not used, omit the parenthetical `(after <<<SQ>>> ...)`.)*

- **Token budget**: ~80–100 tokens total (vs ~1,300 tokens previously — **>92% reduction** on every normal chat session).

#### CLI Session Catalog Versioning (Existing Conversations Fix)
In `backend/services/llm_client.py`:
- Compute a short deterministic version digest for the active catalog (e.g., `skills_catalog_version` = first 8 chars of SHA-256 over `[(s.name, s.description) for s in enabled_skills]`).
- When `provider in _CLI_PROVIDERS`:
  - On Turn 1 (`include_full_context == True`, including after a `context_key` CLI session reset from `8386c30`), `system_prompt` already contains `[AVAILABLE SKILLS]`; after the turn finishes, record `skills_catalog_version` in `provider_meta` alongside `context_key`.
  - On Turn 2+ (`include_full_context == False`), check `provider_meta.get("skills_catalog_version")`:
    - If it differs or is missing (e.g., an existing conversation started before this feature, or a new skill was added later), **inject `[AVAILABLE SKILLS]` ONCE into `turn_header`** and update `skills_catalog_version` after the turn completes.
    - If it matches, inject **0 extra catalog tokens** on subsequent turns.

#### CLI `ui_action` Delivery Fix
- Move `format_ui_action_context(data.ui_action.model_dump())` from `system_prompt` into `turn_header` across `/chat/stream`, `/chat/compare/stream`, and `/chat/graph/stream` (adding `turn_header` support to `/chat/compare/stream`'s `stream_chat()` call as well).
- This guarantees Turn 2+ widget submissions (`submit_quiz`, `submit_form`, `ask_followup`, `deep_dive`) reach CLI providers.

---

### 5.4 Step 2: Explicit `/a2ui` Invocation, Marker Stripping & Mermaid Fast-Path

#### Request Schema (Backward-Compatible)
Add to `ChatRequest`, `CompareChatRequest`, and `GraphChatRequest`:
```python
requested_skills: List[str] = Field(default_factory=list, max_length=4)
```
- Unknown or disabled skill names in `requested_skills` are safely ignored (never 422 on stale client cache).
- **Slash command parsing (backend + frontend)**:
  - `parse_slash_skill_prefix(text, available_skills) -> Tuple[List[str], str]`:
    - Matches leading `/<name>` (case-insensitive) at the start of the latest user message when `<name>` is a `user_invocable` enabled skill for that surface (e.g., `/a2ui 모델 구조 그려줘` → `(["a2ui"], "모델 구조 그려줘")`).
    - If the message is *only* `/a2ui` with no trailing question text, keep it benign: on the frontend, typing `/a2ui ` (with space/Enter) activates the `A2UI` chip instead of sending an empty question; on the backend, if a raw API caller sends bare `"/a2ui"`, substitute a brief default prompt (*"Visualize the key structure or concepts from the current context."*) so it never sends an empty user message.
  - When `a2ui` is explicitly requested (`"a2ui" in requested_skills`), inject a 1-line note in `turn_header` for Turn 1 so the model doesn't waste time drawing Mermaid/ASCII before Step 3 runs:
    ```text
    [Skill queued: a2ui] An interactive A2UI widget will be generated automatically after your explanation. Write a clear, concise Markdown/LaTeX explanation and do NOT draw Mermaid or ASCII diagrams.
    ```

#### Marker Parsing & Streaming Safety
- Marker syntax: `<<<SKILL:<name>|<optional focus hint>>>>` (also tolerate `<<<SKILL:<name>>>>` without `|`).
- Regex: `^[\s\-*]*<<<SKILL:([a-z][a-z0-9_-]{0,31})(?:\|([^>\n]{0,200}))?>>>\s*$` (multiline, case-insensitive).
- **Single-document chat (`/chat/stream`)**: Currently buffers full output before citation validation; run `extract_skill_invocations(raw_output)` + `extract_a2ui_from_text(...)` before `_split_followups()`, ensuring neither `<<<SKILL:...>>>` nor `<a2ui>` ever leaks into `assistant_content` or `suggested_questions`.
- **Compare & Graph chat (`/chat/compare/stream`, `/chat/graph/stream`)**: Currently stream tokens live via `A2uiStreamSplitter`. Add a lightweight `SkillMarkerStreamFilter` (modeled on `outside_papers.until_marker`) wrapping the text stream so trailing partial `<<<SKILL:` prefixes are held back (<= 16 chars buffer) and full `<<<SKILL:...>>>` lines are stripped from streamed `answer` deltas while captured for Step 3.

#### Resolution Priority for `a2ui` (Deduplication & Zero-Token Fast-Path)
After the 1st-pass answer finishes (and `answer` deltas have been streamed to the user):
1. **Inline `<a2ui>` backward-compat check**: If Turn 1 already produced an inline `<a2ui>...</a2ui>` block that compiles cleanly → use it directly (**0 extra LLM calls**).
2. **Skill harness trigger**: Else if `"a2ui"` is in `requested_skills` OR `<<<SKILL:a2ui|...>>>` was emitted (and `data.enable_ui` is true):
   - Emit `_sse("a2ui_status", {"state": "building"})` immediately so the user sees *"Building interactive widget…"* below the already-visible Markdown answer.
   - Run **Step 3** ephemeral skill execution.
3. **Zero-token Mermaid → `ArchitectureDiagram` fast-path**: Else if `data.enable_ui` is true AND `assistant_content` contains a ```` ```mermaid ```` block starting with `flowchart` or `graph` (`TD|TB|BT|LR|RL`):
   - Run deterministic `convert_mermaid_to_a2ui(markdown, allowed_doc_ids=..., total_pages_by_doc=..., default_doc_id=...)` in `backend/services/mermaid_to_a2ui.py`.
   - Supported Mermaid subset (builder decides exact regex details):
     - Header: `flowchart TD|TB|BT|LR|RL` or `graph TD|TB|BT|LR|RL` (`TD` → `"TB"`, `BT` → `"BT"`, `LR` → `"LR"`, `RL` → `"LR"` fallback).
     - Node shapes & labels: `A[Label]`, `A("Label")`, `A([Label])`, `A{Label}`, `A((Label))`, stripping `<br/>` into clean spaces/newlines, inferring `kind` heuristically (`input`/`output`/`attention`/`loss`/`module`).
     - Edges: `A --> B`, `A -->|label| B`, `A -.-> B` (`style="dashed"`), `A -. label .-> B`, `A -- label --> B`, chained edges `A --> B --> C`.
     - Subgraph lines: parsed gracefully (ignored or mapped to node `badge` without crashing).
     - Validated through `compile_and_validate_surface_dict()` (must yield >= 2 valid nodes and >= 1 valid edge, otherwise return `None` and leave Markdown untouched!).
   - **When conversion succeeds**:
     - Attach the compiled `ArchitectureDiagram` as `ui_surface` (saved to `chats.ui_payload`, emitted as `event: a2ui`).
     - **Markdown handling**: For `/chat/stream` (buffered before emitting `answer`), replace/remove the raw unrendered ```` ```mermaid ... ``` ```` fence before streaming `answer` so the user doesn't see duplicate broken Mermaid text above the interactive diagram. For `/chat/compare/stream` and `/chat/graph/stream` (already streamed incrementally), leave the streamed text untouched (do not corrupt live bubbles) and mount the interactive `ArchitectureDiagram` right below it.
   - **When conversion returns `None`** (e.g., sequenceDiagram, pie, or malformed Mermaid): Do nothing; preserve original Markdown safely.

---

### 5.5 Step 3: Extensible Skill Harness & Ephemeral Execution (`skill_harness.py`)

#### Core Data Contracts
```python
@dataclass
class SkillRunContext:
    surface_kind: str                           # "single" | "compare" | "graph" | future surfaces
    session_key: str                            # Used to derive ephemeral_session_id(session_key)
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
    explicit: bool = False                      # True if invoked via /skill or composer toggle

@dataclass
class SkillResult:
    skill_name: str
    status: Literal["ok", "skipped", "failed"]
    ui_surface: Optional[Dict[str, Any]] = None
    extra_sse_events: List[Tuple[str, Dict[str, Any]]] = field(default_factory=list)
    failure_reason: Optional[str] = None
```

#### Ephemeral Execution Flow for `a2ui` (`post_answer` handler)
1. **Build ephemeral system prompt**: Load `backend/skills/a2ui/SKILL.md` via `skill_registry` and render dynamic sections (`surface_kind`, `document_mode`, `document_type`, `allow_sandbox_visual`, `allowed_docs_meta`). In `compare` chat, `allowed_doc_ids` and `allowed_docs_meta` strictly use non-excluded `read_ids` (never re-exposing papers the user removed via `excluded_doc_ids`).
2. **Build ephemeral user message** (strictly bounded to avoid unnecessary tokens):
   - `[User Question]`: `ctx.user_question[:1500]`
   - `[Skill Focus]`: `ctx.focus_hint[:240]` (if present)
   - `[Assistant Answer (already shown to the user)]`: `ctx.answer_text[:6000]`
   - `[Supporting Evidence]`: compact list of cited/top evidence excerpts (capped at ~6,000 chars total, preserving `page_num` and `evidence_id` so `CitationChip` / `page_num` links stay grounded)
   - Closing directive: `"Output ONLY ONE valid <a2ui>...</a2ui> block. Do not repeat the Markdown explanation or output <<<SQ>>>."`
3. **Call `stream_chat()` ephemerally**:
   - `session_id = ephemeral_session_id(ctx.session_key)`
   - `config_group = "chat"` (uses the user's currently configured chat provider & model — user-approved default)
   - `usage_label = "a2ui_skill"` (tracked cleanly in usage stats!)
   - **Privacy**: Inherits the exact same active chat provider already validated by `ensure_processing_allowed()` on the parent request; `local_only` documents already enforce `allow_sandbox_visual = False`.
   - **Timeout guard**: Apply a bounded timeout (e.g., 60s) around the ephemeral skill stream so a hung secondary call never blocks the `done` SSE event indefinitely; on timeout/exception, log a warning and return `SkillResult(status="failed", failure_reason="timeout_or_error")`.
4. **Compile, validate & log**:
   - Call `extract_a2ui_from_text(raw_skill_output)` → `compile_and_validate_surface(...)`.
   - If `ui_surface` is `None`, log `logger.warning("a2ui compile failed (surface=%s, reason=%s, chars=%d, snippet=%r)", ...)` — distinguishing `no_a2ui_block`, `parse_failed`, and `validation_rejected`.
   - Never raise into the parent chat stream: the user's Markdown answer is always saved and delivered cleanly even if the widget fails.
5. **Emit & Persist**:
   - On success: update `ui_surface["surfaceId"]` with persisted `answer_chat_id`, call `db_save_chat_ui(answer_chat_id, ui_surface)`, yield `_sse("a2ui", ui_surface)`.
   - On failure/skip after `a2ui_status: building` was emitted: emit `_sse("a2ui_status", {"state": "idle"})` so any pending building indicator clears cleanly before `done`.

---

### 5.6 Frontend Explicit Trigger & Bug Fixes

#### New Endpoint: `GET /api/skills`
- Authenticated via `get_current_user`.
- Returns `{ "skills": [{ "name": "a2ui", "description": "...", "surfaces": ["single", "compare", "graph"], "user_invocable": true, "setting_flag": "enable_ui" }] }`.
- Frontend fetches once (with safe fallback to built-in `a2ui` metadata if offline/not yet loaded) so adding future `user_invocable` skills automatically surfaces them without hardcoding.

#### AI Panel Composer UI (`frontend/src/aiPanel/aiPanel.js`)
```text
┌─────────────────────────────────────────────┐
│ [A2UI ×]  [📄 Paper A ×]  [📄 Paper B ×]    │  ← #ai-panel-chips (skill chip coexists with doc/quote chips)
├─────────────────────────────────────────────┤
│ 모델 구조를 그림으로 그려줘                    │  ← textarea (also accepts `/a2ui ...`)
│ [Provider ▼]               [A2UI] [⤢] [→]   │  ← footer actions: toggle + expand + send
└─────────────────────────────────────────────┘
```
- **Visibility**: The `[A2UI]` toggle button in `.chat-input-actions` is shown only when:
  1. Current target's surface kind maps to a supported surface (`document` → `single`, `compare` → `compare`, `graph` → `graph`), AND
  2. `a2uiPrefsFor(target).enableUi` is `true`.
- **Interaction**:
  - Clicking `[A2UI]` toggles `a2ui` in a per-composer `activeSkills` set (`aria-pressed="true"`), rendering a dismissible chip (`ai-panel-chip ai-panel-skill`, `A2UI ×`) in `#ai-panel-chips` alongside existing quote/scope/reference-doc (`ai-panel-doc`) chips.
  - Typing `/a2ui ` at the start of the textarea OR sending `/a2ui <question>` triggers the same `requestedSkills = ["a2ui"]` (stripping the `/a2ui` prefix from the user message sent to the backend so chat history reads cleanly, while keeping a subtle chip/badge if desired — exact visual polish left to builder).
  - Active one-shot skill selection resets automatically after `send()` dispatches (so the next casual turn returns to normal low-token mode).
- **SSE status handling**: Handle `a2ui_status` with `payload?.state === 'idle'` (clearing `pending.uiBuilding = false`) in addition to `'building'`, so failed ephemeral widget calls never leave a stale spinner before `done`.

#### Adjacent Bug Fixes in `frontend/src/aiPanel/aiPanel.js`
1. `sandboxBridgeContext` (`aiPanel.js:465-468`): Pass `allowedDocIds` as a `Set` (so `sandboxVisualHost.js:204` `instanceof Set` enforces ownership rather than bypassing the allowlist) and include `defaultDocId`:
   - `document`: `allowedDocIds = new Set([target.id])`, `defaultDocId = target.id`, `totalPagesByDoc = { [target.id]: totalPages }`.
   - `compare`: `allowedDocIds = new Set(activeDocs.map(d => d.id))` (from `adapter.docs(target, contextOptions(target))` so excluded papers are respected, falling back to `target.id.split(',').filter(Boolean)`), `defaultDocId = null`.
   - `graph`: `allowedDocIds = new Set((adapter.docs?.(target, contextOptions(target)) || []).map(d => d.id))` (already excludes removed papers via `8386c30`; falls back to empty `new Set()` strict-deny when off-screen or no graph docs are selected, matching `sandboxVisualHost.test.js:97` without expanding `conversations.py` API scope), `defaultDocId = ctx.primaryDocId || null`.
2. `regenerate()` and `retryLast()` (`aiPanel.js:762-775`): Pass `enableUi` and `enableSandboxVisual` from `a2uiPrefsFor(view.target)` so disabling A2UI in settings is respected on regenerate/retry.

---

## 6. Decisions Made vs. Left to the Builder

### Decided by User
- **Architecture**: App-level Progressive Disclosure skill harness (Step 1 compact catalog + Step 2 LLM marker / explicit trigger + Step 3 ephemeral `SKILL.md` execution), **not** CLI native skills and **not** keyword regex classification.
- **Skill granularity & naming**: Start with **one simple English-named skill (`a2ui`)**, designed with a clean extensible registry (`backend/skills/*/SKILL.md`) for future skills.
- **Trigger coverage**: Both implicit LLM self-decision and explicit user trigger (`/a2ui` + composer toggle button).
- **Secondary model default**: Use the user's active chat provider/model via `ephemeral_session_id`.

### Calls Made in This Design (Confirm or Adjust)
- **Zero-token Mermaid → `ArchitectureDiagram` converter**: Included as a fast-path safety net when the model outputs a Mermaid flowchart despite the catalog note.
- **One-shot composer toggle**: Clicking `[A2UI]` applies to the next sent message and auto-resets after send.
- **Stdlib YAML frontmatter parser**: Avoids adding `PyYAML` to `requirements.txt` and PyInstaller packaging.
- **Backward-compatible `build_a2ui_prompt_instructions()`**: Retained as a renderer over `backend/skills/a2ui/SKILL.md` so existing tests and callers don't break.
- **Research Graph `SandboxVisual` `allowedDocIds` scoping**: Uses live `primaryDocId`/`relatedDocIds` when on-screen and strict-deny `new Set()` when off-screen, preserving `sandboxVisualHost.test.js`'s security invariant without adding new fields to `/api/conversations/{id}/messages`.

### Left to the Builder
- Exact CSS styling/iconography of the `[A2UI]` composer button and active skill chip (matching existing `.chat-input-actions` / `.ai-panel-chip` tokens).
- Exact Mermaid flowchart parser edge cases (quoting, node ID sanitization, subgraph label handling) and unit test matrix.
- Exact truncation thresholds and evidence-prioritization order inside the ephemeral `a2ui` user prompt (recommended: ~6,000 chars answer + ~6,000 chars cited/top evidence).
- Exact logging format for `compile_and_validate_surface` diagnostics (e.g., helper returning `(surface, reason)` internally while preserving `compile_and_validate_surface()`'s `Optional[Dict]` public return signature).
- Test structure across backend pytest (`test_skill_registry.py`, `test_skill_harness.py`, `test_mermaid_to_a2ui.py`, updated `test_grounded_screen_context.py`, `test_chat_compare.py`, `test_chat_graph.py`) and frontend Vitest/Playwright tests.
