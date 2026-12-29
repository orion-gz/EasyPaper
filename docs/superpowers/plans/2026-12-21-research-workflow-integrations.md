# Track 2: Research Workflow Integrations (BibTeX, Zotero Full Sync, Obsidian, Overleaf) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect EasyPaper seamlessly to BibTeX/RIS/CSL-JSON, Overleaf, Obsidian, Zotero Web API v3 (full bidirectional delta sync with conflict resolution), and Zotero 7 Local HTTP API (`127.0.0.1:23119`) without adding external backend dependencies or breaking `local_only` privacy, `library_sync.py`, or 4-locale UI parity.

**Architecture:**
- Build a pure-Python bibliography & format engine (`bibtex.py`, `bibliography.py`, `obsidian_export.py`) backed by `documents.metadata["bibliography"]`, freeform `documents.metadata["user_tags"]`, document-level `documents.metadata["external_notes"]`, and a PDF-first `pending_imports` queue table.
- Implement Zotero Web API v3 (`zotero_client.py`, `zotero_sync.py`) and read-only Zotero 7 Local HTTP API (`zotero_local.py`) with strict `SecretStore` credential isolation, single-authority remote-desktop gating (`app.state.desktop_connections` + `RemoteGateway` offline 409 guards), personal-first push routing (group libraries pull-only by default), non-destructive secondary collection preservation, and managed child note (`easypaper-sync`) 3-way conflict resolution.
- Surface 1-click Overleaf citation tools, DOI/arXiv/BibTeX/ZIP import, Pending PDFs drawer, freeform `user_tags`, Notes page Document Notes, Obsidian export, and Settings → Integrations → Zotero + Conflict Resolver UI across all 4 UI locales (`en`, `ko`, `ja`, `zh-Hans`).

**Tech Stack:** Python 3.8+, FastAPI, SQLite, `httpx`, `cryptography`, `keyring`, `beautifulsoup4`, Pydantic v2, vanilla JS (ESM), i18next, `pytest`, `node --test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-research-workflow-integrations-design.md`

## Global Constraints

