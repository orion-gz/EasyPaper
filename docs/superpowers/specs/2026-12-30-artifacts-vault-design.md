# EasyPaper Artifacts Vault & Export Design

**Date:** 2026-12-30  
**Branch / Worktree:** `feature/artifacts-vault`  
**Status:** Draft (Pending User Approval)

---

## 1. Intent & Why

EasyPaper generates rich interactive visuals (`SandboxVisual` HTML/SVG/Canvas dashboards and declarative `A2UI` widgets) in both **Chat** (document, compare, graph, whiteboard, paper2code) and **Brief** (`brief_visual_v1`). Today:
- Chat visuals live only inside individual message rows (`chats.ui_payload`) and disappear when conversations grow long or get deleted.
- Brief visuals are cached as a single slot per `(doc_id, target_lang)` in `page_insights` and are overwritten whenever the user clicks **Redraw**.
- There is no dedicated Claude-Artifacts-style place to browse, reopen, rename, pin, delete, or export visuals as images or standalone HTML files.

Users want to **open and manage generated artifacts like Claude Artifacts** across all papers and per paper, and **export them directly as PNG images or standalone offline `.html` files**.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
1. **Independent persistent storage (`artifacts` + `artifact_docs`)**:
   - Every generated `SandboxVisual` and `A2UI` surface from Chat and Brief is automatically archived into a dedicated user-scoped store.
   - Deleting a conversation or redrawing a Brief visual **never destroys** archived artifacts.
   - Existing users' previously generated chat visuals (`chats.ui_payload`) and Brief visuals (`page_insights.brief_visual_v1`) are backfilled once automatically without resurrecting deleted items later.
2. **Dual integrated management views (no new sidebar menu item)**:
   - **`AI Chats` (`page-chats`, `aiChatsPage.js`)**: Unified Chats + Artifacts workspace via a top segmented switcher (`대화` | `아티팩트`) in the left column. In `아티팩트` mode, users browse/search/filter/pin/reorder/rename/delete all artifacts across papers and modes in the left pane and inspect/interact/export them on a wide Claude-Artifacts-style stage in the right pane.
   - **`Notes` (`page-notes`, `notesPage.js`)**: Dedicated `아티팩트` subtab per paper (`요약 · 문서 노트 · 아티팩트 · 메모 · 하이라이트 · 밑줄 · 전체`) showing all artifacts linked to that paper with live interactive preview, expand modal, management actions, and PNG/HTML export.
3. **Direct export from everywhere**:
   - Export any `SandboxVisual` or `A2UI` artifact as:
     - **Standalone `.html`** (self-contained offline file with current EasyPaper theme/layout tokens, editorial utility CSS, offline KaTeX CSS/fonts if math is present, and `window.easypaper.viz` runtime).
     - **High-DPI `.png`** (2x crisp capture reflecting current live interactive state including `<canvas>`, `<svg>`, KaTeX, and form controls).
   - Available in: `AI Chats → 아티팩트` stage toolbar & item menu, `Notes → 아티팩트` cards, inline Chat/Brief visual headers, and the `크게 보기` (Expand) lightbox modal.
4. **Full EasyPaper ecosystem parity**:
   - Supports all 3 design layouts (`dock`, `arc`, `classic`), Light/Dark themes, `research` & `general` workspace modes, and all 4 locales (`ko`, `en`, `ja`, `zh-Hans`) passing `validate:i18n`.
   - Included in user backup/restore (`data_transfer.py`) and offline library sync (`library_sync.py`).

### Non-Goals
- Editing raw HTML/CSS/JS source code in an in-app code editor.
- Public sharing URLs or external cloud hosting.
- Backend headless browser screenshot generation (all PNG/HTML exports run locally in the browser with zero backend Chromium dependency).
- Changing how LLMs generate `<visual>` / `<a2ui>` content.

