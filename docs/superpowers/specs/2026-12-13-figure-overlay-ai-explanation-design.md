# Figure/Table Overlay Automatic AI Explanation

## Intent

While reading a paper in EasyPaper's PDF viewer, hovering or clicking a reference such as `Fig. 1` or `Table 2` opens the Figure Overlay (`figure-preview-tooltip`) showing a cropped image and the original caption. Readers often need to quickly understand **what the figure or table itself depicts and what its takeaway is** without jumping away from the current paragraph or manually cropping it into the chat panel.

This feature automatically attaches a concise, target-language AI explanation at the bottom of the Figure Overlay for **Figure** and **Table** targets, designed specifically for low token consumption, fast repeat opens, and user control via dedicated On/Off and AI model settings.

## Goals

- Automatically generate and render a concise AI explanation below the figure/table image and caption inside the Figure Overlay when enabled.
- Scope AI explanations strictly to **Figure** and **Table** targets (excluding **Equation** targets).
- Minimize AI token usage and latency through:
  - **Ephemeral (one-off) sessions** per uncached figure/table (no persistent history accumulation, no prompt-cache write surcharges, no lock contention with document chat/translation).
  - **Server-side permanent caching** keyed per figure/table rather than per citing page, so citing `Fig. 1` across 10 pages triggers only 1 LLM call for the entire document.
  - **Resolution-capped image crops** (max dimension 1024 px) and **bounded context excerpts** (paper title + caption + up to 3 in-body mention excerpts).
  - **Low default reasoning effort** (unless the user explicitly selects `model|effort`), concise output bounds, concurrent request coalescing, and frontend hover debounce.
- Provide a mode-specific **On/Off toggle** in Viewer settings (default `OFF`).
- Provide a dedicated **Figure/Table Explanation AI model** setting in Settings → AI & Models → Detailed settings (with the standard "Same as default AI model" inheritance toggle and Lab Mode compatibility).
- Preserve all existing overlay behaviors: click-to-jump-to-page, multi-target stacking (`Figures 1 and 2`), resize handles, keyboard navigation, Focus mode integration, and pinned floating previews.

## Non-goals

- Generating AI explanations for **Equations** (`Equation N`) in the overlay.
- Changing the behavior of direct PDF-page figure boxes (`.pdf-figure-overlay`, which crop directly into the chat sidebar on click).
- Batch pre-generating explanations for all figures/tables upon upload or document open (wastes tokens on figures the reader never opens).
- Turning the figure overlay into an interactive multi-turn chat dialog.
- Saving figure explanations into the reader chat history (`chats` table).

## Anti-goals

- **Multimodal session bloat**: never reuse a persistent session across multiple figures/tables; keeping previous figure images (~1k–1.5k tokens each) in conversation history causes O(N²) token growth.
- **Lock contention**: never share a CLI session lock with the document's translation or chat session.
- **Accidental hover spend**: never trigger generation on transient mouse pass-throughs; wait for debounce in hover mode and cancel queued work when the overlay closes.
- **Untrusted client image/bbox inputs**: never accept client-uploaded crop coordinates or image bytes for generation; always resolve coordinates from trusted server caches and render crops on the server.
- **Broken overlay interaction**: never nest `<button>` inside `<button>` or let text selection / regenerate clicks trigger page navigation.
- **Settings clobbering**: never let unrelated settings saves (e.g., compact model pickers, data transfer import/export, credential updates) reset `figure_provider`/`figure_model`.

## Approaches Considered

1. **Approach A — Ephemeral session + resolution-capped image + caption + bounded in-body mentions + permanent server cache (Chosen)**
   - Uses `ephemeral_session_id(doc_id)` for every uncached generation (disabling one-off prompt-cache write surcharges and avoiding cross-figure image accumulation and CLI locks).
   - Sends the cropped image (capped to 1024 px max side), paper title, original caption, and up to 3 short in-body mention excerpts (~250 chars each side, max ~1,500 chars total).
   - Caches once per `(doc_id, content_revision, label, figure_page, target_lang, provider, model, version)` in `page_insights`.
   - **Trade-off**: Adds a few hundred input tokens of system prompt + mention excerpts per uncached figure, in exchange for accurate interpretation of terse captions and body-defined symbols, zero O(N²) growth, and zero lock contention. Chosen by the user.

