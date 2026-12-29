# Track 1: Multilingual Global Readiness & Source-Only Reading Design

## Intent

EasyPaper aims to be an all-in-one global AI research workspace across major research language communities (Korean, English, Japanese, Simplified/Traditional Chinese, Hindi/Bengali, and the full 38-language catalog). Today, core English-paper parsing and translation prompts are already language-neutral, but real non-Korean usage breaks in concrete ways: CJK layout overflow from Korean-only CSS, Indic sentence-boundary validation errors, cross-lingual chat RAG failure, hardcoded Korean prompts and exports, awkward behavior when reading papers in the original language without translation, and UI coverage limited to `ko` and `en`.

This design fixes every structural multilingual gap, adds a first-class Source-Only reading flow for English-speaking and Indian researchers who read papers in English, and expands the UI to Japanese (`ja`) and Simplified Chinese (`zh-Hans`) as the first international UI tier. Existing research workflow integrations (BibTeX, Zotero, Obsidian, Overleaf) are handled separately in Track 2.

## Goals

1. **Script-safe typography, layout, and PDF/Markdown export**:
   - Eliminate CJK overflow/jagged wrapping caused by blanket `word-break: keep-all`.
   - Apply explicit `lang` and `dir="auto"` (or explicit RTL `dir="rtl"` for `ar`/`he`) attributes to translated text, AI responses, summaries, and overlays so browsers pick the right Han glyph variant and text direction.
   - Add script-appropriate font fallbacks for `zh-Hans`, `zh-Hant`, `ja`, and Devanagari/Indic scripts without regressing Korean typography.
   - Fix PDF/Markdown export so labels, filenames, fonts, and embedded LaTeX formulas render cleanly across CJK, Indic, Latin, and RTL languages.
2. **Zero Korean leakage across backend AI services & defaults**:
   - Remove every hardcoded Korean prompt/fallback in Whiteboard Auto-Build, Multi-Paper Compare Chat, Dashboard AI Insights, Reading Recommendations, Knowledge Gaps fallback, General-Mode Overview prefixes/quick actions, citation-validation placeholders, and export headings.
   - Scope per-user cached recommendations and dashboard insights by language so switching languages never serves stale Korean content.
   - Derive initial default `target_language` for new users from their UI/browser locale instead of hardcoding `"ko"`.
3. **Universal sentence segmentation & translation integrity**:
   - Support Indic sentence terminators (`।` U+0964, `॥` U+0965), Arabic question mark (`؟`), Urdu full stop (`۔`), and spaceless CJK punctuation consistently across `chunker.py`, `sentenceBoundaries.js`, and `context_retrieval.py`.
   - Prevent false-positive `TranslationIntegrityError` failures when models localize units or script-native numerals in general-document translations while still preserving exact code, URLs, paths, commands, and numerical values.
4. **Cross-lingual document RAG & multilingual chat triggers**:
   - Enable non-English questions (e.g., Chinese, Japanese, Hindi, Korean) to retrieve relevant passages from English PDFs (and non-space CJK/Indic PDFs) without external embedding APIs or heavy ML dependencies.
   - Extend page-reference regex (`_PAGE_RE`) and visual-question auto-attachment regex (`_VISUAL_QUESTION_RE`) to cover `zh`, `ja`, `hi` alongside `ko` and `en`.
5. **Language-specific academic translation rules & cross-LLM evaluation**:
   - Add targeted, lightweight per-language style guidance to `build_translation_prompt` for `ja` (consistent academic plain form `だ・である`), `zh-Hant` (Taiwan/HK academic terminology rather than Simplified-to-Traditional character substitution), and `hi`/`bn` (preserve established English STEM terminology and ASCII numerals; avoid forced archaic Sanskritization).
   - Provide a repeatable CLI evaluation script (`backend/scripts/evaluate_multilingual_translation.py`) that runs sample academic passages and produces Korean-readable cross-LLM editor critiques so maintainers can verify translation quality in languages they cannot read natively.