### Anti-Goals
- **Never weaken iframe sandbox security**: `SandboxVisual` iframes MUST keep `sandbox="allow-scripts"` without `allow-same-origin`. Untrusted iframe DOM snapshots MUST NEVER be injected into the parent document DOM during PNG export.
- **No 10th top-level sidebar menu item**: Sidebar stays at its existing 9 pages.
- **No leaked iframes or interrupted chat streams**: Switching between `대화` and `아티팩트` in `AI Chats` hides `#ai-panel-inline` rather than unmounting it so active streams stay alive; switching artifacts or `Notes` subtabs always invokes `cleanupA2uiSurfaces`.
- **No breaking changes to existing `chats.ui_payload` or `brief_visual_v1` APIs**.

---

## 3. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **Approach 1 (Standalone Sidebar Page)** | Add a 10th top-level sidebar page `아티팩트` with auto-archive + card/modal exports. | Strong global Claude-Artifacts UX across all papers/modes, but adds sidebar crowding (9 → 10 items). | **Modified & Selected**: Move the full Claude-Artifacts workspace into `AI Chats` (`page-chats`) alongside Chats. |
| **Approach 2 (Notes Subtab Integration)** | Add an `아티팩트` subtab inside `Notes` (`page-notes`) per paper. | Keeps paper-centric workflow tight (briefing, notes, annotations, artifacts together), but weak for cross-paper/compare/graph browsing on its own. | **Selected** in combination with Modified Approach 1. |
| **Approach 3 (Slide-over Drawer + Manual Bookmark)** | Global drawer + manual "Save to Artifacts" button only. | Keeps vault sparse, but loses visuals when users forget to save before deleting chats or redrawing Brief, and narrow for management. | **Rejected**: User wants auto-kept Claude-Artifacts-style opening and management. |

**Selected Architecture:** **Modified Approach 1 (`AI Chats` unified Chats + Artifacts workspace) + Approach 2 (`Notes` per-paper `아티팩트` subtab)** backed by a single `artifacts` SQLite store and shared export/preview components.

---

## 4. Data Model & Persistence

### 4.1 SQLite Schema (`backend/services/db.py`)

```sql
CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    title TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    artifact_kind TEXT NOT NULL,          -- 'sandbox_visual' | 'a2ui'
    source_kind TEXT NOT NULL,            -- 'chat_document' | 'chat_compare' | 'chat_graph' | 'chat_whiteboard' | 'chat_paper2code' | 'brief'
    source_conversation_id TEXT,          -- optional deep-link; NOT cascaded on conversation delete
    source_message_id INTEGER,            -- optional deep-link to chats.id
    document_mode TEXT NOT NULL DEFAULT 'research', -- 'research' | 'general'
    payload_json TEXT NOT NULL,           -- canonical A2UI v1.0 surface JSON
    payload_hash TEXT NOT NULL DEFAULT '',-- SHA-256 hex of canonical payload_json for dedup
    pin_order INTEGER,                    -- NULL = unpinned; 0..N = pinned order (matches conversations)
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_user_mode_created
    ON artifacts(username, document_mode, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_source_msg
    ON artifacts(username, source_message_id);

CREATE TABLE IF NOT EXISTS artifact_docs (
    artifact_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    PRIMARY KEY (artifact_id, doc_id)
);

CREATE INDEX IF NOT EXISTS idx_artifact_docs_doc
    ON artifact_docs(doc_id, artifact_id);
```

### 4.2 Artifact Extraction & Classification Rules (`backend/services/artifacts.py`)
Given a validated canonical A2UI v1.0 `surface` dict:
- **`artifact_kind`**: `'sandbox_visual'` if any component in `surface["components"]` has `type == "SandboxVisual"`, otherwise `'a2ui'`.
- **`title`**:
  1. `title` of the root component if non-empty, else
  2. `title` of the first `SandboxVisual` / `ArchitectureDiagram` / titled component if non-empty, else
  3. Caller-supplied fallback (`paper title`, `conversation title`, or `'Interactive Visual'`).
  Truncated to 160 chars.
- **`caption`**: Root component's `caption` (or first `SandboxVisual`'s `caption`), truncated to 400 chars.
- **`payload_hash`**: `hashlib.sha256(json.dumps(surface, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()`.