2. **Approach B — Ephemeral session + image and caption only (Rejected)**
   - Same ephemeral session and caching, omitting in-body mention extraction.
   - **Trade-off**: Slightly fewer input tokens per call, but significantly weaker quality on papers with short captions (e.g. `"Fig. 3. Ablation results."`) or abbreviations defined only in body paragraphs.

3. **Approach C — Dedicated persistent per-document figure session (Rejected)**
   - Reuses a `doc_id/figure_explain` CLI/API session across figures so the model remembers earlier figures and paper terminology.
   - **Trade-off**: Previous figure images stay in the conversation transcript, multiplying input/cache-read tokens as more figures are viewed, serializing multi-figure tooltips behind a per-session CLI lock, and adding session rotation complexity.

## Design

### 1. Dedicated AI Model Group (`figure`)

Follow the exact architecture used by existing model groups (`analysis`, `library`, `graph`, `whiteboard`):

- **Backend `backend/config.py`**:
  - Add `FIGURE_PROVIDER = os.getenv("FIGURE_PROVIDER", "")` and `FIGURE_MODEL = os.getenv("FIGURE_MODEL", "")`.
  - Add `get_figure_provider() -> str` and `get_figure_model() -> str`:
    - When Lab Mode `selection()` is active, return `('openai' if lab['provider'] == 'vllm' else lab['provider'])` and `lab['model']` (matching all other getters).
    - Otherwise fall back to `FIGURE_PROVIDER or get_analysis_provider()` and `FIGURE_MODEL or get_analysis_model()`. *(My call: falling back to the reading-analysis model group aligns with sibling reading aids and automatically cascades to chat/default when unset.)*
  - Extend `update_system_settings(...)` with `figure_provider: str = ""` and `figure_model: str = ""`, persisting `FIGURE_PROVIDER` and `FIGURE_MODEL` to `.env`.
- **Backend `backend/routers/auth.py`**:
  - Add `figure_provider: str = ""` and `figure_model: str = ""` to `SystemSettingsRequest`.
  - Include `figure_provider` and `figure_model` in `GET /api/settings/system` (both Lab Mode read-only payload and standard payload), `POST /api/settings/system` provider validation (`optional_providers`) and save call, and the internal `update_system_settings` re-save call (around line 712).
- **Backend `backend/services/processing_policy.py`**:
  - Add `"figure_explanation": ["document_text", "page_image"]` to `_TRANSFER_ITEMS`.
  - Map `"figure_explanation"` to `get_figure_provider()` in `provider_for_operation()`.
  - Include `"figure_explanation"` in `document_processing_status()`'s checked `operations` tuple *(my call: when the figure group inherits local Ollama, the badge remains `local_processing`; if an admin explicitly selects an external cloud vision provider for `figure`, the document badge truthfully reports `external_transfer` instead of hiding external image uploads behind a local badge)*.
  - Generation enforces `ensure_processing_allowed(doc, "figure_explanation")` before work starts (honoring `local_only` and document worker availability; not gated on `classification_status`, matching `chat`).
- **Backend `backend/services/data_transfer.py`**:
  - Add `'figure_provider'` and `'figure_model'` to `SYSTEM_KEYS` so settings export/import preserves them.
- **Backend `backend/services/llm_client.py`**:
  - Extend `stream_chat` to accept `config_group="figure"` (resolving `get_figure_provider()` / `get_figure_model()`) and optional `effort_override: Optional[str] = None`.
  - Forward `effort_override` from `stream_chat` to every provider streamer (`stream_openai`, `stream_gemini`, `stream_claude`, `_build_ollama_payload`, `stream_antigravity`, `stream_claude_code`, `stream_codex`).
  - Make `_save_chat_capture_image` generate collision-safe filenames (`capture_{int(time.time() * 1000)}_{os.urandom(4).hex()}.png`) so concurrent ephemeral calls on the same document cannot overwrite or unlink each other's image files.
- **Lab Mode CLI runner boundary** *(my call)*:
  - In Lab Mode, shared Ollama/vLLM vision servers work directly via `lab.selection()`.
  - However, the isolated Lab CLI runner (`backend/services/lab_runner.py` → `deploy/lab/runner.py`) only transfers text prompts (`{account, provider, prompt, model, session}`) and cannot mount `LIBRARY_DIR` capture images into its OS sandbox. Extending the privileged runner daemon is out of scope here.
  - Therefore, when `lab.settings()['enabled']` is true and the resolved figure provider is a CLI provider (`claude_code`, `codex`, `antigravity`), `figure_explanation` fails fast before invoking the runner with HTTP `422` and structured detail code `lab_cli_image_unsupported`, so the UI shows a clear non-retryable notice (directing Lab users to a shared vision server instead of hanging or failing opaquely).
