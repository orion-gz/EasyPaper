# Figure/Table Overlay Automatic AI Explanation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically attach concise, token-efficient AI explanations at the bottom of the PDF viewer's Figure Overlay for `Figure` and `Table` targets, with a dedicated AI model selector and a mode-specific On/Off toggle in Settings.

**Architecture:** Add a dedicated `figure` AI model group (following `analysis`/`whiteboard` inheritance + Lab Mode override) and a server-side `figure_explanation` service that resolves trusted cached figure/table coordinates, renders resolution-capped PNG crops (≤1024 px), extracts up to 3 bounded in-body mention excerpts, calls `stream_chat` in an ephemeral session (`ephemeral_session_id(doc_id)`) with default `low` reasoning effort, and caches permanently per figure in `page_insights`. On the frontend, restructure figure preview entries so an independent per-panel explanation controller mounts a selectable AI section outside the click-to-jump `<button>`, gated by a mode-specific `figureAutoExplain` toggle (default `false`).

**Tech Stack:** Python 3.12 / FastAPI / PyMuPDF (`fitz`) / SQLite (`page_insights`) / pytest (`/home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest`), Vanilla ES Modules / Node `node --test` / `validate-locales.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-13-figure-overlay-ai-explanation-design.md`

## Global Constraints

- Scope is strictly **Figure** and **Table** targets (`^(Figure|Table)\s+\S.{0,70}$`); **Equation** targets are excluded (backend returns `422`, frontend mounts no AI slot and sends no requests).
- Mode-specific `figureAutoExplain` defaults to `false` in both `research` and `general` modes; when `false`, no AI section is rendered and zero network calls (`GET` or `POST`) occur.
- Every uncached generation uses `ephemeral_session_id(doc_id)` (`config_group="figure"`, `usage_label="figure_explanation"`), never a persistent CLI/API session and never stored in `chats`.
- Never trust client-supplied crop coordinates or images; resolve geometry strictly from server caches and render crops on the server (`zoom=2.0, min_output_width=640, max_zoom=3.0, max_dimension=1024`).
- In Lab Mode, shared Ollama/vLLM servers work via `lab.selection()`, while personal CLI providers (`claude_code`, `codex`, `antigravity`) fail fast with HTTP `422` and detail code `lab_cli_image_unsupported`.
- All new frontend i18n keys must exist in `en`, `ko`, and `developer-context.json`, be referenced in code/HTML (zero unused keys), and introduce zero unmapped hardcoded Korean UI strings (`cd frontend && node scripts/validate-locales.mjs` must pass after every frontend commit).

## Review Focus

- **Same-millisecond concurrent ephemeral image saves**: `_save_chat_capture_image` using millisecond timestamps alone would overwrite/unlink sibling PNGs when concurrent requests run on one document; pinned by Task 2 collision-uniqueness test.
- **Appendix/Roman/ranged figure citations & duplicate caption excerpts**: `Figure S1`, `Table II`, `Figures 1–3`, or caption text echoed in page text must be matched accurately without wasting excerpt budget on the caption itself; pinned by Task 3 context-extraction tests.
- **Marker/MinerU provisional-to-precise transition without `content_revision` bump**: provisional PyMuPDF explanations must serve while extraction is running, then transparently invalidate on `GET`/`POST` once precise extraction completes without `GET` spawning extraction; pinned by Task 3 and Task 4 provisional cache tests.
- **Settings preservation & privacy badge accuracy**: saving unrelated compact pickers (`trans`/`chat`/`graph`/`whiteboard`) or exporting/importing settings must not clobber `figure_provider`/`figure_model`, and configuring an external `figure` provider while other groups use local Ollama must truthfully update `document_processing_status()`; pinned by Task 1 and Task 5 tests.
- **Pinning an overlay mid-load & avoiding nested buttons**: pinning a loading transient tooltip while hovering another figure must let the pinned panel finish independently, and clicking Regenerate/Retry or selecting explanation text must not trigger `scrollToPage`; pinned by Task 6 controller & DOM tests.

---

### Task 1: Backend `figure` AI Model Group, Processing Policy & Data Transfer

**Files:**
- Modify: `backend/config.py:39-47,445-553`
- Modify: `backend/routers/auth.py:25-45,295-455,705-735`
- Modify: `backend/services/processing_policy.py:12-25,58-76,123-149`
- Modify: `backend/services/data_transfer.py:529-534`
- Test: `backend/tests/test_llm_model_groups.py`
- Test: `backend/tests/test_processing_privacy.py`

**Interfaces:**
- Consumes: `services.lab.selection()`, `config.get_analysis_provider()`, `config.get_analysis_model()`
- Produces:
  - `config.FIGURE_PROVIDER: str`, `config.FIGURE_MODEL: str`
  - `config.get_figure_provider() -> str` (Lab selection → `FIGURE_PROVIDER or get_analysis_provider()`)
  - `config.get_figure_model() -> str` (Lab selection → `FIGURE_MODEL or get_analysis_model()`)
  - `config.update_system_settings(..., figure_provider: str = "", figure_model: str = "")`
  - `GET/POST /api/settings/system` fields `figure_provider`, `figure_model`
  - `processing_policy.provider_for_operation("figure_explanation") -> str`, `ensure_processing_allowed(doc, "figure_explanation")`, `document_processing_status(doc)` including `"figure_explanation"`
  - `data_transfer.SYSTEM_KEYS` containing `'figure_provider'`, `'figure_model'`