### 4.3 Auto-Archive Hooks & Deduplication
1. **Chat visual save (`backend/routers/chat.py`)**:
   - Every place that calls `db_save_chat_ui(answer_id, ui_surface)` (single-document chat, compare chat, graph chat, whiteboard/screen chat) calls `archive_chat_artifact(...)` immediately afterward.
   - Deduplication: if an artifact already exists for `(username, source_message_id)` with the same `source_message_id`, update `payload_json` / `title` / `caption` / `updated_at` in place rather than inserting duplicates.
   - Attach `ui_surface["artifactId"] = artifact["id"]` BEFORE yielding the `a2ui` SSE event and persisting `ui_payload` so inline cards know their artifact ID immediately on first render.
   - Associated `doc_ids`:
     - `chat_document` / `chat_paper2code`: `[doc_id]`
     - `chat_compare`: sorted `doc_ids` of the comparison set
     - `chat_graph`: cited/referenced paper IDs from `evidence` / `conversation_docs` (empty list if general graph query)
     - `chat_whiteboard`: `board_doc_ids(board_id)` (papers on that whiteboard)
2. **Brief visual save (`backend/services/brief_visual.py`)**:
   - Inside `_save(doc, target_lang, surface)`, call `archive_brief_artifact(username=doc["username"], doc=doc, target_lang=target_lang, surface=surface)`.
   - Deduplication: check the most recent `source_kind = 'brief'` artifact linked to `doc["id"]`; if its `payload_hash` equals the new `payload_hash`, skip inserting a duplicate and return the existing ID. Otherwise insert a **new** artifact row so **Brief Redraw preserves previous visuals as historical artifacts**!
   - Also expose `artifact_id` in `brief_visual.get_state()` (`{"status": ..., "visual": ..., "artifact_id": ...}`) so `briefVisual.js` can show an "Open in Artifacts" link.
3. **One-time idempotent backfill (`init_db()` / `backfill_existing_artifacts()`)**:
   - Guarded by a `system_settings` flag `artifacts_backfilled_v1 = '1'`.
   - Scans existing `chats` rows with non-empty `ui_payload` (joining `conversations` / `documents` to resolve `username`, `source_kind`, `doc_ids`, `document_mode`) and existing `page_insights` rows with `kind = 'brief_visual_v1'` (joining `documents`).
   - Uses deterministic backfill IDs (`"art_bf_" + sha256(f"{source_kind}:{source_ref}:{payload_hash}")[:24]`) and inserts `artifacts` + `artifact_docs` once, then sets `artifacts_backfilled_v1 = '1'`. Because it only runs once, deleting a backfilled artifact never causes it to reappear.

### 4.4 Deletion, Privacy Policy & Visibility Semantics (Architect Calls)
- **Deleting a conversation (`delete_conversation` / `delete_paper_conversations`)**: Leaves `artifacts` rows untouched. `GET /api/artifacts` resolves `source_conversation_exists: bool` (by checking `conversations`) so the UI hides "원본 대화로 이동" if the conversation was deleted.
- **Soft-deleting a paper (`db_soft_delete_document`)**: Artifact stays in `artifacts`; `Notes` excludes soft-deleted papers automatically, while `AI Chats → 아티팩트` still shows the artifact (with non-clickable paper label if deleted).
- **Permanently deleting a paper (`db_delete_document`)**: Removes dead links from `artifact_docs WHERE doc_id = ?` while **preserving** the `artifacts` row itself (user owns their generated visual unless they explicitly delete the artifact).
- **Workspace mode isolation (`research` vs `general`)**: `GET /api/artifacts?document_mode=...` filters `artifacts.document_mode = ?` so Research and General Documents stay cleanly separated, matching `aiChatsPage.js` and `notesPage.js`.
- **`local_only` policy & sandbox settings (Architect Call)**: Consistently enforce EasyPaper's existing privacy/safety gates in the Vault and Notes too:
  - `POST /api/artifacts` rejects `SandboxVisual` payloads linked to any `local_only` document (matching `chat.py` and `brief_visual.py`).
  - `AI Chats → 아티팩트` and `Notes → 아티팩트` compute `allowSandboxVisual` from `!getModeSetting('disableSandboxChatVisuals', mode)` and `!hasLocalOnlyLinkedDoc`; when disabled, `SandboxVisual` renders its safe `fallbackText` card rather than executing iframe scripts, while metadata management (rename/pin/delete) still works.

