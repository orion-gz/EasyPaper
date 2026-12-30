# EasyPaper Artifacts Vault & Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist generated `SandboxVisual` and `A2UI` artifacts independently in SQLite, manage/open them inside `AI Chats` (`대화 | 아티팩트`) and `Notes` (`아티팩트` subtab), and export any artifact as a standalone offline `.html` file or 2× `.png` image.

**Architecture:** A user-scoped `artifacts` + `artifact_docs` store auto-archives chat and Brief visuals (with one-time backfill and `OPTIONAL_KEYS` backup/sync compatibility). The frontend adds a zero-dependency in-sandbox SVG `<foreignObject>` PNG & standalone HTML exporter, integrates a Claude-Artifacts-style tab and stage into `aiChatsPage.js` without unmounting `#ai-panel-inline`, and adds a per-paper `아티팩트` subtab into `notesPage.js`.

**Tech Stack:** Python 3 / FastAPI / SQLite (`backend/`), Vanilla ES Modules / Vite 8 / Playwright / Node `node:test` (`frontend/`).

**Spec:** [2026-12-30-artifacts-vault-design.md](../specs/2026-12-30-artifacts-vault-design.md)

## Global Constraints

- **Git Worktree Only**: All edits and commits stay in `/home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault` on branch `feature/artifacts-vault` (never touch `main` or `fix/sandbox-blank-initial-render`).
- **Strict Sandbox Isolation**: `SandboxVisual` iframes MUST keep `sandbox="allow-scripts"` without `allow-same-origin`; untrusted iframe HTML MUST NEVER be inserted into the parent DOM for PNG export.
- **No `html2canvas` for Artifacts PNG Export**: Use the empirically verified zero-dependency SVG `<foreignObject>` (`<![CDATA[...]]>`) → `data:image/svg+xml` → 2× `<canvas>` PNG pipeline so `color-mix()` and opaque-origin sandboxes work in both Chromium and WebKit.
- **No 10th Sidebar Item**: Navigation stays at its existing 9 items; Artifacts live inside `AI Chats` (`page-chats`) and `Notes` (`page-notes`).
- **Sync Backward Compatibility**: Export/sync uses `library_sync.OPTIONAL_KEYS` (`"artifacts"`), never `data_transfer.TABLES`.
- **Privacy & Safety Consistency**: Respect `local_only` documents and `disableSandboxChatVisuals` in `POST /api/artifacts`, `AI Chats → 아티팩트`, and `Notes → 아티팩트`.
- **3-Design, Theme, Mode & i18n Parity**: Support `dock`, `arc`, `classic` (and `minimal-ui`), Light/Dark themes, `research`/`general` workspace modes, and all 4 locales (`ko`, `en`, `ja`, `zh-Hans`) with `npm run validate:i18n` passing.

## Review Focus

1. **CSS `>` combinators & `]]>` inside SVG `<foreignObject>` `<style>`**: Raw `<` or `]]>` in component CSS breaks XML parsing of `data:image/svg+xml` and produces a broken image on PNG export; CSS MUST be wrapped in `<![CDATA[...]]>` with `]]>` escaped as `]]]]><![CDATA[>`, pinned by a unit test in Task 4.
2. **Unmounted scripted `SandboxVisual` PNG export from list kebab menu**: Capturing before component JS executes paints a blank `<canvas>`; off-screen capture MUST mount with JS and wait for `ep:loaded` + 2 `requestAnimationFrame`s before posting `ep:capture-png`, pinned by a Playwright E2E test in Task 7.
3. **Deleted conversation or deleted paper linked to an artifact**: Deleting a conversation or permanently deleting a paper MUST NOT delete the artifact, and the UI MUST gracefully hide broken "open source chat / paper" buttons, pinned by backend tests in Tasks 1–2 and E2E in Task 7.
4. **Dual-device upgrade backfill deduplication & edit-vs-delete sync**: Independently backfilled artifacts on two devices MUST deduplicate by `(source_kind, doc_identities, payload_hash)` during `library_sync`, and edit-vs-delete MUST keep the edited artifact, pinned by sync tests in Task 3.
5. **Leaked sandbox iframes / interrupted chat streams on tab switching**: Switching `대화 ↔ 아티팩트` in `AI Chats` MUST keep `#ai-panel-inline` mounted (only `hidden`), and switching `Notes` subtabs/papers MUST call `cleanupA2uiSurfaces` before replacing DOM, pinned by tests in Tasks 5–7.

---

### Task 1: SQLite Schema, One-Time Backfill, and Artifacts Service

**Files:**
- Modify: `backend/services/db.py` (around `init_db()` lines 595–615 and `db_delete_document()` lines 1390–1406)
- Create: `backend/services/artifacts.py`
- Test: `backend/tests/test_artifacts.py`