6. **First-class Source-Only (Original-Language) reading experience**:
   - When `resolved_source_language == target_lang` or when a user explicitly chooses Source-Only reading, never surface a `409` error or leave an empty translation panel blocking the workspace.
   - Cleanly collapse/hide the translation pane into a centered PDF + hover-overlay reader (figures, tables, equations, reference priority / PR #1012 Related Work sidebar) with quick access to Easy English, Adaptive Briefing, and Evidence-Grounded Chat, while keeping a one-click switcher to enable translation into another language at any time.
7. **UI localization expansion (`ja`, `zh-Hans`) & legacy string cleanup**:
   - Expand `UI_LOCALES` in both backend and frontend to `{"ko", "en", "ja", "zh-Hans"}`.
   - Eliminate remaining hardcoded Korean strings in `frontend/src/locales/legacy-unmapped-ui.json`.
   - Ship complete 13-namespace translation bundles for `ja` and `zh-Hans` with automated key-parity tests and updated `browserLocale()` detection.

## Non-goals

- Adding UI locales beyond `ko`, `en`, `ja`, `zh-Hans` in this track (all 38 document/translation languages remain supported in document settings).
- Re-recording localized demo video/image assets (`frontend/public/update-onboarding/*.webm` and `website/media/*.{mp4,jpg}`) or localizing the marketing landing page (`website/`) beyond `ko`/`en`; `frontend/src/updateOnboarding.js` already falls back to `en` media for `ja`/`zh-Hans`.
- Adding non-Latin author-year citation parsing (`citation_matching.py`) or non-EN/KO bibliography section-heading extraction (`reference_parser.py`) beyond existing support.
- Introducing external embedding services, vector databases, or heavy NLP tokenizers (`jieba`, `mecab`, `sentence-transformers`, `torch`).
- Replacing PDF text extraction/OCR engines (PyMuPDF/Marker/MinerU/Tesseract).
- Implementing BibTeX, Zotero, Obsidian, or Overleaf integrations (Track 2).

## Anti-goals

- **Privacy regression on `local_only` documents**: Cross-lingual query expansion MUST obey `processing_policy.py` and never call an external LLM or API when a document is restricted to `local_only`.
- **Korean UX regression**: Korean reading comfort (`word-break: keep-all`, `Pretendard`/`Noto Serif KR`) and existing cached Korean/English translations must remain intact.
- **Sidecar bloat**: `backend/requirements.txt` must not add large binary or ML packages that break or bloat the Tauri PyInstaller sidecar.
- **Hidden Korean leaks**: Error messages, placeholders, exported filenames, and fallback strings must never leak raw Korean into non-Korean locales.

## Constraints

- **Base revision & branch hygiene**: Originally drafted against `51db46a`; updated on `2026-12-18` against `origin/main` (`17940be`, covering merged PR #1005–#1013 including PR #1012 `orion-gz/related-references`). Because workspace branch `orion-gz/EasyPaper-2` (`d3817af`, merged as PR #1008) is behind `origin/main`, Track 1 implementation must start from a branch created from `origin/main` (`17940be` or later).
- **Lean backend dependencies**: Pure Python + SQLite FTS5 + existing `requirements.txt` packages only.
- **Backward-compatible DB & cache**: Existing SQLite rows, `legacy_translation_cache_suffix`, and user preferences must migrate or fall back cleanly with zero data loss.
- **Cross-deployment parity**: Works identically across local web server, Docker, Tauri desktop app (including remote sync), and Lab Mode.
- **Existing test suite compatibility**: Existing language tests (`backend/tests/test_languages.py`, `test_cjk_sentences.py`, `test_jobs_languages.py`, `frontend/tests/i18nPolicy.test.js`, `languagePreferences.test.js`) and `frontend/scripts/validate-locales.mjs` must be updated only where intentional behavior changes (e.g., expanding `UI_LOCALES` and `browserLocale()`) and must stay green.

## Approaches Considered

1. **Approach A — Full-stack global readiness + `ja`/`zh-Hans` UI (Chosen)**:
   Fixes all multilingual bugs and Korean leaks, adds cross-lingual RAG, language-specific academic prompt rules, Source-Only reading mode, and ships `ja` and `zh-Hans` UI locales together. Chosen because the owner wants EasyPaper positioned immediately as an all-in-one global AI research tool ready for Japanese, Chinese, English, and Indian researchers. Trade-off: larger upfront localization bundle (3,542 keys per locale on `origin/main` `7cb123d`, rising to 3,570 once PR #1012's +38/−10 net +28 keys merge, plus legacy/new keys, × 2 new locales) and ongoing 4-locale maintenance when Track 2 adds new UI strings.
2. **Approach B — Multilingual core + Source-Only mode, keep `ko`/`en` UI only**:
   Same backend/reader fixes without adding `ja`/`zh-Hans` UI bundles yet. Faster to ship and avoids double-translating Track 2 UI later, but leaves an English-UI entry barrier for mainstream Japanese and Chinese users.
3. **Approach C — Bug hotfixes only**:
   Only patches CSS wrapping, Indic punctuation, Korean hardcoding, and PDF export. Rejected because broken cross-lingual RAG and missing Source-Only reading leave the core research loop degraded.

---

## Detailed Design

### 1. Script-Safe Typography, Layout & `lang`/`dir` Attributes (Frontend)

- **Scope `word-break: keep-all` to Korean**:
  - Audit all `word-break: keep-all` rules in `frontend/src/style.css`, `frontend/src/styles/dashboard.css`, `frontend/src/styles/paper2code.css`, `frontend/src/styles/reader-comfort.css`, `frontend/src/styles/guide-stepper.css`, and `frontend/src/styles/update-onboarding.css` (added in PR #1005 on `.update-onboarding-body`).
  - For reading and AI-output containers (`.trans-text`, `.insight-summary-box`, `.insight-keyword-def`, `.message-bubble`, `.figure-preview-ai-body`, `.figure-preview-tooltip-caption`, `.primer-adaptive-content`), default to `word-break: normal; overflow-wrap: break-word;`, and apply `word-break: keep-all;` strictly via `:lang(ko)` selector (e.g., `.trans-text:lang(ko)`).
  - For short UI labels/titles and dialogs (empty states, dashboard summary cards, quick-action chips, `.update-onboarding-body`), replace bare `word-break: keep-all` with `:lang(ko)` scoped `keep-all` plus `overflow-wrap: anywhere` (or `break-word`) so `ja` and `zh-Hans` UI strings wrap naturally.
- **Dynamic `lang` and `dir` on document/AI containers**:
  - Define a helper `applyLanguageAttributes(element, langCode)` in `frontend/src/i18n.js` (or `languagePreferences.js`) that sets `element.lang = langCode` and `element.dir = isRtlLanguage(langCode) ? 'rtl' : 'ltr'` (where RTL codes are `ar`, `he`, `fa`, `ur`; for user-authored/mixed chat bubbles where language is inferred from content, use `dir="auto"`).
  - Apply `applyLanguageAttributes` whenever rendering:
    - Viewer translation pane (`.trans-text`, `.article-translation`) using the active document's `target_lang`.
    - Page summary, vocabulary/keywords, adaptive briefing, chapter summaries, figure/table/equation AI overlays, and reference priority/ranking overlays — including the new Related Work top-10 sidebar, citation hover cards (`frontend/src/referenceRanking.js`, replacing `referenceAnalysis.js`), and Research Graph citation-evaluation cards (`frontend/src/researchGraphController.js`) when aligned with PR #1012 — using the active `target_lang`.
    - Chat bubbles (`.message-bubble`) and rendered A2UI text surfaces (`frontend/src/a2ui/a2uiRenderer.js`) using `dir="auto"` and detected/active language.
- **Script-aware font stack & A2UI SVG width estimation**:
  - Keep `Pretendard` / `Noto Serif KR Variable` for `:lang(ko)` and Latin UI.
  - Add `:lang(ja)`, `:lang(zh-Hans)`, `:lang(zh-Hant)`, `:lang(hi)`, `:lang(bn)` font-family rules for `--font-body` and `--font-reading` using crisp OS/web-safe system stacks (`'Hiragino Sans', 'Yu Gothic UI', 'Noto Sans JP', sans-serif` / `'Hiragino Mincho ProN', 'Yu Mincho', 'Noto Serif JP', serif` for `ja`; `'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif` for `zh-Hans`; `'PingFang TC', 'Microsoft JhengHei', 'Noto Sans TC', sans-serif` for `zh-Hant`; `'Noto Sans Devanagari', 'Kohinoor Devanagari', 'Nirmala UI', sans-serif` with `line-height: 1.95` for `hi`).
  - Update `frontend/src/whiteboard/whiteboardExport.js` canvas font string to append system CJK/Devanagari-capable fallbacks after `Pretendard`.
  - Use fullwidth-aware visual width estimation (counting CJK/fullwidth glyphs at ~1.8–2.0× Latin width rather than raw UTF-16 `.length`) for `ArchitectureDiagram` SVG label truncation, badge width, and PR #1010's 2.5D stack brace-label width in `frontend/src/a2ui/a2uiRenderer.js` and `frontend/src/a2ui/architectureLayout.js` so `ko`/`ja`/`zh` labels do not clip outside SVG boxes.

### 2. Universal Sentence Boundaries & Translation Integrity

- **Shared punctuation rules**:
  - Extend sentence-ending punctuation in BOTH `backend/services/chunker.py` (`split_into_sentences`) and `frontend/src/sentenceBoundaries.js` (`splitIntoSentences`) to include Indic danda `।` (U+0964), double danda `॥` (U+0965), Arabic question mark `؟` (U+061F), and Urdu full stop `۔` (U+06D4):
    - Candidate pattern: `[。！？.!?।॥؟۔]+` with closing quotation/bracket characters preserved.
  - **Reference ranking (`backend/services/reference_ranking.py`, merged in PR #1012)**: PR #1012 removed `reference_analysis.generate_analysis` (and its 2–3 sentence `citation_reason` regex) and replaced it with single-call `reference_ranking.py`, whose `_Explanation.reason` is validated by length only (`min_length=1, max_length=800`) and already scales context windows by UTF-8 bytes (`MAX_INPUT_BYTES = 40_000`). No sentence-count regex patch is needed there; keep `chunker.py`, `sentenceBoundaries.js`, and `context_retrieval.py` updated.
  - Update `backend/services/context_retrieval.py` (`_TRAILING_CITATION_RE` and `validate_evidence_citations` line 458): include `।॥؟۔` and allow zero-or-more spaces after CJK/Indic terminators (`(?<=[.!?])\s+|(?<=[。！？।॥؟۔])\s*`) so numeric-citation verification splits Chinese, Japanese, and Hindi sentences accurately.
- **Script-aware translation integrity checks (`backend/services/translation_quality.py`)**:
  - Keep strict exact-match enforcement for URLs, inline code, shell commands, and file paths.
  - For `_NUMBER_UNIT`:
    - Normalize script-native digits (Devanagari `०-९`, Bengali `০-৯`, Arabic-Indic `٠-٩`) to ASCII `0-9` and normalize fullwidth ASCII digits/percent (`０-９`, `％`) and Indian/Western grouping commas before comparing numerical values.
    - Require the numeric value to be preserved, and treat unit localization (e.g., `50 ms` → `50毫秒` / `50ミリ秒` / `50 मिलीसेकंड`) as valid when the number itself is intact and accompanied by either the original unit or an allowlisted localized unit equivalent (or emit a non-fatal warning rather than hard-failing when only the unit suffix was localized).
  - Replace the hardcoded Korean error message in `assert_translation_integrity` with an English fallback alongside the existing structured `document_task_error_code = "translation_integrity_failed"` so the frontend renders the localized `errors:translation_integrity_failed` string.

### 3. Eliminating All Korean Hardcoding Across Backend Services & Exports

#### Unified Language-Resolution Precedence Contract
Every user-facing output in EasyPaper resolves its language through one consistent rule set (shared backend helper `resolve_output_language` in `backend/services/languages.py`):

1. **Document-scoped AI outputs** (Translation, Adaptive Briefing, Page Summary, Keywords/Vocabulary, Chapter Summaries, Figure/Table/Equation Overlays, Reference Priority Analysis, Paper2Code prose):
   `explicit request target_lang` → `document.preferred_target_language` → `user.target_language` → `user.ui_locale` → `"en"`.
   *(Decided by owner: this precedence holds even when Source-Only mode is enabled on a foreign-language paper—e.g., a `ja` user reading an English paper in Source-Only mode still receives briefings, overlays, and reference priority analysis in `ja`, while an `en` user with `target_language="en"` receives `en`.)*
2. **Workspace / cross-document LLM outputs** (Dashboard AI Insights, Reading Recommendations, AI Auto-Whiteboard prose):
   `explicit request language/target_lang` → `user.target_language` → `user.ui_locale` → `"en"`.
   *(Decided by owner: lets users of all 38 document languages—including `zh-Hant`, `hi`, `de` on an `en` UI—receive dashboard insights, recommendations, and whiteboard analysis in their target language.)*
3. **Deterministic fixed UI strings & export chrome** (Rule-based `Knowledge Gaps`, PDF/MD export section headings & download filenames, `outside_papers_note`, whiteboard deterministic fallback zone titles, error fallbacks):
   `user.ui_locale` (4 UI locales: `ko`, `en`, `ja`, `zh-Hans`, fallback `"en"`).
4. **Interactive Chat** (Single-document, Multi-paper Compare, Page, Graph, Whiteboard):
   Reply in the language of the user's question unless the user explicitly requests another language.

- **Default user language (`backend/services/db.py`, `backend/services/languages.py`, `backend/routers/languages.py`, `frontend/src/main.js`)**:
  - Keep existing SQLite rows untouched for backward compatibility, while returning `{"ui_locale": None, "default_source_language": "auto", "target_language": None, "default_reading_mode": "bilingual"}` when a new user has no saved row yet.
  - **First-launch language derivation *(builder/architect call)***: Separate 4-locale UI detection (`browserLocale()`) from 38-language document target detection (`browserTargetLanguage()`). `browserTargetLanguage()` matches `navigator.languages` against all 38 `DOCUMENT_LANGUAGE_CODES` (e.g., `zh-TW`/`zh-HK`/`zh-Hant` → `zh-Hant`, `zh-CN`/`zh-SG`/`zh-Hans`/`zh` → `zh-Hans`, `hi-IN` → `hi`, `bn-IN` → `bn`, `pt-BR` → `pt-BR`, `de-DE` → `de`, `en-*` → `en`, fallback `"en"`), so Taiwan/HK, Indian, and European users never get clamped to the 4 UI locales on first launch.
- **AI Auto-Whiteboard & Synthesis Note (`backend/services/whiteboard_ai_builder.py`, `backend/services/whiteboards.py`, `backend/routers/whiteboards.py`, `frontend/src/pages/whiteboardPage.js`)**:
  - Update `whiteboardPage.js` (auto-build candidates, auto-build stream, and `streamSynthesizeNoteAPI`) to send the user's `target_language` (not `ui_locale` or `getLocale() === 'en' ? 'en' : 'ko'`) as `language` (with backend fallback via Rule 2 above).
  - Replace all `is_ko = language != "en"` branches in `whiteboard_ai_builder.py` and the `language == "ko"` binary branch in `whiteboards.py:stream_whiteboard_synthesis` with `services.languages.normalize_document_language` + `language_name(lang)`.
  - Prompt instructs the LLM: `"Write all titles, zone names, paper notes, matrix cells, and synthesis insights in clear, academic {target_name} ({target_lang}) (preserve standard English technical terms)."`
  - Provide a localized label table (`ko`, `en`, `ja`, `zh-Hans`, fallback `en`) for deterministic structural fallback headings (default zone title, Core Research Papers, Recommended External Papers, Comparison Matrix, Synthesis & Follow-up Questions, metadata labels).
- **Multi-Paper Compare Chat (`backend/routers/chat.py`)**:
  - Rewrite the compare system prompt in language-neutral English matching `document_policy.build_assistant_prompt`: label papers `"Paper 1"`, `"Paper 2"`, and instruct `"Reply in the language used by the user's question unless the user requests another language; when answering in a non-English language, keep standard English technical terms in parentheses where helpful."`
  - Also replace the hardcoded Korean evidence/context wrappers inside `chat_compare_stream` — including `compare_evidence` quotes added by PR #1011 (`[논문 {idx}: {title[:80]}]`), `paper_blocks` headers (`===== 논문 {idx}: {title} =====`), `titles_list` (`- 논문 {number}: {title}` + excluded-paper note), and truncation marker (`[이하 본문 생략]`) — with neutral English (`Paper {idx}`, `[remaining text omitted]`) so Korean is not injected into either the main prompt or ephemeral A2UI skill calls.
- **Page / Graph / Whiteboard Chat System Prompts & Skill Harness (`backend/routers/chat.py`, `backend/services/outside_papers.py`, `backend/services/skill_harness.py`, `backend/services/skill_registry.py`, `backend/skills/a2ui/SKILL.md`)**:
  - Rewrite `_PAGE_PROMPTS`, `page_system_prompt`, `_GRAPH_RULES`, `GRAPH_SYSTEM_PROMPT`, `WHITEBOARD_SYSTEM_PROMPT`, and `PAPER_LIST_RULE` in language-neutral English, instructing the model to reply in the user's question language (`Reply in the same language as the user's question...`).
  - Update `chat_stream`'s hardcoded `or "ko"` fallbacks for chapter summary lookup and `build_document_profile` (lines ~561, ~665 on `origin/main`) to call `resolve_output_language`.
  - **PR #1011 Skill Harness & A2UI alignment**:
    - Preserve `skills_catalog` and `skills_catalog_version` CLI catch-up propagation in `stream_chat` (`backend/services/llm_client.py`).
    - In `_EPHEMERAL_A2UI_CLOSING_DIRECTIVE` (`skill_harness.py`) and `render_a2ui_skill_prompt` / `backend/skills/a2ui/SKILL.md`, explicitly instruct the model to write all user-facing widget titles, node/axis labels, captions, and text in the language of `[Assistant Answer]` (or `[User Question]`), preventing English drift caused by English `SKILL.md` examples and English `[Supporting Evidence]`.
    - When a user triggers bare `/a2ui` with no prompt text (causing `parse_slash_skill_prefix` to substitute the English `BARE_SKILL_DEFAULT_PROMPT`), append or pass an explicit target-language directive resolved via `resolve_output_language` (`document.preferred_target_language` → `user.target_language` → `user.ui_locale` → `"en"`) so non-English users do not receive English replies/widgets.
  - Update `outside_papers_note` to accept `ui_locale` (`ko`, `en`, `ja`, `zh-Hans`, fallback `en`) instead of `korean: bool`, localizing the header and `"not found on OpenAlex"` note accordingly.
- **Reference Ranking defaults & `None` guard (PR #1012 alignment: `backend/services/reference_ranking.py`, `backend/routers/library.py`, `frontend/src/library.js`)**:
  - Update `reference_ranking.stored_rankings` (which reads `db_get_language_settings(username)['target_language']` directly) to use `resolve_output_language` so a new user's `target_language=None` never produces a `v1_None` cache suffix.
  - Resolve omitted `target_lang` via `resolve_output_language` (instead of defaulting to `"ko"`) on `GET/POST /library/{doc_id}/reference-ranking`, `GET/POST /library/{doc_id}/references/{ref_key}/analysis`, and `ReferenceRankingRequest`.
  - Replace the hardcoded Korean error string `'참고문헌 목록 조회 실패'` added in `frontend/src/library.js` with `parseApiError` / `t()`.
- **Dashboard AI Insights, Reading Recommendations & Knowledge Gaps (`backend/services/llm_client.py`, `backend/services/knowledge_graph.py`, `backend/routers/library.py` / `workspace.py`)**:
  - Resolve `target_lang` via Rule 2 (`user.target_language` → `user.ui_locale` → `"en"`) and `ui_locale` via Rule 3 (`user.ui_locale` → `"en"`). Pass `target_lang` into `generate_reading_recommendations`, `generate_dashboard_insights`, `get_reading_recommendations`, `get_cached_reading_recommendations`, `get_ai_insights`, and `get_dashboard_summary`; pass `ui_locale` into `get_knowledge_gaps`.
  - Replace `"in Korean"` in both LLM prompts with `f"in {language_name(target_lang)} ({target_lang})"`.
  - Include `target_lang` in `app_meta` cache keys: `reading_recommendations:{username}:{target_lang}` and `ai_insights:{username}:research:{target_lang}`.
  - Return localized messages keyed by `ui_locale` (`ko`, `en`, `ja`, `zh-Hans`, fallback `en`) plus structured `params` for `get_knowledge_gaps` so the dashboard never displays Korean fallback strings to non-Korean users.
- **Citation-validation inline placeholders (`backend/services/context_retrieval.py`)**:
  - Replace hardcoded `"[제공된 근거에서 확인되지 않은 페이지 인용 제거]"` and `"[제공되지 않은 근거 ID 제거]"` with language-neutral markers (`[unverified page citation removed]` / `[unverified citation removed]`, or localized per `ui_locale` while preserving `verification` metadata for frontend badges).
- **General-mode overview & quick actions (`backend/services/primer.py`, `backend/services/document_policy.py`)**:
  - Stop concatenating hardcoded Korean labels (`"예상 독자: "`, `"주의: "`, `"핵심 지표·결론: "`, `"{action}을 문서 근거와 함께 설명해 주세요."`) in `primer.py`. Store structured fields or localize prefixes cleanly via `target_lang` (with `en` fallback) and translate `quick_actions` via frontend `documentUiCopy.js` / i18n keys rather than backend Korean tuples.
- **PDF & Markdown Exports (`backend/services/pdf_export.py`, `backend/services/translation_job.py`, `backend/routers/library.py`, `frontend/src/main.js`)**:
  - Pass `target_lang` and `ui_locale` into `generate_annotated_pdf`, `generate_article_pdf`, `_save_page_md`, and `_build_full_md`.
  - Replace `_HANGUL_RE = re.compile(r"[가-힣]")` in `pdf_export.py` with `_NON_MATHTEXT_SCRIPT_RE` covering CJK Unified Ideographs, Hiragana, Katakana, Hangul, Devanagari, Bengali, Arabic, Hebrew, Thai, etc. so matplotlib mathtext never produces tofu squares when a translation puts target-language text inside `\text{...}` formulas; fall back cleanly to HTML text rendering.
  - Replace hardcoded `_KOREAN_TEXTBOX_FONT = "korea"` with HTML-based `insert_htmlbox` (using MuPDF's built-in Noto/CJK/script fallback via `fitz.Story` / `insert_htmlbox`) and set `dir="rtl"` on exported translation HTML when `target_lang` is RTL.
  - Localize export headings (`Memos`, `Page N`, `(No translation)`, `EasyPaper Translation`) and download filename suffix per `ui_locale` (`ko`/`en`/`ja`/`zh-Hans`, fallback `en`, removing hardcoded `_번역_주석.pdf` in both `routers/library.py` and `frontend/src/main.js`).

### 4. Cross-Lingual Document RAG & Multilingual Chat Triggers

- **Unicode & CJK-capable lexical retrieval (`backend/services/context_retrieval.py`)**:
  - Replace `_TOKEN_RE = re.compile(r"[A-Za-z0-9가-힣_]{2,}")` with Unicode-aware tokenization:
    - Extract Latin/Cyrillic/Greek/Devanagari/Bengali/Arabic/Hangul word tokens (`[\p{L}\p{M}\p{N}_]{2,}` using Python stdlib `unicodedata` category scanning or explicit Unicode ranges since stdlib `re` lacks `\p{L}`).
    - For spaceless CJK scripts (Han/Hiragana/Katakana/Thai), generate overlapping character bigrams (2-grams) so lexical scoring works on Chinese and Japanese text even though SQLite FTS5 `unicode61` cannot segment unspaced CJK.
  - **Dual-source retrieval for translated documents (zero extra LLM cost when cached)**:
    - When `retrieve_context` runs for a document and the user's question contains non-Latin script while the PDF's `detected_source_language == "en"` (or `source_lang != question_script`), also score the document's cached page translations (loaded from `translations` table for the document's `preferred_target_language`) using the Unicode/CJK-bigram lexical scorer. Map the top-matching translated page numbers back to the corresponding original English `all_chunks` so the LLM ALWAYS receives verbatim original English `[E:ev_...]` evidence blocks!
  - **Lightweight query-to-source keyword expansion (when translations are absent or yield sparse matches)**:
    - If FTS5 + translated-page lexical search returns fewer than 2 hits and the question language differs from the document's `detected_source_language`, run a single fast, bounded keyword-translation call (using the active `chat` provider with `effort="low"`, max ~60 tokens, strict prompt returning 3–8 English/source-language search keywords as comma-separated terms) and re-query FTS5 with those expanded source keywords.
    - **Privacy rule**: Because it reuses the user's configured `chat` provider (which already passes `ensure_processing_allowed(doc, "chat")`), `local_only` documents strictly use local Ollama/vLLM or skip expansion if no local model is configured—zero external leakage.
    - Record the strategy in `ContextResult.strategy` (e.g., `fts5+translated-page+page-proximity` or `fts5+query-expansion+page-proximity`).
- **Multilingual page & visual triggers**:
  - Extend `_PAGE_RE` in `context_retrieval.py` to recognize Chinese (`第\s*(\d+)\s*页`, `(\d+)\s*页`), Japanese (`(\d+)\s*ページ`, `第\s*(\d+)\s*ページ`), and Hindi (`पृष्ठ\s*(\d+)`, `पेज\s*(\d+)`), in addition to `page|pages|p.|페이지`.
  - Extend `_VISUAL_QUESTION_RE` in `backend/routers/chat.py` to recognize Chinese (`图|表|公式|图表|这一页|本页`), Japanese (`図|表|数式|グラフ|このページ`), and Hindi (`चित्र|तालिका|समीकरण|ग्राफ|इस पृष्ठ`) so vision-capable models automatically receive the current page image regardless of question language.
  - Extend `match_chapter_request` in `backend/services/chapter_summaries.py` to recognize `第N章` (Chinese/Japanese) and `अध्याय N` (Hindi) alongside `Chapter N` and `제N장`, and extend the chapter-summary intent trigger in `backend/routers/chat.py` (line ~553, currently `요약|설명|정리|summari[sz]e|explain`) to match Chinese (`总结|概括|解释|说明`), Japanese (`要約|説明|まとめ`), and Hindi (`सारांश|समझा`).

### 5. Language-Specific Academic Translation Rules & Evaluation Harness

- **Targeted language rules in `build_translation_prompt` (`backend/services/llm_client.py`)**:
  - Add a clean `_LANGUAGE_SPECIFIC_RULES: dict[str, str]` map injected only when `target_lang` matches and `style == "academic"` (or for script rules, across all styles):
    - `ja`: `"Use consistent Japanese academic plain style (だ・である調) throughout; do not mix です・ます調. Keep established English technical terms and model/dataset names consistent with the glossary."`
    - `zh-Hant`: `"Use Traditional Chinese academic terminology standard in Taiwan/Hong Kong (e.g., 演算法, 網路, 資訊, 強健性) rather than character-converting Mainland Simplified terms."`
    - `hi`: `"Write natural academic Hindi while preserving established English STEM/CS technical terms (transliterated or in original English where researchers normally keep them); avoid forced archaic Sanskrit neologisms. Keep ASCII Arabic numerals (0-9) and standard SI/engineering units."`
    - `bn`: `"Write natural academic Bengali while preserving established English STEM technical terms, ASCII numerals (0-9), and standard units."`
  - Keep `build_translation_prompt` deterministic and unit-tested (`backend/tests/test_languages.py`).
- **Cross-LLM Multilingual Translation Evaluation Script (`backend/scripts/evaluate_multilingual_translation.py`)**:
  - Follows the same pattern as `backend/scripts/evaluate_reference_analysis.py`.
  - Ships with 3–5 compact, domain-diverse English academic fixture excerpts (ML/CS with math + citations, biomedicine with units/tables, systems with code/commands).
  - Runs `build_translation_prompt` through the configured translation provider for `zh-Hans`, `zh-Hant`, `ja`, and `hi`, verifies structural invariants (`[S0]` alignment preservation, LaTeX balance, integrity checks, sentence-split roundtrip), and optionally runs a second judge prompt requesting a structured Korean report of naturalness, register consistency, terminology fidelity, and mistranslations.

### 6. First-Class Source-Only (Original-Language) Reading Flow

- **Server-Synced State & Auto-Translation Suppression *(builder/architect call)***:
  - Persist Source-Only preferences server-side so they stay consistent across web, Lab Mode, and Tauri remote two-way sync (`library_sync.py`):
    - Global user default: `user_language_settings.default_reading_mode TEXT NOT NULL DEFAULT 'bilingual'` (values: `'bilingual' | 'source_only'`), exposed via `GET/PUT /api/settings/language`.
    - Per-document override: `documents.metadata["reading_mode"]` (`'bilingual' | 'source_only' | None`; `None` inherits automatic detection + user global default), updated via `PATCH /api/library/{doc_id}/languages` and merged cleanly under `library_sync.py`'s existing metadata sync.
  - Effective reading mode resolution: `'source_only'` if per-document `reading_mode == 'source_only'`, OR (`reading_mode is None` and (`user.default_reading_mode == 'source_only'` or `resolved_source_language == target_lang`)); otherwise `'bilingual'`.
  - When effective reading mode is `'source_only'`, **suppress BOTH** upload/classification auto-translation (`parse_job.py:start_processing_after_classification`) and scroll-triggered `translatePage()` calls in the viewer so zero LLM tokens are spent translating pages the user opted to read in the original language.
- **Backend behavior**:
  - Keep `409 same_source_and_target_language` on explicit `GET /translate/{session_id}/{page_num}` and `POST /jobs/translate` calls so API contracts stay honest and prevent wasted LLM translation calls.
  - Expose `effective_reading_mode: "source_only" | "bilingual"` and `reading_mode_override: "source_only" | "bilingual" | None` in document/session payloads.
  - Ensure Adaptive Briefing, Figure/Table/Equation Overlays, Reference Priority Analysis / Related Work top-10 ranking & sidebar (PR #1012), Easy English, and Document Chat all work seamlessly without requiring any translation cache to exist, using the unified document-scoped language precedence (Section 3 Rule 1: `target_language` is preserved unless `source_lang == target_lang`).
  - Trigger Research Graph / structured paper tag sync cleanly for Source-Only research documents after parse/classification finishes (currently `translation_job.py` only triggers eager tag+graph sync upon full translation completion, leaving non-translated papers to wait for lazy Research Graph visits).
  - **PR #1008 classification-in-library alignment**: Because AI-classified uploads now confirm inside the library and stay there without opening a document tab (and offer a *Later* button leaving `classification_status == "pending"`), both auto-translation suppression and eager tag/graph sync must happen in `parse_job.py:start_processing_after_classification` independent of whether a document tab is open; when postponed (*Later*), both stay gated until confirmation, and Source-Only pane collapse runs once the document tab finishes the confirmation gate modal.
- **Frontend PDF & HTML Article UX (`frontend/src/main.js`, `frontend/src/articleViewer.js`, `frontend/src/easyEnglish.js`, `frontend/src/styles/viewer-minimal.css`)**:
  - **PDF Viewer (decided by owner)**:
    - When effective reading mode is `'source_only'`, automatically collapse the right companion pane (`.trans-page-block` via `.collapse-translation`) without showing any error banner or empty translation placeholder, center/expand the PDF + hover overlays comfortably, and display a subtle toolbar toggle (`Original mode · Translate` / `원문 모드 · 번역 켜기`) plus quick toolbar buttons for **Easy English** (when source is `en`), **Page Summary**, and **Keywords**.
    - Clicking **Easy English**, **Page Summary**, or **Keywords** while in Source-Only mode **re-expands `.trans-page-block` directly onto that requested tab** so existing `easyEnglish.js` sentence hover/alignment works natively without building a second layout surface. When `resolved_source_language == target_lang`, hide/disable the empty Translation tab inside the expanded pane and show a compact target-language switcher (`Translate to another language…`). Closing/collapsing the companion pane returns smoothly to centered Source-Only PDF view.
    - Switching to a different target language or toggling back to Bilingual mode persists the per-document override and expands the Translation tab.
  - **HTML Article Viewer *(builder/architect call)***:
    - Apply the same Source-Only contract in `frontend/src/articleViewer.js`: collapse `.article-translation` into a centered single-column reading layout and suppress automatic translation polling; clicking Easy English / Summary / Keywords re-expands the companion column directly on that tab.

### 7. UI Localization Expansion (`ja`, `zh-Hans`) & Legacy Cleanup

- **Supported UI Locales**:
  - Expand `UI_LOCALES` in `backend/services/languages.py` and `frontend/src/locales/manifest.js` to:
    - `en` (`English`, `ltr`)
    - `ko` (`한국어`, `ltr`)
    - `ja` (`日本語`, `ltr`)
    - `zh-Hans` (`简体中文`, `ltr`)
  - **Locale normalization & `zh-Hant` fallback *(builder/architect call)***:
    - Backend `normalize_ui_locale()` (`backend/services/languages.py`): strict case-insensitive allowlist matching only `{"ko", "en", "ja", "zh-Hans"}` (e.g., `"zh-hans"` / `"zh_hans"` → `"zh-Hans"`), rejecting unsupported locales (`zh-TW`, `zh-Hant`, `ar`, etc.) with HTTP 400 `unsupported_ui_locale` to preserve the existing strict API validation contract.
    - Frontend `browserLocale()` (`frontend/src/i18n.js`): map `ko*` → `ko`, `ja*` → `ja`, `zh-Hans*`/`zh-CN`/`zh-SG`/bare `zh` → `zh-Hans`, and map `zh-Hant*`/`zh-TW`/`zh-HK`/`zh-MO` (and all other languages) → `en` (avoiding serving Simplified Chinese UI to Traditional Chinese users while `browserTargetLanguage()` still defaults their translation target to `zh-Hant`; users can manually switch UI to `zh-Hans` in Settings anytime).
- **Legacy Unmapped UI Cleanup & Persisted Chat Quote Markers *(builder/architect call)***:
  - Replace all UI-display inline Korean strings tracked in `frontend/src/locales/legacy-unmapped-ui.json` (`main.js`, `aiChatsPage.js`, `dashboardPage.js`, `notesPage.js`, `readingHistoryPage.js`) with proper `t('namespace:key')` calls across all 4 locales.
  - For `frontend/src/aiPanel/chatFormat.js`'s two persisted wire/DB protocol markers (`"[인용된 이미지"`, `"[인용된 본문 내용"`), **preserve the existing wire format** for strict mixed-version Tauri↔remote server sync compatibility (`library_sync.py`, `routers/chat.py:_QUOTE_IMAGE_MARKER_RE`, `services/conversations.py`). Keep `_QUOTE_IMAGE_MARKER_RE` matching against `raw_question` / `latest_msg.content` (including `is_user_text_msg` in PR #1011's slash-skill parsing and quoted-image saving), localize only the broken-image fallback display label via `t('chat:...')`, normalize those Korean wrapper markers to neutral English (`[Quoted text]` / `[Quoted image]`) server-side right before constructing `history_messages` for `stream_chat` (across single, compare, graph, and page chat) **and** in `SkillRunContext.user_question` before calling `run_post_answer_skill`, and explicitly exempt the two protocol constants in `frontend/scripts/validate-locales.mjs` so `legacy-unmapped-ui.json` is cleanly emptied.
- **Static UI-Locale Selectors (`frontend/index.html`)**:
  - Update the three static UI-locale `<select>` controls (`#login-ui-locale`, `#onboarding-ui-locale`, `#setting-ui-locale`) to include `日本語` (`ja`) and `简体中文` (`zh-Hans`) options (or populate them dynamically from `UI_LOCALES`).
- **13-Namespace Bundles for `ja` & `zh-Hans` & Validator Rules**:
  - Create `frontend/src/locales/ja/*.json` and `frontend/src/locales/zh-Hans/*.json` for all 13 namespaces (`chat`, `common`, `dashboard`, `desktop`, `errors`, `library`, `navigation`, `onboarding`, `paper2code`, `settings`, `updates`, `viewer`, `whiteboard`), maintaining exact key-set parity (including matching `_one`/`_other` plural keys such as `library:otherMode.{general,research}_{one,other}` required by `validate-locales.mjs` alongside `ko`) and identical interpolation placeholders (`{{var}}`) with `en/*.json` (3,542 keys on `origin/main` `7cb123d`, plus +28 net keys → 3,570 if PR #1012 is merged first).
  - Update `frontend/scripts/validate-locales.mjs` (line 77, currently `locale === 'en'`) so leaked-Hangul checks run across **all non-`ko` locales** (`locale !== 'ko'`), catching stray Korean inside `ja` and `zh-Hans` bundles too.
  - Add a Node test in `frontend/tests/i18nPolicy.test.js` asserting:
    1. Every locale in `UI_LOCALES` has all 13 namespace files.
    2. Exact leaf-key parity and identical `{{placeholder}}` sets across `en`, `ko`, `ja`, and `zh-Hans`.
    3. Zero remaining entries in `legacy-unmapped-ui.json` (and `validate-locales.mjs` passing cleanly, including `developer-context.json` coverage for any newly extracted keys).

---

## Testing Strategy

- **Backend (`pytest`)**:
  - Sentence segmentation (and `reference_analysis` if PR #1012 is not yet merged) tests for Hindi (`।`), Bengali (`।`), Arabic (`؟`), Chinese (`。`), Japanese (`。`).
  - `translation_quality.py` tests for Devanagari numerals, fullwidth digits, localized time/size units, and strict URL/code preservation.
  - Prompt-builder tests asserting language-specific rules (`ja`, `zh-Hant`, `hi`, `bn`) and zero Korean leakage in compare chat (including `compare_evidence` quotes and headers), page/graph/whiteboard chat, ephemeral A2UI skill prompt (`_EPHEMERAL_A2UI_CLOSING_DIRECTIVE` / `render_a2ui_skill_prompt`), bare `/a2ui` fallback with non-English user, quote-marker normalization in both `history_messages` and `SkillRunContext.user_question`, whiteboard auto-build, dashboard insights, reading recommendations, and general-mode overview.
  - `reference_ranking` tests (once PR #1012 is merged): `stored_rankings` resolves `target_language=None` without `v1_None`, and ranking endpoints resolve omitted `target_lang` via `resolve_output_language`.
  - Cross-lingual RAG tests: CJK bigram retrieval, translated-page back-mapping to original English `[E:ev_...]` evidence IDs, query expansion on sparse hits, `local_only` privacy enforcement, and multilingual `_PAGE_RE`/`_VISUAL_QUESTION_RE`/chapter-summary intent trigger.
  - PDF/MD export tests: CJK/Devanagari/RTL HTML export, non-Latin `\text{...}` formula fallback without tofu, localized headings & filenames.
  - Source-Only mode tests: `effective_reading_mode == "source_only"`, eager graph/tag sync without translation after classification confirmation in library (and gated when `classification_status == "pending"`), and briefing/figure/reference ranking working without translation cache.
  - `UI_LOCALES` API tests accepting `ja` and `zh-Hans` and rejecting unsupported tags with 400.
- **Frontend (`node --test` / Playwright)**:
  - `i18nPolicy.test.js` & `validate-locales.mjs`: 4-locale bundle key & placeholder parity (including `_one`/`_other`), no Hangul leaks in `en`/`ja`/`zh-Hans`, `browserLocale()` + `browserTargetLanguage()` mapping, and zero legacy unmapped UI entries.
  - `architectureLayout.test.js` / `a2uiRenderer`: fullwidth CJK label width estimation & truncation prevent clipping in `ArchitectureDiagram` nodes, badges, and 2.5D stack braces.
  - Layout/CSS unit or e2e checks verifying `lang`/`dir` attributes on `.trans-text`, Related Work sidebar/hover cards (PR #1012), and CJK wrapping behavior without horizontal overflow (including `.update-onboarding-body`).
  - Source-Only viewer flow test verifying automatic pane collapse and one-click translation switcher when `source_lang == target_lang`, including opening a document postponed with *Later* after confirming classification.

## Left to the Builder

- Exact regex construction for Unicode word + CJK bigram extraction in `context_retrieval.py` (within pure Python stdlib).
- Exact visual styling of the Source-Only toolbar pill and Easy English quick trigger within existing viewer toolbar conventions.
- Internal helper decomposition for localized label dictionaries in `whiteboard_ai_builder.py`, `pdf_export.py`, and `knowledge_graph.py`.
- Exact sample academic excerpts chosen for `evaluate_multilingual_translation.py`.