### 4.5 Backup, Restore & Offline Sync (`data_transfer.py`, `library_sync.py`, `desktop_sync.py`) (Architect Call)
- **Wire format (`OPTIONAL_KEYS` + capability negotiation — NOT `TABLES`)**:
  - Because `data_transfer._read_archive` strictly rejects unknown entries in `manifest["tables"]`, export/sync `artifacts` and `artifact_docs` as a top-level archive section (`artifacts: { items: [...], doc_links: [...] }`) registered in `library_sync.OPTIONAL_KEYS` with capability `"artifacts"` advertised via `/api/user-data/sync/info` and stripped by `desktop_sync.py` when communicating with older servers/clients (exact same pattern as `glossary` and `chat_lists`).
- **Archive import (`data_transfer.py`)**: Restores `artifacts` and `artifact_docs` for the user, remapping `doc_id`, `source_conversation_id`, and `source_message_id` through existing ID maps (dropping unmapped `doc_id` links rather than failing import).
- **Sync merge & conflict policy (`library_sync.py`)**:
  - Merge key: `artifact.id`, with cross-device deduplication for independently backfilled artifacts sharing the same `(source_kind, sorted(doc_identities), payload_hash)` so dual-device upgrades never duplicate backfilled items.
  - Concurrent edit-vs-edit: LWW on `updated_at`.
  - Concurrent edit-vs-delete: **edit wins over delete** (preserves renamed/pinned user artifacts rather than silently discarding edits or blocking sync with `SyncConflict`).

---

## 5. REST API (`backend/routers/artifacts.py`, mounted at `/api/artifacts`)

All endpoints require `current_user: str = Depends(get_current_user)` and enforce `username = current_user`.

| Method & Path | Query / Body | Response | Notes |
|---|---|---|---|
| `GET /api/artifacts` | `?document_mode=research&doc_id=...&source_kind=...&artifact_kind=...&pinned=1&q=...&include_payload=0` | `{ artifacts: [...], papers: { [doc_id]: { id, title, document_mode } } }` | Lightweight metadata by default (`id`, `title`, `caption`, `artifact_kind`, `source_kind`, `source_conversation_id`, `source_conversation_exists`, `source_message_id`, `document_mode`, `doc_ids`, `pin_order`, `created_at`, `updated_at`). When `include_payload=1` (used by `Notes` tab), includes validated `payload` dict. Ordered by `pin_order IS NULL, pin_order ASC, updated_at DESC`. |
| `GET /api/artifacts/{id}` | — | `{ artifact: { ...meta, payload } }` | Re-validates `payload` via `compile_and_validate_surface_dict` (same defense-in-depth as `brief_visual._load`). 404 if not owned/missing. |
| `POST /api/artifacts` | `{ title?, caption?, source_kind?, source_conversation_id?, source_message_id?, doc_ids?, document_mode?, payload }` | `{ artifact: { ...meta, payload } }` (201) | Resolves `allow_sandbox = not has_local_only(linked_docs)` and validates `payload` through `compile_and_validate_surface_dict(..., allow_sandbox_visual=allow_sandbox)` before storing (rejecting `SandboxVisual` on `local_only` docs with 400). Supports manual snapshot/save-copy. |
| `PATCH /api/artifacts/{id}` | `{ title?: str (1..160), caption?: str (0..400), pinned?: bool }` | `{ artifact: { ...meta } }` | Updates title/caption or toggles pin (assigns next `pin_order` or sets `NULL`). |
| `PUT /api/artifacts/pin-order` | `{ artifact_ids: list[str] }` | `{ status: "ok" }` | Updates `pin_order` `0..N-1` for owned pinned artifacts (matches `PUT /api/conversations/pin-order`). |
| `DELETE /api/artifacts/{id}` | — | `{ status: "deleted" }` | Deletes from `artifact_docs` and `artifacts`. |