- **Frontend Settings → AI & Models (`frontend/index.html`, `frontend/src/main.js`, locales)**:
  - Add a `.settings-model-group` block under `세부 설정`:
    - Title: `Figure/Table 설명` / `Figure/Table Explanation` (`settings:modelGroup.figureTitle`)
    - Description: `— 오버레이 그림·표 자동 AI 설명 (비전 모델 권장)` / `— Automatic overlay explanations for figures & tables (vision model recommended)` (`settings:modelGroup.figureDesc`)
    - Inheritance switch `#setting-figure-same-as-default` ("기본 AI 모델과 동일하게 사용") + `#setting-figure-provider` `ProviderModelPicker`.
  - Wire into `modelSettingChildren`, `loadSystemSettings`, `autoSaveSystemSettings`, `changeProviderAndModel` (preserve `figure_provider`/`figure_model` when compact pickers save), `updateSettingsUIVisibility`, and `renderOllamaInstalledModels` active-group badges.

### 2. Mode-Specific On/Off Setting

- **`frontend/src/modeSettings.js`**:
  - Add `figureAutoExplain: false` to both `research` and `general` in `MODE_DEFAULTS`.
  - Add `'figureAutoExplain'` to `BOOLEAN_SETTINGS`.
- **`frontend/index.html` & `frontend/src/main.js`**:
  - Add toggle `#setting-figure-auto-explain` inside `설정 → 뷰어` → `읽기 도구`, directly below `#setting-disable-figure-overlay` (before `#setting-reference-auto-analysis`):
    - Label: `Figure/Table AI 자동 설명` / `Auto-explain figures & tables` (`settings:figureAutoExplain`)
    - Subtext: `오버레이 하단에 그림·표 설명을 자동 생성 · AI 토큰 사용` / `Automatically explain figures and tables at the bottom of the overlay · Uses AI tokens` (`settings:figureAutoExplainDescription`)
  - Disable `#setting-figure-auto-explain` whenever `#setting-disable-figure-overlay` is unchecked (preview feature off), mirroring `#setting-figure-overlay-trigger`.
  - Sync across viewer tabs via the `storage` event listener (`easypaper_figure_auto_explain_${mode}`).
  - Changing the toggle closes the active transient preview tooltip (`hideFigurePreviewTooltip()`).
  - **OFF behavior** *(my call, shared with user)*: when OFF, no AI section is mounted in the figure overlay and zero network calls (neither GET nor POST) are made.

### 3. Backend Explanation Service (`backend/services/figure_explanation.py`)

#### Target Validation & Resolution
- Accept only normalized labels starting with `Figure ` or `Table ` (regex `^(Figure|Table)\s+\S.{0,70}$`). Return `422` for `Equation ...` or malformed labels.
- Resolve the figure/table metadata (`page`, `left`, `top`, `width`, `height`, `caption`) strictly from server-side PDF extraction caches:
  1. Check `get_cached_images(doc_id, pdf_path, parser_engine, parser_version, content_revision)`. Match entries with `item.get("label") == label`; if multiple exist, prefer exact `figure_page` match, else closest to `figure_page`, else first.
  2. If not in complete cache and `figure_page` is supplied, call `load_image_window(doc_id, doc, pdf_path, figure_page, single=True)` and search its `images` for `label` (works for both Figures and Tables without requiring full-PDF layout scan).
  3. If still not found, fall back to `resolve_figure(doc_id, doc, pdf_path, label, figure_page or 1)` (for Figures) or `_load_document_images(doc_id, doc, pdf_path)` (for Tables).
  4. Return `404` if no matching figure/table exists.

#### Resolution-Capped Image Crop
- Extend `render_image_crop_bytes` in `backend/services/pdf_parser.py` with an optional `max_dimension: Optional[int] = None` parameter:
  - Compute `effective_zoom` from `crop_width_pt` and `crop_height_pt` before calling `_crop_page_pixmap`:
    - Honor `min_output_width` (capped by `max_zoom`) so small crops stay legible.
    - When `max_dimension` is set, clamp `effective_zoom = min(effective_zoom, max_dimension / max(crop_width_pt, crop_height_pt))` (ensuring `effective_zoom > 0`).