- [ ] **Step 1: Write failing tests for `figure` model group fallback, settings API, data transfer, and privacy policy**

Add to `backend/tests/test_llm_model_groups.py`:
```python
def test_figure_settings_fallback_override_and_data_transfer(monkeypatch):
    from services import data_transfer
    monkeypatch.setattr(config, "CHAT_PROVIDER", "chat-provider")
    monkeypatch.setattr(config, "CHAT_MODEL", "chat-model")
    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "")
    monkeypatch.setattr(config, "FIGURE_PROVIDER", "")
    monkeypatch.setattr(config, "FIGURE_MODEL", "")

    assert config.get_figure_provider() == "chat-provider"
    assert config.get_figure_model() == "chat-model"

    monkeypatch.setattr(config, "ANALYSIS_PROVIDER", "gemini")
    monkeypatch.setattr(config, "ANALYSIS_MODEL", "gemini-2.5-flash")
    assert config.get_figure_provider() == "gemini"
    assert config.get_figure_model() == "gemini-2.5-flash"

    monkeypatch.setattr(config, "FIGURE_PROVIDER", "openai")
    monkeypatch.setattr(config, "FIGURE_MODEL", "gpt-4o-mini")
    assert config.get_figure_provider() == "openai"
    assert config.get_figure_model() == "gpt-4o-mini"
    assert "figure_provider" in data_transfer.SYSTEM_KEYS
    assert "figure_model" in data_transfer.SYSTEM_KEYS
```

Add to `backend/tests/test_processing_privacy.py`:
```python
def test_figure_explanation_processing_policy_and_status(monkeypatch):
    from services.processing_policy import document_processing_status, ensure_processing_allowed

    monkeypatch.setattr("config.get_ollama_host", lambda: "http://localhost:11434")
    for getter in ("get_trans_provider", "get_chat_provider", "get_analysis_provider", "get_library_provider"):
        monkeypatch.setattr(f"config.{getter}", lambda: "ollama")
    monkeypatch.setattr("config.get_figure_provider", lambda: "ollama")
    assert document_processing_status({"processing_policy": "inherit"})["badge"] == "local_processing"

    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    status = document_processing_status({"processing_policy": "inherit"})
    assert status["badge"] == "external_transfer"
    assert "figure_explanation" in status["external_operations"]
    assert "page_image" in status["transfer_items"]

    with pytest.raises(HTTPException) as exc_info:
        ensure_processing_allowed({"processing_policy": "local_only"}, "figure_explanation")
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail["code"] == "external_processing_blocked"
    assert exc_info.value.detail["params"] == {"provider": "openai", "operation": "figure_explanation"}
```

Also add a test in `backend/tests/test_llm_model_groups.py` verifying `GET /api/settings/system` and `POST /api/settings/system` round-trip `figure_provider`/`figure_model` and reject invalid `figure_provider` with `400`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_llm_model_groups.py tests/test_processing_privacy.py -k "figure" -v`
Expected: FAIL (`AttributeError: module 'config' has no attribute 'FIGURE_PROVIDER'` / `get_figure_provider`).

- [ ] **Step 3: Implement `figure` model group across `config.py`, `routers/auth.py`, `services/processing_policy.py`, and `services/data_transfer.py`**

- In `backend/config.py`: add `FIGURE_PROVIDER`, `FIGURE_MODEL`, `get_figure_provider()`, `get_figure_model()`, and `figure_provider: str = ""`, `figure_model: str = ""` to `update_system_settings(...)` (persisted as `"FIGURE_PROVIDER"`, `"FIGURE_MODEL"`).
- In `backend/routers/auth.py`: import `get_figure_provider`, `get_figure_model`; add `figure_provider: str = ""`, `figure_model: str = ""` to `SystemSettingsRequest`; expose them in `GET /settings/system` (both Lab read-only tuple `'figure'` and normal dict); validate `figure_provider` in `optional_providers` and pass to `update_system_settings`; preserve `figure_provider=cfg.FIGURE_PROVIDER, figure_model=cfg.FIGURE_MODEL` in the internal re-save block around line 712.
- In `backend/services/processing_policy.py`: add `"figure_explanation": ["document_text", "page_image"]` to `_TRANSFER_ITEMS`; map `"figure_explanation"` to `get_figure_provider()` in `provider_for_operation()`; append `"figure_explanation"` to `operations` in `document_processing_status()`.
- In `backend/services/data_transfer.py`: add `'figure_provider'`, `'figure_model'` to `SYSTEM_KEYS`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_llm_model_groups.py tests/test_processing_privacy.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/specs/2026-12-13-figure-overlay-ai-explanation-design.md docs/superpowers/plans/2026-12-13-figure-overlay-ai-explanation.md backend/config.py backend/routers/auth.py backend/services/processing_policy.py backend/services/data_transfer.py backend/tests/test_llm_model_groups.py backend/tests/test_processing_privacy.py
git commit -m "feat(figure): add figure AI model group, privacy policy, and data transfer keys"
```

---