---

## 6. Export Architecture (`frontend/src/a2ui/artifactExport.js`)

*(Architect Call — empirically verified on Chromium & WebKit)*: Do **not** use `html2canvas@1.4.1`, because it fails inside opaque-origin `sandbox="allow-scripts"` iframes (`SecurityError` on nested cloning iframe) and crashes on CSS Color 4 `color(srgb ...)` produced by EasyPaper's `color-mix(in srgb, ...)` tokens. Instead, use a **zero-dependency SVG `<foreignObject>` → `data:image/svg+xml` → 2× `<canvas>` PNG pipeline** that runs cleanly inside `sandbox="allow-scripts"` (strict CSP `img-src data:; font-src data:`) and in the host DOM for `A2UI`, with full `color-mix()`, live `<canvas>`, inline `<svg>`, and KaTeX support.

### 6.1 Standalone Offline HTML Export (`exportArtifactHtml`)
- **Pure `SandboxVisual` root**:
  - Calls `buildSandboxSrcdoc({ html: mathHtml, css, js, extraCss: katexCss, themeTokens: readEasyPaperThemeTokens(), channelToken: '', expanded: true, standalone: true, title })`.
  - When `standalone: true` in `buildSandboxSrcdoc()`:
    - Adds `<title>${escapeHtml(title)}</title>`.
    - Keeps `<meta http-equiv="Content-Security-Policy" ...>`, `--ep-*` theme/layout tokens, editorial utility CSS, offline KaTeX CSS + inlined base64 woff2 fonts (when `hasMath`), and `window.easypaper.viz` (`theme`, `setupCanvas`, `animateSvgFlow`).
    - Makes `window.easypaper.jumpPage` / `emitAction` safe no-ops when opened directly from `file://`.
    - Sets clean centered body container styling (`max-width: 1120px; margin: 0 auto; padding: 24px`) so opening the `.html` file standalone in any browser looks polished immediately.
- **Declarative `A2UI` & Hybrid (`A2UI` + nested `SandboxVisual`) surfaces (Architect Call)**:
  - Serializes the full `.a2ui-surface` DOM (from live mounted element or freshly rendered offscreen `renderA2uiSurface`), inlines active `.a2ui-*` stylesheet rules + resolved theme CSS variables (`--bg-*`, `--text-*`, `--border*`, `--control-accent`, `--a2ui-*`) + offline KaTeX CSS if `.katex` is present.
  - For hybrid surfaces containing a nested `SandboxVisual` iframe, preserves its full standalone `srcdoc` on `<iframe sandbox="allow-scripts" srcdoc="...">` so sibling declarative cards/tables AND the nested visual both export intact.
  - Embeds a tiny zero-dependency standalone interaction script (~40 lines) handling declarative `Tabs`, `Collapsible`, and `AlgorithmStepper` switching so exported `A2UI` HTML remains browsable offline without bundling the full app JS.
- **Download**: Creates `Blob([htmlString], { type: 'text/html;charset=utf-8' })` and triggers `<a download="<sanitized-title>.html">`.