**Interfaces:**
- Consumes: `services.db.get_db`, `services.a2ui_protocol.compile_and_validate_surface_dict`, `services.processing_policy.has_local_only`, `services.library.get_document`
- Produces:
  - `extract_artifact_meta(surface: dict, fallback_title: str = "Interactive Visual") -> tuple[str, str, str, str]` returning `(title, caption, artifact_kind, payload_hash)`
  - `archive_chat_artifact(username: str, ui_surface: dict, *, source_kind: str, conversation_id: str | None, message_id: int | None, doc_ids: list[str], document_mode: str = "research", fallback_title: str = "") -> dict`
  - `archive_brief_artifact(username: str, doc: dict, target_lang: str, surface: dict) -> dict`
  - `create_artifact(username: str, *, payload: dict, title: str | None = None, caption: str | None = None, source_kind: str = "manual", source_conversation_id: str | None = None, source_message_id: int | None = None, doc_ids: list[str] | None = None, document_mode: str = "research") -> dict`
  - `list_artifacts(username: str, *, document_mode: str | None = None, doc_id: str | None = None, source_kind: str | None = None, artifact_kind: str | None = None, pinned_only: bool = False, query: str | None = None, include_payload: bool = False) -> dict` returning `{"artifacts": list[dict], "papers": dict[str, dict]}`
  - `get_artifact(artifact_id: str, username: str) -> dict | None`
  - `update_artifact(artifact_id: str, username: str, *, title: str | None = None, caption: str | None = None, pinned: bool | None = None) -> dict | None`
  - `set_artifact_pin_order(username: str, artifact_ids: list[str]) -> None`
  - `delete_artifact(artifact_id: str, username: str) -> bool`
  - `backfill_existing_artifacts(conn=None) -> int`

- [ ] **Step 1: Write failing unit tests in `backend/tests/test_artifacts.py`**

Create `backend/tests/test_artifacts.py` using an isolated SQLite DB fixture (`tmp_path`, `monkeypatch` on `services.db.DB_PATH` + `init_db()`):
- `test_archive_chat_artifact_dedups_by_message_and_survives_conversation_and_doc_deletion`: archives a `SandboxVisual` chat artifact linked to a paper & conversation, re-archives the same `message_id` (asserts count stays 1 and updated payload wins), deletes the conversation (`source_conversation_exists` flips to `False`, artifact stays), then calls `db_delete_document(doc_id)` (asserts `artifact_docs` link is removed while artifact row stays).
- `test_archive_brief_artifact_preserves_redraw_history_and_dedups_identical_hash`: archives Brief visual v1, archives identical v1 again (count stays 1, same ID), archives modified Brief visual v2 (count becomes 2, both readable).
- `test_create_artifact_rejects_sandbox_visual_on_local_only_doc`: sets `processing_policy='local_only'` on a doc and asserts `create_artifact` raises `ValueError` for a `SandboxVisual` payload while still allowing a declarative `A2UI` payload.
- `test_list_filter_pin_reorder_rename_and_delete`: verifies `document_mode`, `doc_id`, `source_kind`, `artifact_kind`, `pinned_only`, `query`, `pin_order` sorting & reordering, rename, and delete.
- `test_backfill_existing_artifacts_runs_once_and_never_resurrects_deleted`: seeds `chats.ui_payload` and `page_insights(brief_visual_v1)` before setting `artifacts_backfilled_v1`, runs `backfill_existing_artifacts()` (imports both), deletes one backfilled artifact, runs `backfill_existing_artifacts()` again (asserts deleted artifact does NOT reappear).

- [ ] **Step 2: Run tests to verify RED**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/backend && pytest tests/test_artifacts.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'services.artifacts'`

- [ ] **Step 3: Add `artifacts` + `artifact_docs` DDL, deletion cleanup, and one-time backfill trigger in `backend/services/db.py`**

In `init_db()`:
- Add `CREATE TABLE IF NOT EXISTS artifacts (...)`, `CREATE TABLE IF NOT EXISTS artifact_docs (...)`, and the three indexes specified in Spec §4.1.
- Call `backfill_existing_artifacts(conn)` guarded by `system_settings` key `artifacts_backfilled_v1` (using deterministic `id = "art_bf_" + sha256(...)[:24]`).
In `db_delete_document(doc_id)`:
- Execute `DELETE FROM artifact_docs WHERE doc_id = ?` without deleting from `artifacts`.

- [ ] **Step 4: Implement `backend/services/artifacts.py`**

Implement all functions in **Interfaces** above. Re-validate stored `payload_json` on `get_artifact` and `list_artifacts(..., include_payload=True)` via `compile_and_validate_surface_dict(..., allow_sandbox_visual=True)` with doc bounds resolved from live linked documents (gracefully falling back to empty `allowed_doc_ids` if linked docs were deleted). Return `local_only: bool` per artifact (True if any linked non-deleted doc has `processing_policy == 'local_only'`) so the frontend can enforce privacy gates cleanly.

- [ ] **Step 5: Run tests to verify GREEN and commit**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/backend && pytest tests/test_artifacts.py -v`
Expected: PASS (all 5 tests green)