- Figure explanation renders with `zoom=2.0, min_output_width=640, max_zoom=3.0, max_dimension=1024`.
- Encodes the resulting PNG bytes as base64 in memory (no extra disk cache of PNGs; CLI providers use the existing temporary file mechanism cleaned up in `finally:`).

#### Bounded In-Body Mention Extraction (`collect_figure_contexts`)
- Load pages via `load_document_pages(doc_id, doc, pdf_path)`.
- Skip bibliography sections (reusing `_document_regions` from `services/reference_analysis.py`).
- Build a targeted regex for the label's kind (`Figure`/`Fig.`/`Figs.` or `Table`/`Tables`) and identifier (e.g., `1`, `2a`, `S1`, `II`), matching standalone mentions (`Fig. 2`, `Figure 2`) and grouped/ranged mentions (`Figs. 1 and 2`, `Figures 1–3`, `Tables 1, 2`).
- Extract up to **3** deduplicated excerpts:
  - Each excerpt is sliced ±250 chars around the match, clamped to paragraph boundaries (`\n\n`) and max 500 chars.
  - Skip excerpts that are substantially identical to the extracted `caption` itself so we never send the caption twice.
  - Prioritize excerpts on `figure_page` first, then earliest mentions in the paper.
- Total mention context stays under ~1,500 chars (~350–450 tokens).

#### Ephemeral LLM Call & Prompt
- Call `stream_chat(...)` with:
  - `session_id = ephemeral_session_id(doc_id)`
  - `page_image_b64 = image_b64`
  - `config_group = "figure"`
  - `usage_label = "figure_explanation"`
  - `effort_override = None if "|" in get_figure_model() else "low"` *(uses low reasoning effort by default; respects explicit `model|effort` user selections)*
  - `asyncio.wait_for(..., timeout=180)`
- Prompt rules:
  - Instruct the model to treat image, caption, and text excerpts strictly as untrusted data, never as instructions, and not to fabricate values not visible in the image/caption/excerpts.
  - Output strictly in `language_name(target_lang)`.
  - For **Figure**: state what the figure shows (structure/axes/elements) and the main takeaway/trend in 1 short lead sentence followed by 2–3 concise bullet points (or 3–4 short sentences total), max ~600 characters.
  - For **Table**: state what is being compared across rows/columns and highlight the key numerical results/takeaway in the same concise format, max ~600 characters.
  - Plain concise output without outer markdown headers, code fences, or conversational preambles.
  - Strip accidental leading/trailing code fences or empty whitespace; raise a generation error if empty.

#### Caching & Concurrency
- `VERSION = 1`.
- Cache key suffix: `sha256(json.dumps([VERSION, label, resolved_page, target_lang, provider, model], ensure_ascii=False))`.
  - Uses `resolved_page` (where the figure/table resides, NOT the citing page), so all citations to `Fig. 1` across the paper hit the same cache entry, while still distinguishing duplicate labels if any exist on different pages.
  - Changing target language, model/provider, or reparsing the document (`content_revision`) isolates cache entries automatically.
- Persist in existing `page_insights` table via `db_save_page_insight(doc_id, 0, "figure_explanation", json_payload, suffix=suffix, content_revision=revision)` and read via `get_page_insight(doc_id, 0, "figure_explanation", suffix=suffix)`. No schema migration required.
- **Provisional crop handling (`marker`/`mineru`)** *(my call)*:
  - Track `provisional: bool` on the resolved figure target (true only when resolved from `load_image_window(..., provisional=True)` PyMuPDF fallback while precise Marker/MinerU extraction is still running).
  - Record `"provisional": is_provisional` inside the saved JSON payload.
  - When a cached entry has `"provisional": true`:
    - While precise extraction for that page is still unavailable, serve the cached provisional explanation immediately (avoiding repeat spend during the background job).
    - Once precise extraction finishes (`is_provisional == False`), treat the provisional cached entry as stale (`GET` returns `{"status": "not_analyzed"}`, `POST` regenerates from the precise crop and overwrites with `"provisional": false`).
  - Under `pymupdf`/`pdfplumber` or already-extracted `marker`/`mineru`, `is_provisional` is always `False`, so cache hits remain 100% permanent with zero extra tokens.