### 6.2 High-DPI PNG Export (`exportArtifactPng`) — Preserving Strict Sandbox Isolation
- **For `SandboxVisual` (`<iframe sandbox="allow-scripts">`, opaque origin `null`)**:
  1. **Mounted live iframe path**: Parent posts `{ token: channelToken, type: 'ep:capture-png', requestId, scale: 2 }` directly to the live iframe.
  2. **Unmounted list-menu path**: Parent mounts a temporary hidden `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` using `buildSandboxSrcdoc(...)` **including component JS** (so scripted `<canvas>` / dynamic DOM initializes cleanly!), waits for `ep:loaded` + 2 `requestAnimationFrame` ticks, then posts `{ token, type: 'ep:capture-png', requestId, scale: 2 }`, and removes the temporary iframe once `ep:png` arrives.
  3. **In-sandbox capture routine (`sandboxVisualHost.js` bridge)**:
     - Clones `#__ep_root__` inside the iframe (never leaving the opaque sandbox!).
     - Replaces every live `<canvas>` in the clone with `<img src="data:image/png;base64,...">` from `canvas.toDataURL('image/png')` preserving CSS dimensions.
     - Copies live form control states (`value`, `checked`, `selected`, `--range-pct`) onto HTML attributes so user-adjusted sliders/tabs/inputs are captured faithfully.
     - Collects the iframe's `<style>` sheets (including theme `--ep-*` vars, editorial CSS, offline base64 KaTeX `@font-face`, and component CSS), wraps CSS in XML `<![CDATA[...]]>` (escaping `]]>`), serializes the clone via `XMLSerializer`, and builds an SVG `<foreignObject>` `data:image/svg+xml;charset=utf-8,...` URI.
     - Loads the data URI into an `Image`, draws onto a `2×` HiDPI `<canvas>` filled with resolved `--ep-surface` / `--ep-bg`, calls `outCanvas.toDataURL('image/png')`, and posts `{ token: TOKEN, type: 'ep:png', requestId, dataUrl }` to parent.
  4. **Parent validation & download**: Parent validates `isValidSandboxMessage` + `dataUrl.startsWith('data:image/png;base64,')`, converts to `Blob('image/png')`, and downloads `<sanitized-title>.png` (with 12s timeout and toast feedback).
- **For Declarative `A2UI` & Hybrid Surfaces**:
  - Uses the exact same zero-dependency SVG `<foreignObject>` → 2× `<canvas>` serializer on the `.a2ui-surface` DOM (supporting `color-mix()` natively without `html2canvas` crashes!).
  - If the surface is **hybrid** (contains a nested `SandboxVisual` `<iframe>`), captures the nested iframe via `ep:capture-png` first and substitutes `<img src="data:image/png;base64,...">` in the clone before rasterizing the composite surface!

---

## 7. Frontend UX & Visual Design

All new controls strictly follow EasyPaper's **3-design token system** (`dock` pill/squircle/ink-active, `arc` 6–10px/accent-tint, `classic` compact 4–5px/neutral) and Light/Dark themes.

### 7.1 `AI Chats` Page (`frontend/src/pages/aiChatsPage.js`, `ai-chats.css`)

```text
+----------------------------------+----+--------------------------------------------------------+
| [ 대화 (Chats) | 아티팩트 (12) ] |    | EEGNet 핵심 요약 대시보드     [HTML] [EEGNet ↗]        |
|----------------------------------|    | [원본 대화] [고정] [초기화] [크게 보기] [PNG] [HTML] [⋮]|
| [🔍 아티팩트 검색... ] [전체 ▾]   |    |--------------------------------------------------------|
|----------------------------------|    |                                                        |
| 📌 EEGNet 핵심 요약 대시보드  ⋮  |    |                                                        |
|    HTML · EEGNet · 방금 전       | || |         Wide Interactive Artifact Stage                |
| -------------------------------- |    |         (SandboxVisual expanded-width iframe           |
|    RoPE 상대 각도 시각화      ⋮  |    |          or full-width A2UI surface)                   |
|    HTML · RoFormer · 2시간 전    |    |                                                        |
|    성능 비교표                ⋮  |    |                                                        |
|    A2UI · 비교(2편) · 어제       |    |--------------------------------------------------------|
|                                  |    | Caption: 패러다임·모델 변형·구조 토글을 바꿔가며...     |
+----------------------------------+----+--------------------------------------------------------+
```