```bash
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault add backend/services/db.py backend/services/artifacts.py backend/tests/test_artifacts.py
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault commit -m "feat(artifacts): add artifacts SQLite schema, backfill, and service layer"
```

---

### Task 2: Artifacts REST Router and Chat/Brief Auto-Archive Hooks

**Files:**
- Create: `backend/routers/artifacts.py`
- Modify: `backend/main.py` (register `artifacts_router` with `prefix="/api"`)
- Modify: `backend/routers/chat.py` (all `db_save_chat_ui` call sites in document, graph, compare, and screen/whiteboard chat)
- Modify: `backend/services/brief_visual.py` (`_save` and `get_state`)
- Test: `backend/tests/test_artifacts_api.py`

**Interfaces:**
- Consumes: Task 1's `services.artifacts.*`
- Produces:
  - FastAPI endpoints: `GET /api/artifacts`, `GET /api/artifacts/{artifact_id}`, `POST /api/artifacts`, `PATCH /api/artifacts/{artifact_id}`, `PUT /api/artifacts/pin-order`, `DELETE /api/artifacts/{artifact_id}`
  - `ui_surface["artifactId"]` populated on SSE `a2ui` events and persisted `chats.ui_payload`
  - `brief_visual.get_state(doc, target_lang)` returns `{"status": ..., "visual": ..., "artifact_id": str | None}`

- [ ] **Step 1: Write failing API & auto-archive integration tests in `backend/tests/test_artifacts_api.py`**

