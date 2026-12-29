# Track 2: Research Workflow Integrations (BibTeX, Zotero Full Sync, Obsidian, Overleaf) Design

## Intent

To act as an all-in-one AI research workspace, EasyPaper must connect seamlessly into the tools researchers already rely on daily: **Zotero** (reference manager), **BibTeX / RIS / CSL-JSON** (universal citation exchange), **Obsidian** (personal knowledge base), and **Overleaf / LaTeX** (paper writing). Without these bridges, EasyPaper risks remaining a secondary "first-read" tool rather than a researcher's permanent home.

Track 2 adopts **Approach C**: a rich shared bibliography core, lossless standard-format import/export, 1-click Overleaf citation copying, Obsidian Markdown/vault export, offline Zotero bundle import, **full Zotero Web API v3 bidirectional delta sync** (collections, metadata, tags, managed child notes, background polling, conflict resolution), and **Zotero 7 Local HTTP API** (`127.0.0.1:23119`) read-only import for zero-cloud-quota local PDF access.

## Goals

1. **Rich Bibliography Core & Identifier Import**:
   - Extend OpenAlex metadata lookup (`backend/services/reference_linker.py`) to populate and cache structured fields (`authors`, `year`, `volume`, `issue`, `pages`, `publisher`, `entry_type`, `url`, `venue`, `doi`, `arxiv_id`, `citation_count`, `citekey`) in `documents.metadata["bibliography"]`.
   - Generate deterministic, collision-free citation keys (e.g., `vaswani2017attention`, `vaswani2017attention_b`) and allow users to view/edit bibliography fields and `citekey`.
   - Allow adding papers directly by **DOI** or **arXiv ID** (resolving metadata via OpenAlex/arXiv and fetching open-access PDFs via SSRF-safe `web_import.fetch_url`).
2. **BibTeX / RIS / CSL-JSON & Overleaf Workflows**:
   - Pure-Python BibTeX parser and serializer (no new `requirements.txt` packages) handling nested braces, `@string` macros, accents/LaTeX escapes, multi-author `and` lists, and standard entry types (`article`, `inproceedings`, `incollection`, `book`, `phdthesis`, `mastersthesis`, `techreport`, `misc`).
   - Import `.bib` and CSL-JSON files: deduplicate against existing owned documents via `DOI → arXiv ID → normalized title + year`, enrich metadata on matches, optionally fetch OA PDFs for unmatched entries, and queue entries without a downloadable PDF (see Pending Attachments below).
   - Export single paper, multi-select, folder, or full research library as `.bib`, `.ris`, or `.json` (CSL-JSON).
   - **Overleaf workflows**: 1-click **Copy BibTeX** and **Copy `\cite{key}`** (plus multi-select `\cite{k1,k2}`) from the library list/detail panel, viewer toolbar, and PR #1012's Related Work top-10 sidebar & citation hover cards; download a paper's own top-ranked related references as `references.bib`.