- **Base revision:** Start from a fresh branch created from `origin/main` (`4ed0627`, includes merged Track 1 PR #1014): `git fetch origin main && git checkout -b feat/research-workflow-integrations origin/main`, carrying the finalized Track 2 spec and plan.
- **No new backend dependencies:** Zero new entries in `backend/requirements.txt` (pure Python stdlib + existing `httpx`, `cryptography`, `keyring`, `pydantic`, `fastapi`, `beautifulsoup4` only).
- **Privacy (`local_only`):** Documents with `processing_policy == "local_only"` MUST NEVER be pushed to Zotero Web API, queried against OpenAlex, or used for external OA PDF fetches. Outbound Zotero sync silently excludes them and increments `"excluded_local_only"`.
- **Single-authority sync & offline isolation:** When `app.state.desktop_connections.config["enabled"] == True` (or `username.startswith("offline-")`), disable local Zotero background polling and return HTTP 409 `zotero_delegated_to_remote` on local sync mutations. `RemoteGateway` offline `document_change` guard returns HTTP 409 for all Track 2 document/bibliography/tag/note/Zotero mutations.
- **SSRF isolation:** `backend/services/web_import.py` stays global-IP-only. `zotero_local.py` hardcodes `http://127.0.0.1:23119/api/users/0`, sets `follow_redirects=False`, rejects user-supplied URLs, and returns HTTP 403 `zotero_local_unavailable_remote` whenever `is_local_instance(app, request)` is `False` (including Lab Mode).
- **Secret isolation:** Zotero API keys live exclusively in `SecretStore` (`services/ssh_connections.py:secrets`) under key `f"zotero:{username}"` (`{"api_key": ...}`) and are never stored in SQLite, `data_transfer.py` archives, `library_sync.py` snapshots, or logs.
- **Schema compatibility:** `document_folders` stays 1-folder-per-document (`doc_id PRIMARY KEY`); `documents` stays PDF/article-only (metadata-only imports go into `pending_imports`); `paper_tags` closed Knowledge Graph ontology stays unchanged (freeform tags live in `documents.metadata["user_tags"]`).
- **Group library & deletion safety defaults:** Group libraries are pull-only unless `allow_group_folder_push == 1` (and only for already-linked group items); personal library wins cross-library deduplication; `remote_delete_policy` defaults to `'trash'`; `local_delete_policy` defaults to `'unlink_only'`; `sync_auto_tags` and `push_ai_tags` default to `0`.
- **4-Locale UI parity:** All new UI keys and error codes must exist across `en`, `ko`, `ja`, and `zh-Hans` + `developer-context.json`, passing `frontend/scripts/validate-locales.mjs` (zero Hangul outside `ko` and `onboarding:sampleKo`, zero HTML, matching `{{placeholder}}` sets, `_one`/`_other` plural parity, zero unscoped `word-break: keep-all`).
- **Test runners:**
  - Backend: `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest -q -p no:cacheprovider <tests>` (delete `backend/easypaper.db` if created).
  - Frontend unit: `cd frontend && npm run test:unit` (or `node --test <tests>`).
  - Frontend locale & build: `cd frontend && node scripts/validate-locales.mjs && npm run build`.
  - Frontend E2E: `cd frontend && npx playwright test <specs>`.

## Review Focus

- A Zotero item belonging to 3 Zotero collections (`["COL_A", "COL_B", "COL_C"]`) pulled into EasyPaper's single-folder model, then moved or edited in EasyPaper and pushed back, must keep `COL_B` and `COL_C` in its Zotero `collections` array (never silently stripping secondary collections). Pinned in Task 6.
- A `local_only` document placed inside a Zotero-linked folder or selected for related-references `.bib` export must never trigger any outbound OpenAlex, OA PDF, or Zotero Web API request, while local Obsidian `.md`/`.zip` export and local BibTeX serialization must still succeed. Pinned in Task 3, Task 4, and Task 6.
- An offline `.zip` citation bundle containing path traversal entries (`../../etc/passwd`), a PDF over `MAX_PDF_BYTES`, or >200 entries must be rejected cleanly with HTTP 400 before writing any file or DB row. Pinned in Task 3.
- A paper present in BOTH a user's personal Zotero library and a connected Group Library must link to `user:<id>` (never duplicated or overwritten by `group:<id>`), and newly created local EasyPaper papers/folders must never push to a Group Library even when `group_ids` is configured. Pinned in Task 6.
- Resolving a `note_edit` conflict with `keep_remote` must update `documents.metadata["external_notes"]` without mutating or deleting PDF page-anchored `memos` or `annotations`, and `keep_both` must preserve the remote version both in an unlinked Zotero note and in `external_notes` before pushing EasyPaper's managed note. Pinned in Task 6.

---

### Task 1: Pure-Python BibTeX, RIS & CSL-JSON Parser and Serializer

**Files:**
- Create: `backend/services/bibtex.py`
- Test: `backend/tests/test_bibtex.py`

**Interfaces:**
- Consumes: Python stdlib only (`re`, `json`, `unicodedata`).
- Produces in `backend/services/bibtex.py`:
  - `STANDARD_ENTRY_TYPES = frozenset({"article", "inproceedings", "incollection", "book", "phdthesis", "mastersthesis", "techreport", "misc"})`
  - `parse_bibtex(text: str) -> list[dict]` (returns normalized bibliography dicts: `citekey`, `entry_type`, `title`, `authors: list[str]`, `year: int | None`, `venue`, `booktitle`, `journal`, `volume`, `issue`, `pages`, `publisher`, `doi`, `arxiv_id`, `url`, `tags: list[str]`, `files: list[dict]`, `note: str | None`)
  - `parse_bibtex_file_field(value: str) -> list[dict]` (parses Zotero/JabRef `desc:path:mime;...` escaped entries into `[{"description", "path", "mime"}]`)
  - `serialize_bibtex(entries: list[dict]) -> str`
  - `serialize_ris(entries: list[dict]) -> str`
  - `serialize_csl_json(entries: list[dict]) -> list[dict]`
  - `parse_csl_json(data: list[dict] | str) -> list[dict]`

- [ ] **Step 1: Write failing tests** in `backend/tests/test_bibtex.py`:
  - `test_parse_bibtex_nested_braces_strings_concat_and_diacritics`: parses `@string{nips = "Advances in Neural Information Processing Systems"}`, `@preamble{...}`, `@comment{...}`, `@inproceedings{vaswani2017, title={{Attention} Is All You Need}, author={Vaswani, Ashish and M{\"u}ller, Jos{\'e}}, booktitle=nips # " (NeurIPS)", year=2017, pages={5998--6008}, doi={10.48550/arXiv.1706.03762}, keywords={transformers, attention}, file={Full Text:files/12/vaswani.pdf:application/pdf}}` — asserts exact unescaped authors `["Ashish Vaswani", "José Müller"]`, concatenated `booktitle`, normalized `pages`, `doi`, `arxiv_id == "1706.03762"`, `tags == ["transformers", "attention"]`, and parsed `files[0]["path"] == "files/12/vaswani.pdf"`.
  - `test_bibtex_roundtrip_escapes_special_chars_and_preserves_acronyms`: serializes entries with `%`, `&`, `_`, uppercase acronyms (`LLM`, `GPT-4`) and re-parses identically.
  - `test_ris_and_csl_json_roundtrip`: verifies `serialize_ris` emits `TY  - CONF` / `AU  -` / `TI  -` / `PY  -` / `DO  -` / `ER  -` and `parse_csl_json(serialize_csl_json(entries))` preserves title, authors, year, DOI, venue, and `citekey`.
- [ ] **Step 2: Run** `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest -q -p no:cacheprovider tests/test_bibtex.py`. Expected: FAIL (`ModuleNotFoundError`).
- [ ] **Step 3: Implement** `backend/services/bibtex.py`:
  - Recursive-descent BibTeX tokenizer handling balanced `{...}`, quoted `"..."` with `\"` escapes, bare numbers/identifiers, `#` concatenation, `@string` expansion, `@comment`/`@preamble` skip, common LaTeX accents (`\"`, `\'`, `` \` ``, `\^`, `\~`, `\c{}`, `\o`, `\ss`, `\aa`, `--`/`---`), author splitting on top-level ` and ` with `"Last, First"` → `"First Last"` normalization.
  - Canonical serializers for BibTeX, RIS (`TY`/`TI`/`AU`/`PY`/`JO`/`T2`/`VL`/`IS`/`SP`/`EP`/`PB`/`DO`/`UR`/`KW`/`ER`), and CSL-JSON (`id`, `type`, `title`, `author: [{family, given}]`, `issued: {"date-parts": [[year]]}`, `container-title`, `volume`, `issue`, `page`, `publisher`, `DOI`, `URL`).
- [ ] **Step 4: Run** pytest on `tests/test_bibtex.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(bib): add pure-Python BibTeX, RIS, and CSL-JSON parser and serializer`.

---

### Task 2: Rich Bibliography Core, SQLite Schema, Freeform Tags/Notes & Offline Guards

**Files:**
- Modify: `backend/services/reference_linker.py:205-300` (`resolve_paper_metadata`)
- Create: `backend/services/bibliography.py`
- Modify: `backend/services/db.py` (4 new tables + CRUD helpers)
- Modify: `backend/services/data_transfer.py` (add `pending_imports` to `USER_TABLES` + `OPTIONAL_TABLES`; ensure Zotero tables/secrets are excluded)
- Modify: `backend/services/desktop_connection.py:118-130` (`RemoteGateway` offline `document_change` guard)
- Modify: `backend/main.py:130-140` (`app.state.desktop_connections = desktop_connections`)
- Test: `backend/tests/test_bibliography_core.py` (create), `backend/tests/test_db_service.py`, `backend/tests/test_user_data_transfer.py`, `backend/tests/test_desktop_connection.py`

**Interfaces:**
- Consumes: `backend/services/bibtex.py` (Task 1), `backend/services/db.py`, `backend/services/reference_linker.py`.
- Produces in `backend/services/reference_linker.py`:
  - `async def resolve_paper_metadata(title: str, *, doi: str | None = None, arxiv_id: str | None = None) -> Optional[dict]` returning backward-compatible keys (`venue`, `doi`, `arxiv_id`, `citation_count`) PLUS `title`, `authors`, `year`, `volume`, `issue`, `pages`, `publisher`, `entry_type`, `booktitle`, `journal`, `url`, `oa_pdf_url` (transient; stripped before persisting if not needed), `source: "openalex"`.
- Produces in `backend/services/bibliography.py`:
  - `generate_citekey(bib: dict, existing_keys: set[str]) -> str` (deterministic `{surname}{year}{keyword}` with `b`..`z`, then `_2`, `_3` collision suffixes)
  - `normalize_bibliography(raw: dict, *, fallback_title: str = "", existing_keys: set[str] | None = None, keep_locked_citekey: str | None = None) -> dict`
  - `find_matching_document(docs: list[dict], bib: dict) -> Optional[dict]` (strict `DOI → arXiv ID → normalized title + year` matching)
  - `normalize_user_tags(tags: list[str]) -> list[str]` (stripped, case-preserving deduplicated, max 64 chars, max 100 tags)
  - `normalize_external_notes(notes: list[dict]) -> list[dict]` (`id`, `source`, `title`, `content_md`, `zotero_key`, `updated_at`)
  - `extract_identifier(raw: str) -> dict` (parses raw DOI, `https://doi.org/...`, `arXiv:2305.10403v2`, `2305.10403`, `https://arxiv.org/abs/...` into `{"doi": ..., "arxiv_id": ...}`)
  - `async def resolve_identifier_metadata(identifier: str) -> Optional[dict]` (OpenAlex lookup + arXiv Atom XML fallback via stdlib `xml.etree.ElementTree`)
- Produces in `backend/services/db.py`:
  - Tables: `pending_imports`, `zotero_connections`, `zotero_links`, `zotero_conflicts` (exact columns from spec Section 4, including `allow_group_folder_push`, `sync_auto_tags`, `push_ai_tags`).
  - CRUD functions: `db_create_pending_import`, `db_list_pending_imports`, `db_get_pending_import`, `db_update_pending_import`, `db_delete_pending_import`; `db_get_zotero_connection`, `db_upsert_zotero_connection`, `db_delete_zotero_connection`, `db_list_enabled_zotero_connections`; `db_get_zotero_link_by_local`, `db_get_zotero_link_by_remote`, `db_list_zotero_links`, `db_upsert_zotero_link`, `db_delete_zotero_link`; `db_create_zotero_conflict`, `db_list_zotero_conflicts`, `db_get_zotero_conflict`, `db_resolve_zotero_conflict`.

- [ ] **Step 1: Write failing tests** in `backend/tests/test_bibliography_core.py`:
  - `test_generate_citekey_deterministic_and_collision_suffixes`: `vaswani2017attention`, then `vaswani2017attentionb`, ..., `vaswani2017attentionz`, `vaswani2017attention_2`; handles non-ASCII surnames (`Müller` → `muller`), stopwords (`The`, `A`, `On`), missing author/year fallbacks.
  - `test_find_matching_document_precedence`: DOI match beats title mismatch; arXiv versioned ID (`1706.03762v5` vs `1706.03762`) matches; normalized title + year matches; mismatched year does not falsely match.
  - `test_extract_identifier_and_openalex_fields`: parses DOI URLs, bare DOIs, arXiv URLs/IDs; mocks OpenAlex response and asserts `resolve_paper_metadata` populates `authors`, `year`, `volume`, `issue`, `pages`, `publisher`, `entry_type`, `oa_pdf_url` while keeping `venue`/`doi`/`arxiv_id`/`citation_count`.
  - `test_normalize_user_tags_and_external_notes`: trims, deduplicates case-insensitively while preserving first casing, enforces 64-char / 100-tag caps, validates `external_notes` schema.
  - `test_db_schema_tables_and_crud_roundtrip`: verifies all 4 new tables exist after `init_db()`, CRUD round-trips work, `zotero_links` enforces both `UNIQUE` constraints, and `data_transfer.py` exports `pending_imports` without touching `zotero_*` tables or secrets.
  - `test_remote_gateway_offline_blocks_track2_mutations`: verifies `RemoteGateway` offline mode returns HTTP 409 for `POST /api/library/import-identifier`, `PATCH /api/library/doc1/bibliography`, `PUT /api/library/doc1/user-tags`, `PUT /api/library/doc1/external-notes`, `POST /api/zotero/sync`.
- [ ] **Step 2: Run** pytest on `tests/test_bibliography_core.py`. Expected: FAIL.
- [ ] **Step 3: Implement** changes in `reference_linker.py`, `bibliography.py`, `db.py`, `data_transfer.py`, `desktop_connection.py`, and `main.py`:
  - In `data_transfer.py`, add `'pending_imports'` to `USER_TABLES` and `OPTIONAL_TABLES` (leaving `zotero_*` excluded from `TABLES` and `OFFLINE_USER_TABLES` so `pending_imports` is backed up & server-owned in `library_sync.py`, while Zotero state/secrets never enter archives or offline snapshots).
  - In `desktop_connection.py` `RemoteGateway` offline `document_change` check, block non-GET mutations to `/api/library/import-identifier`, `/api/library/import-citations`, `/api/library/pending-imports*`, `/api/library/{doc_id}/(bibliography|user-tags|external-notes)`, and `/api/zotero/*` with HTTP 409.
  - In `main.py`, attach `app.state.desktop_connections = desktop_connections` so `zotero_local.is_remote_desktop_client(app)` and `zotero_sync` can inspect desktop connection state cleanly.
- [ ] **Step 4: Run** pytest on `tests/test_bibliography_core.py tests/test_db_service.py tests/test_user_data_transfer.py tests/test_library_sync.py tests/test_desktop_connection.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(bib): add bibliography core, user_tags/external_notes helpers, and Zotero/pending_imports schema`.

---

### Task 3: Bibliography, Identifier Import, Citation Import/Export & Pending PDFs Router

**Files:**
- Create: `backend/routers/bibliography.py`
- Modify: `backend/main.py` (register `bibliography.router`)
- Modify: `backend/routers/library.py:1578-1610` (preserve `citekey_locked` & merged structured fields in `GET /library/{doc_id}/bibliography`)
- Test: `backend/tests/test_bibliography_api.py` (create)

**Interfaces:**
- Consumes: `bibtex.py` (Task 1), `bibliography.py` + `db.py` (Task 2), `web_import.fetch_url`, `processing_policy.has_local_only`, `reference_ranking.stored_rankings` / `reference_parser`, existing upload ingestion helpers (`routers/upload.py` / `services/parse_job.py`).
- Produces API routes (all under `/api` with `Depends(get_current_user)` and strict `require_owned_document` ownership):
  - `GET /api/library/{doc_id}/citation?format=bibtex|ris|csl-json`
  - `POST /api/library/export-citations` (`{doc_ids?, folder_id?, scope?, format}`)
  - `GET /api/library/{doc_id}/related-references/export?format=bibtex`
  - `PATCH /api/library/{doc_id}/bibliography` (sets `citekey_locked=True` when `citekey` is supplied; validates collision among user's owned research docs)
  - `PUT /api/library/{doc_id}/user-tags` (`{"tags": list[str]}`)
  - `PUT /api/library/{doc_id}/external-notes` (`{"notes": list[dict]}`)
  - `POST /api/library/import-identifier` (`{"identifier", "folder_id"?, "document_mode": "research"}`) → returns `{status: "imported"|"duplicate"|"pending_pdf", doc_id?, pending_import_id?, bibliography}`
  - `POST /api/library/import-citations` (multipart `file` `.bib`/`.json`/`.zip`, optional `folder_id`, `fetch_oa_pdfs: bool = False`) → enforces strict zip-slip check (`PurePosixPath` no `..`/absolute), `MAX_PDF_BYTES` per PDF, `200 MB` total archive cap, `200` max entries per batch; returns `{imported, enriched, pending_pdfs, skipped, errors}`
  - `GET /api/library/pending-imports`, `POST /api/library/pending-imports/{pending_id}/attach-pdf` (multipart PDF upload), `POST /api/library/pending-imports/{pending_id}/fetch-oa`, `DELETE /api/library/pending-imports/{pending_id}`.
- Produces reusable ingestion helper in `backend/services/bibliography.py`:
  - `async def ingest_pdf_with_bibliography(username: str, pdf_bytes: bytes, filename: str, bib: dict, *, folder_id: str | None = None, user_tags: list[str] | None = None, external_notes: list[dict] | None = None, document_mode: str = "research") -> dict` (shared by DOI import, ZIP import, Pending PDF attach, Zotero Web sync, and Zotero 7 Local import; writes PDF cleanly into library storage, registers DB row with `classification_status="confirmed"`, `document_type="research_paper"`, attaches `bibliography`/`user_tags`/`external_notes`/`folder_id`, and schedules `parse_job` honoring Source-Only mode!).

- [ ] **Step 1: Write failing tests** in `backend/tests/test_bibliography_api.py`:
  - `test_citation_export_single_multi_folder_and_all`: verifies BibTeX, RIS, CSL-JSON outputs and user isolation (cannot export another user's doc).
  - `test_patch_bibliography_locks_citekey_and_rejects_duplicate`: editing `citekey` sets `citekey_locked=True`; duplicate citekey on another owned doc returns 409; `GET /library/{doc_id}/bibliography?refresh=true` preserves locked `citekey`.
  - `test_user_tags_and_external_notes_endpoints`: persists `metadata["user_tags"]` without touching `metadata["paper_tags"]` or `categories`, persists `metadata["external_notes"]`.
  - `test_related_references_bibtex_export_respects_local_only`: `local_only` doc exports BibTeX from linked library docs + parsed reference text with **zero** OpenAlex HTTP calls.
  - `test_import_identifier_downloads_oa_pdf_or_queues_pending`: mocked OpenAlex + `web_import.fetch_url` imports PDF (with confirmed research classification & bibliography), deduplicates on repeat call, and creates `pending_imports` row when no OA PDF is available.
  - `test_import_citations_bib_csl_and_offline_zip_with_pdf_matching`: `.bib` enriches existing match & queues unmatched; `.zip` matches Zotero `file={...:files/1/paper.pdf:...}` entry and ingests PDF directly; rejects zip-slip (`../../evil.pdf`), oversized PDF (`> MAX_PDF_BYTES`), oversized archive (`> 200 MB`), and `> 200` entries with HTTP 400 before writing anything!
  - `test_pending_imports_attach_pdf_and_retry_oa`: attaching PDF promotes `pending_imports` row into `documents` (carrying `bibliography`, `user_tags`, `external_notes`, `folder_id`) and deletes the pending row; `DELETE` removes it.
- [ ] **Step 2: Run** pytest on `tests/test_bibliography_api.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `ingest_pdf_with_bibliography` in `services/bibliography.py`, `routers/bibliography.py`, `routers/library.py` merge guard, and register router in `backend/main.py`.
- [ ] **Step 4: Run** pytest on `tests/test_bibliography_api.py tests/test_reference_ranking_api.py tests/test_source_only_mode.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(bib): add bibliography, identifier/citation import-export, and pending PDFs API`.

---

### Task 4: Obsidian Markdown & Vault ZIP Export

**Files:**
- Create: `backend/services/obsidian_export.py`
- Modify: `backend/routers/bibliography.py` (add Obsidian endpoints)
- Test: `backend/tests/test_obsidian_export.py` (create)

**Interfaces:**
- Consumes: `bibtex.serialize_bibtex` (Task 1), `languages.resolve_output_language` (Track 1), `db.py` (`annotations`, `memos`, `page_insights` briefing, `paper_concepts`, `paper_edges`, `folders`, `document_folders`, `translations`).
- Produces in `backend/services/obsidian_export.py`:
  - `sanitize_obsidian_filename(name: str) -> str`
  - `compute_vault_filenames(docs: list[dict]) -> dict[str, str]` (pre-computes collision-free `.md` basenames per `doc_id` before rendering so every `[[wikilink]]` matches the exact exported filename!)
  - `render_paper_markdown(doc: dict, *, annotations: dict, memos: dict, briefing: dict | None, concepts: list[str], linked_docs: list[dict], filename_map: dict[str, str] | None = None, include_translation: bool = False, translations: dict[int, str] | None = None, ui_locale: str = "en") -> tuple[str, str]`
  - `export_obsidian_zip(username: str, doc_ids: list[str], *, preserve_folders: bool = True, include_bibtex: bool = True, include_translation: bool = False, ui_locale: str = "en") -> bytes`
- Produces endpoints in `backend/routers/bibliography.py`:
  - `POST /api/library/{doc_id}/export-obsidian` (`{"include_translation": false, "ui_locale": null}`) → `.md` download
  - `POST /api/library/export-obsidian` (`{"doc_ids"?, "folder_id"?, "scope"?, "preserve_folders": true, "include_bibtex": true, "include_translation": false, "ui_locale": null}`) → `.zip` download

- [ ] **Step 1: Write failing tests** in `backend/tests/test_obsidian_export.py`:
  - `test_render_paper_markdown_frontmatter_tags_callouts_notes_and_wikilinks`: verifies YAML escaping (titles with `:`, `"`, `#`), combined deduplicated `tags` (`user_tags` + `categories`), Overview section, Highlights rendered as `> [!quote] Page N` callouts, Memos with anchored quotes, Document Notes from `metadata["external_notes"]`, and `[[target_file|Target Title]]` wikilinks.
  - `test_obsidian_zip_preserves_folders_dedupes_filenames_and_bundles_bibtex`: two colliding citekeys get distinct filenames and `[[wikilinks]]` point to the exact deduplicated names; nested folders (`parent_id`) map to ZIP subdirectories; `references.bib` is included when `include_bibtex=True`; localized headings follow `ui_locale` (`en`/`ko`/`ja`/`zh-Hans`).
  - `test_obsidian_export_works_for_local_only_docs_with_zero_network`: `local_only` document exports cleanly via both `.md` and `.zip` endpoints with zero outbound HTTP calls.
- [ ] **Step 2: Run** pytest on `tests/test_obsidian_export.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `backend/services/obsidian_export.py` and wire the two endpoints in `backend/routers/bibliography.py`.
- [ ] **Step 4: Run** pytest on `tests/test_obsidian_export.py tests/test_bibliography_api.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(obsidian): add Obsidian Markdown and vault ZIP export`.

---

### Task 5: Zotero Web API v3 Client & Zotero 7 Local HTTP API Client

**Files:**
- Create: `backend/services/zotero_client.py`
- Create: `backend/services/zotero_local.py`
- Test: `backend/tests/test_zotero_client.py` (create), `backend/tests/test_zotero_local.py` (create)

**Interfaces:**
- Consumes: `httpx`, `config.MAX_FILE_SIZE_MB`, `services.lab`, `services.desktop_connection` (`app.state.desktop_connections`).
- Produces in `backend/services/zotero_client.py`:
  - `ZoteroAPIError`, `ZoteroRateLimitError(backoff_seconds: int)`, `ZoteroPreconditionError` (HTTP 412)
  - `class ZoteroWebClient(api_key: str, *, client: httpx.AsyncClient | None = None)`:
    - Hardcoded base `https://api.zotero.org`, headers `Zotero-API-Version: 3`, `Zotero-API-Key: <key>` (never logged, custom `__repr__` redacting key).
    - `verify_key() -> dict` (`GET /keys/current` returning `userID`, `username`, `access`)
    - `list_groups(user_id: str) -> list[dict]` (`GET /users/{user_id}/groups`)
    - `fetch_collections(library_prefix: str, *, since: int = 0) -> tuple[list[dict], int, bool]` (handles pagination `start`/`limit=100`, returns `(items, last_modified_version, not_modified)`)
    - `fetch_items(library_prefix: str, *, since: int = 0, item_type: str | None = None) -> tuple[list[dict], int, bool]`
    - `fetch_deleted(library_prefix: str, *, since: int = 0) -> tuple[dict, int]`
    - `write_collections(library_prefix: str, payload: list[dict]) -> dict` (chunks into batches of max 50)
    - `write_items(library_prefix: str, payload: list[dict]) -> dict` (chunks into batches of max 50)
    - `patch_item(library_prefix: str, key: str, payload: dict, *, version: int) -> int` (sends `If-Unmodified-Since-Version`, raises `ZoteroPreconditionError` on 412)
    - `download_attachment_pdf(library_prefix: str, item_key: str, *, max_bytes: int) -> bytes` (streaming size guard)
    - Every response inspects `Backoff` and `Retry-After` headers and exposes `last_backoff_seconds: int`.
- Produces in `backend/services/zotero_local.py`:
  - `ZOTERO_LOCAL_BASE_URL = "http://127.0.0.1:23119/api/users/0"` (hardcoded; never accepts user URL)
  - `is_remote_desktop_client(app) -> bool`
  - `is_local_instance(app, request=None) -> bool` (`True` iff local desktop without remote connection enabled OR non-Lab-Mode loopback server)
  - `class ZoteroLocalClient(*, client: httpx.AsyncClient | None = None)`: `follow_redirects=False`, connect timeout `1.5s`, read timeout `30s`; `check_status()`, `list_collections()`, `fetch_items(collection_keys=None)`, `fetch_item_children(item_key)`, `download_attachment_pdf(item_key, max_bytes=...)`.

- [ ] **Step 1: Write failing tests** in `backend/tests/test_zotero_client.py` and `backend/tests/test_zotero_local.py`:
  - `test_zotero_web_client_pagination_304_batching_412_and_backoff`: mocks `httpx.MockTransport` for 2-page `Total-Results: 150` fetch, `304 Not Modified`, 65-item batch write split into `50 + 15`, `412` raising `ZoteroPreconditionError`, `429` + `Retry-After: 30` / `Backoff: 15` parsing, streaming file size cap rejection, and asserting `api_key` never appears in `repr(client)` or exception messages.
  - `test_zotero_local_guard_and_redirect_rejection`: `is_local_instance` returns `False` when Lab Mode enabled, when remote desktop connection enabled, or when non-loopback host; `ZoteroLocalClient` rejects HTTP 302 redirect (`follow_redirects=False`), parses collections/items/PDF streams, and enforces `max_bytes`.
- [ ] **Step 2: Run** pytest on `tests/test_zotero_client.py tests/test_zotero_local.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `backend/services/zotero_client.py` and `backend/services/zotero_local.py`.
- [ ] **Step 4: Run** pytest on `tests/test_zotero_client.py tests/test_zotero_local.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(zotero): add Zotero Web API v3 and read-only Zotero 7 Local API clients`.

---

### Task 6: Zotero Bidirectional Delta Sync Engine & Conflict Resolver

**Files:**
- Create: `backend/services/zotero_sync.py`
- Test: `backend/tests/test_zotero_sync.py` (create)

**Interfaces:**
- Consumes: `zotero_client.py`, `zotero_local.py` (Task 5), `bibliography.py` (`normalize_bibliography`, `find_matching_document`, `ingest_pdf_with_bibliography`, `normalize_user_tags`, `normalize_external_notes`) (Tasks 2–3), `db.py` (Task 2), `ssh_connections.secrets`, `processing_policy.has_local_only`, `web_import.fetch_url`.
- Produces in `backend/services/zotero_sync.py`:
  - `MANAGED_NOTE_TAG = "easypaper-sync"`
  - `MANAGED_NOTE_HEADER_FMT = "<!-- easypaper-note:v1 doc={doc_id} -->"`
  - `zotero_item_to_bibliography(zotero_data: dict) -> dict` and `bibliography_to_zotero_item(bib: dict, *, tags: list[dict], collections: list[str]) -> dict`
  - `render_managed_child_note(doc: dict, *, annotations: dict, memos: dict, briefing: dict | None) -> tuple[str, str]` returning `(html, sha256_hash)`
  - `html_note_to_markdown(html: str) -> str` (uses `beautifulsoup4` to sanitize and extract clean Markdown/text for `external_notes`)
  - `async def sync_user_library(username: str, *, app=None, dry_run: bool = False, force: bool = False, web_client=None, local_client=None) -> dict` returning `{pulled, pushed, merged, pending_pdfs, conflicts_opened, excluded_local_only, errors}`
  - `async def resolve_zotero_conflict(username: str, conflict_id: str, resolution: Literal["keep_local", "keep_remote", "keep_both"], *, web_client=None) -> dict`
  - `async def import_from_zotero_local(username: str, *, collection_keys: list[str] | None = None, fetch_pdfs: bool = True, local_client=None) -> dict` (records `zotero_links` so later Web API pairing deduplicates immediately!)

- [ ] **Step 1: Write failing tests** in `backend/tests/test_zotero_sync.py`:
  - `test_pull_incremental_collections_hierarchy_and_304_noop`: pulls nested collections (`parentCollection` → `folders.parent_id`), pulls items with `since=`, skips work on `304`.
  - `test_three_way_merge_disjoint_fields_and_same_field_conflict`: remote-only applies (respecting `citekey_locked`); local-only pushes; disjoint edits (`year` local + `venue` remote) auto-merge & push; overlapping edit on `title` creates `zotero_conflicts(conflict_kind='field_edit')` without mutating either side; HTTP `412` on push aborts item push cleanly.
  - `test_multi_collection_secondary_keys_preserved_on_push`: Zotero item in `["COL_A", "COL_B", "COL_C"]` maps to `COL_A`'s EasyPaper folder and stores `["COL_B", "COL_C"]` in `base_snapshot_json["secondary_collection_keys"]`; moving doc to `COL_D`'s folder pushes `["COL_D", "COL_B", "COL_C"]` (never drops `COL_B`/`COL_C`!).
  - `test_personal_library_wins_dedup_and_group_libraries_pull_only_by_default`: same DOI in `user:1` and `group:99` links to `user:1`; new EasyPaper doc/folder pushes ONLY to `user:1`; group-linked item skips push when `allow_group_folder_push == 0` and pushes only when `allow_group_folder_push == 1`.
  - `test_tags_opt_in_toggles_and_closed_ontology_untouched`: Zotero `type=1` auto-tags ignored when `sync_auto_tags=0` and pulled into `user_tags` when `1`; EasyPaper `paper_tags`/`categories` omitted on push when `push_ai_tags=0` and included when `1`; `paper_tags` ontology never altered by Zotero pull.
  - `test_managed_child_note_external_notes_and_note_edit_resolutions`: hand-written Zotero notes import into `metadata["external_notes"]` and are never overwritten; `note_edit` conflict resolved with `keep_remote` updates `external_notes` while leaving PDF `memos`/`annotations` intact; `keep_both` creates an unlinked Zotero note copy + saves to `external_notes` + pushes managed note.
  - `test_deletion_policies_local_only_exclusion_and_single_authority`: `remote_delete_policy` (`trash` vs `unlink_only` vs `edit_vs_remote_delete`), `local_delete_policy` (`unlink_only` default vs `mirror_trash`), `local_only` doc strictly excluded (`excluded_local_only == 1`, zero outbound Zotero calls), remote-connected desktop / `offline-*` user rejected with 409, `429`/`Backoff` persisted in `backoff_until`, Lab Mode cross-user isolation verified.
  - `test_local_zotero_import_registers_links_for_later_web_pairing`: importing via `import_from_zotero_local` ingests PDF, notes, tags, and `zotero_links` so a subsequent Web API sync matches by `zotero_key` with zero duplicates.
- [ ] **Step 2: Run** pytest on `tests/test_zotero_sync.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `backend/services/zotero_sync.py` (with per-user `asyncio.Lock` registry and clean modular helpers for pull/diff/push/conflict resolution).
- [ ] **Step 4: Run** pytest on `tests/test_zotero_sync.py tests/test_zotero_client.py tests/test_zotero_local.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(zotero): implement bidirectional delta sync engine, multi-collection preservation, and conflict resolver`.

---

### Task 7: Zotero API Router & Background Periodic Scheduler

**Files:**
- Create: `backend/routers/zotero.py`
- Modify: `backend/main.py` (register `zotero.router` and start/cancel 60s background Zotero scheduler task in `lifespan`)
- Test: `backend/tests/test_zotero_api.py` (create)

**Interfaces:**
- Consumes: `zotero_client.py`, `zotero_local.py`, `zotero_sync.py`, `db.py`, `ssh_connections.secrets`.
- Produces API routes under `/api/zotero` (`Depends(get_current_user)`):
  - `GET /api/zotero/connection` (returns connection config + `has_api_key: bool` + `credential_storage: secrets.availability()` + `local_api_available: bool` + `delegated_to_remote: bool` — NEVER returns `api_key`)
  - `PUT /api/zotero/connection` (validates `auto_sync_interval_min` in `0` or `5..1440`, deletion policies, toggles; stores `api_key` in `secrets.put(f"zotero:{current_user}", {"api_key": key}, persist=body.save_credentials)` when provided)
  - `DELETE /api/zotero/connection` (deletes `SecretStore` key + DB connection row; optional `unlink: bool = False`)
  - `POST /api/zotero/test` (verifies API key via `ZoteroWebClient.verify_key()`, returns `user_id`, `username`, `groups`)
  - `GET /api/zotero/groups` (lists user's accessible Zotero groups)
  - `POST /api/zotero/sync` (`{"dry_run": false, "force": false}` → runs `sync_user_library`)
  - `GET /api/zotero/conflicts`, `POST /api/zotero/conflicts/{conflict_id}/resolve`
  - `GET /api/zotero/local/status`, `GET /api/zotero/local/collections`, `POST /api/zotero/local/import` (strictly guarded by `is_local_instance(request.app, request)` → 403 `zotero_local_unavailable_remote`).
- Produces scheduler in `backend/services/zotero_sync.py`:
  - `async def run_zotero_scheduler_tick(app) -> int` (testable single tick; called every 60s by `zotero_scheduler_loop(app)` in `main.py` lifespan).

- [ ] **Step 1: Write failing tests** in `backend/tests/test_zotero_api.py`:
  - `test_connection_lifecycle_never_leaks_api_key_and_isolates_lab_users`: `PUT` stores key via `SecretStore`, `GET` returns `has_api_key=True` without key text, another user cannot see/sync/resolve conflicts (404/empty).
  - `test_local_endpoints_return_403_when_lab_or_remote_enabled`: verifies HTTP 403 `zotero_local_unavailable_remote` on `/api/zotero/local/status` and `/import` when not local.
  - `test_remote_desktop_returns_409_on_sync_and_skips_scheduler_tick`: when `app.state.desktop_connections.config["enabled"] = True`, `POST /api/zotero/sync` returns 409 `zotero_delegated_to_remote` and `run_zotero_scheduler_tick` skips syncing.
  - `test_scheduler_tick_respects_interval_and_backoff`: due enabled connection triggers sync; connection within `auto_sync_interval_min` or active `backoff_until` or `offline-*` username is skipped.
- [ ] **Step 2: Run** pytest on `tests/test_zotero_api.py`. Expected: FAIL.
- [ ] **Step 3: Implement** `backend/routers/zotero.py`, `run_zotero_scheduler_tick` / `zotero_scheduler_loop`, and wire into `backend/main.py`.
- [ ] **Step 4: Run** pytest on `tests/test_zotero_api.py tests/test_zotero_sync.py`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(zotero): add Zotero REST API endpoints and background sync scheduler`.

---

### Task 8: Frontend Citation/Overleaf Actions, DOI/BibTeX Import & Pending PDFs UX

**Files:**
- Create: `frontend/src/bibliographyApi.js` (API wrappers for bibliography, citation export/import, pending PDFs, user tags, external notes, Obsidian export)
- Create: `frontend/src/citationCopy.js` (pure helpers: `formatCiteCommand(keys)`, `copyTextWithFeedback`, Overleaf dropdown/button builders, bibliography edit modal)
- Modify: `frontend/src/libraryRowMenu.js` (wire Copy BibTeX / Copy `\cite{}` menu actions cleanly)
- Modify: `frontend/src/referenceRanking.js` (add 1-click Copy BibTeX & Copy `\cite{}` to Related Work sidebar cards and hover cards, plus Download `references.bib` button)
- Modify: `frontend/src/main.js` & `frontend/index.html` (library detail bibliography editor, multi-select bulk Copy `\cite{k1,k2}` & Export `.bib`/`.ris`/CSL-JSON, viewer export menu citation items, Add Document modal DOI/arXiv/BibTeX/ZIP tab, Pending PDFs badge & drawer)
- Test: `frontend/tests/citationCopy.test.js` (create), `frontend/tests/e2e/research-workflows.spec.js` (create)

**Interfaces:**
- Consumes: Task 3 backend APIs; Track 1 `t(...)` i18n and `parseApiError`.
- Produces in `frontend/src/citationCopy.js`:
  - `formatCiteCommand(citekeys: readonly string[]) -> string` (deduplicates, strips empty, outputs `\cite{k1}` or `\cite{k1,k2}`)
  - `extractDownloadFilename(contentDisposition: string | null, fallback: string) -> string` (RFC 5987 `filename*=UTF-8''...` support)

- [ ] **Step 1: Write failing tests** in `frontend/tests/citationCopy.test.js`:
  - `formatCiteCommand` formats single key, multi-key comma-joined, deduplicates, returns `""` on empty input.
  - `extractDownloadFilename` decodes UTF-8 RFC 5987 and quoted ASCII filenames safely.
- [ ] **Step 2: Run** `cd frontend && node --test tests/citationCopy.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `bibliographyApi.js`, `citationCopy.js`, and wire Overleaf copy, bibliography editor, DOI/arXiv/BibTeX/ZIP import tab, and Pending PDFs drawer in `libraryRowMenu.js`, `referenceRanking.js`, `main.js`, and `index.html`. Add temporary `en`/`ko`/`ja`/`zh-Hans` keys + `developer-context.json` entries (keeping `validate-locales.mjs` green at every task!).
- [ ] **Step 4: Run** `cd frontend && node --test tests/citationCopy.test.js && node scripts/validate-locales.mjs && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(ui): add Overleaf citation copy, DOI/BibTeX import, bibliography editor, and Pending PDFs drawer`.

---

### Task 9: Frontend Freeform `user_tags`, Notes Page Document Notes & Obsidian Export UX

**Files:**
- Modify: `frontend/src/main.js` (Library `user_tags` chips + inline tag add/remove + tag filter alongside ontology `categories`; Library/Viewer Obsidian `.md` & vault `.zip` export modal with preserve-folders / include-BibTeX / include-translation toggles)
- Modify: `frontend/src/pages/notesPage.js` (add dedicated "Document Notes" section rendering & editing `doc.metadata.external_notes` without touching `page_<N>` numeric memo parsing)
- Modify: `frontend/index.html` (Obsidian vault export modal markup + tag chip filter container)
- Test: `frontend/tests/notesPageExternalNotes.test.js` (create)

**Interfaces:**
- Consumes: Task 3 (`PUT /api/library/{doc_id}/user-tags`, `PUT /api/library/{doc_id}/external-notes`), Task 4 (`POST /api/library/{doc_id}/export-obsidian`, `POST /api/library/export-obsidian`), Task 8 (`bibliographyApi.js`).

- [ ] **Step 1: Write failing tests** in `frontend/tests/notesPageExternalNotes.test.js`:
  - Verifies `external_notes` entries render independently of `page_<N>` memos (even when a paper has 0 page memos), preserve `source`/`title`/`content_md`, and serialize updates cleanly.
- [ ] **Step 2: Run** `cd frontend && node --test tests/notesPageExternalNotes.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `user_tags` chips/filtering, Notes page Document Notes editor, and Obsidian single/vault export UI (keeping all 4 locales + `developer-context.json` synced and no unscoped `word-break: keep-all`).
- [ ] **Step 4: Run** `cd frontend && node --test tests/notesPageExternalNotes.test.js && node scripts/validate-locales.mjs && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(ui): add freeform user_tags, Document Notes panel, and Obsidian vault export UI`.

---

### Task 10: Frontend Zotero Settings, Zotero 7 Local Import & Conflict Resolution UI

**Files:**
- Create: `frontend/src/zoteroSettings.js` (Settings → Integrations → Zotero controller, Zotero 7 Local API selective collection import panel, and side-by-side Conflict Resolver modal)
- Modify: `frontend/index.html` (Settings → Integrations → Zotero section & Conflict Resolver dialog markup)
- Modify: `frontend/src/main.js` (mount `initZoteroSettings()` when Settings opens + refresh library after sync/import)
- Modify: `frontend/src/styles/viewer-minimal.css` or `frontend/src/style.css` (Zotero settings & conflict diff styling; zero unscoped `word-break: keep-all`)
- Test: `frontend/tests/e2e/zotero-sync.spec.js` (create)

**Interfaces:**
- Consumes: Task 7 (`/api/zotero/*`), Track 1 `t(...)` & `applyLanguageAttributes`.

- [ ] **Step 1: Write failing E2E spec** in `frontend/tests/e2e/zotero-sync.spec.js`:
  - Settings → Integrations → Zotero renders connection form, respects `credential_storage.available === false` warning, disables local Zotero 7 import when `local_api_available === false`, shows `delegated_to_remote` notice when remote desktop mode is active, displays `allow_group_folder_push` / `sync_auto_tags` / `push_ai_tags` toggles (all off by default).
  - Clicking **Sync now** displays structured sync summary (including `excluded_local_only` count) and opens open-conflict badge.
  - Opening Conflict Resolver modal shows base/local/remote diff and resolves `field_edit` (`Keep EasyPaper` / `Keep Zotero`) and `note_edit` (`Keep Both`) cleanly.
- [ ] **Step 2: Implement** `frontend/src/zoteroSettings.js`, HTML markup, CSS, and 4-locale keys + `developer-context.json`.
- [ ] **Step 3: Run** `cd frontend && node scripts/validate-locales.mjs && npm run build && npx playwright test tests/e2e/zotero-sync.spec.js`. Expected: PASS.
- [ ] **Step 4: Commit** with `feat(ui): add Zotero sync settings, Zotero 7 local import, and conflict resolution modal`.

---

### Task 11: 4-Locale Audit, Playwright E2E Workflows & Full Track 2 Verification

**Files:**
- Modify: `frontend/src/locales/{en,ko,ja,zh-Hans}/{common,errors,library,settings,viewer}.json` & `frontend/src/locales/developer-context.json` (audit & polish all new Track 2 keys and error codes: `zotero_delegated_to_remote`, `zotero_local_unavailable_remote`, `zotero_rate_limited`, `zotero_auth_failed`, `citation_import_invalid_archive`, `citation_citekey_duplicate`)
- Modify: `frontend/tests/e2e/research-workflows.spec.js` (full E2E coverage: DOI import modal → Pending PDFs drawer → Attach PDF, 1-click Copy BibTeX & `\cite{}` in library & Related Work sidebar, freeform `user_tags` add/filter, Notes page Document Notes edit, Obsidian `.md`/`.zip` download trigger, and zero Korean leakage in `en`/`ja`/`zh-Hans`)

- [ ] **Step 1: Audit all 4 locales** (`en`, `ko`, `ja`, `zh-Hans`) and `developer-context.json` for all Track 2 keys and error codes (natural phrasing, zero Hangul in non-`ko` outside `onboarding:sampleKo`, zero HTML, exact placeholder & `_one`/`_other` parity, zero unscoped `word-break: keep-all`).
- [ ] **Step 2: Run full frontend verification:**
  - `cd frontend && node scripts/validate-locales.mjs && npm run test:unit && npm run build`
  - `cd frontend && npx playwright test tests/e2e/research-workflows.spec.js tests/e2e/zotero-sync.spec.js tests/e2e/i18n.spec.js tests/e2e/source-only-reading.spec.js`
- [ ] **Step 3: Run full backend Track 2 + regression pytest suite:**
  - `cd backend && /home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python -m pytest -q -p no:cacheprovider tests/test_bibtex.py tests/test_bibliography_core.py tests/test_bibliography_api.py tests/test_obsidian_export.py tests/test_zotero_client.py tests/test_zotero_local.py tests/test_zotero_sync.py tests/test_zotero_api.py tests/test_library_sync.py tests/test_user_data_transfer.py tests/test_desktop_connection.py tests/test_reference_ranking_api.py tests/test_source_only_mode.py`
  - Verify `backend/easypaper.db` is deleted and `git status` is clean.
- [ ] **Step 4: Commit** with `test(workflows): complete Track 2 E2E workflows and 4-locale parity audit`.