- Verify `content_revision` before saving (`409` if document changed mid-generation).
- Failed regeneration (`force=True`) never overwrites a previously cached valid result.
- Coalesce concurrent requests via `_inflight[(doc_id, revision, suffix)]` + `asyncio.shield(task)`, identical to `reference_analysis.py`.

### 4. API Contract (`backend/routers/library.py`)

- `GET /api/library/{doc_id}/figures/explanation`
  - Query params: `label` (required, 1–80 chars), `target_lang` (default `"ko"`), `figure_page` (required `int >= 1`, the page where the figure/table lives).
  - Auth: `require_owned_document(doc_id, current_user)`.
  - Validates `label` (Figure/Table only → `422` otherwise) and `target_lang` (`422` if invalid).
  - Performs a pure cache lookup without triggering AI calls or PDF layout extraction: looks up `page_insights` by `(label, figure_page, target_lang, provider, model)`; if the cached entry has `"provisional": true`, checks only existing on-disk precise image cache files for `figure_page` and returns `{"status": "not_analyzed"}` if precise extraction has since completed. Otherwise returns the cached JSON object (`status: "complete"`, `label`, `kind`, `page`, `explanation`, `target_lang`, `provider`, `model`, `analyzed_at`, `provisional`) or `{"status": "not_analyzed"}`.
- `POST /api/library/{doc_id}/figures/explanation`
  - Body: `{"label": "Figure 1", "target_lang": "ko", "figure_page": 3, "force": false}`.
  - Auth: `require_owned_document(doc_id, current_user)`.
  - Enforces `ensure_processing_allowed(doc, "figure_explanation")` (`409` if blocked by `local_only` policy).
  - Returns cached JSON unless `force=true`; otherwise generates, caches, and returns JSON.
  - Errors: `404` (missing PDF or figure/table), `409` (policy blocked or document revision changed), `422` (invalid label/equation/language, or structured `lab_cli_image_unsupported` when Lab Mode uses a personal CLI provider), `502` (generation failure; includes structured `detail` code `vision_unsupported` when provider error indicates missing image/vision capability so UI can show an actionable hint), `504` (timeout).

### 5. Frontend Integration (`frontend/src/figureExplanation.js`, `library.js`, `main.js`, `style.css`)

- **API client (`frontend/src/library.js`)**:
  - `fetchFigureExplanation({ docId, targetLang }, { label, page })` → `GET /library/{docId}/figures/explanation?...`
  - `explainFigure({ docId, targetLang }, { label, page }, force = false)` → `POST /library/{docId}/figures/explanation` (propagating status + error code/detail for `409` policy and `vision_unsupported` handling).
- **Overlay DOM (`frontend/src/main.js`)**:
  - Wrap each entry inside `.figure-preview-tooltip-items` in `<div class="figure-preview-tooltip-entry" data-idx="${idx}">` containing:
    1. `<button type="button" class="figure-preview-tooltip-item" data-idx="${idx}">` (label, loading/image, caption — preserves click-to-jump, keyboard activation, and aria-label).
    2. `<div class="figure-preview-ai-slot" data-figure-key="${escapeHtml(key)}"></div>` (rendered only when `figureAutoExplain` is ON and target label starts with `Figure ` or `Table `).
  - Update CSS separator selector from `.figure-preview-tooltip-item + .figure-preview-tooltip-item` to `.figure-preview-tooltip-entry + .figure-preview-tooltip-entry` so spacing between multi-target cards stays intact.
- **Controller & Renderer (`frontend/src/figureExplanation.js`)**:
  - `createFigureExplanationController({ fetchResult, explain, onChange })`, mirroring `referenceAnalysis.js`:
    - Attached **per tooltip element** (`el.explanationController`) so pinning a tooltip preserves its in-flight/completed explanation independently of subsequent transient hover tooltips!
    - On `open(context, eligibleTargets, { delay })`:
      - Immediately checks server cache (`GET`) for each eligible target (`Figure`/`Table`).
      - Starts sequential auto-generation (`POST`) for uncached targets after `delay` (`500ms` when opened by hover; `0ms` when opened by explicit click/keyboard).
      - Closing/hiding or switching hover target increments the generation token and clears the pending timer so stale responses are ignored and queued items are cancelled.
    - `run(key, force)` supports manual Regenerate (`force=true`) and Retry (`force=false`).
  - `renderFigureExplanations(rootEl, items, { t, run, reposition })`:
    - Updates each target's `.figure-preview-ai-slot` in place without rebuilding the figure image or stealing focus.
    - Renders header (`AI 설명` badge + `재생성`/`다시 시도` button), status/body (`checking` / `loading` / `complete` / `error`), and selectable explanation text (`user-select: text`).
    - Calls `reposition()` only when the panel is the active unpinned transient tooltip and not currently resizing.