Cover:
- Full CRUD & ownership isolation (`alice` cannot read/patch/delete `bob`'s artifacts -> 404).
- `POST /api/artifacts` returns 201 for valid `SandboxVisual`/`A2UI`, returns 400 when `SandboxVisual` is linked to a `local_only` document, returns 400 for invalid/unsafe HTML.
- `GET /api/artifacts?include_payload=1&doc_id=...` returns payloads; default `include_payload=0` omits `payload`.
- `PUT /api/artifacts/pin-order` persists custom order across subsequent `GET /api/artifacts`.
- Document chat stream with `a2ui` persists an artifact row automatically AND emits `artifactId` on the `a2ui` SSE event.
- `brief_visual.start()` saves Brief visual, creates an archived artifact, returns `artifact_id` in `get_state()`, and `force=True` redraw creates a second archived artifact without losing the first.

- [ ] **Step 2: Run tests to verify RED**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/backend && pytest tests/test_artifacts_api.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'routers.artifacts'`

- [ ] **Step 3: Create `backend/routers/artifacts.py` and mount in `backend/main.py`**

Define Pydantic models (`ArtifactCreate`, `ArtifactUpdate`, `ArtifactPinOrder`) and all 6 routes per Spec §5, enforcing `Depends(get_current_user)` and converting `ValueError` to `HTTPException(status_code=400, ...)`. Mount `artifacts_router` in `backend/main.py` alongside `conversations_router`.

- [ ] **Step 4: Wire auto-archive into `backend/routers/chat.py` and `backend/services/brief_visual.py`**

- Add a small helper `_persist_chat_ui_and_artifact(...)` in `backend/routers/chat.py` invoked at every `db_save_chat_ui` site (document chat, graph chat, compare chat, whiteboard/screen chat): calls `archive_chat_artifact(...)`, sets `ui_surface["artifactId"] = artifact["id"]`, then saves `db_save_chat_ui(answer_id, ui_surface)` (never breaking chat streaming if archival fails unexpectedly — log and continue).
- In `backend/services/brief_visual.py`: call `archive_brief_artifact(current["username"], current, target_lang, surface)` inside `_save`, and return `"artifact_id"` in `get_state` (lookup latest Brief artifact for `doc["id"]` matching `payload_hash` when `visual` is present, else `None`). Keep existing `test_brief_visual.py` assertions intact!

- [ ] **Step 5: Run tests to verify GREEN and commit**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/backend && pytest tests/test_artifacts.py tests/test_artifacts_api.py tests/test_brief_visual.py tests/test_grounded_screen_context.py tests/test_chat_compare.py tests/test_chat_graph.py -v`
Expected: PASS (0 failures)

```bash
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault add backend/routers/artifacts.py backend/main.py backend/routers/chat.py backend/services/brief_visual.py backend/tests/test_artifacts_api.py
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault commit -m "feat(artifacts): add /api/artifacts endpoints and Chat/Brief auto-archive hooks"
```

---

### Task 3: Backup, Restore & Offline Sync (`OPTIONAL_KEYS` Compatibility)

**Files:**
- Modify: `backend/services/data_transfer.py` (`_artifacts`, `export_archive`, `_restore_artifacts`, `import_archive`)
- Modify: `backend/services/library_sync.py` (`OPTIONAL_KEYS`, `valid_artifacts`, `merge_artifacts`, `canonicalize`, `transform`, `merge_snapshots`, `user_digest`)
- Test: `backend/tests/test_artifacts_sync.py`

**Interfaces:**
- Consumes: Task 1's `artifacts` + `artifact_docs` tables; existing `library_sync.OPTIONAL_KEYS` + `routers/data_transfer.py` capabilities + `desktop_sync.py` stripping loop
- Produces:
  - Top-level manifest key `'artifacts': {'items': list[dict], 'doc_links': list[dict]}` (automatically advertised via `/api/user-data/sync/info` because `'artifacts'` is in `library_sync.OPTIONAL_KEYS`, and automatically stripped by `desktop_sync.py` for older peers)
  - `library_sync.merge_artifacts(base, local, remote, docs)` implementing LWW on `updated_at`, edit-wins-over-delete, and `(source_kind, doc_identities, payload_hash)` backfill dedup

- [ ] **Step 1: Write failing backup & sync tests in `backend/tests/test_artifacts_sync.py`**

Cover:
- `export_archive` → `import_archive` roundtrip into a clean user account preserves `artifacts` + remapped `artifact_docs` (`doc_id`, `source_conversation_id`, `source_message_id`) and leaves `manifest["tables"]` unchanged (older archive schema compatibility).
- `import_archive` of an older backup WITHOUT `'artifacts'` succeeds cleanly without erasing existing artifacts unless sync dictates.
- `library_sync.merge_artifacts`:
  - Concurrent edit-vs-edit picks newer `updated_at`.
  - Concurrent edit-vs-delete keeps the edited artifact (no `SyncConflict`).
  - Independent dual-device backfill with identical `(source_kind, doc_identities, payload_hash)` but different local `id`s merges into 1 artifact (zero duplicates).
- `/api/user-data/sync/info` advertises `'artifacts'` in `capabilities`.

- [ ] **Step 2: Run tests to verify RED**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/backend && pytest tests/test_artifacts_sync.py -v`
Expected: FAIL (`'artifacts'` not in `library_sync.OPTIONAL_KEYS` / missing from exported manifest)

- [ ] **Step 3: Implement `'artifacts'` optional archive section in `backend/services/data_transfer.py` and merge logic in `backend/services/library_sync.py`**

Follow the exact structure of `chat_lists` (`_chat_lists` / `_restore_chat_lists` / `merge_chat_lists` / `valid_chat_lists`):
- Export `artifacts` + `artifact_docs` under top-level `manifest['artifacts']`.
- In `library_sync.py`, add `'artifacts'` to `OPTIONAL_KEYS`, remap `doc_id`s to canonical doc identities in `transform`, validate in `valid_artifacts`, merge in `merge_artifacts` with `(source_kind, tuple(sorted(doc_ids)), payload_hash)` backfill deduplication + LWW `updated_at` + edit-wins-over-delete, and include `_artifacts` in `user_digest`.
- In `data_transfer.py:import_archive`, restore `manifest.get('artifacts')` remapping `doc_id` / `source_conversation_id` / `source_message_id` (clearing existing user artifacts when `sync_context and 'artifacts' in manifest`).

- [ ] **Step 4: Run tests to verify GREEN and commit**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/backend && pytest tests/test_artifacts_sync.py tests/test_user_data_transfer.py tests/test_library_sync.py tests/test_chat_list_sync.py -v`
Expected: PASS (0 failures)

```bash
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault add backend/services/data_transfer.py backend/services/library_sync.py backend/tests/test_artifacts_sync.py
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault commit -m "feat(artifacts): support artifacts in backup archives and OPTIONAL_KEYS sync"
```

---

### Task 4: Standalone HTML & In-Sandbox PNG Export Engine + Inline Card Controls

**Files:**
- Modify: `frontend/src/a2ui/sandboxVisualHost.js` (`buildSandboxSrcdoc` standalone mode, in-sandbox `ep:capture-png` handler with `<![CDATA[...]]>` CSS escaping, `wrap._a2uiCapturePng()`, inline/modal `PNG`/`HTML`/`보관함` controls)
- Create: `frontend/src/a2ui/artifactExport.js`
- Modify: `frontend/src/a2ui/a2uiRenderer.js` (`disableAgentActions` option, optional export/open-in-artifacts strip for declarative A2UI surfaces, pass `artifactId` + `onOpenArtifact` to `SandboxVisual`)
- Modify: `frontend/src/briefVisual.js` (wire `state.artifact_id`, pass `onOpenArtifact`, dispatch `easypaper:artifacts-updated` when ready)
- Modify: `frontend/src/styles/a2ui.css` (compact export action strip & button layout for 3 designs)
- Test: `frontend/tests/artifactExport.test.js`, `frontend/tests/sandboxVisualHost.test.js`

**Interfaces:**
- Consumes: `sandboxVisualHost.js` (`buildSandboxSrcdoc`, `readEasyPaperThemeTokens`, `renderSandboxHtmlMath`, `loadOfflineKatexCss`, `isValidSandboxMessage`), `a2uiRenderer.js` (`renderA2uiSurface`)
- Produces (`frontend/src/a2ui/artifactExport.js`):
  - `sanitizeArtifactFilename(title: string, ext: 'html' | 'png') -> string`
  - `buildStandaloneArtifactHtml({ surface, title, rootEl? }) -> Promise<string>`
  - `exportArtifactHtml({ surface, title, rootEl? }) -> Promise<string>` (triggers `.html` download, returns filename)
  - `captureArtifactPngDataUrl({ surface, title, rootEl?, width? }) -> Promise<string>` (returns `data:image/png;base64,...`)
  - `exportArtifactPng({ surface, title, rootEl?, width? }) -> Promise<string>` (triggers `.png` download, returns filename)
  - `wrap._a2uiCapturePng({ scale = 2 } = {}) -> Promise<string>` on every `SandboxVisual` wrapper element

- [ ] **Step 1: Write failing unit tests in `frontend/tests/artifactExport.test.js` and `frontend/tests/sandboxVisualHost.test.js`**

Cover:
- `sanitizeArtifactFilename` strips unsafe filesystem characters, preserves Korean/CJK/alphanumerics, falls back to `'artifact'`.
- `buildSandboxSrcdoc({ ..., standalone: true, title: 'EEGNet' })` emits `<title>EEGNet</title>`, centered standalone container CSS, safe no-op `jumpPage`/`emitAction`, valid bridge `<script>` containing `ep:capture-png` handler with `<![CDATA[` CSS wrapping and `]]>` escaping (`]]]]><![CDATA[>`).
- `buildStandaloneArtifactHtml` for:
  1. Pure `SandboxVisual` (includes `window.easypaper.viz`, theme tokens, KaTeX CSS if math present).
  2. Pure declarative `A2UI` (includes `.a2ui-surface`, `.a2ui-*` styles, lightweight offline Tabs/Collapsible/Stepper interaction script).
  3. Hybrid surface (`Column` containing `Metric` + `SandboxVisual`) preserves BOTH the declarative sibling AND the nested `<iframe sandbox="allow-scripts" srcdoc="...">`.
- `wrap._a2uiCapturePng()` rejects invalid origin/token messages and resolves only on valid `{ origin: 'null', source: iframe.contentWindow, data: { token, type: 'ep:png', requestId, dataUrl: 'data:image/png;base64,...' } }`.
- `renderA2uiSurface` with `disableAgentActions: true` disables agent-scoped `Button`s (`disabled === true`) instead of leaving dead clickable buttons.

- [ ] **Step 2: Run tests to verify RED**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && node --test tests/artifactExport.test.js tests/sandboxVisualHost.test.js`
Expected: FAIL (`Cannot find module '../src/a2ui/artifactExport.js'`)

- [ ] **Step 3: Extend `sandboxVisualHost.js` and create `frontend/src/a2ui/artifactExport.js`**

- In `sandboxVisualHost.js`:
  - Export `loadOfflineKatexCss` for reuse by `artifactExport.js`.
  - Support `standalone = false` and `title = ''` in `buildSandboxSrcdoc`, and emit `post({ type: 'ep:loaded' })` on `window.addEventListener('load', ...)` (compatible with off-screen capture and `fix/sandbox-blank-initial-render`).
  - Add `ep:capture-png` message handler inside the iframe `<head>` bridge (clones `#__ep_root__`, converts live `<canvas>` to `data:image/png` `<img>`, freezes `<input>`/`<select>`/`<textarea>` values & `--range-pct`, wraps `<style>` contents in `<![CDATA[...]]>` with `]]>` escaped, builds `data:image/svg+xml` `<foreignObject>`, draws onto 2× `<canvas>` with resolved background, posts `ep:png`).
  - Attach `wrap._a2uiCapturePng` (and modal `PNG` / `HTML` + inline `PNG` / `HTML` + optional `보관함` action buttons when `onExportPng` / `onExportHtml` / `onOpenArtifact` are wired or defaulted via `artifactExport.js`).
- Create `frontend/src/a2ui/artifactExport.js` implementing pure `SandboxVisual` (live mounted & off-screen scripted with `ep:loaded` + 2× `rAF`), declarative `A2UI` (using `<foreignObject>` serializer — zero `html2canvas`), and hybrid composite exports.

- [ ] **Step 4: Wire `a2uiRenderer.js`, `briefVisual.js`, and `a2ui.css`**

- Add `disableAgentActions = false` and `onOpenArtifact` options to `renderA2uiSurface` / `mountOrUpdateA2uiHost`.
- Render a compact, restrained export toolbar (`PNG`, `HTML`, and `보관함` when `surfacePayload.artifactId` is present) on declarative A2UI surfaces and forward `artifactId` + `onOpenArtifact` into `SandboxVisual`.
- Update `briefVisual.js` to pass `artifactId: state.artifact_id`, navigate to `#chats?artifact=<id>` on open-artifact, and dispatch `easypaper:artifacts-updated` when a Brief visual finishes generating (`status === 'ready'`).

- [ ] **Step 5: Run tests to verify GREEN and commit**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && node --test tests/artifactExport.test.js tests/sandboxVisualHost.test.js tests/sandboxVizRuntime.test.js`
Expected: PASS (0 failures)

```bash
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault add frontend/src/a2ui/sandboxVisualHost.js frontend/src/a2ui/artifactExport.js frontend/src/a2ui/a2uiRenderer.js frontend/src/briefVisual.js frontend/src/styles/a2ui.css frontend/tests/artifactExport.test.js frontend/tests/sandboxVisualHost.test.js
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault commit -m "feat(artifacts): add standalone HTML and in-sandbox PNG export engine and card controls"
```

---

### Task 5: Artifacts API Client, `AI Chats` Unified Workspace (`대화 | 아티팩트`), and Deep Linking

**Files:**
- Modify: `frontend/src/api.js` (add 6 artifact API helpers)
- Modify: `frontend/src/pages/aiChatsPage.js` (segmented `대화 | 아티팩트` switcher, Artifacts list/search/filter/drill-down/pin/menu, `.aic-artifact-stage` right pane, agent-action handoff, `openArtifactInChats`)
- Modify: `frontend/src/styles/ai-chats.css` & `frontend/src/styles/workspace-layouts.css` (3-design `dock`/`arc`/`classic` styling for mode switcher & artifact stage)
- Modify: `frontend/src/aiPanel/aiPanel.js` (pass `onOpenArtifact` to `mountOrUpdateA2uiHost`, dispatch `easypaper:artifacts-updated` on `a2ui` with `artifactId`)
- Modify: `frontend/src/main.js` (handle `#chats?artifact=<id>` route parameter and pass `preselectArtifact` to `renderAiChatsPage` + pass `toast` / `prompt` / `confirm` consistently)
- Test: `frontend/tests/artifactsUi.test.js`

**Interfaces:**
- Consumes: Task 2 `/api/artifacts` endpoints, Task 4 `artifactExport.js` + `renderA2uiSurface` + `cleanupA2uiSurfaces`
- Produces:
  - `frontend/src/api.js`: `listArtifactsAPI(params)`, `getArtifactAPI(id)`, `createArtifactAPI(body)`, `updateArtifactAPI(id, changes)`, `setArtifactPinOrderAPI(artifactIds)`, `deleteArtifactAPI(id)`
  - `frontend/src/pages/aiChatsPage.js`: `openArtifactInChats(artifactId)` and `renderAiChatsPage(documentMode, { ..., preselectArtifact })`
  - Global event `easypaper:artifacts-updated`

- [ ] **Step 1: Write failing unit tests in `frontend/tests/artifactsUi.test.js`**

Cover:
- `listArtifactsAPI`, `getArtifactAPI`, `updateArtifactAPI`, `setArtifactPinOrderAPI`, `deleteArtifactAPI` encode query params, HTTP verbs, and JSON payloads accurately and throw on HTTP error.
- Pure helper(s) exported for artifact list filtering/grouping/pin-ordering (matching `document_mode`, `source_kind` filter `'chat'`/`'brief'`/`'pinned'`/`'paper'`, search query matching title/caption/paper title, and pinned-first ordering).

- [ ] **Step 2: Run tests to verify RED**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && node --test tests/artifactsUi.test.js`
Expected: FAIL (`listArtifactsAPI is not exported`)

- [ ] **Step 3: Add artifact API functions to `frontend/src/api.js`**

Implement the 6 functions following the exact `fetch` + `json()` + error handling pattern of `listChatsAPI` / `updateConversationAPI` / `setChatPinOrderAPI`.

- [ ] **Step 4: Build unified `대화 | 아티팩트` workspace in `aiChatsPage.js`, wire `aiPanel.js` & `main.js`, and style in `ai-chats.css` / `workspace-layouts.css`**

- In `aiChatsPage.js`:
  - Add top segmented mode switcher (`대화` | `아티팩트` with badge count) in `.aic-list-col`.
  - Keep `#ai-panel-inline` mounted inside `.aic-chat-col` and toggle `hidden` between `#ai-panel-inline` and `.aic-artifact-stage` so active streams never reset.
  - In `아티팩트` mode: search box + filter select (`전체`, `고정됨`, `채팅`, `Brief`, `논문별` with `.aic-slider` paper drill-down), pinned drag/Alt+Arrow reorder via `setArtifactPinOrderAPI`, kebab menu (rename, pin, PNG, HTML, open paper, open source chat, delete).
  - In `.aic-artifact-stage`: header toolbar (title, kind/source pill, clickable linked paper chips, `원본 대화` button when `source_conversation_exists`, pin, reset, expand, PNG, HTML, delete) + scrollable stage mounting the full artifact via `renderA2uiSurface` (respecting `allowSandboxVisual = !getModeSetting('disableSandboxChatVisuals', page.mode) && !artifact.local_only`, cleaning up previous stage via `cleanupA2uiSurfaces` before every switch).
  - Agent actions (`ask_followup`, `submit_form`, `submit_quiz`): if `source_conversation_exists`, switch to `대화` and dispatch in that conversation; else if a live linked paper exists, open a new conversation on that paper and dispatch; else pass `disableAgentActions: true`.
  - Subscribe to `easypaper:artifacts-updated` to refresh the artifacts list live when `#page-chats` is active.
- In `aiPanel.js`: wire `onOpenArtifact: (id) => { location.hash = '#chats?artifact=' + encodeURIComponent(id) }` and dispatch `easypaper:artifacts-updated` when `a2ui` payload carries `artifactId`.
- In `main.js`: parse `#chats?artifact=<id>` (just like `preselectDoc`) and forward `preselectArtifact` to `renderAiChatsPage` (and handle live `openArtifactInChats` when `#page-chats` is already active!).

- [ ] **Step 5: Run tests to verify GREEN and commit**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && node --test tests/artifactsUi.test.js`
Expected: PASS

```bash
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault add frontend/src/api.js frontend/src/pages/aiChatsPage.js frontend/src/styles/ai-chats.css frontend/src/styles/workspace-layouts.css frontend/src/aiPanel/aiPanel.js frontend/src/main.js frontend/tests/artifactsUi.test.js
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault commit -m "feat(artifacts): integrate Artifacts vault and stage into AI Chats page"
```

---

### Task 6: `Notes` Page `아티팩트` Subtab

**Files:**
- Modify: `frontend/src/documentNotes.js` (`NOTES_SUBTAB_KEYS`)
- Modify: `frontend/src/pages/notesPage.js` (`SUBTABS`, artifact count hydration, `artifacts` subtab rendering, `cleanupA2uiSurfaces` lifecycle, live actions & `easypaper:artifacts-updated`)
- Modify: `frontend/src/styles/notes.css` & `frontend/src/styles/workspace-layouts.css` (Notes artifact card styling across 3 designs)
- Modify: `frontend/src/main.js` (pass `toast: showToast` and `prompt: showCustomTextDialog` into `renderNotesPage` alongside `confirm`)
- Test: `frontend/tests/notesSubtabMotion.test.js`

**Interfaces:**
- Consumes: Task 5's `listArtifactsAPI`, `updateArtifactAPI`, `deleteArtifactAPI`, `easypaper:artifacts-updated`; Task 4's `exportArtifactPng`, `exportArtifactHtml`, `renderA2uiSurface`, `cleanupA2uiSurfaces`
- Produces: Per-paper `아티팩트` subtab inside `Notes` with live interactive previews, management actions, and zero leaked iframes

- [ ] **Step 1: Write failing unit tests in `frontend/tests/notesSubtabMotion.test.js`**

Update/add test asserting `NOTES_SUBTAB_KEYS` places `'artifacts'` directly after `'document-notes'` (`['summary', 'document-notes', 'artifacts', 'memo', 'highlight', 'underline', 'all']`) and `notesSubtabDirection` returns `1` for `'document-notes' -> 'artifacts'` and `-1` for `'memo' -> 'artifacts'`.

- [ ] **Step 2: Run test to verify RED**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && node --test tests/notesSubtabMotion.test.js`
Expected: FAIL (`'artifacts'` not in `NOTES_SUBTAB_KEYS`)

- [ ] **Step 3: Implement `아티팩트` subtab in `documentNotes.js`, `notesPage.js`, `notes.css`, and `main.js`**

- Add `'artifacts'` to `NOTES_SUBTAB_KEYS` and `SUBTABS` (`icon: 'sparkles'`).
- During `renderNotesPage`, fetch `listArtifactsAPI({ document_mode: documentMode })` once to compute per-paper `counts.artifacts` (without altering `totalCount(entry)` for the `전체` annotation tab).
- When `activeSubtab === 'artifacts'`, load `listArtifactsAPI({ doc_id: entry.doc.id, include_payload: 1 })` (cached in `artifactsCache` Map, cleared on `easypaper:artifacts-updated` or logout).
- Always run `cleanupA2uiSurfaces(contentEl)` BEFORE mutating `contentEl.innerHTML` in both `updateDetailSubtab` and `renderDetail`!
- Render interactive cards with source badge, relative time, Pin, Rename, Delete, PNG, HTML, Expand, and `아티팩트에서 열기` (`#chats?artifact=<id>`). Wire `[data-ep-page]` jumps to `#viewer?id=<docId>&page=<pageNum>` and agent actions to `window.__easypaperAiPanel` (or `disableAgentActions: true` when unavailable), respecting `local_only` and `disableSandboxChatVisuals`.

- [ ] **Step 4: Run unit tests to verify GREEN and commit**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && node --test tests/notesSubtabMotion.test.js`
Expected: PASS

```bash
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault add frontend/src/documentNotes.js frontend/src/pages/notesPage.js frontend/src/styles/notes.css frontend/src/styles/workspace-layouts.css frontend/src/main.js frontend/tests/notesSubtabMotion.test.js
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault commit -m "feat(artifacts): add per-paper Artifacts subtab to Notes page"
```

---

### Task 7: 4-Locale i18n, 3-Design Polish, and Full End-to-End Verification

**Files:**
- Modify: `frontend/src/locales/{ko,en,ja,zh-Hans}/{chat,dashboard}.json`, `frontend/src/locales/developer-context.json`
- Create: `frontend/tests/e2e/artifacts-vault.spec.js`

**Interfaces:**
- Consumes: All tasks 1–6
- Produces: Complete 4-locale translations passing `validate:i18n`, production build, and Playwright E2E regression suite

- [ ] **Step 1: Add all new i18n keys across `ko`, `en`, `ja`, `zh-Hans` + `developer-context.json` and run `npm run validate:i18n`**

Run: `cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && npm run validate:i18n`
Expected: `Validated 4 locales, 14 namespaces...` exit 0

- [ ] **Step 2: Write Playwright E2E suite `frontend/tests/e2e/artifacts-vault.spec.js`**

Cover:
1. **Chat auto-archive → `AI Chats → 아티팩트` full workflow**: stream a chat response with `SandboxVisual` (`artifactId`), open `논문 AI`, switch to `아티팩트`, verify live interactive visual renders, search/filter/paper drill-down, pin, rename, jump to source chat (`대화` tab stays mounted), and delete.
2. **Brief & Chat artifacts in `Notes → 아티팩트` subtab**: open `논문 노트`, verify badge count, switch to `아티팩트` subtab, verify interactive visual renders, switch away and back (no leaked iframes/errors), click open in `AI Chats`.
3. **Standalone `.html` and 2× `.png` downloads**:
   - Export `.html` from `SandboxVisual` and verify downloaded text contains `<!doctype html>`, `<title>`, `window.easypaper.viz`, and offline theme tokens.
   - Export `.png` from mounted `SandboxVisual`, unmounted `SandboxVisual` (list kebab menu with scripted `<canvas>`), and declarative `A2UI` surface — verify every downloaded file starts with the 8-byte PNG signature (`89 50 4E 47 0D 0A 1A 0A`) and has non-zero payload!
4. **Deleted source chat survival & `local_only` fallback**: verify artifact without `source_conversation_exists` hides source-chat button cleanly, and `local_only` artifact displays `fallbackText` instead of executing iframe scripts.

- [ ] **Step 3: Build & run full backend, frontend unit, and Playwright E2E suites**

Run:
```bash
cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/backend && pytest tests/test_artifacts*.py tests/test_brief_visual.py tests/test_user_data_transfer.py tests/test_library_sync.py tests/test_chat_list_sync.py -q
cd /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault/frontend && npm run test:unit && npm run build && npx playwright test tests/e2e/artifacts-vault.spec.js tests/e2e/chat-a2ui.spec.js tests/e2e/brief-visual.spec.js tests/e2e/a2ui-architecture-visuals.spec.js
```
Expected: All backend pytest, frontend unit tests, i18n validation, Vite production build, and Playwright E2E tests PASS with 0 failures.

- [ ] **Step 4: Commit i18n & E2E tests**

```bash
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault add frontend/src/locales frontend/tests/e2e/artifacts-vault.spec.js
git -C /home/ubuntu/orca/workspaces/EasyPaper/feature-artifacts-vault commit -m "test(artifacts): add 4-locale i18n and Playwright E2E coverage for Artifacts vault and export"
```
