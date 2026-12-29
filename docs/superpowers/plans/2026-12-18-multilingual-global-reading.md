# Track 1: Multilingual Global Readiness & Source-Only Reading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate every structural multilingual defect and Korean hardcoding across EasyPaper, add cross-lingual RAG and language-specific academic translation rules, ship a server-synced Source-Only reading mode for PDF and HTML articles, and expand the UI from `ko`/`en` to include `ja` and `zh-Hans`.

**Architecture:**
- Centralize language precedence (`resolve_output_language`), UI locale validation (`UI_LOCALES = {"ko", "en", "ja", "zh-Hans"}`), RTL detection, and reading-mode resolution (`resolve_reading_mode`) in `backend/services/languages.py`, backed by `user_language_settings.default_reading_mode` and `documents.metadata["reading_mode"]` (merged via `library_sync.py`'s `READING_METADATA`).
- Keep backend zero-dependency (pure Python + SQLite FTS5) for Unicode/CJK-bigram lexical retrieval, cached-translation back-mapping to verbatim `[E:ev_...]` evidence, and privacy-gated query keyword expansion.
- Replace hardcoded Korean prompts, exports, and A2UI/skill-harness wrappers with neutral English instructions pinned to resolved languages while preserving existing persisted chat quote wire markers (`[인용된 본문 내용]`, `[인용된 이미지]`) for mixed-version sync compatibility.
- Scope frontend `word-break: keep-all` to `:lang(ko)`, attach `lang`/`dir` to all dynamic content surfaces, add fullwidth-aware SVG width estimation in A2UI `ArchitectureDiagram`, wire Source-Only auto-collapse + tab re-expansion in PDF and HTML article viewers, clear `legacy-unmapped-ui.json`, and ship complete 13-namespace `ja` and `zh-Hans` locale bundles (3,570 base keys on `origin/main` `17940be`, plus newly extracted keys).

**Tech Stack:** Python 3.8+, FastAPI, SQLite/FTS5, PyMuPDF (`fitz`), matplotlib, Pydantic v2, vanilla JS (ESM), i18next, CSS, `pytest`, `node --test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-multilingual-global-reading-design.md`

## Global Constraints

- **Base revision:** Start from a fresh branch created from `origin/main` (`17940be`, includes merged PR #1005–#1013): `git fetch origin main && git checkout -b feat/multilingual-global-reading origin/main` (carrying the untracked spec and plan files). Do not commit onto already-merged `orion-gz/EasyPaper-2` (`d3817af`).
- **No new backend dependencies:** Pure Python stdlib + existing `backend/requirements.txt` only (Tauri PyInstaller sidecar constraint).
- **Supported UI locales:** Exactly `{"ko", "en", "ja", "zh-Hans"}`. Backend `normalize_ui_locale` enforces strict case-insensitive matching and rejects unsupported tags (`zh-TW`, `zh-Hant`, `ar`) with HTTP 400 `unsupported_ui_locale`.
- **Supported document languages:** All 38 `DOCUMENT_LANGUAGE_CODES` remain intact.
- **RTL language codes:** `{"ar", "he", "fa", "ur"}`.
- **Unified language precedence (`resolve_output_language`):**
  1. Document-scoped AI outputs (`scope="document"`): `requested` → `doc.preferred_target_language` → `user.target_language` → `user.ui_locale` → `"en"`. Holds even when Source-Only mode is enabled on a foreign-language paper.
  2. Workspace/cross-document LLM outputs (`scope="workspace"`): `requested` → `user.target_language` → `user.ui_locale` → `"en"`.
  3. Deterministic fixed UI strings & export chrome (`scope="ui"`): `requested` (if in `UI_LOCALES`) → `user.ui_locale` → `"en"`.
  4. Interactive chat: reply in the user's question language unless another language is requested (bare `/a2ui` falls back to resolved language).
- **Effective reading mode (`resolve_reading_mode`):** `"source_only"` if per-document `metadata["reading_mode"] == "source_only"`, OR (`reading_mode is None` and (`user.default_reading_mode == "source_only"` or `resolved_source_lang == target_lang`)); otherwise `"bilingual"`.
- **Backward compatibility:** Existing SQLite rows, `legacy_translation_cache_suffix`, HTTP 409 `same_source_and_target_language` on explicit translate endpoints, and persisted chat quote wire markers (`"[인용된 본문 내용"`, `"[인용된 이미지"`) stay intact.
- **Privacy (`local_only`):** Cross-lingual query expansion MUST pass `ensure_processing_allowed(doc, "chat")` and skip expansion when no local provider is active.
- **Locale validator:** `frontend/scripts/validate-locales.mjs` enforces exact key-set parity across all locales (so `ja` and `zh-Hans` must carry `_one` and `_other` keys matching `en` and `ko`), identical `{{placeholder}}` sets, no HTML in strings, `developer-context.json` coverage for every new key, and zero stale entries in `legacy-unmapped-ui.json`.
- **Test runners:**
  - Backend: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest -q -p no:cacheprovider <tests>` (delete `backend/easypaper.db` if created).
  - Frontend unit: `cd frontend && node --test <tests>`.
  - Frontend locale check: `cd frontend && node scripts/validate-locales.mjs`.
  - Frontend build: `cd frontend && npm run build`.

## Review Focus

- A new user with no row in `user_language_settings` gets `target_language=None`; `reference_ranking.stored_rankings` and `parse_job.start_processing_after_classification` must never emit `v1_None` or raise `ValueError` in `normalize_document_language(None)`. Pinned in Task 1 and Task 5.
- A `local_only` English document queried in Japanese or Chinese with no cached translations must never call an external LLM for query expansion; it uses the local provider or skips expansion cleanly and returns current/opening chunks. Pinned in Task 4.
- A persisted Korean image-quote message (`[인용된 이미지 (Page 1)|q1]`) in `chat_stream` must still save the quoted image and skip `parse_slash_skill_prefix`, while forwarding `[Quoted image (Page 1)|q1]` (never raw Korean) to `stream_chat` and `SkillRunContext.user_question`. Pinned in Task 3.
- A general-document translation with Devanagari numerals (`५० ms`) or localized units (`50ミリ秒`, `50毫秒`, `50 मिलीसेकंड`) must pass integrity validation (or warn when only unit suffix is localized), whereas an altered number (`49 ms`) or dropped URL/inline code must still raise `TranslationIntegrityError`. Pinned in Task 2.
- An AI-classified upload postponed with *Later* (`classification_status == "pending"`) for a user with `default_reading_mode="source_only"` must not start translation or graph sync until confirmed; once confirmed and opened, the viewer collapses `.trans-page-block` without calling `translatePage()`, and clicking Easy English re-expands directly onto the Easy English tab. Pinned in Task 7 and Task 9.

---

### Task 1: Unified Language Resolution, 4-Locale Allowlist & Reading-Mode Persistence

**Files:**
- Modify: `backend/services/languages.py` (around lines 43–77, append helpers)
- Modify: `backend/services/db.py` (around lines 728–746, 1930–1960)
- Modify: `backend/services/library_sync.py:29` (`READING_METADATA`)
- Modify: `backend/routers/languages.py:18–65`
- Modify: `backend/routers/library.py:53–56`, `1710–1732`
- Modify: `backend/tests/test_user_data_transfer.py:46` (replace positional `INSERT` with explicit column names)
- Test: `backend/tests/test_languages.py`, `backend/tests/test_library_sync.py`, `backend/tests/test_user_data_transfer.py`

**Interfaces:**
- Produces in `backend/services/languages.py`:
  - `UI_LOCALES = frozenset({"ko", "en", "ja", "zh-Hans"})`
  - `RTL_LANGUAGE_CODES = frozenset({"ar", "he", "fa", "ur"})`
  - `READING_MODES = frozenset({"bilingual", "source_only"})`
  - `is_rtl_language(code: str | None) -> bool`
  - `normalize_ui_locale(value: str) -> str` (returns canonical tag in `UI_LOCALES`, e.g., `"zh_hans"` → `"zh-Hans"`, raises `ValueError` otherwise)
  - `normalize_reading_mode(value: str | None, *, allow_none: bool = False) -> str | None`
  - `resolve_output_language(*, scope: Literal["document", "workspace", "ui"] = "document", requested: str | None = None, doc: dict | None = None, user_settings: dict | None = None, username: str | None = None) -> str`
  - `resolve_reading_mode(*, doc: dict | None = None, user_settings: dict | None = None, resolved_source_lang: str | None = None, target_lang: str | None = None) -> Literal["bilingual", "source_only"]`
- Produces in `backend/services/db.py`:
  - `db_get_language_settings(username: str) -> dict` returning `{"ui_locale": None, "default_source_language": "auto", "target_language": None, "default_reading_mode": "bilingual"}` when no row exists.
  - `db_upsert_language_settings(username: str, ui_locale: Optional[str], default_source_language: str, target_language: Optional[str], default_reading_mode: Optional[str] = None) -> dict` (keeps the existing `target_language TEXT NOT NULL DEFAULT 'ko'` column constraint without a table rebuild: when `target_language` is `None`, preserves the existing row's `target_language` or falls back to `ui_locale or "en"`; when `default_reading_mode` is `None`, preserves the existing row's `default_reading_mode` or defaults to `"bilingual"`).
- Produces API contract:
  - `PUT /api/settings/language` accepts optional `target_language: Optional[str] = None` (validated via `normalize_document_language` when provided; resolved via existing row or `ui_locale or "en"` when omitted) and optional `default_reading_mode: Optional[str] = None` (400 on invalid value) and returns the saved row.
  - `PATCH /api/library/{doc_id}/languages` accepts optional `reading_mode: Optional[str] = None` (using `model_fields_set` so omitted keeps existing value while explicit `null` clears override), writes `documents.metadata["reading_mode"]`, and returns `{"source_language", "preferred_target_language", "reading_mode", "effective_reading_mode"}`.

- [ ] **Step 1: Write failing tests** in `backend/tests/test_languages.py`:
  - `test_ui_locale_allowlist_and_normalization`: `"KO"`, `"ja"`, `"zh_hans"`, `"ZH-HANS"` normalize to `"ko"`, `"ja"`, `"zh-Hans"`; `"zh-TW"`, `"zh-Hant"`, `"ar"`, `"ja-JP"` raise `ValueError`.
  - `test_is_rtl_language`: `True` for `"ar"`, `"he"`, `"fa"`, `"ur"`, `"ar-EG"`; `False` for `"en"`, `"hi"`, `"ja"`, `None`.
  - `test_resolve_output_language_precedence`:
    - `scope="document"` checks `requested` → `doc.preferred_target_language` → `user.target_language` → `user.ui_locale` → `"en"`.
    - `scope="workspace"` ignores `doc.preferred_target_language`, checks `requested` → `user.target_language` → `user.ui_locale` → `"en"`.
    - `scope="ui"` ignores `target_language` (e.g., `hi` or `zh-Hant`), picks `user.ui_locale` when in `UI_LOCALES`, else `"en"`.
    - All-`None` settings (new user) return `"en"` without raising.
  - `test_resolve_reading_mode_precedence`:
    - Explicit `doc.metadata["reading_mode"] == "bilingual"` overrides `user.default_reading_mode == "source_only"` and `source == target`.
    - Explicit `"source_only"` overrides `"bilingual"`.
    - `None` inherits `user.default_reading_mode == "source_only"`, then `resolved_source_lang == target_lang`, else `"bilingual"`.
  - `test_language_settings_and_document_reading_mode_api`: new user `GET /api/settings/language` returns `target_language is None` and `default_reading_mode == "bilingual"`; `PUT /api/settings/language` persists `ui_locale="zh-Hans"` and `default_reading_mode="source_only"`; `PATCH /api/library/{doc_id}/languages` persists `reading_mode="source_only"`, preserves it when omitted, clears it on explicit `null`, and rejects `"invalid"` with 400.
- [ ] **Step 2: Write a failing test** in `backend/tests/test_library_sync.py`: `test_offline_merge_preserves_reading_mode_metadata` verifying `reading_mode` in `documents.metadata` merges cleanly alongside `last_page` and raises `SyncConflict` on conflicting local/remote edits.
- [ ] **Step 3: Run** pytest on `tests/test_languages.py tests/test_library_sync.py tests/test_user_data_transfer.py`. Expected: new tests FAIL.
- [ ] **Step 4: Implement.**
  - In `languages.py`, add `_UI_CANONICAL = {code.lower(): code for code in UI_LOCALES}` and implement the helpers above. In `resolve_output_language`, call `db_get_language_settings(username)` lazily only when `user_settings is None and username is not None`, and ignore empty/`None`/invalid values before falling through to `"en"`.
  - In `db.py`, add column `default_reading_mode TEXT NOT NULL DEFAULT 'bilingual'` to `user_language_settings` `CREATE TABLE` and wrap `ALTER TABLE user_language_settings ADD COLUMN default_reading_mode TEXT NOT NULL DEFAULT 'bilingual'` in the existing migration `try/except sqlite3.OperationalError` pattern. Keep `INSERT OR IGNORE ... SELECT ...` backfill supplying `'bilingual'`. Update `db_get_language_settings` and `db_upsert_language_settings`.
  - In `library_sync.py:29`, add `'reading_mode'` to `READING_METADATA`.
  - In `routers/languages.py` and `routers/library.py`, validate and persist `default_reading_mode` / `reading_mode` (using `patch_document_metadata` with `remove_keys=("reading_mode",)` when explicitly set to `None`), and update `sessions[doc_id]["metadata"]` if loaded.
  - In `backend/tests/test_user_data_transfer.py:46`, change the positional `INSERT` to `INSERT INTO user_language_settings(username,ui_locale,default_source_language,target_language,updated_at) VALUES('alice','en','auto','ko','now')`.
- [ ] **Step 5: Run** pytest on `tests/test_languages.py tests/test_library_sync.py tests/test_user_data_transfer.py tests/test_db_service.py tests/test_jobs_languages.py`. Expected: PASS.
- [ ] **Step 6: Commit** with `feat(i18n): add unified language resolution, 4 UI locales, and synced reading mode`.

---

### Task 2: Universal Sentence Boundaries & Script-Aware Translation Integrity

**Files:**
- Modify: `backend/services/chunker.py:117`
- Modify: `frontend/src/sentenceBoundaries.js:38`
- Modify: `backend/services/context_retrieval.py:416, 426, 443, 458`
- Modify: `backend/services/translation_quality.py:1–73`
- Test: `backend/tests/test_cjk_sentences.py`, `backend/tests/test_translation_quality.py` (create), `frontend/tests/cjkSentences.test.js`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces in `backend/services/translation_quality.py`:
  - `normalize_numerals(text: str) -> str` (maps Devanagari `०-९`, Bengali `০-৯`, Arabic-Indic `٠-٩`, Extended Arabic-Indic `۰-۹`, fullwidth `０-９` → ASCII `0-9`; fullwidth `％` → `%`).
  - `LOCALIZED_UNIT_ALIASES: dict[str, tuple[str, ...]]` (maps `ms`, `s`, `KB`, `MB`, `GB`, `Hz`, `kHz`, `MHz`, `GHz`, `°C`, `kg`, `km`, `cm`, `mm`, `%` to common `zh`/`ja`/`ko`/`hi` unit renderings).
  - `validate_translation_integrity(source: str, translation: str) -> dict` returning `{"valid": bool, "protected_count": int, "missing": list[str], "localized_units": list[str]}` (keeps existing keys compatible).
  - `assert_translation_integrity` raises `TranslationIntegrityError` with English fallback message `"Protected code, URLs, or numeric values were changed in translation: ..."`.
  - `check_translation_integrity` emits non-fatal warning `code="translation_unit_localized_warning"` when only unit suffixes were localized (and `missing` is empty); still raises on missing numbers, URLs, inline code, commands, or paths in strict mode.

- [ ] **Step 1: Write failing tests:**
  - `backend/tests/test_cjk_sentences.py`: parametrize `split_into_sentences` with Hindi (`'यह पहला वाक्य है। यह दूसरा वाक्य है। तीसरा॥'`), Bengali (`'এটি প্রথম বাক্য। এটি দ্বিতীয়।'`), Arabic (`'هل هذا صحيح؟ نعم.'`), Urdu (`'یہ پہلا جملہ ہے۔ دوسرا جملہ۔'`), and spaceless CJK (`'第一句。第二句！'`).
  - `frontend/tests/cjkSentences.test.js`: matching `splitIntoSentences` assertions for the exact same Hindi, Bengali, Arabic, Urdu, and CJK strings.
  - `backend/tests/test_cjk_sentences.py`: `validate_evidence_citations` splits unspaced CJK/Hindi sentences accurately when checking `_NUMBER_RE`, and emits `[unverified page citation removed]` / `[unverified citation removed]` (no Hangul).
  - `backend/tests/test_translation_quality.py`:
    - `test_devanagari_and_fullwidth_digits_pass`: `"Latency is 50 ms and accuracy is 94.5%."` vs `"विलंबता ५० ms और सटीकता 94.5% है।"` and `"遅延は５０ミリ秒、精度は９４.５％です。"` → `valid is True`.
    - `test_localized_units_warn_without_failing`: `"50 ms"` → `"50毫秒"` / `"50ミリ秒"` / `"50 मिलीसेकंड"` → `check_translation_integrity` returns warning list without raising.
    - `test_changed_number_or_dropped_url_or_code_still_fails`: `"50 ms"` → `"49 ms"`, dropped `` `pip install foo` ``, dropped `https://example.com` raise `TranslationIntegrityError` whose message contains no Hangul (`re.search(r"[가-힣]", str(exc)) is None`).
- [ ] **Step 2: Run** `pytest tests/test_cjk_sentences.py tests/test_translation_quality.py` and `node --test tests/cjkSentences.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Update sentence-terminator regex in `chunker.py:117` and `sentenceBoundaries.js:38` from `[。！？.!?]+` to `[。！？.!?।॥؟۔]+`.
  - Update `context_retrieval.py:426` (`_TRAILING_CITATION_RE`) to `([.!?。！？।॥؟۔])((?:\s*\[E:[A-Za-z0-9_-]+\])+)`, line 458 to `re.split(r"(?<=[.!?])\s+|(?<=[。！？।॥؟۔])\s*", line)`, line 416 to `"[unverified page citation removed]"`, and line 443 to `"[unverified citation removed]"`.
  - In `translation_quality.py`, keep URL/code/command/path checked verbatim; for `_NUMBER_UNIT` tokens, normalize digits via `normalize_numerals`, strip grouping commas inside numeric comparisons (handling both `1,000,000` and Indian `10,00,000`), accept exact numeric match with either original unit (optional whitespace) or any alias in `LOCALIZED_UNIT_ALIASES` (recording into `localized_units`).
- [ ] **Step 4: Run** `pytest tests/test_cjk_sentences.py tests/test_translation_quality.py tests/test_document_mode_quality.py tests/test_grounded_screen_context.py` and `node --test tests/cjkSentences.test.js tests/sentenceAlignment.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** with `fix(i18n): support Indic/Arabic/CJK sentence boundaries and script-aware integrity checks`.

---

### Task 3: Chat Prompts, Skill Harness A2UI Language, Quote Normalization & Multilingual Triggers

**Files:**
- Modify: `backend/services/outside_papers.py:12–15, 49–80`
- Modify: `backend/services/skill_harness.py:20–35, 104–133, 403–460`
- Modify: `backend/services/skill_registry.py:395–495`
- Modify: `backend/skills/a2ui/SKILL.md`
- Modify: `backend/routers/chat.py` (around lines 62, 205–270, 520–720, 1210–1295, 1440–1580, 1690–1725)
- Modify: `backend/services/chapter_summaries.py:117–126`
- Modify: `backend/routers/chapters.py:34`
- Modify: `backend/routers/paper2code.py:994`
- Test: `backend/tests/test_chat_compare.py`, `backend/tests/test_skill_harness.py`, `backend/tests/test_multilingual_chat.py` (create)

**Interfaces:**
- Consumes: `resolve_output_language`, `language_name` from Task 1.
- Produces:
  - `normalize_quote_markers(text: str) -> str` in `backend/routers/chat.py` (replaces leading `[인용된 본문 내용` → `[Quoted text` and `[인용된 이미지` → `[Quoted image` without touching stored DB rows or `raw_question`).
  - `normalize_history_for_llm(messages: list[dict]) -> list[dict]` (returns copied list with `normalize_quote_markers` applied to `"user"` messages).
  - `outside_papers_note(titles: list, library_titles: list, ui_locale: str = "en") -> str` (supports `"ko"`, `"en"`, `"ja"`, `"zh-Hans"`, fallback `"en"`).
  - `SkillRunContext.output_language: str = ""` (optional; used when `answer_text` alone is ambiguous, such as bare `/a2ui`).

- [ ] **Step 1: Write failing tests** in `backend/tests/test_multilingual_chat.py` and extend `test_skill_harness.py` / `test_chat_compare.py`:
  - `test_chat_system_prompts_contain_no_korean`: inspect `page_system_prompt(kind, mode)` for all `(kind, mode)`, `GRAPH_SYSTEM_PROMPT`, `WHITEBOARD_SYSTEM_PROMPT`, `PAPER_LIST_RULE`, and compare prompt built for `chat_compare_stream` — assert `not re.search(r"[가-힣]", text)` and compare prompt uses `"Paper 1"`, `"Paper 2"`, `"[remaining text omitted]"`, and `"Reply in the language used by the user's question"`.
  - `test_compare_evidence_quotes_use_english_paper_prefix`: verify `compare_evidence` quotes passed to `run_post_answer_skill` start with `"[Paper 1:"`, never `"[논문 1:"`.
  - `test_quote_marker_normalization_preserves_image_saving_and_skips_slash`: feed `"[인용된 이미지 (Page 1)|q1]\n/a2ui"` with `image_base64` — assert `_QUOTE_IMAGE_MARKER_RE` matches `raw_question`, `save_chat_quote_image` receives `"q1"`, `parse_slash_skill_prefix` is skipped, DB stores original raw marker, while `stream_chat` `history_messages` and `SkillRunContext.user_question` receive `"[Quoted image (Page 1)|q1]"`.
  - `test_ephemeral_a2ui_prompt_pins_answer_language`: assert `render_a2ui_skill_prompt("single", ephemeral=True)` and `_build_a2ui_ephemeral_user_prompt(ctx)` instruct writing all widget titles, labels, captions, and text in the language of `[Assistant Answer]` / `[User Question]`.
  - `test_bare_slash_a2ui_respects_user_language`: sending bare `"/a2ui"` with `user_settings={"target_language": "ja", "ui_locale": "ja"}` appends an explicit `"Japanese (ja)"` response-language instruction to the prompt passed to `stream_chat` (leaving `BARE_SKILL_DEFAULT_PROMPT` constant in English).
  - `test_multilingual_visual_and_chapter_triggers`:
    - `_VISUAL_QUESTION_RE` matches `"图3"`, `"表2"`, `"这一页"`, `"図3"`, `"数式"`, `"このページ"`, `"चित्र 3"`, `"समीकरण"`, `"इस पृष्ठ"`.
    - `match_chapter_request` matches `"第3章"`, `"अध्याय 2"` and `chat.py` chapter intent regex matches `"总结"`, `"概括"`, `"要約"`, `"まとめ"`, `"सारांश"`, `"समझा"`.
  - `test_outside_papers_note_4_locales`: returns localized header and missing label for `"ko"`, `"en"`, `"ja"`, `"zh-Hans"`, and falls back to `"en"` for `"fr"`.
- [ ] **Step 2: Run** pytest on `tests/test_multilingual_chat.py tests/test_skill_harness.py tests/test_chat_compare.py`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Rewrite `_PAGE_PROMPTS`, `page_system_prompt`, `_GRAPH_RULES`, `GRAPH_SYSTEM_PROMPT`, `WHITEBOARD_SYSTEM_PROMPT`, `PAPER_LIST_RULE`, and compare prompt/headers/truncation/`compare_evidence` in neutral English, using `**[Paper: Title]**` / `**[Document: Title]**` display markers (no frontend regex depends on Korean `논문:`/`문서:`).
  - Replace `or "ko"` at `chat.py:~561`, `chat.py:~665`, `chapters.py:34`, and `paper2code.py:994` with `resolve_output_language(scope="document", doc=..., username=current_user)`.
  - Apply `normalize_history_for_llm` before calling `stream_chat` across single, graph, compare, and page chat, and pass `normalize_quote_markers(latest_question)` into `SkillRunContext.user_question`. Keep `skills_catalog` and `skills_catalog_version` untouched.
  - When `_merge_requested_skills` yields `cleaned_question == BARE_SKILL_DEFAULT_PROMPT` (bare slash skill), append `f" Reply in {language_name(resolved_lang)} ({resolved_lang})."` to the LLM-bound `history_messages[-1]["content"]` (and set `SkillRunContext.output_language = resolved_lang`).
  - Add language-matching rule to `backend/skills/a2ui/SKILL.md` and `_EPHEMERAL_A2UI_CLOSING_DIRECTIVE` in `skill_harness.py`.
  - Update `_VISUAL_QUESTION_RE`, chapter-summary intent regex, `chapter_summaries.match_chapter_request`, and `outside_papers_note`.
- [ ] **Step 4: Run** pytest on `tests/test_multilingual_chat.py tests/test_skill_harness.py tests/test_skill_registry.py tests/test_chat_compare.py tests/test_chat_graph.py tests/test_chat_page.py tests/test_outside_papers.py tests/test_grounded_screen_context.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `fix(chat): localize chat prompts, skill harness A2UI language, quote markers, and triggers`.

---

### Task 4: Cross-Lingual Document RAG (`context_retrieval.py`)

**Files:**
- Modify: `backend/services/context_retrieval.py:15–38, 198–225, 320–406`
- Modify: `backend/routers/chat.py` (where `retrieve_context` is called in `chat_stream`, passing optional `doc` / `username` or calling async wrapper)
- Test: `backend/tests/test_cross_lingual_retrieval.py` (create)

**Interfaces:**
- Consumes: `db.db_get_translation` (or listing translations for `doc_id` + suffix/target_lang), `processing_policy.provider_is_local`, `processing_policy.has_local_only`, `llm_client.stream_chat` (ephemeral session).
- Produces in `backend/services/context_retrieval.py`:
  - `tokenize_multilingual(text: str) -> list[str]` (Unicode letter/mark/digit runs len ≥ 2 for spaced scripts via `unicodedata.category`, plus overlapping 2-grams for contiguous Han/Hiragana/Katakana/Thai runs).
  - `async def expand_query_keywords(question: str, source_lang: str, *, doc: dict | None = None, session_id: str | None = None) -> list[str]` (returns 0–8 source-language keywords; strictly checks `local_only` + `provider_is_local(get_chat_provider())` and returns `[]` if blocked or on timeout/error).
  - `retrieve_context(..., doc: dict | None = None, extra_query_terms: Sequence[str] = (), target_lang: str | None = None) -> ContextResult` (remains synchronous for all existing callers; `chat_stream` calls `retrieve_context`, and if `result.retrieval_count < 2` and query script differs from `doc.detected_source_language`, awaits `expand_query_keywords` and re-runs `retrieve_context` with `extra_query_terms`).

- [ ] **Step 1: Write failing tests** in `backend/tests/test_cross_lingual_retrieval.py`:
  - `test_tokenize_multilingual_cjk_bigrams_and_devanagari`: `"注意力机制"` produces `["注意", "意力", "力机", "机制"]`; `"アテンション機構"` produces overlapping bigrams; `"ध्यान तंत्र"` produces `["ध्यान", "तंत्र"]`; `"Attention"` produces `["attention"]`.
  - `test_multilingual_page_references`: `_requested_pages` parses `"第3页"`, `"5页"`, `"4ページ"`, `"第2-4ページ"`, `"पृष्ठ 7"`, `"पेज 8"`.
  - `test_dual_source_cached_translation_maps_back_to_english_evidence`: English PDF has 3 pages (page 3 discusses `"scaled dot-product attention"`), cached Japanese translation for page 3 says `"スケール内積アテンション"`. Querying `"内積アテンション"` returns `ContextResult` whose `evidence` contains verbatim **English** page-3 text (not Japanese), `3 in evidence_pages`, and `"translated-page"` in `strategy`.
  - `test_query_expansion_runs_when_sparse_and_cross_lingual`: with no cached translations, mock `stream_chat` to return `"attention, scaling, softmax"`; assert `expand_query_keywords` returns `["attention", "scaling", "softmax"]` and re-query returns page 3 with `"query-expansion"` in `strategy`.
  - `test_query_expansion_blocked_for_local_only_with_external_provider`: set `doc={"processing_policy": "local_only"}` and monkeypatch `provider_is_local` to `False`; assert `stream_chat` is NEVER called and `expand_query_keywords` returns `[]`.
- [ ] **Step 2: Run** pytest on `tests/test_cross_lingual_retrieval.py`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Implement `tokenize_multilingual` (stdlib `unicodedata` only; check code-point ranges for Han `0x4E00–0x9FFF`/`0x3400–0x4DBF`, Hiragana `0x3040–0x309F`, Katakana `0x30A0–0x30FF`, Thai `0x0E00–0x0E7F`, and keep combining marks `Mn`/`Mc` attached to Devanagari/Bengali base letters!).
  - Extend `_PAGE_RE` to match `zh`/`ja`/`hi` page references.
  - Add helper `_translated_page_rows(doc_id, query, target_lang, all_chunks)` loading the document's cached `translations` rows for `target_lang` (from SQLite `translations` matching `_{target_lang}_` or `_src*_{target_lang}_` on current `content_revision`), scoring with `tokenize_multilingual`, and mapping the top matching page numbers back to `all_chunks` for those pages (keeping original English text and `ev_` IDs).
  - Implement `expand_query_keywords` (short prompt: `"Translate the key concepts in this query into 3 to 8 concise comma-separated search keywords in {language_name(source_lang)}. Return keywords only."`, `effort_override="low"`, `timeout=8.0`, `ephemeral_session_id`).
  - Wire the optional async retry in `chat_stream` right after the initial `retrieve_context` call when `len(question_terms)` includes non-source script and lexical hits `< 2`.
- [ ] **Step 4: Run** pytest on `tests/test_cross_lingual_retrieval.py` and existing chat/retrieval tests. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(rag): add Unicode/CJK tokenization, translated-page back-mapping, and privacy-gated query expansion`.

---

### Task 5: Workspace AI & Reference Ranking De-Koreanization

**Files:**
- Modify: `backend/services/llm_client.py:3572–3649` (shifted ~+21 lines on `17940be`)
- Modify: `backend/services/knowledge_graph.py` (`_reading_recommendations_cache_key`, `get_cached_reading_recommendations`, `get_reading_recommendations`, `get_knowledge_gaps`, `_ai_insights_cache_key`, `get_ai_insights`, `get_dashboard_summary`)
- Modify: `backend/services/whiteboard_ai_builder.py` (all `is_ko = language != "en"` and fallback label dicts)
- Modify: `backend/services/whiteboards.py:417–515` (`stream_whiteboard_synthesis`)
- Modify: `backend/routers/whiteboards.py:64–105, 130–215`
- Modify: `backend/services/primer.py:297–403` (`_parse_document_overview`, `generate_document_overview`)
- Modify: `backend/services/reference_ranking.py` (`stored_rankings`, lines ~274–285)
- Modify: `backend/routers/library.py:1248–1325` (`ReferenceRankingRequest` and ranking/analysis routes)
- Modify: `backend/tests/test_knowledge_graph_v3.py`, `backend/tests/test_knowledge_graph_v4.py`, `backend/tests/test_processing_privacy.py` (add `target_lang=None` / `**kwargs` to monkeypatched fakes)
- Test: `backend/tests/test_multilingual_workspace_ai.py` (create), `backend/tests/test_reference_ranking.py`, `backend/tests/test_reference_ranking_api.py`

**Interfaces:**
- Consumes: `resolve_output_language`, `normalize_document_language`, `language_name` from Task 1.
- Produces:
  - `generate_reading_recommendations(titles, categories, session_id=None, target_lang: str = "en")`
  - `generate_dashboard_insights(profile, session_id=None, target_lang: str = "en")`
  - Cache keys: `f"reading_recommendations:{username}:{target_lang}"` and `f"ai_insights:{username}:research:{target_lang}"`.
  - `get_knowledge_gaps(username: str, ui_locale: Optional[str] = None) -> List[dict]` returning items with `message_code`, `params`, and localized `message` (`ko`/`en`/`ja`/`zh-Hans`, fallback `en`).
  - `WhiteboardSynthesizeRequest.language`, `WhiteboardAutoBuildCandidatesRequest.language`, `WhiteboardAutoBuildRequest.language` default to `None` and resolve via `resolve_output_language(scope="workspace", requested=body.language, username=current_user)`.
  - `ReferenceRankingRequest.target_lang: Optional[str] = None` and ranking/analysis query params `target_lang: Optional[str] = None`, resolving via `resolve_output_language(scope="document", requested=..., doc=doc, username=current_user)`.

- [ ] **Step 1: Write failing tests** in `backend/tests/test_multilingual_workspace_ai.py` and `backend/tests/test_reference_ranking.py`:
  - `test_recommendations_and_insights_prompts_use_target_lang_and_separate_caches`: with `target_language="ja"`, captured prompts contain `"Japanese (ja)"` and zero `"in Korean"`; switching to `"zh-Hant"` uses a distinct `app_meta` cache key.
  - `test_knowledge_gaps_localized_by_ui_locale`: returns localized `message` + `message_code` + `params` for `"ko"`, `"en"`, `"ja"`, `"zh-Hans"`, and `"en"` for `"hi"` UI fallback.
  - `test_whiteboard_auto_build_and_synthesis_support_ja_and_hi`: `language="ja"` prompt says `"Japanese (ja)"` (not `"Korean"`!); deterministic fallback uses `ja` headings for `"ja"`, `en` headings for `"hi"`, and never `"구역"`/`"논문 비교 매트릭스"` unless `"ko"`. `stream_whiteboard_synthesis` with `language="zh-Hans"` instructs `"Simplified Chinese (zh-Hans)"`.
  - `test_document_overview_has_no_korean_prefixes_for_non_ko`: `_parse_document_overview` with `target_lang="ja"` / `"en"` does not emit `"예상 독자:"`, `"주의:"`, `"핵심 지표·결론:"`; `generate_document_overview` does not emit `"을 문서 근거와 함께 설명해 주세요."`.
  - `test_stored_rankings_handles_none_target_language`: new user with no `user_language_settings` row and a stored `v1_en` ranking retrieves it cleanly (never queries `v1_None` or raises).
  - `test_reference_ranking_endpoints_resolve_omitted_target_lang`: `GET/POST /api/library/{doc_id}/reference-ranking` without `target_lang` uses `resolve_output_language` (`"ja"` for a `ja` user, `"en"` for a brand-new user), not `"ko"`.
- [ ] **Step 2: Run** pytest on `tests/test_multilingual_workspace_ai.py tests/test_reference_ranking.py tests/test_reference_ranking_api.py`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Update `llm_client.py` (`generate_reading_recommendations`, `generate_dashboard_insights`) to replace `"in Korean"` and `"(없음)"`/`"(알 수 없음)"` with `f"in {language_name(target_lang)} ({target_lang})"` and `"(none)"`/`"(unknown)"`.
  - Update `knowledge_graph.py` (`_reading_recommendations_cache_key`, `_read_reading_recommendations_cache`, `get_cached_reading_recommendations`, `get_reading_recommendations`, `_ai_insights_cache_key`, `get_ai_insights`, `get_dashboard_summary`) to resolve `target_lang` via Rule 2 (and `ui_locale` via Rule 3 for `get_knowledge_gaps`), pass `target_lang` into cache keys and LLM helpers, and replace `"제목 없음"` fallback in `_resolve_ai_insight_title` with `"Untitled"`.
  - In `whiteboard_ai_builder.py`, replace every `is_ko = language != "en"` with a `_ui_labels(lang)` dict keyed by `("ko", "en", "ja", "zh-Hans")` (default `"en"`), and resolve LLM prose language with `normalize_document_language` + `language_name`. Update `whiteboards.py:stream_whiteboard_synthesis` identically and pass `ui_locale` / resolved `language` from `routers/whiteboards.py`.
  - In `primer.py`, accept `target_lang: str = "en"` in `_parse_document_overview` using a 4-locale label table (fallback `en`) and localize the `quick_actions` question template in English/localized keys (returning `action` keys when English/non-Korean so frontend `documentUiCopy.js` renders localized prompts).
  - In `reference_ranking.py:stored_rankings`, replace `db_get_language_settings(username)['target_language']` with `resolve_output_language(scope="document", doc=doc, user_settings=user_settings)`. Update `routers/library.py` ranking/analysis routes to resolve optional `target_lang`.
  - Update monkeypatched fake functions in `test_knowledge_graph_v3.py`, `test_knowledge_graph_v4.py`, `test_processing_privacy.py` to accept `target_lang="en"` (or `**kwargs`).
- [ ] **Step 4: Run** pytest on `tests/test_multilingual_workspace_ai.py tests/test_knowledge_graph_v3.py tests/test_knowledge_graph_v4.py tests/test_knowledge_graph_v5.py tests/test_processing_privacy.py tests/test_reference_ranking.py tests/test_reference_ranking_api.py tests/test_llm_model_groups.py tests/test_whiteboards.py tests/test_primer.py tests/test_primer_router.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `fix(i18n): remove Korean hardcoding from dashboard, whiteboard, overview, and reference ranking`.

---

### Task 6: Language-Specific Academic Translation Rules, Evaluation Script & PDF/MD Exports

**Files:**
- Modify: `backend/services/llm_client.py:133–237` (`_LANGUAGE_SPECIFIC_RULES` + `build_translation_prompt`)
- Create: `backend/scripts/evaluate_multilingual_translation.py`
- Modify: `backend/services/pdf_export.py:34–55, 169–373`
- Modify: `backend/services/translation_job.py:527–554`
- Modify: `backend/routers/library.py:955–1020` (`ExportPdfRequest`, `export_annotated_pdf`)
- Test: `backend/tests/test_languages.py`, `backend/tests/test_pdf_export.py`, `backend/tests/test_evaluate_multilingual_translation.py` (create)

**Interfaces:**
- Consumes: `is_rtl_language`, `resolve_output_language` from Task 1; `parse_tagged_translation`, `split_into_sentences` from `chunker.py`; `check_translation_integrity` from Task 2.
- Produces:
  - `_LANGUAGE_SPECIFIC_RULES: dict[str, str]` in `llm_client.py` (keys `"ja"`, `"zh-Hant"`, `"hi"`, `"bn"`).
  - `generate_annotated_pdf(pdf_path, annotations, translations, memos, *, target_lang: str = "en", ui_locale: str = "en") -> bytes`
  - `generate_article_pdf(manifest, translations, memos, annotations=None, article_dir=None, *, target_lang: str = "en", ui_locale: str = "en") -> bytes`
  - `ExportPdfRequest.ui_locale: Optional[str] = None`
  - `evaluate_multilingual_translation.py` CLI (`--langs ja,zh-Hans,zh-Hant,hi`, `--judge`, `--dry-run`, JSON/Markdown stdout summary) + pure `check_translation_invariants(source: str, tagged_output: str, target_lang: str) -> dict`.

- [ ] **Step 1: Write failing tests:**
  - `backend/tests/test_languages.py`: `test_language_specific_academic_rules` asserts `build_translation_prompt` injects `"だ・である調"` for `ja` (`style="academic"`), `"演算法"`/`"Taiwan/Hong Kong"` for `zh-Hant`, `"Sanskrit"`/`"ASCII Arabic numerals"` for `hi`, `"Bengali"`/`"ASCII numerals"` for `bn`, and injects none for `de`.
  - `backend/tests/test_pdf_export.py`:
    - `test_non_mathtext_scripts_bypass_matplotlib`: `_inline_content_to_html` with `$\\text{注意} + x$`, `$\\text{ここで}$`, `$\\text{यहाँ}$`, `$\\text{هنا}$`, `$\\text{여기서}$` does NOT call `_render_formula_img_tag` (falls back to HTML text); pure `$x^2 + \\alpha$` still calls it.
    - `test_export_pdf_uses_localized_labels_and_rtl`: `generate_annotated_pdf` with `target_lang="ar"`, `ui_locale="en"` succeeds, uses `dir="rtl"` in HTML passed to `insert_htmlbox`, emits `"(No translation)"` / `"Memos"` / `"Page 1"` (no `"번역 없음"` or `"페이지"`), and does not call `insert_textbox(..., fontname="korea")`.
    - `test_export_pdf_filename_localized`: `POST /api/library/{doc_id}/export-pdf` with `ui_locale="ja"` / `"en"` returns localized `filename*=` without `_번역_주석.pdf`.
  - `backend/tests/test_evaluate_multilingual_translation.py`: `check_translation_invariants` passes on aligned `[S0]`/`[S1]` output with balanced `$...$` and flags missing `[S1]`, unbalanced `$`, and integrity failure.
- [ ] **Step 2: Run** pytest on those 3 test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Add `_LANGUAGE_SPECIFIC_RULES` in `llm_client.py` (exact rules from spec Section 5) and append when `target_lang in _LANGUAGE_SPECIFIC_RULES` (for `ja`, apply when `style == "academic"`; for `zh-Hant`, `hi`, `bn`, apply across all styles).
  - In `pdf_export.py`, replace `_HANGUL_RE` with `_NON_MATHTEXT_SCRIPT_RE` covering Hangul (`\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF`), CJK/Hiragana/Katakana (`\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF`), Devanagari (`\u0900-\u097F`), Bengali (`\u0980-\u09FF`), Arabic (`\u0600-\u06FF\u0750-\u077F`), Hebrew (`\u0590-\u05FF`), Thai (`\u0E00-\u0E7F`). Replace `_KOREAN_TEXTBOX_FONT` / `insert_textbox` with `insert_htmlbox` using localized placeholder labels (`_EXPORT_LABELS` for `ko`, `en`, `ja`, `zh-Hans`, fallback `en`). Set `dir="rtl"` on translation `<div>` when `is_rtl_language(target_lang)`.
  - Update `translation_job.py` (`_save_page_md(session_id, page_num, translation, suffix="", ui_locale="en")`, `_build_full_md(session_id, pages, suffix="", ui_locale="en")`) and pass `resolve_output_language(scope="ui", username=(doc or {}).get("username"))` from `_run_job`, replacing `## {page_num}페이지` / `EasyPaper 번역본` with the shared 4-locale export label table (`ko`/`en`/`ja`/`zh-Hans`, fallback `en`).
  - Update `routers/library.py` `export_annotated_pdf` to resolve `ui_locale` via `resolve_output_language(scope="ui", requested=payload.ui_locale, username=current_user)` and compute localized filename suffix (`_translated_annotated.pdf` for `en`, `_번역_주석.pdf` for `ko`, `_翻訳_注釈.pdf` for `ja`, `_翻译_批注.pdf` for `zh-Hans`).
  - Create `backend/scripts/evaluate_multilingual_translation.py` with 4 short English academic fixture excerpts (ML with math+citations, biomedicine with units, systems with code/commands, mixed prose), `check_translation_invariants`, and optional `--judge` Korean editor review prompt.
- [ ] **Step 4: Run** pytest on `tests/test_languages.py tests/test_pdf_export.py tests/test_evaluate_multilingual_translation.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(i18n): add per-language translation rules, eval harness, and multilingual PDF/MD export`.

---

### Task 7: Backend Source-Only Pipeline & Payloads

**Files:**
- Modify: `backend/services/parse_job.py:139–171, 492–538`
- Modify: `backend/models/schemas.py:1–25`
- Modify: `backend/routers/upload.py:125–140, 380–415`
- Modify: `backend/routers/web_import.py:140–155`
- Modify: `backend/services/library.py` (document serializer returning `effective_reading_mode` & `reading_mode_override`)
- Test: `backend/tests/test_source_only_mode.py` (create)

**Interfaces:**
- Consumes: `resolve_output_language`, `resolve_reading_mode`, `resolve_source_language` from Task 1.
- Produces:
  - Document & upload/session payloads include `reading_mode_override: Optional[Literal["bilingual", "source_only"]]` and `effective_reading_mode: Literal["bilingual", "source_only"]`.
  - `parse_job.start_processing_after_classification` sets `translation_skipped_reason = "source_only_mode"` when suppressed due to user/document Source-Only preference (or keeps `"same_source_and_target_language"` when `resolved == target`), skips `start_job`, and still triggers `_ensure_generation_started` and `schedule_initial_graph_sync` (which already runs concepts + `classify_and_store_paper_tags` + relations).

- [ ] **Step 1: Write failing tests** in `backend/tests/test_source_only_mode.py`:
  - `test_source_only_suppresses_auto_translation_and_runs_graph_and_primer`: user has `target_language="ja"`, `default_reading_mode="source_only"`; English research PDF finishes classification (`confirmed`). Assert `translation_job.start_job` is NOT called, `_ensure_generation_started` IS called with `target="ja"`, and `schedule_initial_graph_sync` IS called.
  - `test_pending_classification_defers_both_translation_and_graph_sync`: AI-classified upload with `classification_status == "pending"` does not call `start_processing_after_classification` (so neither `start_job` nor `schedule_initial_graph_sync` runs while postponed with *Later*).
  - `test_explicit_translate_still_returns_409_for_same_language`: `GET /api/translate/{doc_id}/1?target_lang=en` on an `en` doc still returns 409 `same_source_and_target_language`.
  - `test_upload_and_library_payloads_expose_effective_reading_mode`: `GET /api/library` and session restore return `reading_mode_override` and `effective_reading_mode` matching `resolve_reading_mode`.
- [ ] **Step 2: Run** pytest on `tests/test_source_only_mode.py`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In `parse_job.py`, replace `or "ko"` at lines 142 and 503 with `resolve_output_language(scope="document", doc=doc, username=doc.get("username"))`. In `start_processing_after_classification`, compute `effective_mode = resolve_reading_mode(doc=doc, user_settings=user_settings, resolved_source_lang=resolved, target_lang=target)` and gate `start_job` on `and effective_mode != "source_only"`. Ensure `classification_status == "pending"` returns early if somehow called directly.
  - Add helper `attach_reading_mode(doc: dict, user_settings: dict | None = None) -> dict` in `services/library.py` (or `languages.py`) and attach `reading_mode_override` and `effective_reading_mode` in `schemas.py` (`UploadResponse`), `routers/upload.py`, `routers/web_import.py`, and `services/library.py` (`get_document` / `list_documents`).
- [ ] **Step 4: Run** pytest on `tests/test_source_only_mode.py tests/test_upload_size_limit.py tests/test_document_preparation.py tests/test_document_classification.py tests/test_jobs_languages.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(reader): enforce server-synced Source-Only mode in parse pipeline and payloads`.

---

### Task 8: Frontend Script-Safe Typography, `lang`/`dir` Attributes & A2UI SVG CJK Width

**Files:**
- Modify: `frontend/src/i18n.js` (export `isRtlLanguage`, `applyLanguageAttributes`)
- Modify: `frontend/src/style.css` (all 15 `word-break: keep-all` sites + `:lang(...)` font variables)
- Modify: `frontend/src/styles/dashboard.css:493–496`
- Modify: `frontend/src/styles/paper2code.css:301, 723, 1272`
- Modify: `frontend/src/styles/reader-comfort.css:93, 242, 259`
- Modify: `frontend/src/styles/guide-stepper.css:69`
- Modify: `frontend/src/styles/update-onboarding.css:37`
- Modify: `frontend/src/styles/ui-archetypes.css:15–36`
- Modify: `frontend/src/whiteboard/whiteboardExport.js` (append CJK/Devanagari-capable fallbacks after `Pretendard`)
- Modify: `frontend/src/main.js`, `frontend/src/articleViewer.js`, `frontend/src/referenceRanking.js`, `frontend/src/researchGraphController.js`, `frontend/src/pages/dashboardPage.js` (call `applyLanguageAttributes` / `dir="auto"`)
- Modify: `frontend/src/a2ui/architectureLayout.js` (export `visualTextUnits`, use in `braceLabelWidth` & node sizing)
- Modify: `frontend/src/a2ui/a2uiRenderer.js` (use `visualTextUnits` in `truncateSvgLabel` / `renderArchitecture` badge width; set `dir="auto"` on A2UI text containers)
- Test: `frontend/tests/i18nPolicy.test.js`, `frontend/tests/architectureLayout.test.js`

**Interfaces:**
- Consumes: nothing from earlier frontend tasks.
- Produces in `frontend/src/i18n.js`:
  - `isRtlLanguage(code: string | null | undefined) -> boolean`
  - `applyLanguageAttributes(element: Element | null, langCode: string | null | undefined, options?: { autoDir?: boolean }) -> void`
- Produces in `frontend/src/a2ui/architectureLayout.js`:
  - `visualTextUnits(text: string) -> number` (counts fullwidth/CJK/Hangul/Kana/fullwidth punctuation as `1.85` units, ASCII/Latin as `1.0`).

- [ ] **Step 1: Write failing tests:**
  - `frontend/tests/i18nPolicy.test.js`:
    - `applyLanguageAttributes sets lang and ltr/rtl/auto`: verifies `ar` → `dir='rtl'`, `ja` → `dir='ltr'`, `{ autoDir: true }` → `dir='auto'`, `null` removes/leaves `lang` safe.
    - `CSS has no unscoped word-break: keep-all`: scan `frontend/src/style.css` and `frontend/src/styles/*.css` and assert every `word-break: keep-all` declaration sits inside a `:lang(ko)` selector block.
  - `frontend/tests/architectureLayout.test.js`:
    - `visualTextUnits weights CJK glyphs wider than ASCII`: `visualTextUnits('アテンション') > visualTextUnits('hello') * 1.5`, and `normalizeNodeStack({ stack: '×6層' })` produces a larger `braceLabelWidth` than `normalizeNodeStack({ stack: '×6L' })`.
- [ ] **Step 2: Run** `node --test tests/i18nPolicy.test.js tests/architectureLayout.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Export `isRtlLanguage` and `applyLanguageAttributes` from `i18n.js`.
  - In each of the 6 CSS files containing `word-break: keep-all`, replace bare `word-break: keep-all` with `word-break: normal; overflow-wrap: break-word;` (for reading/AI output containers) or `word-break: normal; overflow-wrap: anywhere;` (for short labels/empty states/chips), and move `word-break: keep-all;` into `:lang(ko)` rules.
  - Add `:lang(ja)`, `:lang(zh-Hans)`, `:lang(zh-Hant)`, `:lang(hi)`, `:lang(bn)` font-family blocks for `--font-body` and `--font-reading` (with `line-height: 1.95` for `:lang(hi)` reading containers) using the exact stacks from spec Section 1, keeping `Pretendard` / `Noto Serif KR Variable` for `:lang(ko)` and Latin.
  - Append `'Hiragino Sans', 'Yu Gothic UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK JP', 'Noto Sans Devanagari', system-ui, sans-serif` after `Pretendard` in `whiteboardExport.js` via a shared `CANVAS_FONT_FAMILY` constant.
  - Apply `applyLanguageAttributes` on `.trans-text`, `.article-translation`, `.insight-summary-box`, `.insight-keyword-def`, adaptive briefing content, chapter summaries, `.figure-preview-ai-body`, `referenceRanking.js` sidebar & hover card `reason`/`concepts`, `researchGraphController.js` citation evaluation `reason`, `dashboardPage.js` insights/recommendations cards, and `dir="auto"` on `.message-bubble` and A2UI text nodes.
  - Implement `visualTextUnits` in `architectureLayout.js` and reuse it in `a2uiRenderer.js` for `ArchitectureDiagram` label truncation (accumulating units instead of slicing by `.length`) and badge width.
- [ ] **Step 4: Run** `node --test tests/i18nPolicy.test.js tests/architectureLayout.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** with `fix(ui): scope keep-all to Korean, add lang/dir & script fonts, and fix CJK A2UI SVG widths`.

---

### Task 9: Frontend Source-Only Reading UX (PDF & HTML Article) & Target-Language Wiring

**Files:**
- Modify: `frontend/src/languagePreferences.js`
- Modify: `frontend/src/main.js` (first-launch target derivation, `openDocument` / post-classification gate, `translatePage`, `createTransBlock`, `toggleTransPane`, Source-Only toolbar controls, PDF export download filename at ~line 3253)
- Modify: `frontend/src/articleViewer.js` (`mountArticleViewer`: Source-Only collapse + polling suppression + tab re-expansion)
- Modify: `frontend/src/styles/viewer-minimal.css` (centered Source-Only layout for PDF & `.article-viewer.is-source-only`)
- Modify: `frontend/src/pages/whiteboardPage.js:1517, 1666, 2666`
- Modify: `frontend/src/library.js` (replace `'참고문헌 목록 조회 실패'` with `parseApiError` / `t()`)
- Test: `frontend/tests/languagePreferences.test.js`, `frontend/tests/e2e/source-only-reading.spec.js` (create)

**Interfaces:**
- Consumes: Task 1's `default_reading_mode` / `reading_mode` API fields; Task 7's `effective_reading_mode` / `reading_mode_override` document fields.
- Produces in `frontend/src/languagePreferences.js`:
  - `browserTargetLanguage(languages?: readonly string[], supportedCodes?: readonly string[]) -> string` (matches `navigator.languages` against all 38 `DOCUMENT_LANGUAGE_CODES`: `zh-TW`/`zh-HK`/`zh-MO`/`zh-Hant` → `"zh-Hant"`, `zh-CN`/`zh-SG`/`zh-Hans`/`zh` → `"zh-Hans"`, `pt-BR` → `"pt-BR"`, `pt-PT`/`pt` → `"pt-PT"`, `hi-IN` → `"hi"`, `bn-IN` → `"bn"`, `de-DE` → `"de"`, `en-*` → `"en"`, fallback `"en"`).
  - `saveUserLanguagePreferences({ uiLocale, sourceLanguage, targetLanguage, defaultReadingMode }, deps)`
  - `saveDocumentLanguageOverride(docId, { sourceLanguage, targetLanguage, readingMode }, patchDocument)` (only includes `reading_mode` in payload when `readingMode !== undefined`).

- [ ] **Step 1: Write failing tests:**
  - `frontend/tests/languagePreferences.test.js`:
    - `browserTargetLanguage maps all 38 supported document languages`: `['zh-TW']` → `'zh-Hant'`, `['zh-HK']` → `'zh-Hant'`, `['zh-CN']` → `'zh-Hans'`, `['zh']` → `'zh-Hans'`, `['hi-IN', 'en-IN']` → `'hi'`, `['bn-BD']` → `'bn'`, `['pt-BR']` → `'pt-BR'`, `['de-DE']` → `'de'`, `['en-US']` → `'en'`, `['xx-ZZ']` → `'en'`.
    - `saveDocumentLanguageOverride forwards reading_mode only when provided` (including explicit `null`).
  - `frontend/tests/e2e/source-only-reading.spec.js` (or pure helper unit test + Playwright spec):
    - Opening an `en` document when `target_language === 'en'` (`effective_reading_mode === 'source_only'`) collapses `.trans-page-block`, shows no 409/error banner, makes zero `/api/translate/` requests, renders the toolbar toggle (`Original mode · Translate`) and Easy English / Summary / Keywords quick buttons.
    - Clicking Easy English re-expands `.trans-page-block` onto the Easy English tab with the empty Translation tab hidden and the compact target-language switcher visible.
    - Opening a document postponed with *Later* shows the classification gate modal, and after confirming as research, enters Source-Only mode without calling `/api/translate/`.
    - HTML article with `effective_reading_mode === 'source_only'` adds `.is-source-only` (single centered column) and skips translation polling until re-expanded or switched to Bilingual.
- [ ] **Step 2: Run** `node --test tests/languagePreferences.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Implement `browserTargetLanguage` and update `saveUserLanguagePreferences` / `saveDocumentLanguageOverride` in `languagePreferences.js`.
  - In `main.js`, when `GET /api/settings/language` returns `target_language === null`, seed default target from `browserTargetLanguage(navigator.languages, languageCatalog.map(l => l.code))`.
  - Track `state.effectiveReadingMode` and `state.readingModeOverride` and `state.companionTabOpen` (transient override when user clicks Easy English / Summary / Keywords inside Source-Only mode without changing persisted `reading_mode`).
  - Suppress scroll-triggered `translatePage()` when `state.effectiveReadingMode === 'source_only'`.
  - Add toolbar pill toggle + quick buttons (`Easy English` when `resolvedSource === 'en'`, `Summary`, `Keywords`); clicking a quick button uncollapses `.trans-page-block` (`document.body.classList.remove('collapse-translation')`) and activates that tab inside `createTransBlock`. When `resolvedSource === activeTarget`, hide the Translation tab button and render a compact target-language `<select>` trigger. Collapsing the companion pane returns to centered Source-Only view.
  - Add a "Default reading mode" (`bilingual` / `source_only`) control in Settings → Language.
  - In `articleViewer.js`, accept `sourceOnly` option and return `setSourceOnly(enabled, { openTab }?)` handle; toggle `root.classList.toggle('is-source-only', enabled && !openTab)` and skip `loadVisible` / polling timer while `enabled && !openTab`.
  - In `whiteboardPage.js` (lines ~1517, ~1666, ~2666), pass active user `target_language` (via existing `getModeSetting('targetLang', 'research')` / saved language settings helper) instead of `locale` / `getLocale() === 'en' ? 'en' : 'ko'`.
  - In `main.js` (~line 3253), derive the PDF export download filename suffix from `t('viewer:export.pdfSuffix')` (or parse `Content-Disposition` `filename*=UTF-8''...`) instead of hardcoded `_번역_주석.pdf`.
  - In `library.js`, replace hardcoded `'참고문헌 목록 조회 실패'` with `parseApiError(await res.json().catch(() => null), t('errors:unknown'))`.
  - Add new UI keys to `en/*.json`, `ko/*.json`, and `developer-context.json` (and `ja`/`zh-Hans` in Task 11).
- [ ] **Step 4: Run** `node --test tests/languagePreferences.test.js`, `node scripts/validate-locales.mjs`, and `npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(reader): add Source-Only reading UX for PDF/HTML and wire target language to whiteboard`.

---

### Task 10: UI Locale Infrastructure, Legacy Korean Cleanup & Validator Hardening

**Files:**
- Modify: `frontend/src/i18n.js:13–20` (`browserLocale`)
- Modify: `frontend/index.html:24–27, 651, 887` (`#login-ui-locale`, `#onboarding-ui-locale`, `#setting-ui-locale`)
- Modify: `frontend/scripts/validate-locales.mjs:50–80` (exempt persisted chat quote protocol constants; change `locale === 'en'` Hangul leak check to `locale !== 'ko'`)
- Modify: `frontend/src/main.js`, `frontend/src/pages/aiChatsPage.js`, `frontend/src/pages/dashboardPage.js`, `frontend/src/pages/notesPage.js`, `frontend/src/pages/readingHistoryPage.js`, `frontend/src/aiPanel/chatFormat.js` (replace all UI-display strings listed in `legacy-unmapped-ui.json`; in `chatFormat.js`, keep wire-marker constants unchanged and localize only the broken-image fallback label)
- Modify: `frontend/src/locales/legacy-unmapped-ui.json` (empty to `{}`)
- Modify: `frontend/src/locales/en/*.json`, `frontend/src/locales/ko/*.json`, `frontend/src/locales/developer-context.json` (add keys & descriptions for extracted legacy strings)
- Test: `frontend/tests/i18nPolicy.test.js`, `frontend/tests/chatFormat.test.js`

**Interfaces:**
- Consumes: Task 1's backend `UI_LOCALES` allowlist.
- Produces:
  - `browserLocale()` mapping `ko*` → `'ko'`, `ja*` → `'ja'`, `zh-Hans*`/`zh-CN`/`zh-SG`/bare `zh` → `'zh-Hans'`, `zh-Hant*`/`zh-TW`/`zh-HK`/`zh-MO` → `'en'`, everything else → `'en'`.
  - Clean `legacy-unmapped-ui.json` (`{}`).
  - Note: do NOT add `ja`/`zh-Hans` to `frontend/src/locales/manifest.js` until Task 11 creates the 13-namespace JSON directories, so `validate-locales.mjs` stays green at the end of Task 10!

- [ ] **Step 1: Write failing tests** in `frontend/tests/i18nPolicy.test.js`:
  - Update `browserLocale` test: iterate `navigator.languages` in order and assert `['ja-JP', 'en-US']` → `'ja'`, `['fr-FR', 'ja-JP']` → `'ja'`, `['fr-FR', 'ko-KR']` → `'ko'`, `['zh-CN']` → `'zh-Hans'`, `['zh']` → `'zh-Hans'`, `['zh-TW', 'zh-CN']` → `'en'` (stops at `zh-TW` so Traditional Chinese users are not bumped to Simplified Chinese), `['zh-HK']` → `'en'`, `['de-DE']` → `'en'`.
  - `legacy-unmapped-ui.json is empty`: `assert.deepEqual(JSON.parse(readFileSync(...)), {})`.
- [ ] **Step 2: Run** `node --test tests/i18nPolicy.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Update `browserLocale()` in `i18n.js` (iterate `navigator.languages` in order: `ko` / `ko-*` → `'ko'`; `ja` / `ja-*` → `'ja'`; `zh` / `zh-hans*` / `zh-cn*` / `zh-sg*` → `'zh-Hans'`; `zh-hant*` / `zh-tw*` / `zh-hk*` / `zh-mo*` → `'en'`; after loop return `'en'`).
  - Update `populateLanguageControls` in `main.js` (and initial setup before login/onboarding) to populate `#login-ui-locale`, `#onboarding-ui-locale`, and `#setting-ui-locale` dynamically from `Object.values(UI_LOCALES)` (`option.value = code`, `option.textContent = nativeName`), while keeping static fallback `<option>` elements in `frontend/index.html` synced in Task 11.
  - Replace every display literal from `legacy-unmapped-ui.json` with `t('ns:key', params)` and add matching `en`, `ko`, and `developer-context.json` entries.
  - In `chatFormat.js`, keep `"[인용된 이미지"` and `"[인용된 본문 내용"` wire constants intact, replace the broken-image display label with `t('chat:quote.imageFallback', { page })`, and add an explicit `PROTOCOL_EXEMPTIONS` set for those two exact `src/aiPanel/chatFormat.js` literals in `validate-locales.mjs`.
  - In `validate-locales.mjs` (both the main bundle loop and line 77 `uiSourceMap` loop), reject any Hangul character (`/[가-힣]/`) in any locale where `locale !== 'ko'` (`en/common.json` uses `"Korean"` for `language.ko`, so no exemption is needed).
  - Clear `legacy-unmapped-ui.json` to `{}`.
- [ ] **Step 4: Run** `node scripts/validate-locales.mjs && node --test tests/i18nPolicy.test.js tests/chatFormat.test.js && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** with `refactor(i18n): clear legacy Korean UI strings, update browserLocale, and harden validator`.

---

### Task 11: Ship `ja` and `zh-Hans` 13-Namespace Locale Bundles

**Files:**
- Modify: `frontend/src/locales/manifest.js:1–4` (add `ja` and `zh-Hans`)
- Modify: `frontend/index.html:24–27, 651, 887` (add static `<option value="ja">日本語</option>` and `<option value="zh-Hans">简体中文</option>` fallbacks matching `manifest.js`)
- Create: `frontend/src/locales/ja/{chat,common,dashboard,desktop,errors,library,navigation,onboarding,paper2code,settings,updates,viewer,whiteboard}.json`
- Create: `frontend/src/locales/zh-Hans/{chat,common,dashboard,desktop,errors,library,navigation,onboarding,paper2code,settings,updates,viewer,whiteboard}.json`
- Test: `frontend/tests/i18nPolicy.test.js`, `frontend/scripts/validate-locales.mjs`

**Interfaces:**
- Consumes: Task 10's finalized `en/*.json` (source of truth, ~3,570+ keys) and `developer-context.json`, plus `manifest.js`-driven UI-locale selectors.
- Produces: complete `UI_LOCALES` (`en`, `ko`, `ja`, `zh-Hans`) with 100% key and placeholder parity.

- [ ] **Step 1: Add failing test** in `frontend/tests/i18nPolicy.test.js`:
  - Assert `Object.keys(UI_LOCALES).sort()` equals `['en', 'ja', 'ko', 'zh-Hans']`.
  - Assert `normalizeLocale('ja') === 'ja'`, `normalizeLocale('zh-Hans') === 'zh-Hans'`, `normalizeLocale('zh-TW') === 'en'`, `normalizeLocale('ar') === 'en'`.
  - Assert every locale in `UI_LOCALES` has all 13 namespace JSON files with identical sorted leaf-key arrays and identical `{{placeholder}}` sets matching `en`.
- [ ] **Step 2: Run** `node --test tests/i18nPolicy.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Add `ja: { code: 'ja', nativeName: '日本語', direction: 'ltr', fallback: 'en' }` and `'zh-Hans': { code: 'zh-Hans', nativeName: '简体中文', direction: 'ltr', fallback: 'en' }` to `frontend/src/locales/manifest.js`.
  - Translate all 13 namespaces from `en/*.json` (referencing `developer-context.json` and `ko/*.json` for domain nuance) into natural, idiomatic UI Japanese (`ja`, polite UI register) and Simplified Chinese (`zh-Hans`, Mainland China UI terminology).
    - Keep `EasyPaper`, `Lab Mode`, `Paper2Code`, `Ollama`, `vLLM`, `Tauri`, `PDF`, `LaTeX`, `DOI`, `arXiv`, `OpenAlex`, `A2UI`, keyboard shortcuts (`Ctrl/Cmd+K`), and every `{{placeholder}}` verbatim.
    - Preserve exact key parity including `_one` and `_other` plural keys (e.g., `library:otherMode.general_one` and `_other` carrying the same natural Japanese/Chinese text).
    - Never include raw HTML tags or HTML entities (enforced by `validate-locales.mjs:27`).
- [ ] **Step 4: Run** `node scripts/validate-locales.mjs && node --test tests/i18nPolicy.test.js tests/languagePreferences.test.js && npm run build`. Expected: PASS (`Validated 4 locales, 13 namespaces...`).
- [ ] **Step 5: Final end-to-end verification across Track 1:**
  - Run backend test suite: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest -q -p no:cacheprovider tests/test_languages.py tests/test_jobs_languages.py tests/test_cjk_sentences.py tests/test_translation_quality.py tests/test_multilingual_chat.py tests/test_cross_lingual_retrieval.py tests/test_multilingual_workspace_ai.py tests/test_source_only_mode.py tests/test_pdf_export.py tests/test_evaluate_multilingual_translation.py tests/test_reference_ranking.py tests/test_reference_ranking_api.py tests/test_library_sync.py tests/test_user_data_transfer.py`
  - Run frontend Playwright spec (when browser deps are available): `cd frontend && npx playwright test tests/e2e/source-only-reading.spec.js tests/e2e/classification-upload.spec.js`
  - Verify `git status` leaves no stray `backend/easypaper.db` or temp files.
- [ ] **Step 6: Commit** with `feat(i18n): add Japanese and Simplified Chinese UI locale bundles`.