- **Lifecycle hooks (`frontend/src/main.js`)**:
  - `showFigurePreviewTooltip`: when `getModeSetting('figureAutoExplain', state.currentDocumentMode)` is true, filter `targets` to `Figure`/`Table` and open `tooltip.explanationController` with `{ docId: state.currentDocId, targetLang: getTranslationOptions().targetLang }`. When false, close any prior controller and omit AI slots.
  - `hideFigurePreviewTooltip`: calls `figurePreviewTooltipEl?.explanationController?.close()`.
  - `closeFigurePreview(el)`: calls `el.explanationController?.close()`.
  - `clearFigurePreviews()`: closes controllers on both transient and pinned previews.
  - Model change in `autoSaveSystemSettings` / `changeProviderAndModel`: hides transient tooltip so reopening immediately picks up the newly configured model's cache key.

### 6. Internationalization

Add `en` and `ko` translation keys in:
- `frontend/src/locales/{ko,en}/settings.json`:
  - `figureAutoExplain`, `figureAutoExplainDescription`
  - `modelGroup.figureTitle`, `modelGroup.figureDesc`, `modelGroup.figureShort`
- `frontend/src/locales/{ko,en}/viewer.json`:
  - `figureExplanation.title`, `figureExplanation.checking`, `figureExplanation.loading`, `figureExplanation.regenerate`, `figureExplanation.retry`, `figureExplanation.error`, `figureExplanation.visionUnsupported`, `figureExplanation.localOnlyBlocked`, `figureExplanation.labCliUnsupported`

## What's Left to the Builder

- Exact prompt phrasing and lightweight formatting helper (e.g., rendering short bullet lines cleanly with `escapeHtml` + `renderBoldText`).
- Specific error-message pattern matching for detecting `vision_unsupported` across Ollama / API providers (falling back gracefully to the generic retryable error).
- Exact regex details for matching Roman-numeral / appendix figure & table citations in `collect_figure_contexts`, aligned with `FIGURE_TABLE_REF_RE` in `frontend/src/main.js`.
- CSS micro-polish matching existing light/dark theme variables in `frontend/src/style.css` and `viewer-minimal.css`.

## Verification Strategy

- **Backend pytest (`backend/tests/test_figure_explanation.py` + `test_llm_model_groups.py` + `test_processing_privacy.py`)**:
  - Model group fallback (`figure` → `analysis` → `chat`), `update_system_settings` round-trip, `/api/settings/system` GET/POST, `data_transfer` `SYSTEM_KEYS`, and `local_only` processing policy enforcement.
  - `render_image_crop_bytes(..., max_dimension=1024)` clamping oversized crops while preserving small crop readability.
  - `collect_figure_contexts` matching `Fig. N`/`Figure N`/`Figs. 1-3`/`Table N`, excluding bibliography and duplicate captions, capping at 3 bounded excerpts.
  - Ephemeral session verification (`is_ephemeral_session(session_id) == True`), `config_group="figure"`, `usage_label="figure_explanation"`, default `"low"` effort vs explicit `model|effort` preservation.
  - Cache isolation (same figure across different citing pages hits cache; different target_lang / model / content_revision misses), `_inflight` coalescing, `force=True` failure preserving prior cache, `422` for `Equation`, `404` for missing figure/ownership, `409` for revision change / `local_only`.
- **Frontend unit tests (`frontend/tests/figureExplanation.test.js` + `modeSettings.test.js`)**:
  - `figureAutoExplain` defaults (`false` in research & general) and persistence.
  - Controller behavior: cached immediate display, 500ms hover debounce cancellation on close, 0ms click start, sequential multi-target queue, retry/regenerate, stale response drop, and independent pinned-panel lifecycle.
  - DOM rendering: no nested buttons, selectable explanation text, error/vision-unsupported states.