3. **Obsidian Markdown & Vault Export**:
   - Export a single paper as a self-contained `.md` literature note containing YAML frontmatter (`citekey`, `title`, `authors`, `year`, `venue`, `doi`, `arxiv`, `tags` combining both `metadata["user_tags"]` and EasyPaper's ontology `metadata["categories"]`, `aliases`, `easypaper_id`, `status`), Adaptive Briefing summary (if cached), highlights (with page numbers/callouts), user memos, imported document notes (`metadata["external_notes"]`), extracted core concepts, and `[[wikilinks]]` to linked library papers (citations, verified relations, user links).
   - Export a multi-selection, folder, or entire research library as a structured `.zip` vault snapshot (preserving folder hierarchy, safe deduplicated filenames matching `[[wikilinks]]`, and an optional bundled `references.bib`).
4. **Zotero Web API v3 Full Bidirectional Delta Sync**:
   - Per-user connection (API key + user library ID, plus optional explicitly selected group library IDs) persisted via existing `SecretStore` (`backend/services/ssh_connections.py`: OS keyring when `EASYPAPER_DESKTOP=1`, Fernet via `EASYPAPER_CONNECTION_KEY` on web/Docker/Lab Mode, or session-only in-memory when `persist=False`).
   - Conditional delta sync using Zotero Web API v3 `Last-Modified-Version`, `since=`, `If-Modified-Since-Version`, and optimistic concurrency `If-Unmodified-Since-Version` on writes; honors HTTP 429, `Backoff`, and `Retry-After` headers.
   - Bidirectional mapping across:
     - **Collections ↔ Folders** (`folders` / `document_folders`): EasyPaper stays **1-folder-per-document** (`document_folders` keeps `doc_id PRIMARY KEY`, preserving `library_sync.py` & `data_transfer.py` compatibility). On pull, one Zotero collection maps as the document's primary EasyPaper folder, and any additional Zotero collection keys are stored in `zotero_links.base_snapshot_json["secondary_collection_keys"]` so outbound pushes **never strip** secondary Zotero collections.
     - **Bibliographic items ↔ Documents** (`documents.metadata["bibliography"]`)
     - **Freeform user tags ↔ Zotero manual tags**: EasyPaper adds a dedicated freeform **`documents.metadata["user_tags"]: list[str]`** field (+ CRUD API + Library filter/tag UI) without altering `paper_tags`'s closed Knowledge Graph ontology. `zotero_connections` provides two explicit opt-in toggles (both default `0`/off): `sync_auto_tags` (pull Zotero automatic tags `type=1`) and `push_ai_tags` (push EasyPaper's closed-ontology AI tags alongside `user_tags`).
     - **EasyPaper notes bundle ↔ Zotero Managed Child Note & Imported External Notes**: EasyPaper adds a dedicated document-level **`documents.metadata["external_notes"]`** (editable HTML/Markdown document notes shown in the Notes page and included in Obsidian export) to preserve imported Zotero child notes after ingestion. EasyPaper still pushes one managed child note per item tagged `easypaper-sync` with a deterministic header `<!-- easypaper-note:v1 doc=<id> -->` (aggregating memos, highlights, briefing summary, and external notes) so hand-written Zotero notes are never overwritten; resolving a `note_edit` conflict with **Keep Zotero (`keep_remote`)** updates `documents.metadata["external_notes"]` from the remote Zotero note without corrupting PDF-anchored memos/highlights.
     - **Personal vs. Group Library routing**: Connected Zotero **Group Libraries are pull-only by default** — newly added EasyPaper documents and folders push **exclusively to the personal library (`user:<id>`)** so private research papers are never accidentally uploaded to a shared lab group. An optional per-connection toggle (`allow_group_folder_push`, default `0`) may allow bidirectional updates strictly for items already placed inside a group-linked folder. When the same paper exists in both personal and group libraries, the **personal library takes priority** for `zotero_links` deduplication.
     - **PDF attachments**: download via Zotero File Storage when available (respecting `MAX_FILE_SIZE_MB`) or fall back to OA PDF via `web_import.fetch_url` (or Zotero 7 Local API when reachable locally).
   - **Background periodic scheduler** (default 15 minutes, user-configurable `5–1440` min or manual-only) plus manual **Sync now** button and per-run status log.
   - **Conflict detection & resolution UI**: auto-merge non-overlapping bibliography fields and additive tags; record true conflicts (both sides edited the same field since base version, or edit-vs-delete) in `zotero_conflicts` and expose an interactive resolver (**Keep EasyPaper** / **Keep Zotero** / **Keep Both** for child notes).
   - **Safe deletion defaults**: configurable per-connection policy:
     - Remote→Local default: `trash` (move EasyPaper document to trash `is_deleted=1`; alternatives: `unlink_only`).
     - Local→Remote default: `unlink_only` (deleting/trashing in EasyPaper never deletes a Zotero library item unless the user explicitly selects `mirror_trash`).
5. **Zotero 7 Local HTTP API (Read-Only Local Import) & Offline Bundle Import**:
   - Dedicated local Zotero 7 client (`http://127.0.0.1:23119/api/users/0/...`, read-only) **enabled only on local instances** (Tauri desktop in local mode or loopback-bound personal web server; strictly disabled on remote/Lab Mode servers).
   - Fetches collections, items, metadata, tags, notes, and local PDF attachment files directly without Zotero Cloud File Storage quota. When paired with an optional Zotero Web API key on a local instance, PDF downloads prefer Zotero 7 Local API before hitting Zotero Cloud.
   - Offline import of a `.zip` or `.bib` (+ sidecar PDFs) exported from Zotero / Mendeley / JabRef / EndNote for air-gapped environments and Zotero 6 users.
6. **4-Locale UI Parity (aligned with Track 1)**:
   - All new UI strings added across `en`, `ko`, `ja`, and `zh-Hans` plus `developer-context.json`, passing `frontend/scripts/validate-locales.mjs`.

## Non-goals

- Implementing a Zotero client plugin (`.xpi`) or browser extension.
- Direct authenticated Overleaf API push (Overleaf has no open public write API) or exposing unauthenticated public `.bib` URLs (security risk for private/self-hosted libraries).
- Two-way live filesystem watching of an Obsidian vault folder (single `.md` and `.zip` export only in Track 2; direct folder write can be a minor follow-up).
- Supporting Zotero WebDAV custom storage credentials (Zotero Cloud File Storage + Zotero 7 Local API + OA PDF fallback + offline ZIP cover the core paths).
- Direct SQLite reads of `zotero.sqlite` (fragile locking against a running Zotero process; Zotero 7 Local HTTP API is the official sanctioned interface).
- Syncing Mendeley/EndNote cloud APIs (they interoperate via `.bib` / `.ris` / CSL-JSON).

## Anti-goals