- **Mode Switch**: Segmented control at top of `.aic-list-col`: `대화` (`chats`) | `아티팩트` (`artifacts`, with live count).
- **Zero disruption to active chats**: `#ai-panel-inline` stays mounted inside `.aic-chat-col` and is toggled with `hidden` while `.aic-artifact-stage` is shown, so background/active chat streams never reset.
- **Left list in `아티팩트` mode**:
  - Search input (`q`, debounced client-side + server query) + filter dropdown (`전체`, `고정됨`, `채팅`, `Brief`, `논문별` — `논문별` uses the exact same `.aic-slider` horizontal drill-down UX as Chats!).
  - Rows reuse `.aic-row` styling: title, subtle kind pill (`HTML` / `A2UI`), paper/source label + relative time, pin button + drag/Alt+Arrow reorder, and kebab menu (`이름 바꾸기`, `고정/고정 해제`, `PNG 내보내기`, `HTML 내보내기`, `원본 논문 열기`, `원본 대화 열기`, `삭제`).
- **Right stage (`.aic-artifact-stage`)**:
  - Header bar: title (click rename or kebab), kind + source badge, clickable linked paper chip(s) (`#viewer?id=...`), `원본 대화` button (switches to `대화` mode and opens `source_conversation_id` + scrolls to `source_message_id` when available), `고정`, `초기화` (for scripted `SandboxVisual`), `크게 보기` (viewport lightbox), `PNG`, `HTML`, and `삭제`.
  - Body: mounts live interactive visual via shared helper (reusing `createSandboxVisualElement` / `renderA2uiSurface`, with `maxHeight: 2400` and generous stage sizing so visuals breathe like Claude Artifacts). Page-jump clicks inside the artifact navigate to `#viewer?id=<docId>&page=<pageNum>`.
  - **Agent actions (`ask_followup`, `submit_form`, `submit_quiz`) (Architect Call)**: When an artifact has a live target (`source_conversation_id` or linked paper), dispatching an agent action switches `AI Chats` to `대화` mode, opens the source conversation (or a new conversation on the primary linked paper if the original was deleted), and sends the prompt. When an artifact has no target/conversation available, `a2uiRenderer` disables agent-scoped `Button`s cleanly (no silent dead clicks).
- **Deep links**:
  - `#chats?artifact=<id>` (and helper `openArtifactInChats(artifactId)`) opens `page-chats`, switches to `아티팩트` mode, selects the artifact, and loads its live stage.

### 7.2 `Notes` Page (`frontend/src/pages/notesPage.js`, `documentNotes.js`, `notes.css`)

```text
+-------------------------------------------------------------------+
| [Thumb] EEGNet: A Compact Convolutional Neural Network  [★] [뷰어]|
|-------------------------------------------------------------------|
| 요약 | 문서 노트 2 | 아티팩트 3 | 메모 5 | 하이라이트 8 | 밑줄 1 | 전체 |
|-------------------------------------------------------------------|
| +---------------------------------------------------------------+ |
| | EEGNet 핵심 요약 대시보드   [Brief]  2시간 전                  | |
| |                      [고정] [PNG] [HTML] [크게 보기] [아티팩트↗]| |
| |---------------------------------------------------------------| |
| |         Live Interactive Visual (SandboxVisual / A2UI)        | |
| |---------------------------------------------------------------| |
| | Caption ...                                                   | |
| +---------------------------------------------------------------+ |
| +---------------------------------------------------------------+ |
| | Block 1 vs Block 2 파라미터 비교   [채팅]  어제                | |
| | ...                                                           | |
| +---------------------------------------------------------------+ |
+-------------------------------------------------------------------+
```