### Task 2: Backend LLM Client (`figure` Group, `effort_override`, Safe Capture Filenames) & Resolution-Capped Crops

**Files:**
- Modify: `backend/services/llm_client.py:18-42,1091-1114,1179-1327`
- Modify: `backend/services/pdf_parser.py:1131-1164`
- Test: `backend/tests/test_llm_model_groups.py`
- Create: `backend/tests/test_figure_explanation.py`

**Interfaces:**
- Consumes: `config.get_figure_provider()`, `config.get_figure_model()` (Task 1)
- Produces:
  - `llm_client.stream_chat(..., config_group: str = "chat", ..., effort_override: Optional[str] = None)` supporting `config_group="figure"` and forwarding `effort_override` to `stream_openai`, `stream_gemini`, `stream_claude`, `_build_ollama_payload`, `stream_antigravity`, `stream_claude_code`, `stream_codex`
  - `llm_client._save_chat_capture_image(session_id: str, image_b64: str) -> str` with collision-safe random hex suffix
  - `pdf_parser.render_image_crop_bytes(pdf_path, page_num, bbox_percent, zoom=2.0, min_output_width=None, max_zoom=6.0, max_dimension=None) -> Optional[bytes]`

- [ ] **Step 1: Write failing tests for `stream_chat` `figure` group + `effort_override`, unique capture filenames, and `max_dimension` crop clamping**

Add to `backend/tests/test_llm_model_groups.py`:
```python
@pytest.mark.asyncio
async def test_stream_chat_selects_figure_group_and_forwards_effort(monkeypatch):
    seen = []

    async def fake_stream_claude(messages, model=None, temperature=0.5, cache_prompt=False, effort_override=None):
        seen.append((model, cache_prompt, effort_override))
        yield "explained"

    monkeypatch.setattr(llm_client, "get_figure_provider", lambda: "claude")
    monkeypatch.setattr(llm_client, "get_figure_model", lambda: "claude-haiku-4-5")
    monkeypatch.setattr(llm_client, "stream_claude", fake_stream_claude)

    tokens = [
        tok async for tok in llm_client.stream_chat(
            "sys",
            [{"role": "user", "content": "explain"}],
            session_id=llm_client.ephemeral_session_id("doc-1"),
            config_group="figure",
            usage_label="figure_explanation",
            effort_override="low",
        )
    ]
    assert tokens == ["explained"]
    assert seen == [("claude-haiku-4-5", False, "low")]
```

Create `backend/tests/test_figure_explanation.py` with tests:
- `test_save_chat_capture_image_unique_within_same_millisecond(tmp_path, monkeypatch)`: patches `time.time` to a constant float and `config.LIBRARY_DIR` to `str(tmp_path)`, saves two PNGs for `ephemeral_session_id("doc-1")`, asserts distinct paths that both exist.
- `test_render_image_crop_bytes_clamps_max_dimension_and_preserves_small_crops(tmp_path)`: generates a 2-page PyMuPDF PDF in `tmp_path` (one huge 1200×1600 pt figure, one small 100×60 pt figure), calls `render_image_crop_bytes(..., zoom=2.0, min_output_width=640, max_zoom=3.0, max_dimension=1024)` on both, opens the returned PNG bytes with `fitz.Pixmap(png_bytes)`, and asserts `max(pix.width, pix.height) <= 1024` for the huge figure and `pix.width >= 280` (scaled up to `max_zoom=3.0`) for the small figure.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_llm_model_groups.py::test_stream_chat_selects_figure_group_and_forwards_effort tests/test_figure_explanation.py -v`
Expected: FAIL (`TypeError: unexpected keyword argument 'effort_override'` / `max_dimension` / duplicate filename).

- [ ] **Step 3: Implement `stream_chat` updates in `backend/services/llm_client.py` and `max_dimension` in `backend/services/pdf_parser.py`**

- In `backend/services/llm_client.py`:
  - Import `get_figure_provider`, `get_figure_model` from `config`.
  - In `_save_chat_capture_image`, include `os.urandom(4).hex()` in the filename: `f"capture_{int(time.time() * 1000)}_{os.urandom(4).hex()}.png"`.
  - In `stream_chat`: add `effort_override: str | None = None`; handle `elif config_group == "figure": provider = get_figure_provider(); model = get_figure_model()`; pass `effort_override=effort_override` only when provided (or directly to `streamer`, `stream_openai`, `stream_gemini`, `stream_claude`, `_build_ollama_payload` — note: keep existing monkeypatched test doubles in `test_llm_model_groups.py` passing by only including `effort_override=effort_override` in kwargs when `effort_override is not None`!).
- In `backend/services/pdf_parser.py`:
  - Add `max_dimension: Optional[int] = None` to `render_image_crop_bytes`. Compute `crop_width_pt` and `crop_height_pt` from `doc[page_num - 1].rect`; apply `min_output_width`/`max_zoom` first, then if `max_dimension` and `max(crop_width_pt, crop_height_pt) > 0`, clamp `effective_zoom = min(effective_zoom, max_dimension / max(crop_width_pt, crop_height_pt))`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_llm_model_groups.py tests/test_figure_explanation.py -v`
Expected: PASS (including all pre-existing `test_llm_model_groups.py` tests!).

- [ ] **Step 5: Commit**