- **Double-sync collision with `library_sync.py`**: When a Tauri desktop app is connected to a remote EasyPaper server (`app.state.desktop_connections.config["enabled"] == True`), BOTH instances must never independently sync the same Zotero account (otherwise `library_sync.py`'s 3-way merge and Zotero's versioned sync produce duplicate items and oscillating conflicts). **Single-authority rule**: the remote EasyPaper server owns Zotero Web API sync; a remote-connected Tauri client disables its own Zotero Web API scheduler, ignores `offline-*` usernames, and delegates through the server API. Additionally, `RemoteGateway`'s offline `document_change` guard (`backend/services/desktop_connection.py`) blocks Track 2 library/bibliography/Zotero mutations with HTTP 409 in offline mode.
- **Privacy leak on `local_only` documents**: Documents with `processing_policy == "local_only"` MUST never be pushed to Zotero Web API, queried against OpenAlex, or used for external OA PDF fetches. They are silently excluded from outbound sync and counted in the sync summary as `"excluded_local_only"`.
- **SSRF bypass via Zotero Local API**: `backend/services/web_import.py` remains strictly global-IP-only (blocking loopback/private ranges). The Zotero 7 Local API client must hardcode host `127.0.0.1` and port `23119`, reject HTTP redirects, reject user-supplied base URLs, and return HTTP 403 when `is_local_instance` is `False` (including Lab Mode).
- **Silent destruction of user research data**: Sync bugs, empty responses, or accidental local deletes must never hard-delete Zotero items or overwrite hand-written Zotero notes not tagged `easypaper-sync`.
- **Plaintext API keys in SQLite, backups, or logs**: Zotero API keys live exclusively in `SecretStore` and are never written to `documents`, `app_meta`, `data_transfer.py` archives, `library_sync.py` snapshots, or application logs.
- **Sidecar bloat**: Zero new entries in `backend/requirements.txt`.

## Constraints