- Add `'artifacts'` to `NOTES_SUBTAB_KEYS` in `documentNotes.js` right after `'document-notes'` so sliding directional reveal (`notesSubtabDirection`) works cleanly.
- Add `{ key: 'artifacts', get label() { return t('dashboard:notesArtifactsTab') }, icon: 'layers' }` (or `'sparkles'` — leaving `'layers'` on `all` and using `'sparkles'` for `artifacts`!) to `SUBTABS` in `notesPage.js`.
- **Badge count**: `GET /api/artifacts?document_mode=...` (fetched once during `renderNotesPage` alongside library/annotations, or lightweight counts map) populates per-paper `counts.artifacts`, keeping existing `totalCount(entry)` (annotation count for the `전체` tab) unchanged so existing Notes counts and tests stay intact!
- **Detail rendering**:
  - When `activeSubtab === 'artifacts'`, fetches `/api/artifacts?doc_id=<id>&include_payload=1` (cached per `docId`, invalidated on `easypaper:artifacts-updated`).
  - Renders a clean stack of interactive artifact cards for the selected paper (sorted pinned-first, newest-first).
  - Always calls `cleanupA2uiSurfaces(contentEl)` before replacing `contentEl.innerHTML` (on subtab change, paper switch, or page re-render) to prevent leaked sandbox iframes/listeners.
  - Clicking a `[data-ep-page]` citation inside a Notes artifact navigates to `#viewer?id=<docId>&page=<pageNum>`. Agent actions inside Notes artifacts open and send to `window.__easypaperAiPanel` (matching `bindAdaptiveBriefing`), or disable agent buttons cleanly when the panel is unavailable.
  - Card actions: Pin, Rename, Delete, PNG Export, HTML Export, Expand Lightbox, and "AI 채팅에서 열기" (`#chats?artifact=<id>`).

### 7.3 Inline Chat & Brief Card + Expand Modal Export Buttons (`sandboxVisualHost.js`, `a2uiRenderer.js`, `briefVisual.js`)
- In `createSandboxVisualElement` header controls (`.a2ui-sandbox-controls`) and Expand modal header:
  - Keep the narrow 320px side panel clean: add compact icon-or-short-label buttons (or compact `PNG` / `HTML` controls in the Expand modal + subtle export menu / buttons on the inline card, plus an optional `보관함` link button when `artifactId` is attached).
  - For declarative `A2UI` surfaces (`a2uiRenderer.js`), add a slim unobtrusive footer/header export strip (`PNG`, `HTML`, and `보관함` when `artifactId` exists) when mounted in chat/artifacts/notes.
  - Dispatch `easypaper:artifacts-updated` whenever a chat stream receives an `a2ui` payload with `artifactId` or Brief finishes generating a visual, so `AI Chats` and `Notes` update automatically without page reload.

---

## 8. Cross-Cutting Requirements & Left to Builder

### Explicitly Required
- **i18n**: Add keys in all 4 locales (`ko`, `en`, `ja`, `zh-Hans`) across `chat.json` and `dashboard.json` (plus `developer-context.json`), verified by `npm run validate:i18n`.
- **3-Design & Light/Dark Parity**: Style segmented switcher, artifact stage, Notes artifact cards, and export buttons across `dock`, `arc`, `classic` (and `minimal-ui`) without hardcoded opaque colors or accent hairlines.
- **TDD & Verification**:
  - Backend pytest suite covering `artifacts` CRUD, auto-archive from document/compare/graph chats & Brief, Brief redraw preservation + hash dedup, conversation deletion survival, document deletion link cleanup, one-time backfill idempotency, `data_transfer` roundtrip, and `library_sync` merge.
  - Frontend unit tests covering `artifactExport.js` (standalone HTML generation, KaTeX/theme injection, sandboxed PNG capture protocol & token validation), `documentNotes.js` subtab direction with `'artifacts'`, and `sandboxVisualHost.js` `ep:capture-snapshot` bridge.
  - Playwright E2E tests covering: (1) chat visual auto-archived → visible & interactive in `AI Chats → 아티팩트` (search, filter, pin, rename, delete, deep-link to source chat/paper), (2) Brief visual & chat visual visible in `Notes → 아티팩트` subtab with badge count and cleanup on tab switch, (3) standalone `.html` download and live `.png` download from both `SandboxVisual` and `A2UI` cards.

### Left to Builder
- Exact CSS class naming and pixel spacing details (consistent with existing `ai-chats.css`, `notes.css`, `a2ui.css`, `workspace-layouts.css`).
- Exact helper module split between `frontend/src/api.js` (or `frontend/src/artifactsApi.js`) and `frontend/src/a2ui/artifactExport.js`.
- Debounce interval for artifact search input and skeleton placeholder count.