```bash
git add backend/services/llm_client.py backend/services/pdf_parser.py backend/tests/test_llm_model_groups.py backend/tests/test_figure_explanation.py
git commit -m "feat(figure): support figure group, effort override, safe captures, and max-dimension crops"
```

---

### Task 3: Backend Figure/Table Explanation Service (`backend/services/figure_explanation.py`)

**Files:**
- Create: `backend/services/figure_explanation.py`
- Test: `backend/tests/test_figure_explanation.py`

**Interfaces:**
- Consumes:
  - `config.get_figure_provider()`, `config.get_figure_model()` (Task 1)
  - `services.processing_policy.ensure_processing_allowed(doc, "figure_explanation")` (Task 1)
  - `services.llm_client.stream_chat(..., config_group="figure", usage_label="figure_explanation", effort_override=...)`, `ephemeral_session_id`, `_CLI_PROVIDERS` (Task 2)
  - `services.pdf_parser.render_image_crop_bytes(..., max_dimension=1024)` (Task 2)
  - `services.reference_analysis._document_regions`, `services.image_window.load_image_window`, `resolve_figure`, `_cache_identity`, `_window_cache_path`
  - `services.library.get_pdf_path`, `get_document`, `get_page_insight`, `services.db.db_save_page_insight`, `services.reparse.load_document_pages`, `services.lab.settings`
- Produces (`backend/services/figure_explanation.py`):
  - `VERSION = 1`
  - `parse_figure_label(label: str) -> tuple[str, str]` (returns `(kind, identifier)` for `Figure`/`Table`; raises `ValueError` for `Equation` or invalid labels)
  - `collect_figure_contexts(pages, label: str, *, caption: str | None = None, figure_page: int | None = None, limit: int = 3) -> list[dict]`
  - `cache_suffix(label: str, figure_page: int, target_lang: str, provider: str | None = None, model: str | None = None) -> str`
  - `get_cached_explanation(doc: dict, label: str, figure_page: int, target_lang: str) -> dict`
  - `request_explanation(doc: dict, label: str, target_lang: str, *, figure_page: int | None = None, force: bool = False) -> dict`

- [ ] **Step 1: Write failing unit tests for label validation, mention context extraction, caching, provisional invalidation, coalescing, effort selection, and Lab CLI / vision errors**

Append tests to `backend/tests/test_figure_explanation.py`:
- `test_parse_figure_label_accepts_figures_and_tables_rejects_equations`: accepts `"Figure 1"`, `"Figure S1"`, `"Figure 2a"`, `"Table II"`, `"Table 3"`; rejects `"Equation 1"`, `"Eq. 1"`, `""`, `"Figure "`, `"x" * 90`.
- `test_collect_figure_contexts_matches_variants_skips_bibliography_and_caption`:
  - Matches `Fig. 2`, `Figure 2`, `Figs. 1 and 2`, `Figures 1–3`, `Table II`, `Figure S1`.
  - Excludes bibliography text after `References`.
  - Skips an excerpt substantially identical to `caption`.
  - Prioritizes mentions on `figure_page`, caps at `limit=3`, each quote `<= 500` chars.
- `test_generate_uses_ephemeral_session_figure_group_and_effort_policy`:
  - Calls `request_explanation` with a mocked `stream_chat` and `render_image_crop_bytes`:
    - Verifies `is_ephemeral_session(captured["session_id"]) is True`
    - Verifies `captured["config_group"] == "figure"`, `captured["usage_label"] == "figure_explanation"`
    - Verifies `captured["page_image_b64"]` is non-empty base64
    - Verifies `captured["effort_override"] == "low"` when `get_figure_model()` is `"gpt-4o-mini"` and `None` when `get_figure_model()` is `"sonnet|high"`.
- `test_cache_shared_across_citing_pages_and_isolated_by_lang_model_and_revision`:
  - Same `Figure 1` on `figure_page=3` hits cache on second call; changing `target_lang` or `get_figure_model()` misses cache; `force=True` regenerates, and if `force=True` fails, previously cached result remains intact.
- `test_concurrent_requests_coalesce_single_llm_call`:
  - Two concurrent `request_explanation` coroutines for same `(doc_id, label, figure_page, target_lang)` invoke LLM exactly once and both receive the same result.
- `test_provisional_cache_serves_until_precise_then_invalidates`:
  - When target resolution returns `provisional=True`, result is saved with `"provisional": True` and returned on `get_cached_explanation` while precise on-disk cache file does not exist.
  - Once the precise window cache file (or full `get_cached_images`) exists for `figure_page`, `get_cached_explanation` returns `{"status": "not_analyzed"}` without spawning extraction, and `request_explanation` regenerates from the precise crop and saves `"provisional": False`.
- `test_lab_cli_provider_fails_fast_with_422_and_vision_error_classified`:
  - When `lab.settings()['enabled']` is `True` and `get_figure_provider()` is `"claude_code"`, `request_explanation` raises `HTTPException(422)` with `detail["code"] == "lab_cli_image_unsupported"` without calling `stream_chat`.
  - When `stream_chat` raises an error containing `"does not support image"`, `request_explanation` raises `HTTPException(502)` with `detail["code"] == "vision_unsupported"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_figure_explanation.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'services.figure_explanation'`).