- **Base revision**: Builds on `origin/main` (`4ed0627`, after Track 1 PR #1014 and PR #1012 `reference_parser.py` / `citation_matching.py` / `reference_ranking.py`), utilizing Track 1's 4-locale UI (`en`, `ko`, `ja`, `zh-Hans`) and `resolve_output_language`.
- **Lean backend dependencies**: Pure Python stdlib + `httpx`, `cryptography`, `keyring`, `pydantic`, `fastapi`, `beautifulsoup4` already in `backend/requirements.txt`.
- **PDF-first document table**: Existing EasyPaper readers, `context_retrieval.py`, and `library_sync.py` assume every `documents` row has a valid PDF (`pdf_path`) or `html_article` manifest. Track 2 keeps `documents` PDF/article-only and stores imported `.bib`/Zotero entries that lack an obtainable PDF in a dedicated `pending_imports` queue table (with title, metadata, `citekey`, source, and one-click "Attach PDF" / "Retry OA PDF" actions) rather than inserting half-broken rows into `documents`.
- **Lab Mode isolation**: Zotero connections, sync state, and pending imports are strictly scoped by `username` (`require_owned_document`). Admins cannot view or trigger another member's Zotero API key.
- **Desktop file permissions**: Zotero Local API calls are made by the local Python backend sidecar (not directly from the WebView), avoiding CORS issues and requiring no new Tauri plugin permissions in `src-tauri/capabilities/default.json`.

## Approaches Considered

1. **Approach A — Standard formats + on-demand Zotero Web API push/pull**:
   Shared bibliography core, BibTeX/RIS/CSL-JSON, Overleaf copy, Obsidian export, manual Zotero Web API import & note push, plus offline ZIP import. Simpler sync model, no background scheduler or Zotero 7 Local API.
2. **Approach B — Offline-first standard formats only (no Zotero API)**:
   Same file formats, Obsidian, and Overleaf, but zero live Zotero API integration. Fastest to ship, but forces manual re-exports whenever a researcher saves a paper in Zotero.
3. **Approach C — Full Zotero bidirectional delta sync + Zotero 7 Local HTTP API (Chosen)**:
   Everything in Approach A plus background periodic Zotero Web API v3 bidirectional delta sync (collections↔folders, edit conflict detection/UI, safe deletion policies) and read-only Zotero 7 Local HTTP API (`127.0.0.1:23119`) for instant local PDF import without cloud storage limits. Chosen by the owner to make EasyPaper a complete, frictionless research hub. Complexity is contained via the single-authority sync rule, a managed child note contract, `pending_imports` (preserving PDF-first `documents`), and strict SSRF/privacy isolation.

---

## Detailed Design

### 1. Shared Bibliography Core & Identifier Import

- **Normalized bibliography schema** (`documents.metadata["bibliography"]`):
  ```json
  {
    "citekey": "vaswani2017attention",
    "citekey_locked": false,
    "entry_type": "inproceedings",
    "title": "Attention Is All You Need",
    "authors": ["Ashish Vaswani", "Noam Shazeer"],
    "year": 2017,
    "venue": "Advances in Neural Information Processing Systems",
    "booktitle": "Advances in Neural Information Processing Systems",
    "journal": null,
    "volume": "30",
    "issue": null,
    "pages": "5998-6008",
    "publisher": "Curran Associates, Inc.",
    "doi": "10.48550/arXiv.1706.03762",
    "arxiv_id": "1706.03762",
    "url": "https://arxiv.org/abs/1706.03762",
    "citation_count": 120000,
    "source": "openalex"
  }
  ```
- **Extending `backend/services/reference_linker.py`**:
  - Update `resolve_paper_metadata(title: str, *, doi: str | None = None, arxiv_id: str | None = None)` to extract `authorships[].author.display_name`, `publication_year`, `biblio` (`volume`, `issue`, `first_page`, `last_page`), `primary_location.source.host_organization_name` (`publisher`), OpenAlex `type` → BibTeX `entry_type` mapping (`article` → `article`, `proceedings-article`/`book-chapter` → `inproceedings`/`incollection`, `book` → `book`, `dissertation` → `phdthesis`, `preprint` → `misc`, etc.), and `open_access.oa_url` / `primary_location.pdf_url` (for OA PDF download only, not persisted if absent).
  - Keep existing keys (`venue`, `doi`, `arxiv_id`, `citation_count`) intact for backward compatibility.
- **Citation key generation (`backend/services/bibliography.py`, new)**:
  - `generate_citekey(bib: dict, existing_keys: set[str]) -> str`: `{first_author_surname_ascii}{year}{first_non_stopword_title_word}` lowercased alphanumeric (fallback `paper{year}` / `ref`), appending deterministic letter suffixes `b`, `c`, ..., `z`, then `_2`, `_3` on collision within the user's owned research documents.
  - When the user edits `citekey` via `PATCH /api/library/{doc_id}/bibliography`, set `citekey_locked = True` so later metadata enrichment or Zotero sync will not overwrite a key already cited in Overleaf.
- **Freeform User Tags & Document-Level External Notes (`backend/services/bibliography.py` / `backend/routers/bibliography.py`)**:
  - `documents.metadata["user_tags"]: list[str]` — normalized deduplicated freeform strings (stripped, max 64 chars, max 100 tags per doc), edited via `PUT /api/library/{doc_id}/user-tags`. Library UI displays `user_tags` chips alongside ontology `categories` with tag filter support and inline add/remove without touching `paper_tags.py`'s closed ontology.
  - `documents.metadata["external_notes"]: list[dict]` — document-level imported/editable notes (`[{"id", "source": "zotero"|"bibtex"|"manual", "title", "content_md", "zotero_key": str|None, "updated_at"}]`), edited via `PUT /api/library/{doc_id}/external-notes`, displayed in a dedicated "Document Notes" section in `notesPage.js` (independent of `page_<N>` anchored memos), and exported into Obsidian notes.
  - Add `'user_tags'` and `'external_notes'` to `library_sync.py` `READING_METADATA` (or document metadata sync) only if offline edits are permitted; by default all Track 2 document metadata mutations (`bibliography`, `user_tags`, `external_notes`) are server-authoritative and blocked with HTTP 409 in `RemoteGateway` offline mode just like `/api/library/{doc_id}/tags`.
- **DOI / arXiv Quick Import (`POST /api/library/import-identifier`)**:
  - Accepts `{"identifier": "10.48550/arXiv.1706.03762" | "2305.10403" | "arXiv:2305.10403v2" | "https://doi.org/..." | "https://arxiv.org/abs/...", "folder_id": str | None, "document_mode": "research"}`.
  - Resolves metadata via OpenAlex (and arXiv Atom API fallback if only `arxiv_id` is given), checks deduplication against user's library, resolves PDF URL (`https://arxiv.org/pdf/{id}.pdf` or OpenAlex OA `pdf_url`), downloads via existing SSRF-safe `web_import.fetch_url`, and feeds the PDF into the existing upload/parse pipeline (`classification_status="confirmed"` as `research_paper` / `preprint` if user chose research mode). If no OA PDF is accessible, returns `{status: "pending_pdf", pending_import_id, metadata}` instead of failing silently.

### 2. BibTeX / RIS / CSL-JSON & Overleaf Workflows

- **New pure-Python module `backend/services/bibtex.py`**:
  - `parse_bibtex(text: str) -> list[dict]`: tokenizer/recursive-descent parser handling `@type{key, field = {nested {braces}}, field2 = "quoted \"text\"", field3 = 2024}`, `@string{...}` macro expansion, `@comment`/`@preamble` skipping, `#` concatenation, common LaTeX diacritic decoding (`{\"u}`, `{\'e}`, `\c{c}`), and `file` field parsing (Zotero/JabRef `desc:path:mime;...` format for offline bundle matching).
  - `serialize_bibtex(entries: list[dict]) -> str`: escapes special characters, preserves double-braced uppercase acronyms/titles when appropriate, outputs canonical field ordering.
  - `serialize_ris(entries: list[dict]) -> str` and `serialize_csl_json(entries: list[dict]) -> list[dict]`.
  - `parse_csl_json(data: list[dict] | str) -> list[dict]`.
- **Import & Export API (`backend/routers/bibliography.py`, new)**:
  - `GET /api/library/{doc_id}/citation?format=bibtex|ris|csl-json` (also supports `POST /api/library/export-citations` with `{doc_ids?: list[str], folder_id?: str, scope?: "selected"|"folder"|"all", format: "bibtex"|"ris"|"csl-json"}`, returning `text/plain` / `application/x-bibtex` / `application/json` download).
  - `GET /api/library/{doc_id}/related-references/export?format=bibtex` — exports BibTeX for the paper's PR #1012 ranked top related references (resolving best-effort structured metadata from linked library docs first, then parsed bibliography entries; respects `local_only` by never calling OpenAlex when blocked).
  - `POST /api/library/import-citations` — accepts multipart `.bib`, `.json` (CSL-JSON), or `.zip` (offline Zotero/Mendeley bundle containing a `.bib`/`.json` plus PDFs; strict zip-slip path check + `MAX_PDF_BYTES` per entry + total archive size cap `200 MB` + max `200` entries per batch). Optional flag `fetch_oa_pdfs: bool = False` (off by default to respect privacy/rate limits).
  - `PATCH /api/library/{doc_id}/bibliography` — edit structured bibliography fields and `citekey`.
  - `GET /api/library/pending-imports`, `POST /api/library/pending-imports/{id}/attach-pdf`, `POST /api/library/pending-imports/{id}/fetch-oa`, `DELETE /api/library/pending-imports/{id}`.
- **Frontend Overleaf UX**:
  - Add 1-click **Copy BibTeX** and **Copy `\cite{key}`** actions to:
    1. Library row menu (`libraryRowMenu.js`), detail panel, and multi-select bulk bar (`\cite{k1,k2}` + download `.bib`).
    2. Viewer header/export menu (alongside existing Markdown / Annotated PDF export).
    3. Related Work top-10 sidebar cards and citation hover cards (`referenceRanking.js`).
  - Add **Import by DOI / arXiv / BibTeX** tab inside the existing "Add Document" modal (`main.js`).
  - Show a compact **Pending PDFs** badge/drawer in the library when `pending_imports` is non-empty.

### 3. Obsidian Markdown & Vault Export

- **New module `backend/services/obsidian_export.py`**:
  - `render_paper_markdown(doc: dict, *, annotations: dict, memos: dict, briefing: dict | None, concepts: list[str], linked_docs: list[dict], include_translation: bool = False, ui_locale: str = "en") -> tuple[str, str]` returning `(safe_filename, markdown_content)`.
  - Filename format: `{citekey or slug}.md` (sanitized against `\/:*?"<>|`, deduplicated per export archive).
  - Markdown structure:
    - YAML frontmatter (`citekey`, `title`, `authors`, `year`, `venue`, `doi`, `arxiv`, `tags` combining deduplicated `metadata["user_tags"]` + `metadata["categories"]`, `aliases`, `easypaper_id`, `read`, `created_at`).
    - `# {title}` + compact metadata line.
    - `## Overview` (from cached Adaptive Briefing headline + key sections, if present).
    - `## Highlights & Underlines` (grouped by page, rendered as Obsidian callouts `> [!quote] Page N` with highlight color tag/label).
    - `## Memos` (grouped by page with anchored quote snippet).
    - `## Document Notes` (rendered from `metadata["external_notes"]`, including imported Zotero notes, if present).
    - `## Related Papers` (rendered as `[[target_filename|Target Title]]` with relation badge for citations/verified relations/user links).
    - Optional `## Translation` section when `include_translation=True`.
  - `export_obsidian_zip(username: str, doc_ids: list[str], *, preserve_folders: bool = True, include_bibtex: bool = True, include_translation: bool = False, ui_locale: str = "en") -> bytes`: builds a ZIP containing all `.md` notes (in `folder_name/` subdirectories when `preserve_folders=True`, flat otherwise) plus optional `references.bib`.
  - Endpoints:
    - `POST /api/library/{doc_id}/export-obsidian` (returns `.md`).
    - `POST /api/library/export-obsidian` (returns `.zip` for selected/folder/all research docs).
  - **Privacy**: Purely local generation from SQLite + local files; works for `local_only` documents without any network access.

### 4. SQLite Schema Additions (`backend/services/db.py`)

Add four user-scoped tables (plus `CREATE INDEX`es) — note that **none** of these store API keys:

1. `pending_imports`: `id TEXT PK, username TEXT NOT NULL, source TEXT NOT NULL ('bibtex'|'csl_json'|'identifier'|'zotero_web'|'zotero_local'), external_key TEXT, title TEXT NOT NULL, bibliography_json TEXT NOT NULL, folder_id TEXT, tags_json TEXT NOT NULL DEFAULT '[]', note_html TEXT, pdf_url TEXT, status TEXT NOT NULL DEFAULT 'awaiting_pdf' ('awaiting_pdf'|'fetching'|'failed'), error_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`.
2. `zotero_connections`: `username TEXT PK, user_id TEXT NOT NULL, library_type TEXT NOT NULL DEFAULT 'user', group_ids_json TEXT NOT NULL DEFAULT '[]', allow_group_folder_push INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 0, auto_sync_interval_min INTEGER NOT NULL DEFAULT 15, remote_delete_policy TEXT NOT NULL DEFAULT 'trash' ('trash'|'unlink_only'), local_delete_policy TEXT NOT NULL DEFAULT 'unlink_only' ('unlink_only'|'mirror_trash'), prefer_local_api INTEGER NOT NULL DEFAULT 1, sync_notes INTEGER NOT NULL DEFAULT 1, sync_tags INTEGER NOT NULL DEFAULT 1, sync_auto_tags INTEGER NOT NULL DEFAULT 0, push_ai_tags INTEGER NOT NULL DEFAULT 0, sync_collections INTEGER NOT NULL DEFAULT 1, sync_pdfs INTEGER NOT NULL DEFAULT 1, last_library_version INTEGER NOT NULL DEFAULT 0, group_versions_json TEXT NOT NULL DEFAULT '{}', last_synced_at TEXT, last_status TEXT, last_error TEXT, backoff_until TEXT, updated_at TEXT NOT NULL`.
3. `zotero_links`: `id TEXT PK, username TEXT NOT NULL, entity_type TEXT NOT NULL ('item'|'collection'|'note'), local_id TEXT NOT NULL, zotero_library TEXT NOT NULL ('user:<id>'|'group:<id>'), zotero_key TEXT NOT NULL, last_synced_version INTEGER NOT NULL DEFAULT 0, base_snapshot_json TEXT NOT NULL DEFAULT '{}', local_hash TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, UNIQUE(username, entity_type, local_id), UNIQUE(username, entity_type, zotero_library, zotero_key)`.
4. `zotero_conflicts`: `id TEXT PK, username TEXT NOT NULL, entity_type TEXT NOT NULL ('item'|'collection'|'note'), local_id TEXT NOT NULL, zotero_library TEXT NOT NULL, zotero_key TEXT NOT NULL, conflict_kind TEXT NOT NULL ('field_edit'|'edit_vs_remote_delete'|'edit_vs_local_delete'|'note_edit'), base_json TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' ('open'|'resolved'), resolution TEXT, created_at TEXT NOT NULL, resolved_at TEXT`.

- **Interaction with `library_sync.py` & `data_transfer.py`**:
  - Exclude `zotero_connections`, `zotero_links`, and `zotero_conflicts` from `library_sync.py` `OFFLINE_USER_TABLES` (the remote server is the sole Zotero sync authority when Tauri connects remotely; `pending_imports` may optionally sync or stay server-owned).
  - Exclude `zotero_connections` credentials (already in `SecretStore`) from `data_transfer.py` archives; backup only `pending_imports` and `bibliography` inside `documents.metadata`.

### 5. Zotero Web API v3 Bidirectional Delta Sync (`backend/services/zotero_sync.py`, `backend/services/zotero_client.py`)

- **HTTP client (`zotero_client.py`)**:
  - Base URL hardcoded to `https://api.zotero.org`. Sends `Zotero-API-Version: 3` and `Zotero-API-Key: <key>` (never logged).
  - Supports paginated fetches (`start`, `limit=100`, `Total-Results`, `Last-Modified-Version`), `since=<version>`, `GET /deleted?since=<version>`, batch writes (max 50 objects per `POST /items` / `POST /collections`), `PATCH /items/{key}` with `If-Unmodified-Since-Version`, and `GET /items/{key}/file` (streaming download up to `MAX_FILE_SIZE_MB`).
  - Parses `Backoff` and `Retry-After` headers and persists `backoff_until` on `zotero_connections`.
- **Single-authority guard**:
  - Helper `is_remote_desktop_client(app)` checks `bool(getattr(app.state, "desktop_connections", None) and app.state.desktop_connections.config.get("enabled"))`. When `True` (or for any `offline-*` username), refuse local Zotero Web API background polling and return HTTP 409 `zotero_delegated_to_remote` on local sync mutations (the frontend talks to the remote server's `/api/zotero/*` directly through `RemoteGateway` when connected remotely in `server` access mode, and `RemoteGateway` blocks Zotero mutations in `offline` access mode).
  - Use a per-user `asyncio.Lock` to prevent overlapping sync runs.
- **Bidirectional sync algorithm (`sync_user_library(username: str, *, dry_run: bool = False) -> dict`)**:
  1. Load `zotero_connections` + `SecretStore.get(f"zotero:{username}")` (extracting `"api_key"`). Respect `backoff_until` (unless manual force with backoff expired).
  2. **Pull phase** (**personal `user:<id>` library FIRST**, then each selected `group:<id>` library so personal library always wins `zotero_links` deduplication on cross-library duplicates):
     - Fetch `GET /collections?since={last_version}`, `GET /items?since={last_version}` (excluding attachments/notes first, then attachments/notes), and `GET /deleted?since={last_version}`.
     - If `304 Not Modified`, skip pull.
     - **Collections**: upsert `folders` & `zotero_links` using existing `folders.parent_id` hierarchy (`backend/services/db.py:694-700`).
     - **Items**:
       - If linked in `zotero_links`: compute 3-way diff `(base_snapshot, local_current, remote_current)` on bibliographic fields + `metadata["user_tags"]` (plus Zotero `type=1` tags only when `sync_auto_tags=1`) + primary folder membership (preserving any additional remote collection keys in `base_snapshot_json["secondary_collection_keys"]`).
         - Only remote changed → apply remote (respecting `citekey_locked`).
         - Only local changed → leave for push phase.
         - Both changed disjoint fields → auto-merge fields & queue push.
         - Both changed same field → insert `zotero_conflicts` row (`field_edit`) and skip mutating either side until resolved.
       - If unlinked: deduplicate against user's owned documents by `DOI → arXiv ID → normalized title + year`.
         - Match found: if already linked to the personal `user:<id>` library while pulling a group library, skip re-linking (personal library wins); otherwise link & merge non-empty missing metadata fields.
         - No match → resolve PDF in order: (a) Zotero 7 Local API (if `is_local_instance` and `prefer_local_api` and reachable), (b) Zotero Cloud attachment `GET /items/{child_key}/file` (if `sync_pdfs`), (c) OA PDF via `web_import.fetch_url` (if `doi`/`arxiv_id`/`url` present). If PDF downloaded, save & ingest into EasyPaper library (carrying any Zotero child notes into `metadata["external_notes"]`, `user_tags`, and primary folder + `secondary_collection_keys`) and create `zotero_links` row; otherwise insert into `pending_imports` with `external_key = zotero_key`.
     - **Child notes**: import unlinked non-managed Zotero child notes into `metadata["external_notes"]` (keyed by `zotero_key`, sanitized HTML → clean Markdown/text). If an existing managed child note (`<!-- easypaper-note:v1 doc=<id> -->`) was edited remotely *and* local memos/highlights/external_notes changed since `base_snapshot`, record a `note_edit` conflict instead of overwriting.
     - **Remote deletions**: for keys in `/deleted`, follow `remote_delete_policy` (`trash` → soft-delete linked `documents` row if not locally modified, else record `edit_vs_remote_delete` conflict; `unlink_only` → delete `zotero_links` row).
  3. **Push phase** (skipping all docs with open `zotero_conflicts`, **strictly skipping** all docs with `processing_policy == "local_only"`, and **defaulting group libraries to pull-only**):
     - **Library routing**: Newly added unlinked EasyPaper folders and non-`local_only` research documents push **exclusively to the personal library (`user:<id>`)**. Items/folders linked to a `group:<id>` library are skipped during push unless `allow_group_folder_push == 1` (opt-in) AND the item/folder is already explicitly linked to that group library.
     - Push new/updated `folders` (if `sync_collections`, preserving `parent_id` → `parentCollection`).
     - Push newly added non-`local_only` research `documents` (with `entry_type`, `bibliography`, `user_tags` — plus AI `categories` only when `push_ai_tags == 1` — and personal collection keys) as Zotero items (metadata only; **do not** auto-upload full PDF binaries to Zotero Cloud in v1 to avoid exhausting the user's 300 MB free Zotero File Storage).
     - Push changed bibliography/tags/folder memberships on linked items using `If-Unmodified-Since-Version`, **unioning** the document's primary mapped collection key with `base_snapshot_json["secondary_collection_keys"]` so Zotero's secondary collection memberships are never stripped! On HTTP `412 Precondition Failed`, abort that item's push and record a conflict/re-pull next cycle.
     - Push updated managed child notes (if `sync_notes` and `local_hash` changed).
     - Local deletions (`is_deleted=1` on linked doc): follow `local_delete_policy` (`unlink_only` default; `mirror_trash` sets `deleted: 1` on remote if no concurrent remote edit, else records `edit_vs_local_delete` conflict).
  4. Persist new `last_library_version`, `last_synced_at`, `last_status`, and return structured summary `{pulled, pushed, merged, pending_pdfs, conflicts_opened, excluded_local_only, errors}`.
- **Background scheduler**:
  - Lightweight `asyncio` task started in `backend/main.py` lifespan (ticking every 60s, syncing any enabled `zotero_connections` whose `last_synced_at + auto_sync_interval_min <= now`, `backoff_until` elapsed, `not username.startswith("offline-")`, and `not is_remote_desktop_client(app)`).
- **Conflict resolution API & UI**:
  - `GET /api/zotero/conflicts`, `POST /api/zotero/conflicts/{id}/resolve` with `{"resolution": "keep_local" | "keep_remote" | "keep_both"}`:
    - For `note_edit` conflicts: `keep_local` pushes EasyPaper's managed note to Zotero; `keep_remote` stores/updates the remote Zotero note content in `documents.metadata["external_notes"]` (preserving PDF-anchored memos/highlights intact) and updates `base_snapshot_json`; `keep_both` creates an unlinked Zotero note copy of the remote version, also saves it into `external_notes`, and pushes EasyPaper's managed note.
  - Settings → Integrations → Zotero panel showing connection form (API key with `SecretStore.availability()` check, library/group picker, `allow_group_folder_push`, `sync_auto_tags`, `push_ai_tags`, sync interval, deletion policies), status badge, **Sync now**, sync summary, and an inline side-by-side diff modal for open conflicts.

### 6. Zotero 7 Local HTTP API (`backend/services/zotero_local.py`)

- **Local-instance guard**: `is_local_instance(app, request=None)` returns `True` only when (`EASYPAPER_DESKTOP == "1"` and `not is_remote_desktop_client(app)` and `not (request and request.scope.get("desktop_remote_target"))`) OR (`not lab.settings()["enabled"]` and server is bound to loopback `127.0.0.1`/`localhost`). Otherwise returns `False` and endpoints return HTTP 403 `zotero_local_unavailable_remote`.
- **Hardcoded client**: base URL `http://127.0.0.1:23119/api/users/0` (no user-configurable host/port, `follow_redirects=False`, short connect timeout `1.5s`, read timeout `30s`, `Zotero-API-Version: 3`).
- **Endpoints (`backend/routers/zotero.py`)**:
  - `GET /api/zotero/local/status` — probes `GET /api/users/0/collections?limit=1` to report `{available: bool, zotero_version?: str, reason?: str}` (reminding users to enable *"Allow other applications on this computer to communicate with Zotero"* in Zotero 7 Settings → Advanced).
  - `GET /api/zotero/local/collections` — lists local Zotero collections for selective import.
  - `POST /api/zotero/local/import` — imports selected collections or all items (`collection_keys?: list[str]`, `fetch_pdfs: bool = True`), reading PDFs directly from `/items/{attachment_key}/file` (streaming up to `MAX_FILE_SIZE_MB`) and recording `zotero_links` (so if the user later connects Zotero Web API v3, already-imported items match immediately by `zotero_key` without duplication!).

### 7. Testing Strategy

- **Backend (`pytest`)**:
  - `test_bibtex.py`: parser/serializer round-trip with nested braces, `@string` macros, LaTeX accents, `#` concatenation, Zotero `file` field, RIS & CSL-JSON export, `citekey` generation & collision suffixing & `citekey_locked`.
  - `test_bibliography_api.py`: DOI/arXiv import (mocked OpenAlex + `web_import.fetch_url`), deduplication, `pending_imports` queue & attach-pdf, ZIP import with zip-slip rejection and size/count limits, `local_only` blocking OpenAlex/OA fetch, PR #1012 related-references `.bib` export.
  - `test_obsidian_export.py`: YAML frontmatter escaping, highlight callouts, memo anchors, `[[wikilinks]]` matching exported filenames, ZIP folder structure, `references.bib` bundle.
  - `test_zotero_sync.py`: mocked `zotero_client` covering incremental `since=` pull, 304 no-op, 3-way field merge (remote-only, local-only, disjoint auto-merge, same-field conflict), HTTP `412` conflict handling, `429` + `Backoff` persistence, managed child note update without touching hand-written notes, `remote_delete_policy` (`trash` vs `unlink_only`), `local_delete_policy` (`unlink_only` vs `mirror_trash`), `local_only` strict exclusion, single-authority remote-connected desktop guard, Lab Mode cross-user isolation, and `SecretStore` (no plaintext key in DB/export/logs).
  - `test_zotero_local.py`: mocked `127.0.0.1:23119` client, redirect rejection, HTTP 403 when remote/Lab Mode, local PDF streaming & `zotero_links` registration for seamless later Web API pairing.
- **Frontend (`node --test` / Playwright)**:
  - Unit tests for `\cite{k1,k2}` formatting, BibTeX copy helpers, and 4-locale parity via `validate-locales.mjs`.
  - E2E tests for DOI import modal, Pending PDFs drawer, 1-click Copy BibTeX / `\cite{}` in library & Related Work sidebar, Obsidian ZIP trigger, and Zotero conflict-resolution modal.

## Left to the Builder

- Exact Zotero item-type ↔ BibTeX `entry_type` mapping dictionary in `zotero_sync.py`.
- Exact HTML template for the managed Zotero child note (within Zotero's sanitized HTML subset and keeping the deterministic `<!-- easypaper-note:v1 doc=<id> -->` header).
- Exact visual styling of the Settings → Integrations → Zotero panel, conflict diff modal, Pending PDFs drawer, freeform `user_tags` chips, and Notes page "Document Notes" panel.