- [ ] **Step 3: Implement `backend/services/figure_explanation.py`**

Key implementation details pinned by the spec:
- `parse_figure_label(label)` validates `re.fullmatch(r'(Figure|Table)\s+(\S.{0,70})', (label or '').strip())` and returns `(kind, identifier)`.
- `_has_precise_page_cache(doc, pdf_path, page_num)` checks ONLY existing caches on disk: `get_cached_images(...) is not None` or `_window_cache_path(CACHE_DIR, doc['id'], _cache_identity(doc['id'], doc, pdf_path), page_num).exists()`. Never spawns extraction.
- `_resolve_target(doc, pdf_path, label, figure_page)` checks:
  1. `get_cached_images(...)` (precise, `provisional=False`) — matches `item.get("label") == label`, preferring exact `figure_page`, else closest.
  2. If `figure_page`: `load_image_window(doc_id, doc, pdf_path, figure_page, single=True)` — records `is_provisional = bool(window.get("provisional")) and not _window_cache_path(...).exists()`.
  3. Fallback: `resolve_figure(...)` (for `Figure`) or `_load_document_images` / `extract_pdf_images` (for `Table`, only when neither full cache nor window matched).
  4. Raises `HTTPException(404, "Figure or table not found")` if not found.
- `collect_figure_contexts(...)` scans non-bibliography regions from `_document_regions(pages)`, matches standalone/grouped/ranged citations of `(kind, identifier)` (handling numeric ranges like `1-3`/`1–3` when identifier is numeric, plus case-insensitive alphanumeric/Roman identifiers like `S1`, `2a`, `II`), slices ±250 chars clamped to `\n\n` and `<= 500` chars, skips quotes duplicating normalized caption (substring or ≥80% token overlap), deduplicates, prioritizes `figure_page`, returns up to `limit=3`.
- `generate_explanation(...)` enforces Lab CLI fast-fail (`422` `{"code": "lab_cli_image_unsupported", "fallback": "..."}`), renders PNG with `render_image_crop_bytes(pdf_path, resolved["page"], resolved, zoom=2.0, min_output_width=640, max_zoom=3.0, max_dimension=1024)`, builds a concise English system prompt instructing output in `language_name(target_lang)` (untrusted data guardrail, Figure vs Table focus, 1 short lead sentence + 2–3 concise bullets or 3–4 short sentences, max ~600 chars, no headings/code fences/preface), calls `stream_chat` with `ephemeral_session_id(doc_id)`, `page_image_b64`, `config_group="figure"`, `usage_label="figure_explanation"`, `effort_override=None if "|" in model else "low"`, wrapped in `asyncio.wait_for(..., timeout=180)`.
- `_is_vision_unsupported_error(exc)` checks lowercased message for known phrases (`does not support image`, `image input`, `not a vision`, `multimodal`, `vision not supported`, `images are not supported`, `cannot read image`, `unsupported image`). On match, raises `HTTPException(502, detail={"code": "vision_unsupported", "fallback": "Selected model does not support images. Choose a vision-capable model in Settings → AI & Models."})`.
- `request_explanation` coalesces concurrent tasks via `_inflight[(doc_id, revision, suffix)]` + `asyncio.shield(task)`, checks `content_revision` before saving (`409` on mismatch), and saves to `page_insights` (`page_num=0, kind="figure_explanation", suffix=suffix, content_revision=revision`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_figure_explanation.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/services/figure_explanation.py backend/tests/test_figure_explanation.py
git commit -m "feat(figure): implement token-efficient ephemeral figure/table explanation service"
```

---

### Task 4: Backend REST Endpoints (`GET`/`POST /api/library/{doc_id}/figures/explanation`)

**Files:**
- Modify: `backend/routers/library.py:1270-1315`
- Test: `backend/tests/test_figure_explanation.py`

**Interfaces:**
- Consumes: `services.figure_explanation.parse_figure_label`, `get_cached_explanation`, `request_explanation` (Task 3), `services.languages.normalize_document_language`
- Produces:
  - `GET /api/library/{doc_id}/figures/explanation?label=...&target_lang=ko&figure_page=3`
  - `POST /api/library/{doc_id}/figures/explanation` with JSON `{"label": str, "target_lang": str = "ko", "figure_page": int | None = None, "force": bool = False}`

- [ ] **Step 1: Write failing API endpoint tests**

Append API tests to `backend/tests/test_figure_explanation.py` using `test_client` and `isolated_dirs`:
- `test_figure_explanation_api_ownership_validation_and_get_pure_cache`:
  - `GET` for `otheruser` doc → `404`; `POST` for `otheruser` doc → `404`.
  - `GET` missing `figure_page` → `422`; `GET` with `label=Equation 1` → `422`; `POST` with `label=Equation 2` → `422`; invalid `target_lang` → `422`.
  - `GET` on uncached `Figure 1` returns `{"status": "not_analyzed"}` and never calls `generate_explanation` or `load_image_window`.
- `test_figure_explanation_api_post_caches_forces_and_maps_errors`:
  - `POST` generates and returns `200` with `status == "complete"`, `label == "Figure 1"`, `explanation`.
  - Subsequent `GET` returns the cached payload (`200`).
  - Subsequent `POST` (`force=False`) returns cached payload without regenerating; `POST` (`force=True`) regenerates.
  - `local_only` document with external figure provider returns `409` with `code == "external_processing_blocked"`.
  - Lab CLI provider returns `422` with `code == "lab_cli_image_unsupported"`.
  - `asyncio.TimeoutError` maps to `504`; `vision_unsupported` maps to `502` with `code == "vision_unsupported"`; unexpected exception maps to `502`.

- [ ] **Step 2: Run API tests to verify they fail**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_figure_explanation.py -k "api" -v`
Expected: FAIL (`404 Not Found` on `/api/library/.../figures/explanation`).

- [ ] **Step 3: Add `FigureExplanationRequest`, `get_figure_explanation`, and `post_figure_explanation` to `backend/routers/library.py`**

Place directly after `post_reference_analysis` (around line 1309). Validate `label` via `parse_figure_label` (`422` on `ValueError`) and `target_lang` via `normalize_document_language` (`422` on `ValueError`). Enforce `require_owned_document(doc_id, current_user)` on both routes. Map `asyncio.TimeoutError` → `504`, pass through `HTTPException`, and map unexpected exceptions → `502`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_figure_explanation.py tests/test_reference_analysis.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/routers/library.py backend/tests/test_figure_explanation.py
git commit -m "feat(figure): add GET/POST figure explanation API endpoints"
```

---

### Task 5: Frontend Settings (On/Off Toggle, Dedicated Model Picker & Settings i18n)

**Files:**
- Modify: `frontend/src/modeSettings.js:1-85`
- Modify: `frontend/index.html:1047-1064,1385-1402`
- Modify: `frontend/src/main.js` (DOM refs ~855 & ~902, mode sync ~1285, picker init ~4630, `modelSettingChildren` ~4700, `updateSettingsUIVisibility` ~4785, `loadSystemSettings` ~4890-4917, `renderOllamaInstalledModels` ~4947-4963, `changeProviderAndModel` ~5262-5288, toggle listeners & `storage` listener ~5706-5748, `autoSaveSystemSettings` ~5804-5855)
- Modify: `frontend/src/locales/en/settings.json`
- Modify: `frontend/src/locales/ko/settings.json`
- Modify: `frontend/src/locales/developer-context.json`
- Test: `frontend/tests/modeSettings.test.js`

**Interfaces:**
- Consumes: `GET/POST /api/settings/system` fields `figure_provider`, `figure_model` (Task 1)
- Produces:
  - `modeSettings`: `getModeSetting('figureAutoExplain', mode)` / `setModeSetting('figureAutoExplain', mode, bool)` (default `false` in `research` & `general`, storage key `easypaper_figure_auto_explain_${mode}`)
  - Settings DOM: `#setting-figure-auto-explain` (Viewer tab, disabled when `#setting-disable-figure-overlay` is unchecked), `#setting-figure-same-as-default` & `#setting-figure-provider` (AI & Models → Detailed settings)
  - `settingFigurePicker` wired into all settings load/save/compact-picker/visibility/Ollama-badge paths

- [ ] **Step 1: Write failing tests for `figureAutoExplain` mode setting**

Add to `frontend/tests/modeSettings.test.js`:
```js
test('Figure/Table AI 자동 설명 설정은 기본 꺼짐이며 모드별로 독립 저장한다', () => {
  const storage = memoryStorage()
  assert.equal(getModeDefaults('research').figureAutoExplain, false)
  assert.equal(getModeDefaults('general').figureAutoExplain, false)
  assert.equal(getModeSetting('figureAutoExplain', 'research', storage), false)

  setModeSetting('figureAutoExplain', 'research', true, storage)
  assert.equal(storage.getItem(modeSettingStorageKey('figureAutoExplain', 'research')), 'true')
  assert.equal(getModeSetting('figureAutoExplain', 'research', storage), true)
  assert.equal(getModeSetting('figureAutoExplain', 'general', storage), false)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && node --test tests/modeSettings.test.js`
Expected: FAIL (`Unknown mode setting: figureAutoExplain`).

- [ ] **Step 3: Implement `figureAutoExplain` setting, Settings UI controls, model picker wiring, and `settings:` locale keys**

- `frontend/src/modeSettings.js`: add `figureAutoExplain: false` to `research` and `general` defaults, and `'figureAutoExplain'` to `BOOLEAN_SETTINGS`.
- `frontend/index.html`:
  - Directly beneath `#setting-disable-figure-overlay` label (line ~1051), add `#setting-figure-auto-explain` toggle switch using English fallback copy + `data-i18n="settings:figureAutoExplain"` and `data-i18n="settings:figureAutoExplainDescription"`.
  - Inside `설정 → AI·모델 → 세부 설정` (after `#setting-whiteboard-provider`), add `.settings-model-group` with `data-i18n="settings:modelGroup.figureTitle"`, `data-i18n="settings:modelGroup.figureDesc"`, `#setting-figure-same-as-default` checkbox, and `<div id="setting-figure-provider"></div>` (use English fallback text inside elements with `data-i18n`, matching `modelGroup.whiteboardTitle`, to satisfy `validate-locales.mjs`!).
- `frontend/src/main.js`:
  - Add `settingFigureAutoExplain = $('setting-figure-auto-explain')`, `settingFigureSameAsDefault = $('setting-figure-same-as-default')`.
  - Sync `settingFigureAutoExplain.checked` and `settingFigureAutoExplain.disabled = !settingDisableFigureOverlay.checked` when loading mode settings and when `settingDisableFigureOverlay` changes.
  - Add `change` listener on `settingFigureAutoExplain` saving via `setModeSetting` and calling `hideFigurePreviewTooltip()`, plus `storage` event handling for `easypaper_figure_auto_explain_${mode}`.
  - Instantiate `settingFigurePicker = new ProviderModelPicker($('setting-figure-provider'), { compact: false, onChange: () => { updateSettingsUIVisibility(); autoSaveSystemSettings() } })`.
  - Add `{ checkbox: settingFigureSameAsDefault, picker: settingFigurePicker, containerId: 'setting-figure-provider' }` to `modelSettingChildren`.
  - Wire `figureProvider`/`figureModel` (fallback `analysis` → `chat`) into `updateSettingsUIVisibility`, `loadSystemSettings`, `renderOllamaInstalledModels` (using `t('settings:modelGroup.figureShort')`), `autoSaveSystemSettings` (also call `hideFigurePreviewTooltip()` on save so model switches immediately take effect on next hover), and `changeProviderAndModel` (preserve `figure_provider`/`figure_model` so compact pickers never reset them!).
- `frontend/src/locales/en/settings.json`, `frontend/src/locales/ko/settings.json`, `frontend/src/locales/developer-context.json`: add `figureAutoExplain`, `figureAutoExplainDescription`, `modelGroup.figureTitle`, `modelGroup.figureDesc`, `modelGroup.figureShort` with matching descriptions in `developer-context.json`.

- [ ] **Step 4: Run unit tests and locale validation**

Run: `cd frontend && node --test tests/modeSettings.test.js && node scripts/validate-locales.mjs`
Expected: PASS (all tests pass and `validate-locales.mjs` prints `Validated 2 locales...`).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/modeSettings.js frontend/index.html frontend/src/main.js frontend/src/locales/en/settings.json frontend/src/locales/ko/settings.json frontend/src/locales/developer-context.json frontend/tests/modeSettings.test.js
git commit -m "feat(figure): add figure auto-explain toggle and dedicated AI model picker in settings"
```

---

### Task 6: Frontend Figure Overlay Explanation Controller, Renderer, API Client, Styles & Viewer i18n

**Files:**
- Modify: `frontend/src/library.js:560-576`
- Create: `frontend/src/figureExplanation.js`
- Modify: `frontend/src/main.js` (`import` from `library.js` & `figureExplanation.js`; `getOrCreateFigurePreviewTooltip`, `showFigurePreviewTooltip`, `hideFigurePreviewTooltip`, `closeFigurePreview`, `clearFigurePreviews`, `installFigurePreviewControls` ~15650-16000)
- Modify: `frontend/src/style.css:7815-7860`
- Modify: `frontend/src/locales/en/viewer.json`
- Modify: `frontend/src/locales/ko/viewer.json`
- Modify: `frontend/src/locales/developer-context.json`
- Create: `frontend/tests/figureExplanation.test.js`

**Interfaces:**
- Consumes:
  - `GET/POST /api/library/{doc_id}/figures/explanation` (Task 4)
  - `getModeSetting('figureAutoExplain', state.currentDocumentMode)` (Task 5)
  - `setStatusState` from `./statusState.js`
- Produces:
  - `library.js`: `fetchFigureExplanation({ docId, targetLang }, { label, page })`, `explainFigure({ docId, targetLang }, { label, page }, force = false)` (throws `Error` annotated with `.status` and `.code` extracted from backend JSON `detail`)
  - `figureExplanation.js`:
    - `isExplainableFigureTarget(target) -> boolean` (`Figure ` or `Table ` only; `Equation ` returns `false`)
    - `figureTargetKey(target) -> string` (`${target.label}#${target.page}`)
    - `createFigureExplanationController({ fetchResult, explain, onChange })` → `{ open(context, targets, { delay }), close(), run(key, force) }`
    - `renderFigureExplanations(rootEl, items, { t, run, reposition })`

- [ ] **Step 1: Write failing unit tests for `figureExplanation.js`**

Create `frontend/tests/figureExplanation.test.js` testing:
1. `isExplainableFigureTarget` returns `true` for `Figure 1` / `Table 2` and `false` for `Equation 3` / missing label.
2. Cached targets display immediately without waiting for `delay`; uncached targets wait `delay` (hover debounce) and run sequentially (`Figure 1`, then `Figure 2`).
3. Closing before `delay` cancels auto-generation completely (0 `explain` calls).
4. Click trigger (`delay: 0`) starts uncached generation immediately after cache check returns `not_analyzed`.
5. Opening new targets or closing mid-generation drops stale responses and stops queued targets.
6. Error handling & recovery: partial failure doesn't block subsequent targets; error `.code` (`vision_unsupported`, `external_processing_blocked`, `lab_cli_image_unsupported`) is preserved on the item; Retry runs with `force=false` and Regenerate on a completed item runs with `force=true`.
7. Independent per-panel controllers (simulating pinning panel A while loading, then opening panel B): closing/reopening panel B does NOT cancel or overwrite panel A's in-flight explanation.
8. Lightweight DOM rendering test (using minimal DOM stub or real structure check) verifying `.figure-preview-ai` renders header, body, action button, maps `vision_unsupported` / `external_processing_blocked` / `lab_cli_image_unsupported` to localized messages, disables Retry on `lab_cli_image_unsupported`, and invokes `reposition()`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && node --test tests/figureExplanation.test.js`
Expected: FAIL (`Cannot find module '../src/figureExplanation.js'`).

- [ ] **Step 3: Implement API client, `figureExplanation.js`, overlay integration in `main.js`, CSS, and `viewer:` i18n keys**

- `frontend/src/library.js`: add `fetchFigureExplanation` (`GET /library/${docId}/figures/explanation?label=...&target_lang=...&figure_page=...`) and `explainFigure` (`POST /library/${docId}/figures/explanation` with `{ label, target_lang, figure_page, force }`; parse JSON error body on non-OK and attach `err.status = response.status` and `err.code = body?.detail?.code || body?.code || null`).
- `frontend/src/figureExplanation.js`:
  - Implement `isExplainableFigureTarget`, `figureTargetKey`, `createFigureExplanationController`, `renderFigureExplanations`.
  - In `renderFigureExplanations`: populate each matching `.figure-preview-ai-slot[data-figure-key="..."]` in place (avoiding DOM rebuilds when signature is unchanged so text selection and button focus are preserved); format plain paragraphs and `- `/`• ` bullet lines safely via `document.createElement` (and inline `**bold**` spans without raw `innerHTML` injection!); disable Regenerate/Retry while `checking`/`loading` and omit Retry when `errorCode === 'lab_cli_image_unsupported'` or `'external_processing_blocked'`.
- `frontend/src/main.js`:
  - In `getOrCreateFigurePreviewTooltip()`: attach a dedicated `el.explanationController = createFigureExplanationController({ fetchResult: fetchFigureExplanation, explain: explainFigure, onChange: items => renderFigureExplanations(el, items, { t, run: (key, force) => el.explanationController.run(key, force), reposition: () => { if (el === figurePreviewTooltipEl && !pinnedFigurePreviews.has(el)) positionFigurePreviewTooltip() } }) })`.
  - In `showFigurePreviewTooltip(targets, boxEl, { focus = false })`:
    - Check `const autoExplain = getModeSetting('figureAutoExplain', state.currentDocumentMode)`.
    - Render each target inside `<div class="figure-preview-tooltip-entry" data-idx="${idx}">` with `<button type="button" class="figure-preview-tooltip-item" data-idx="${idx}">...</button>` and, when `autoExplain && isExplainableFigureTarget(target)`, `<div class="figure-preview-ai-slot" data-figure-key="${escapeHtml(figureTargetKey(target))}"></div>`.
    - If `autoExplain`: filter eligible targets and call `tooltip.explanationController.open({ docId: state.currentDocId, targetLang: getTranslationOptions().targetLang }, eligible, { delay: focus || state.figureOverlayTrigger === 'click' ? 0 : 500 })`.
    - Else: call `tooltip.explanationController?.close()`.
  - In `hideFigurePreviewTooltip()`, `closeFigurePreview(el)`, and `clearFigurePreviews()`: call `.explanationController?.close()` on closing tooltips (while pinning in `installFigurePreviewControls` leaves `el.explanationController` untouched so pinned explanations keep running!).
- `frontend/src/style.css`:
  - Change `.figure-preview-tooltip-item + .figure-preview-tooltip-item` to `.figure-preview-tooltip-entry + .figure-preview-tooltip-entry`.
  - Add styles for `.figure-preview-tooltip-entry`, `.figure-preview-ai`, `.figure-preview-ai-header`, `.figure-preview-ai-title`, `.figure-preview-ai-action`, `.figure-preview-ai-body` (`user-select: text`, clean bullet list + paragraph typography, subtle top border & muted surface matching dark/light themes).
- `frontend/src/locales/en/viewer.json`, `frontend/src/locales/ko/viewer.json`, `frontend/src/locales/developer-context.json`: add `figureExplanation.title`, `figureExplanation.checking`, `figureExplanation.loading`, `figureExplanation.regenerate`, `figureExplanation.retry`, `figureExplanation.error`, `figureExplanation.visionUnsupported`, `figureExplanation.localOnlyBlocked`, `figureExplanation.labCliUnsupported`.

- [ ] **Step 4: Run all frontend unit tests, locale validation, and backend test suite**

Run:
```bash
cd frontend && node --test tests/figureExplanation.test.js tests/modeSettings.test.js tests/referenceAnalysis.test.js tests/figureReferences.test.js && node scripts/validate-locales.mjs
cd frontend && npm run test:unit
cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/pytest tests/test_figure_explanation.py tests/test_llm_model_groups.py tests/test_processing_privacy.py tests/test_reference_analysis.py -v
```
Expected: All suites PASS with 0 failures.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/library.js frontend/src/figureExplanation.js frontend/src/main.js frontend/src/style.css frontend/src/locales/en/viewer.json frontend/src/locales/ko/viewer.json frontend/src/locales/developer-context.json frontend/tests/figureExplanation.test.js
git commit -m "feat(figure): render automatic AI explanations in figure/table overlay"
```
