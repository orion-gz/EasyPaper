"""Zotero Web API v3 bidirectional delta sync engine, conflict resolver,
and Zotero 7 Local HTTP API importer.

Preserves key EasyPaper invariants:
- Single-authority sync: remote-connected desktop clients and `offline-*` users
  are rejected with HTTP 409 (`zotero_delegated_to_remote`).
- Privacy (`local_only`): documents with `processing_policy == "local_only"` are
  strictly excluded from all outbound Zotero calls and counted in
  `excluded_local_only`.
- Secret isolation: Zotero API keys are read exclusively from `SecretStore`
  (`services/ssh_connections.py:secrets`) under key `f"zotero:{username}"` and
  never persisted in SQLite, snapshots, or logs.
- Multi-collection preservation: EasyPaper stays 1-folder-per-document while
  preserving Zotero's additional collection memberships in
  `zotero_links.base_snapshot_json["secondary_collection_keys"]`.
- Personal-first deduplication & Group Library safety: personal library
  (`user:<id>`) always wins deduplication over groups (`group:<id>`); newly
  created EasyPaper folders and documents push exclusively to `user:<id>`, and
  already-linked group items push only when `allow_group_folder_push == 1`.
- Closed ontology protection: `documents.metadata["paper_tags"]` and
  `metadata["categories"]` are never mutated by Zotero pulls; freeform tags live
  in `metadata["user_tags"]`, with opt-in toggles `sync_auto_tags` and
  `push_ai_tags` defaulting to off.
- Safe notes & conflict resolution: hand-written Zotero child notes import into
  `metadata["external_notes"]` and are never overwritten; EasyPaper maintains a
  single managed child note tagged `easypaper-sync`.
"""

from __future__ import annotations

import asyncio
import hashlib
import html as html_lib
import json
import logging
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Optional
from urllib.parse import urlsplit

from bs4 import BeautifulSoup, Comment, NavigableString, Tag
from fastapi import HTTPException

from services import web_import
from services.bibtex import (
    _clean_optional_str,
    _extract_year,
    _normalize_doi,
    _normalize_pages,
    _normalize_url,
    _split_author_name,
)
from services.bibliography import (
    _sanitize_citekey,
    collect_user_citekeys,
    find_matching_document,
    ingest_pdf_with_bibliography,
    normalize_bibliography,
    normalize_external_notes,
    normalize_user_tags,
)
from services.db import (
    db_create_folder,
    db_create_pending_import,
    db_create_zotero_conflict,
    db_delete_folder,
    db_delete_pending_import,
    db_delete_zotero_link,
    db_get_annotations,
    db_get_document,
    db_get_document_folder_map,
    db_get_folder,
    db_get_memos,
    db_get_zotero_conflict,
    db_get_zotero_connection,
    db_get_zotero_link_by_local,
    db_get_zotero_link_by_remote,
    db_list_documents,
    db_list_enabled_zotero_connections,
    db_list_folders,
    db_list_page_insights_for_docs,
    db_list_pending_imports,
    db_list_zotero_conflicts,
    db_list_zotero_links,
    db_move_documents_to_folder,
    db_patch_document_metadata,
    db_resolve_zotero_conflict,
    db_restore_document,
    db_soft_delete_document,
    db_update_folder,
    db_update_pending_import,
    db_upsert_zotero_connection,
    db_upsert_zotero_link,
)
from services.obsidian_export import (
    _page_sort_key,
    _render_briefing_lines,
    _select_best_briefing,
    _unwrap_mirror_dict,
)
from services.paper_tags import flatten_categories
from services.processing_policy import has_local_only
from services.ssh_connections import secrets
from services.zotero_client import (
    ZoteroAPIError,
    ZoteroPreconditionError,
    ZoteroRateLimitError,
    ZoteroWebClient,
)
from services.zotero_local import (
    ZoteroLocalClient,
    ZoteroLocalError,
    is_local_instance,
    is_remote_desktop_client,
)

logger = logging.getLogger(__name__)

MANAGED_NOTE_TAG = "easypaper-sync"
MANAGED_NOTE_HEADER_FMT = "<!-- easypaper-note:v1 doc={doc_id} -->"

_MANAGED_NOTE_HEADER_RE = re.compile(r"<!--\s*easypaper-note:v1\s+doc=([^>\s]+)\s*-->")
_EXTRA_CITEKEY_RE = re.compile(r"^\s*Citation\s+Key\s*:\s*(\S+)\s*$", re.IGNORECASE | re.MULTILINE)
_EXTRA_DOI_RE = re.compile(r"^\s*DOI\s*:\s*(\S+)\s*$", re.IGNORECASE | re.MULTILINE)
_EXTRA_ARXIV_RE = re.compile(r"^\s*arXiv\s*:\s*(\S+)\s*$", re.IGNORECASE | re.MULTILINE)
_MANAGED_EXTRA_LINE_RE = re.compile(r"^\s*(?:Citation\s+Key|DOI|arXiv)\s*:", re.IGNORECASE)
_ARXIV_PREFIX_RE = re.compile(r"^arxiv:\s*", re.IGNORECASE)
_LIBRARY_KEY_RE = re.compile(r"^(user|group):([0-9]+)\Z")
_DEFAULT_FOLDER_COLOR = "#64748b"
_LOCAL_LIBRARY_KEY = "local:0"
_DEFAULT_RATE_LIMIT_BACKOFF_S = 60
_DEFAULT_ERROR_COOLDOWN_MIN = 15
_MAX_ERROR_COOLDOWN_S = 24 * 3600
_FATAL_SYNC_ERROR_CODES: frozenset[str] = frozenset(
    {
        "zotero_backoff_active",
        "zotero_rate_limited",
        "zotero_auth_failed",
        "zotero_network_error",
        "zotero_api_error",
        "zotero_invalid_response",
        "zotero_pagination_limit",
        "zotero_redirect_rejected",
    }
)

_ZOTERO_NATIVE_DOI_TYPES: frozenset[str] = frozenset({"journalArticle", "conferencePaper", "preprint"})
_ZOTERO_VOLUME_TYPES: frozenset[str] = frozenset(
    {"journalArticle", "magazineArticle", "conferencePaper", "bookSection", "book"}
)
_ZOTERO_ISSUE_TYPES: frozenset[str] = frozenset({"journalArticle", "magazineArticle"})
_ZOTERO_PAGES_TYPES: frozenset[str] = frozenset(
    {"journalArticle", "magazineArticle", "newspaperArticle", "conferencePaper", "bookSection", "report"}
)
_ZOTERO_PUBLISHER_TYPES: frozenset[str] = frozenset({"conferencePaper", "bookSection", "book", "document"})

SYNCED_BIB_FIELDS: tuple[str, ...] = (
    "entry_type",
    "title",
    "authors",
    "year",
    "venue",
    "booktitle",
    "journal",
    "volume",
    "issue",
    "pages",
    "publisher",
    "doi",
    "arxiv_id",
    "url",
)

ZOTERO_TO_BIBTEX_TYPE: dict[str, str] = {
    "journalArticle": "article",
    "magazineArticle": "article",
    "newspaperArticle": "article",
    "conferencePaper": "inproceedings",
    "bookSection": "incollection",
    "book": "book",
    "thesis": "phdthesis",
    "report": "techreport",
    "preprint": "misc",
    "manuscript": "misc",
    "webpage": "misc",
    "computerProgram": "misc",
    "dataset": "misc",
    "patent": "misc",
    "presentation": "misc",
    "document": "misc",
}

BIBTEX_TO_ZOTERO_TYPE: dict[str, str] = {
    "article": "journalArticle",
    "inproceedings": "conferencePaper",
    "incollection": "bookSection",
    "book": "book",
    "phdthesis": "thesis",
    "mastersthesis": "thesis",
    "techreport": "report",
    "misc": "document",
}

_USER_SYNC_LOCKS: dict[str, asyncio.Lock] = {}


def _get_user_sync_lock(username: str) -> asyncio.Lock:
    lock = _USER_SYNC_LOCKS.get(username)
    if lock is None:
        lock = asyncio.Lock()
        _USER_SYNC_LOCKS[username] = lock
    return lock


def _ensure_sync_authority(username: str, app: Any = None) -> None:
    if (username or "").startswith("offline-") or is_remote_desktop_client(app):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "zotero_delegated_to_remote",
                "params": {},
                "fallback": "Zotero sync is delegated to the connected remote EasyPaper server.",
            },
        )


def _library_key_to_prefix(library_key: str) -> str:
    match = _LIBRARY_KEY_RE.fullmatch(str(library_key or "").strip())
    if not match:
        raise ValueError(f"Unsupported Zotero library key: {library_key!r}")
    kind, ident = match.group(1), match.group(2)
    return f"{'users' if kind == 'user' else 'groups'}/{ident}"


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso_datetime(value: Optional[str]) -> Optional[datetime]:
    if not value or not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _is_backoff_active(backoff_until: Optional[str], now: Optional[datetime] = None) -> bool:
    dt = _parse_iso_datetime(backoff_until)
    if dt is None:
        return False
    return (now or _now_utc()) < dt


def _compute_error_cooldown_seconds(conn: dict[str, Any], *, observed_backoff_s: int = 0) -> int:
    """Compute a bounded retry cooldown after a sync failure, respecting `auto_sync_interval_min`."""
    interval_min = int(conn.get("auto_sync_interval_min") or 0)
    base_seconds = min(
        _MAX_ERROR_COOLDOWN_S,
        (interval_min if interval_min > 0 else _DEFAULT_ERROR_COOLDOWN_MIN) * 60,
    )
    return max(int(observed_backoff_s or 0), base_seconds)


def _persist_connection_if_unchanged(
    username: str,
    expected_user_id: str,
    **updates: Any,
) -> bool:
    """Persist sync watermarks/status only if the connection still exists for `expected_user_id`."""
    current = db_get_zotero_connection(username)
    if current is None or str(current.get("user_id") or "") != str(expected_user_id):
        return False
    db_upsert_zotero_connection(username, **updates)
    return True


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _sha256_obj(obj: Any) -> str:
    payload = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return _sha256_text(payload)


class _BackoffTracker:
    """Captures the maximum Zotero Backoff / Retry-After delay observed across all API calls in a sync run."""

    def __init__(self) -> None:
        self.max_seconds: int = 0

    def observe(self, client: Any) -> int:
        delay = int(getattr(client, "last_backoff_seconds", 0) or 0)
        if delay > self.max_seconds:
            self.max_seconds = delay
        return self.max_seconds


def _replace_zotero_link(
    username: str,
    entity_type: str,
    local_id: str,
    zotero_library: str,
    zotero_key: str,
    *,
    existing_link: Optional[dict] = None,
    last_synced_version: int = 0,
    base_snapshot: Any = None,
    local_hash: str = "",
) -> dict:
    """Upsert a `zotero_links` row, first deleting `existing_link` whenever its library, key, or local_id changed."""
    if existing_link is not None and (
        existing_link["zotero_library"] != zotero_library
        or existing_link["zotero_key"] != zotero_key
        or existing_link["local_id"] != local_id
    ):
        db_delete_zotero_link(existing_link["id"], username=username)
    return db_upsert_zotero_link(
        username,
        entity_type,
        local_id,
        zotero_library,
        zotero_key,
        last_synced_version=last_synced_version,
        base_snapshot=base_snapshot,
        local_hash=local_hash,
    )


def _get_api_key_for_user(username: str) -> str:
    try:
        stored = secrets.get(f"zotero:{username}")
    except HTTPException:
        stored = None
    api_key = str((stored or {}).get("api_key") or "").strip()
    if not api_key:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "zotero_api_key_missing",
                "params": {},
                "fallback": "Zotero API key is missing. Re-enter your API key in Settings.",
            },
        )
    return api_key


# ── Zotero Item <-> EasyPaper Bibliography Conversion ────────────────────────


def _unwrap_zotero_data(zotero_data: dict) -> dict:
    if not isinstance(zotero_data, dict):
        return {}
    if "itemType" not in zotero_data and isinstance(zotero_data.get("data"), dict):
        return zotero_data["data"]
    return zotero_data


def _extract_creators_as_authors(creators: Any) -> list[str]:
    if not isinstance(creators, list):
        return []
    preferred: list[dict] = [
        c for c in creators if isinstance(c, dict) and str(c.get("creatorType") or "").lower() == "author"
    ]
    selected = preferred if preferred else [c for c in creators if isinstance(c, dict)]

    authors: list[str] = []
    for creator in selected:
        literal = str(creator.get("name") or "").strip()
        if literal:
            authors.append(re.sub(r"\s+", " ", literal))
            continue
        first = str(creator.get("firstName") or "").strip()
        last = str(creator.get("lastName") or "").strip()
        full = f"{first} {last}".strip() if first and last else (last or first)
        if full:
            authors.append(re.sub(r"\s+", " ", full))
    return authors


def _authors_to_creators(authors: Any) -> list[dict[str, str]]:
    if not isinstance(authors, list):
        return []
    creators: list[dict[str, str]] = []
    for raw in authors:
        if not isinstance(raw, str):
            continue
        cleaned = re.sub(r"\s+", " ", raw).strip()
        if not cleaned:
            continue
        parts = _split_author_name(cleaned)
        if parts.get("literal"):
            creators.append({"creatorType": "author", "name": parts["literal"]})
        else:
            first = str(parts.get("given") or "").strip()
            last = str(parts.get("family") or "").strip()
            if last and first:
                creators.append({"creatorType": "author", "firstName": first, "lastName": last})
            elif last:
                creators.append({"creatorType": "author", "name": last})
            else:
                creators.append({"creatorType": "author", "name": cleaned})
    return creators


def _extract_explicit_citekey_from_zotero(zotero_data: dict) -> Optional[str]:
    data = _unwrap_zotero_data(zotero_data)
    extra = str(data.get("extra") or "")
    if not extra:
        return None
    m = _EXTRA_CITEKEY_RE.search(extra)
    if not m:
        return None
    cleaned = _sanitize_citekey(m.group(1))
    return cleaned or None


def zotero_item_to_bibliography(zotero_data: dict) -> dict:
    """Convert a Zotero Web/Local API item `data` dict (or full item envelope) into
    EasyPaper's canonical `documents.metadata["bibliography"]` schema.
    """
    data = _unwrap_zotero_data(zotero_data)
    item_type = str(data.get("itemType") or "").strip()
    entry_type = ZOTERO_TO_BIBTEX_TYPE.get(item_type, "misc")
    if item_type == "thesis":
        thesis_type = str(data.get("thesisType") or "").lower()
        if "master" in thesis_type or "m.s." in thesis_type or "msc" in thesis_type:
            entry_type = "mastersthesis"

    title = re.sub(r"\s+", " ", str(data.get("title") or "")).strip()
    authors = _extract_creators_as_authors(data.get("creators"))
    year = _extract_year(data.get("date"))

    publication_title = _clean_optional_str(data.get("publicationTitle"))
    proceedings_title = _clean_optional_str(data.get("proceedingsTitle"))
    conference_name = _clean_optional_str(data.get("conferenceName"))
    book_title = _clean_optional_str(data.get("bookTitle"))
    repository = _clean_optional_str(data.get("repository"))
    institution = _clean_optional_str(data.get("institution"))
    university = _clean_optional_str(data.get("university"))

    journal: Optional[str] = publication_title if entry_type == "article" else None
    booktitle: Optional[str] = None
    if entry_type == "inproceedings":
        booktitle = proceedings_title or conference_name
    elif entry_type == "incollection":
        booktitle = book_title or proceedings_title

    venue = (
        proceedings_title
        or conference_name
        or publication_title
        or book_title
        or repository
        or institution
        or university
    )

    volume = _clean_optional_str(data.get("volume"))
    issue = _clean_optional_str(data.get("issue"))
    pages = _normalize_pages(_clean_optional_str(data.get("pages")))
    publisher = _clean_optional_str(data.get("publisher")) or institution or university

    extra = str(data.get("extra") or "")
    raw_doi = _clean_optional_str(data.get("DOI"))
    if not raw_doi and extra:
        m_doi = _EXTRA_DOI_RE.search(extra)
        if m_doi:
            raw_doi = m_doi.group(1).strip()
    doi = _normalize_doi(raw_doi) if raw_doi else None

    url = _normalize_url(_clean_optional_str(data.get("url")))

    raw_arxiv: Optional[str] = None
    archive_id = _clean_optional_str(data.get("archiveID"))
    if archive_id:
        if "arxiv" in archive_id.lower() or "arxiv" in str(data.get("repository") or "").lower():
            raw_arxiv = _ARXIV_PREFIX_RE.sub("", archive_id).strip()
    if not raw_arxiv and extra:
        m_arxiv = _EXTRA_ARXIV_RE.search(extra)
        if m_arxiv:
            raw_arxiv = _ARXIV_PREFIX_RE.sub("", m_arxiv.group(1)).strip()

    explicit_citekey = _extract_explicit_citekey_from_zotero(data)

    raw_bib: dict[str, Any] = {
        "entry_type": entry_type,
        "title": title,
        "authors": authors,
        "year": year,
        "venue": venue,
        "booktitle": booktitle,
        "journal": journal,
        "volume": volume,
        "issue": issue,
        "pages": pages,
        "publisher": publisher,
        "doi": doi,
        "arxiv_id": raw_arxiv,
        "url": url,
        "source": "zotero",
    }
    if explicit_citekey:
        raw_bib["citekey"] = explicit_citekey
    return normalize_bibliography(raw_bib, fallback_title=title)


def bibliography_to_zotero_item(
    bib: dict,
    *,
    tags: list[dict],
    collections: list[str],
) -> dict:
    """Convert an EasyPaper bibliography dict into a Zotero Web API v3 item payload."""
    norm = normalize_bibliography(bib if isinstance(bib, dict) else {})
    entry_type = norm["entry_type"]
    arxiv_id = norm.get("arxiv_id")
    doi = norm.get("doi")

    if entry_type == "misc" and (arxiv_id or doi):
        item_type = "preprint"
    else:
        item_type = BIBTEX_TO_ZOTERO_TYPE.get(entry_type, "document")

    dedup_tags: list[dict[str, Any]] = []
    seen_tags: set[str] = set()
    for t in tags or []:
        if isinstance(t, str):
            tag_name = t.strip()
            tag_type = 0
        elif isinstance(t, dict):
            tag_name = str(t.get("tag") or "").strip()
            tag_type = int(t.get("type", 0) or 0)
        else:
            continue
        if not tag_name:
            continue
        key = tag_name.lower()
        if key in seen_tags:
            continue
        seen_tags.add(key)
        entry: dict[str, Any] = {"tag": tag_name}
        if tag_type:
            entry["type"] = tag_type
        dedup_tags.append(entry)

    dedup_cols: list[str] = []
    seen_cols: set[str] = set()
    for col in collections or []:
        col_str = str(col or "").strip()
        if not col_str or col_str in seen_cols:
            continue
        seen_cols.add(col_str)
        dedup_cols.append(col_str)

    payload: dict[str, Any] = {
        "itemType": item_type,
        "title": norm.get("title") or "",
        "creators": _authors_to_creators(norm.get("authors")),
        "date": str(norm["year"]) if norm.get("year") is not None else "",
        "url": norm.get("url") or "",
        "tags": dedup_tags,
        "collections": dedup_cols,
    }

    extra_lines: list[str] = []
    if norm.get("citekey"):
        extra_lines.append(f"Citation Key: {norm['citekey']}")

    if item_type == "journalArticle":
        payload["publicationTitle"] = norm.get("journal") or norm.get("venue") or ""
        payload["volume"] = norm.get("volume") or ""
        payload["issue"] = norm.get("issue") or ""
        payload["pages"] = norm.get("pages") or ""
        payload["DOI"] = doi or ""
        if arxiv_id:
            extra_lines.append(f"arXiv: {arxiv_id}")
    elif item_type == "conferencePaper":
        venue = norm.get("booktitle") or norm.get("venue") or ""
        payload["proceedingsTitle"] = venue
        payload["conferenceName"] = norm.get("venue") or venue
        payload["volume"] = norm.get("volume") or ""
        payload["pages"] = norm.get("pages") or ""
        payload["publisher"] = norm.get("publisher") or ""
        payload["DOI"] = doi or ""
        if arxiv_id:
            extra_lines.append(f"arXiv: {arxiv_id}")
    elif item_type == "bookSection":
        payload["bookTitle"] = norm.get("booktitle") or norm.get("venue") or ""
        payload["volume"] = norm.get("volume") or ""
        payload["pages"] = norm.get("pages") or ""
        payload["publisher"] = norm.get("publisher") or ""
        if doi:
            extra_lines.append(f"DOI: {doi}")
        if arxiv_id:
            extra_lines.append(f"arXiv: {arxiv_id}")
    elif item_type == "book":
        payload["volume"] = norm.get("volume") or ""
        payload["publisher"] = norm.get("publisher") or ""
        if doi:
            extra_lines.append(f"DOI: {doi}")
        if arxiv_id:
            extra_lines.append(f"arXiv: {arxiv_id}")
    elif item_type == "thesis":
        payload["thesisType"] = "Master's thesis" if entry_type == "mastersthesis" else "PhD thesis"
        payload["university"] = norm.get("publisher") or norm.get("venue") or ""
        if doi:
            extra_lines.append(f"DOI: {doi}")
    elif item_type == "report":
        payload["institution"] = norm.get("publisher") or norm.get("venue") or ""
        payload["pages"] = norm.get("pages") or ""
        if doi:
            extra_lines.append(f"DOI: {doi}")
    elif item_type == "preprint":
        payload["repository"] = norm.get("venue") or ("arXiv" if arxiv_id else "")
        payload["archiveID"] = f"arXiv:{arxiv_id}" if arxiv_id else ""
        payload["DOI"] = doi or ""
    else:  # document
        payload["publisher"] = norm.get("publisher") or ""
        if doi:
            extra_lines.append(f"DOI: {doi}")
        if arxiv_id:
            extra_lines.append(f"arXiv: {arxiv_id}")

    payload["extra"] = "\n".join(extra_lines)
    return payload


def _extract_unmanaged_extra_lines(extra: Any) -> list[str]:
    """Return non-empty lines from Zotero `extra` excluding EasyPaper-managed Citation Key / DOI / arXiv lines."""
    if not extra or not isinstance(extra, str):
        return []
    lines: list[str] = []
    for raw_line in extra.replace("\r\n", "\n").replace("\r", "\n").splitlines():
        stripped = raw_line.strip()
        if not stripped or _MANAGED_EXTRA_LINE_RE.match(stripped):
            continue
        lines.append(stripped)
    return lines


def _extract_non_author_creators(creators: Any) -> list[dict[str, Any]]:
    """Preserve non-author Zotero creators (e.g. editor, translator) when at least one author exists."""
    if not isinstance(creators, list):
        return []
    has_author = any(
        isinstance(c, dict) and str(c.get("creatorType") or "").lower() == "author"
        for c in creators
    )
    if not has_author:
        return []
    return [
        dict(c)
        for c in creators
        if isinstance(c, dict) and str(c.get("creatorType") or "").lower() != "author"
    ]


def _compose_merged_extra(
    *,
    unmanaged_lines: list[str],
    citekey: Optional[str],
    doi: Optional[str],
    arxiv_id: Optional[str],
    item_type: str,
) -> str:
    lines: list[str] = [line for line in (unmanaged_lines or []) if str(line or "").strip()]
    if citekey:
        lines.append(f"Citation Key: {citekey}")
    if doi and item_type not in _ZOTERO_NATIVE_DOI_TYPES:
        lines.append(f"DOI: {doi}")
    if arxiv_id and item_type != "preprint":
        lines.append(f"arXiv: {arxiv_id}")
    return "\n".join(lines)


def _build_patch_payload_for_linked_item(
    bib_full: dict[str, Any],
    bib_synced: dict[str, Any],
    base_bib: dict[str, Any],
    *,
    bib_changed: bool,
    tags_changed: bool,
    folder_changed: bool,
    outbound_tags: list[dict[str, Any]],
    outbound_cols: list[str],
    sync_tags: bool,
    sync_collections: bool,
    base_snap: dict[str, Any],
) -> dict[str, Any]:
    """Build a minimal surgical Zotero PATCH payload containing only changed sections.

    Preserves remote `itemType`, unmanaged `extra` lines (e.g. PMID/PMCID), and
    non-author creators (`editor`/`translator`) whenever `entry_type` did not change.
    """
    patch: dict[str, Any] = {}
    if folder_changed and sync_collections:
        patch["collections"] = list(outbound_cols)
    if tags_changed and sync_tags:
        patch["tags"] = list(outbound_tags)
    if not bib_changed:
        return patch

    changed_fields = {f for f in SYNCED_BIB_FIELDS if bib_synced.get(f) != base_bib.get(f)}
    if not changed_fields:
        return patch

    remote_item_type = str(base_snap.get("remote_item_type") or "").strip() or None
    unmanaged_extra = list(base_snap.get("unmanaged_extra_lines") or [])
    non_author_creators = list(base_snap.get("non_author_creators") or [])

    if "entry_type" in changed_fields or not remote_item_type:
        full_payload = bibliography_to_zotero_item(
            bib_full, tags=outbound_tags, collections=outbound_cols
        )
        if not (tags_changed and sync_tags):
            full_payload.pop("tags", None)
        if not (folder_changed and sync_collections):
            full_payload.pop("collections", None)
        if non_author_creators and isinstance(full_payload.get("creators"), list):
            full_payload["creators"] = list(full_payload["creators"]) + non_author_creators
        if unmanaged_extra:
            full_payload["extra"] = _compose_merged_extra(
                unmanaged_lines=unmanaged_extra,
                citekey=bib_full.get("citekey"),
                doi=bib_synced.get("doi"),
                arxiv_id=bib_synced.get("arxiv_id"),
                item_type=full_payload["itemType"],
            )
        patch.update(full_payload)
        return patch

    item_type = remote_item_type
    needs_extra_update = False

    if "title" in changed_fields:
        patch["title"] = bib_synced.get("title") or ""
    if "year" in changed_fields:
        patch["date"] = str(bib_synced["year"]) if bib_synced.get("year") is not None else ""
    if "url" in changed_fields:
        patch["url"] = bib_synced.get("url") or ""
    if "authors" in changed_fields:
        patch["creators"] = _authors_to_creators(bib_synced.get("authors")) + non_author_creators

    if changed_fields & {"venue", "journal", "booktitle"}:
        if item_type in ("journalArticle", "magazineArticle", "newspaperArticle"):
            patch["publicationTitle"] = bib_synced.get("journal") or bib_synced.get("venue") or ""
        elif item_type == "conferencePaper":
            venue = bib_synced.get("booktitle") or bib_synced.get("venue") or ""
            patch["proceedingsTitle"] = venue
            patch["conferenceName"] = bib_synced.get("venue") or venue
        elif item_type == "bookSection":
            patch["bookTitle"] = bib_synced.get("booktitle") or bib_synced.get("venue") or ""
        elif item_type == "preprint":
            patch["repository"] = bib_synced.get("venue") or ("arXiv" if bib_synced.get("arxiv_id") else "")
        elif item_type == "report":
            patch["institution"] = bib_synced.get("publisher") or bib_synced.get("venue") or ""
        elif item_type == "thesis":
            patch["university"] = bib_synced.get("publisher") or bib_synced.get("venue") or ""
        elif item_type == "webpage":
            patch["websiteTitle"] = bib_synced.get("venue") or ""

    if "volume" in changed_fields and item_type in _ZOTERO_VOLUME_TYPES:
        patch["volume"] = bib_synced.get("volume") or ""
    if "issue" in changed_fields and item_type in _ZOTERO_ISSUE_TYPES:
        patch["issue"] = bib_synced.get("issue") or ""
    if "pages" in changed_fields and item_type in _ZOTERO_PAGES_TYPES:
        patch["pages"] = bib_synced.get("pages") or ""
    if "publisher" in changed_fields:
        if item_type in _ZOTERO_PUBLISHER_TYPES:
            patch["publisher"] = bib_synced.get("publisher") or ""
        elif item_type == "report":
            patch["institution"] = bib_synced.get("publisher") or bib_synced.get("venue") or ""
        elif item_type == "thesis":
            patch["university"] = bib_synced.get("publisher") or bib_synced.get("venue") or ""

    if "doi" in changed_fields:
        if item_type in _ZOTERO_NATIVE_DOI_TYPES:
            patch["DOI"] = bib_synced.get("doi") or ""
        else:
            needs_extra_update = True

    if "arxiv_id" in changed_fields:
        if item_type == "preprint":
            arxiv_val = bib_synced.get("arxiv_id")
            patch["archiveID"] = f"arXiv:{arxiv_val}" if arxiv_val else ""
        else:
            needs_extra_update = True

    if needs_extra_update:
        patch["extra"] = _compose_merged_extra(
            unmanaged_lines=unmanaged_extra,
            citekey=bib_full.get("citekey"),
            doi=bib_synced.get("doi"),
            arxiv_id=bib_synced.get("arxiv_id"),
            item_type=item_type,
        )

    return patch


def _extract_synced_bib(bib: dict) -> dict[str, Any]:
    norm = normalize_bibliography(bib if isinstance(bib, dict) else {})
    result: dict[str, Any] = {}
    for field in SYNCED_BIB_FIELDS:
        val = norm.get(field)
        if field == "authors":
            result[field] = list(val) if isinstance(val, list) else []
        elif field == "year":
            result[field] = int(val) if isinstance(val, int) and not isinstance(val, bool) else None
        else:
            cleaned = str(val).strip() if val is not None else ""
            result[field] = cleaned or None
    return result


def _doc_metadata(doc: dict) -> dict[str, Any]:
    meta = doc.get("metadata")
    if isinstance(meta, dict):
        return meta
    if isinstance(meta, str):
        try:
            parsed = json.loads(meta)
            return parsed if isinstance(parsed, dict) else {}
        except (TypeError, ValueError):
            return {}
    return {}


def _doc_to_bibliography(doc: dict) -> dict[str, Any]:
    meta = _doc_metadata(doc)
    raw_bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    fallback_title = str(meta.get("title") or doc.get("filename") or "").strip()
    if fallback_title.lower().endswith(".pdf"):
        fallback_title = fallback_title[:-4].strip()
    merged = dict(raw_bib)
    if not merged.get("title") and fallback_title:
        merged["title"] = fallback_title
    if not merged.get("authors") and isinstance(meta.get("author"), str) and meta["author"].strip():
        merged["authors"] = [a.strip() for a in meta["author"].split(",") if a.strip()]
    return normalize_bibliography(merged, fallback_title=fallback_title)


# ── Managed Child Note Renderer & HTML -> Markdown Sanitizer ─────────────────


def _load_briefing_for_doc(doc_id: str, doc: dict) -> Optional[dict]:
    v3_map = db_list_page_insights_for_docs([doc_id], "adaptive_briefing_v3")
    primer_map = db_list_page_insights_for_docs([doc_id], "primer_v2")
    overview_map = db_list_page_insights_for_docs([doc_id], "document_overview_v2")
    preferred = tuple(
        lang
        for lang in (doc.get("preferred_target_language"), "en")
        if isinstance(lang, str) and lang.strip()
    )
    return _select_best_briefing(
        {
            "adaptive_briefing_v3": v3_map.get(doc_id) or [],
            "primer_v2": primer_map.get(doc_id) or [],
            "document_overview_v2": overview_map.get(doc_id) or [],
        },
        preferred,
    )


def _format_page_heading(page_key: str) -> str:
    text = str(page_key or "")
    m_page = re.match(r"^page_(\d+)$", text)
    if m_page:
        return f"Page {m_page.group(1)}"
    m_sec = re.match(r"^section_(\d+)$", text)
    if m_sec:
        return f"Section {m_sec.group(1)}"
    if text.isdigit():
        return f"Page {text}"
    return text or "Page"


def _escape_html(text: str) -> str:
    return html_lib.escape(str(text or ""), quote=True)


def _unwrap_page_map(blob: Any) -> dict:
    if not isinstance(blob, dict):
        return {}
    if isinstance(blob.get("data"), dict) and (
        len(blob) == 1
        or any(k in blob for k in ("revision", "updated_at", "item_versions", "tombstones"))
    ):
        return blob["data"]
    return _unwrap_mirror_dict(blob)


def _has_easypaper_authored_notes(
    doc: dict,
    *,
    annotations: dict,
    memos: dict,
    briefing: dict | None,
) -> bool:
    if _render_briefing_lines(briefing):
        return True
    ann_map = _unwrap_page_map(annotations)
    for items in ann_map.values():
        if isinstance(items, list):
            for item in items:
                if isinstance(item, dict) and (item.get("text") or (item.get("anchor") or {}).get("exact")):
                    return True
    memo_map = _unwrap_page_map(memos)
    for items in memo_map.values():
        if isinstance(items, list):
            for memo in items:
                if isinstance(memo, dict) and str(memo.get("content") or memo.get("text") or "").strip():
                    return True
    meta = _doc_metadata(doc)
    for note in normalize_external_notes(meta.get("external_notes") or []):
        if note.get("source") != "zotero":
            return True
    return False


def render_managed_child_note(
    doc: dict,
    *,
    annotations: dict,
    memos: dict,
    briefing: dict | None,
) -> tuple[str, str]:
    """Render a deterministic Zotero-safe HTML managed child note and its SHA-256 hash.

    Always starts with `<!-- easypaper-note:v1 doc={doc_id} -->` so sync can
    distinguish EasyPaper's managed note from hand-written Zotero notes.
    """
    doc_id = str(doc.get("id") or doc.get("doc_id") or "").strip()
    meta = _doc_metadata(doc)
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    title = str(bib.get("title") or meta.get("title") or doc.get("filename") or "Untitled").strip()

    header = MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id)
    parts: list[str] = [header, "<div>", f"<h2>EasyPaper Notes: {_escape_html(title)}</h2>"]

    # 1. Overview / Adaptive Briefing
    briefing_lines = _render_briefing_lines(briefing)
    if briefing_lines:
        parts.append("<h3>Overview</h3>")
        list_buf: list[str] = []

        def _flush_list() -> None:
            if list_buf:
                parts.append("<ul>" + "".join(list_buf) + "</ul>")
                list_buf.clear()

        for line in briefing_lines:
            stripped = line.strip()
            if not stripped:
                _flush_list()
                continue
            if stripped.startswith("### "):
                _flush_list()
                parts.append(f"<h4>{_escape_html(stripped[4:].strip())}</h4>")
            elif stripped.startswith("- "):
                list_buf.append(f"<li>{_escape_html(stripped[2:].strip())}</li>")
            else:
                _flush_list()
                parts.append(f"<p>{_escape_html(stripped)}</p>")
        _flush_list()

    # 2. Highlights & Underlines
    ann_map = _unwrap_page_map(annotations)
    highlight_items: list[str] = []
    for page_key in sorted(ann_map.keys(), key=_page_sort_key):
        items = ann_map.get(page_key)
        if not isinstance(items, list):
            continue
        page_label = _format_page_heading(page_key)
        for item in items:
            if not isinstance(item, dict):
                continue
            text = str(item.get("text") or (item.get("anchor") or {}).get("exact") or "").strip()
            if not text:
                continue
            highlight_items.append(
                f"<blockquote><p><strong>{_escape_html(page_label)}:</strong> "
                f"{_escape_html(text)}</p></blockquote>"
            )
    if highlight_items:
        parts.append("<h3>Highlights</h3>")
        parts.extend(highlight_items)

    # 3. Memos
    memo_map = _unwrap_page_map(memos)
    memo_blocks: list[str] = []
    for page_key in sorted(memo_map.keys(), key=_page_sort_key):
        items = memo_map.get(page_key)
        if not isinstance(items, list):
            continue
        page_label = _format_page_heading(page_key)
        page_items: list[str] = []
        for memo in items:
            if not isinstance(memo, dict):
                continue
            content = str(memo.get("content") or memo.get("text") or "").strip()
            if not content:
                continue
            anchor = str(
                memo.get("sentenceText")
                or memo.get("quote")
                or (memo.get("anchor") or {}).get("exact")
                or ""
            ).strip()
            block = ""
            if anchor:
                block += f"<blockquote><p>{_escape_html(anchor)}</p></blockquote>"
            block += f"<p>{_escape_html(content)}</p>"
            page_items.append(block)
        if page_items:
            memo_blocks.append(f"<h4>{_escape_html(page_label)}</h4>" + "".join(page_items))
    if memo_blocks:
        parts.append("<h3>Memos</h3>")
        parts.extend(memo_blocks)

    # 4. Document Notes (`external_notes` authored outside Zotero; never echo Zotero notes back)
    ext_notes = [
        n for n in normalize_external_notes(meta.get("external_notes") or [])
        if n.get("source") != "zotero"
    ]
    if ext_notes:
        parts.append("<h3>Document Notes</h3>")
        for note in ext_notes:
            ntitle = str(note.get("title") or "").strip()
            nbody = str(note.get("content_md") or "").strip()
            if ntitle:
                parts.append(f"<h4>{_escape_html(ntitle)}</h4>")
            if nbody:
                for para in re.split(r"\n{2,}", nbody):
                    para_clean = para.strip()
                    if para_clean:
                        escaped_para = _escape_html(para_clean).replace("\n", "<br/>")
                        parts.append(f"<p>{escaped_para}</p>")

    parts.append("</div>")
    rendered = "\n".join(parts)
    return rendered, _sha256_text(rendered)


def _is_safe_http_href(href: str) -> bool:
    try:
        scheme = (urlsplit(href.strip()).scheme or "").lower()
    except ValueError:
        return False
    return scheme in ("http", "https")


def _node_to_markdown(node: Any) -> str:
    if isinstance(node, Comment):
        return ""
    if isinstance(node, NavigableString):
        return str(node)
    if not isinstance(node, Tag):
        return ""

    name = (node.name or "").lower()
    if name in ("script", "style", "iframe", "object", "embed", "form", "noscript", "svg"):
        return ""
    if name == "br":
        return "\n"
    if name == "hr":
        return "\n\n---\n\n"

    children_md = "".join(_node_to_markdown(child) for child in node.children)

    if name in ("h1", "h2", "h3", "h4", "h5", "h6"):
        level = int(name[1])
        text = re.sub(r"\s+", " ", children_md).strip()
        return f"\n\n{'#' * level} {text}\n\n" if text else ""
    if name in ("strong", "b"):
        text = children_md.strip()
        return f"**{text}**" if text else ""
    if name in ("em", "i"):
        text = children_md.strip()
        return f"*{text}*" if text else ""
    if name == "code":
        if node.parent and getattr(node.parent, "name", "").lower() == "pre":
            return children_md
        text = children_md.strip()
        return f"`{text}`" if text else ""
    if name == "pre":
        code_text = node.get_text().strip("\n")
        return f"\n\n```\n{code_text}\n```\n\n" if code_text else ""
    if name == "a":
        text = re.sub(r"\s+", " ", children_md).strip()
        href = str(node.get("href") or "").strip()
        if href and _is_safe_http_href(href):
            label = text or href
            return f"[{label}]({href})"
        return text
    if name == "blockquote":
        inner = re.sub(r"\n{3,}", "\n\n", children_md).strip()
        if not inner:
            return ""
        quoted = "\n".join(f"> {line}" if line.strip() else ">" for line in inner.splitlines())
        return f"\n\n{quoted}\n\n"
    if name in ("ul", "ol"):
        items: list[str] = []
        idx = 1
        for child in node.find_all("li", recursive=False):
            li_text = re.sub(r"\n+", " ", _node_to_markdown(child)).strip()
            if not li_text:
                continue
            prefix = f"{idx}. " if name == "ol" else "- "
            items.append(f"{prefix}{li_text}")
            idx += 1
        return ("\n\n" + "\n".join(items) + "\n\n") if items else ""
    if name == "li":
        return children_md.strip()
    if name in ("p", "div", "section", "article", "header", "footer"):
        text = children_md.strip()
        return f"\n\n{text}\n\n" if text else ""

    return children_md


def html_note_to_markdown(html: str) -> str:
    """Sanitize Zotero HTML notes via BeautifulSoup and extract clean Markdown/text."""
    if not html or not isinstance(html, str):
        return ""
    soup = BeautifulSoup(html, "html.parser")
    for bad in soup.find_all(["script", "style", "iframe", "object", "embed", "form", "noscript", "svg"]):
        bad.decompose()
    for comment in soup.find_all(string=lambda s: isinstance(s, Comment)):
        comment.extract()
    raw_md = "".join(_node_to_markdown(child) for child in soup.contents)
    lines = [re.sub(r"[ \t]+", " ", line).rstrip() for line in raw_md.replace("\r\n", "\n").replace("\r", "\n").splitlines()]
    cleaned = "\n".join(lines)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned


def _strip_managed_note_header(html: str) -> str:
    if not html:
        return ""
    return _MANAGED_NOTE_HEADER_RE.sub("", html).strip()


def _extract_note_title(md: str, fallback: str = "Zotero Note") -> str:
    for line in (md or "").splitlines():
        cleaned = re.sub(r"^[#>\-\*\d\.\s]+", "", line).strip()
        if cleaned:
            return cleaned[:120]
    return fallback


def _is_managed_zotero_note(note_item: dict, *, linked_note_keys: set[str]) -> bool:
    key = str(note_item.get("key") or "").strip()
    if key and key in linked_note_keys:
        return True
    data = _unwrap_zotero_data(note_item)
    note_html = str(data.get("note") or "")
    if _MANAGED_NOTE_HEADER_RE.search(note_html):
        return True
    for tag in data.get("tags") or []:
        if isinstance(tag, dict) and str(tag.get("tag") or "").strip().lower() == MANAGED_NOTE_TAG:
            return True
    return False


# ── Tag, Collection & 3-Way Diff Helpers ─────────────────────────────────────


def _split_zotero_tags(raw_tags: Any) -> tuple[list[str], list[str]]:
    manual: list[str] = []
    auto: list[str] = []
    if not isinstance(raw_tags, list):
        return manual, auto
    for entry in raw_tags:
        if isinstance(entry, str):
            name = entry.strip()
            tag_type = 0
        elif isinstance(entry, dict):
            name = str(entry.get("tag") or "").strip()
            tag_type = int(entry.get("type", 0) or 0)
        else:
            continue
        if not name:
            continue
        if tag_type == 1:
            auto.append(name)
        else:
            manual.append(name)
    return normalize_user_tags(manual), normalize_user_tags(auto)


def _extract_ai_tags(meta: dict) -> list[str]:
    names: list[str] = []
    paper_tags = meta.get("paper_tags")
    if isinstance(paper_tags, dict):
        names.extend(flatten_categories(paper_tags))
    categories = meta.get("categories")
    if isinstance(categories, list):
        for cat in categories:
            if isinstance(cat, str) and cat.strip():
                names.append(cat.strip())
    return normalize_user_tags(names)


def _merge_tag_sets(base: list[str], local: list[str], remote: list[str]) -> list[str]:
    """3-way additive tag set merge (case-insensitive key, preserves first spelling)."""
    base_map = {t.lower(): t for t in normalize_user_tags(base)}
    local_map = {t.lower(): t for t in normalize_user_tags(local)}
    remote_map = {t.lower(): t for t in normalize_user_tags(remote)}

    base_keys = set(base_map)
    local_keys = set(local_map)
    remote_keys = set(remote_map)

    local_added = local_keys - base_keys
    local_removed = base_keys - local_keys
    remote_added = remote_keys - base_keys
    remote_removed = base_keys - remote_keys

    kept_keys = (base_keys | local_added | remote_added) - (local_removed - remote_added) - (remote_removed - local_added)

    ordered: list[str] = []
    seen: set[str] = set()
    for source in (local, remote, base):
        for tag in normalize_user_tags(source):
            lk = tag.lower()
            if lk in kept_keys and lk not in seen:
                seen.add(lk)
                ordered.append(tag)
    return ordered


def _build_outbound_zotero_tags(
    user_tags: list[str],
    *,
    ai_tags: list[str],
    remote_auto_tags: list[str],
    sync_auto_tags: bool,
) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    seen: set[str] = set()
    for tag in normalize_user_tags(list(user_tags) + list(ai_tags)):
        lk = tag.lower()
        if lk in seen:
            continue
        seen.add(lk)
        result.append({"tag": tag})
    if not sync_auto_tags:
        for tag in normalize_user_tags(remote_auto_tags):
            lk = tag.lower()
            if lk in seen:
                continue
            seen.add(lk)
            result.append({"tag": tag, "type": 1})
    return result


def _compute_primary_and_secondary_collections(
    remote_collections: list[str],
    col_to_folder: dict[str, str],
    *,
    current_primary_key: Optional[str] = None,
) -> tuple[Optional[str], list[str]]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for k in remote_collections or []:
        ks = str(k or "").strip()
        if ks and ks not in seen:
            seen.add(ks)
            cleaned.append(ks)
    if not cleaned:
        return None, []

    if current_primary_key and current_primary_key in cleaned:
        primary = current_primary_key
    else:
        primary = next((k for k in cleaned if k in col_to_folder), cleaned[0])
    secondary = [k for k in cleaned if k != primary]
    return primary, secondary


def _build_outbound_collections(
    primary_key: Optional[str],
    secondary_keys: list[str],
) -> list[str]:
    result: list[str] = []
    if primary_key:
        result.append(primary_key)
    for key in secondary_keys or []:
        cleaned = str(key or "").strip()
        if cleaned and cleaned not in result:
            result.append(cleaned)
    return result


def _three_way_diff_item(
    base_snap: dict[str, Any],
    local_snap: dict[str, Any],
    remote_snap: dict[str, Any],
    *,
    sync_tags: bool,
    sync_collections: bool,
) -> dict[str, Any]:
    base_bib = base_snap.get("bibliography") or {}
    local_bib = local_snap.get("bibliography") or {}
    remote_bib = remote_snap.get("bibliography") or {}

    merged_bib: dict[str, Any] = {}
    conflicting_fields: list[str] = []
    local_needs_update = False
    remote_needs_push = False

    for field in SYNCED_BIB_FIELDS:
        b = base_bib.get(field)
        l = local_bib.get(field)
        r = remote_bib.get(field)
        if l == r:
            merged_bib[field] = l
        elif l == b and r != b:
            merged_bib[field] = r
            local_needs_update = True
        elif r == b and l != b:
            merged_bib[field] = l
            remote_needs_push = True
        else:
            conflicting_fields.append(field)
            merged_bib[field] = l

    # Primary collection 3-way diff
    base_col = base_snap.get("primary_collection_key")
    local_col = local_snap.get("primary_collection_key")
    remote_col = remote_snap.get("primary_collection_key")
    merged_col = local_col
    if sync_collections:
        if local_col == remote_col:
            merged_col = local_col
        elif local_col == base_col and remote_col != base_col:
            merged_col = remote_col
            local_needs_update = True
        elif remote_col == base_col and local_col != base_col:
            merged_col = local_col
            remote_needs_push = True
        else:
            conflicting_fields.append("primary_collection_key")

    # Additive 3-way tag merge (never conflicts)
    local_tags = normalize_user_tags(local_snap.get("user_tags") or [])
    merged_tags = list(local_tags)
    if sync_tags:
        base_tags = normalize_user_tags(base_snap.get("user_tags") or [])
        remote_tags = normalize_user_tags(remote_snap.get("user_tags") or [])
        merged_tags = _merge_tag_sets(base_tags, local_tags, remote_tags)
        if {t.lower() for t in merged_tags} != {t.lower() for t in local_tags}:
            local_needs_update = True
        if {t.lower() for t in merged_tags} != {t.lower() for t in remote_tags}:
            remote_needs_push = True

    return {
        "conflicting_fields": conflicting_fields,
        "merged_bib": merged_bib,
        "merged_primary_collection_key": merged_col,
        "merged_tags": merged_tags,
        "local_needs_update": local_needs_update,
        "remote_needs_push": remote_needs_push,
    }


def _apply_bib_to_doc_metadata(
    doc: dict,
    new_bib_fields: dict[str, Any],
    *,
    remote_explicit_citekey: Optional[str],
    existing_keys: set[str],
    extra_updates: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Apply bibliography fields onto a document while strictly respecting `citekey_locked`."""
    meta = _doc_metadata(doc)
    existing_bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    merged_raw = dict(existing_bib)
    for field in SYNCED_BIB_FIELDS:
        if field in new_bib_fields:
            merged_raw[field] = new_bib_fields[field]

    citekey_locked = bool(existing_bib.get("citekey_locked"))
    existing_citekey = str(existing_bib.get("citekey") or "").strip()

    if citekey_locked and existing_citekey:
        normalized = normalize_bibliography(
            merged_raw,
            fallback_title=str(merged_raw.get("title") or meta.get("title") or ""),
            existing_keys=existing_keys,
            keep_locked_citekey=existing_citekey,
        )
    else:
        if remote_explicit_citekey:
            merged_raw["citekey"] = remote_explicit_citekey
            merged_raw["citekey_locked"] = False
        elif existing_citekey:
            merged_raw["citekey"] = existing_citekey
            merged_raw["citekey_locked"] = False
        normalized = normalize_bibliography(
            merged_raw,
            fallback_title=str(merged_raw.get("title") or meta.get("title") or ""),
            existing_keys=existing_keys,
        )

    updates: dict[str, Any] = {"bibliography": normalized}
    if normalized.get("title"):
        updates["title"] = normalized["title"]
    if extra_updates:
        updates.update(extra_updates)
    return updates


# ── Link Upgrade, Collections, Attachments & Notes Helpers ───────────────────


def _find_remote_link_with_local_upgrade(
    username: str,
    entity_type: str,
    library_key: str,
    zotero_key: str,
    *,
    dry_run: bool = False,
) -> Optional[dict]:
    link = db_get_zotero_link_by_remote(username, entity_type, library_key, zotero_key)
    if link is not None:
        return link
    if library_key.startswith("user:"):
        local_link = db_get_zotero_link_by_remote(username, entity_type, _LOCAL_LIBRARY_KEY, zotero_key)
        if local_link is not None:
            if dry_run:
                return {**local_link, "zotero_library": library_key}
            db_delete_zotero_link(local_link["id"], username=username)
            return db_upsert_zotero_link(
                username,
                entity_type,
                local_link["local_id"],
                library_key,
                zotero_key,
                last_synced_version=local_link["last_synced_version"],
                base_snapshot=local_link["base_snapshot"],
                local_hash=local_link.get("local_hash", ""),
            )
    return None


def _would_create_folder_cycle(
    folder_id: str,
    candidate_parent_id: Optional[str],
    folders_by_id: dict[str, dict],
) -> bool:
    if not candidate_parent_id:
        return False
    cur: Optional[str] = candidate_parent_id
    visited: set[str] = {folder_id}
    while cur:
        if cur in visited:
            return True
        visited.add(cur)
        parent_row = folders_by_id.get(cur)
        cur = parent_row.get("parent_id") if parent_row else None
    return False


def _upsert_collections_from_zotero(
    username: str,
    library_key: str,
    collections: list[dict],
    *,
    dry_run: bool = False,
) -> tuple[dict[str, str], int]:
    """Two-pass upsert of Zotero collections into EasyPaper `folders` preserving `parent_id`."""
    existing_links = db_list_zotero_links(username, entity_type="collection", zotero_library=library_key)
    col_to_folder: dict[str, str] = {l["zotero_key"]: l["local_id"] for l in existing_links}
    if library_key.startswith("user:"):
        for l in db_list_zotero_links(username, entity_type="collection", zotero_library=_LOCAL_LIBRARY_KEY):
            col_to_folder.setdefault(l["zotero_key"], l["local_id"])

    folders_by_id: dict[str, dict] = {f["id"]: f for f in db_list_folders(username)}
    synced_count = 0
    parsed_cols: list[tuple[str, int, str, Optional[str]]] = []

    for col in collections or []:
        if not isinstance(col, dict):
            continue
        data = _unwrap_zotero_data(col)
        if data.get("deleted"):
            continue
        col_key = str(col.get("key") or data.get("key") or "").strip()
        if not col_key:
            continue
        col_ver = int(col.get("version") or data.get("version") or 0)
        col_name = str(data.get("name") or "Untitled Collection").strip() or "Untitled Collection"
        raw_parent = data.get("parentCollection")
        parent_col_key = raw_parent.strip() if isinstance(raw_parent, str) and raw_parent.strip() else None
        parsed_cols.append((col_key, col_ver, col_name, parent_col_key))

    # Pass 1: Ensure every collection has a local folder_id
    for col_key, col_ver, col_name, parent_col_key in parsed_cols:
        link = _find_remote_link_with_local_upgrade(
            username, "collection", library_key, col_key, dry_run=dry_run
        )
        folder_id = link["local_id"] if link else None
        if folder_id and folder_id in folders_by_id:
            folder = folders_by_id[folder_id]
            if folder["name"] != col_name:
                if not dry_run:
                    db_update_folder(folder_id, username, name=col_name)
                folder = {**folder, "name": col_name}
                folders_by_id[folder_id] = folder
            col_to_folder[col_key] = folder_id
        else:
            if link and not dry_run:
                db_delete_zotero_link(link["id"], username=username)
            new_folder_id = f"zcol_{uuid.uuid4().hex[:12]}"
            if not dry_run:
                created = db_create_folder(new_folder_id, username, col_name, None, _DEFAULT_FOLDER_COLOR)
                folders_by_id[new_folder_id] = created
            else:
                folders_by_id[new_folder_id] = {
                    "id": new_folder_id,
                    "username": username,
                    "name": col_name,
                    "parent_id": None,
                    "color": _DEFAULT_FOLDER_COLOR,
                }
            col_to_folder[col_key] = new_folder_id
            synced_count += 1

    # Pass 2: Wire `parentCollection` -> `folders.parent_id` and update `zotero_links`
    for col_key, col_ver, col_name, parent_col_key in parsed_cols:
        folder_id = col_to_folder[col_key]
        folder = folders_by_id[folder_id]
        target_parent_id = col_to_folder.get(parent_col_key) if parent_col_key else None
        if target_parent_id and _would_create_folder_cycle(folder_id, target_parent_id, folders_by_id):
            target_parent_id = None
        if folder.get("parent_id") != target_parent_id:
            if not dry_run:
                db_update_folder(folder_id, username, parent_id=target_parent_id)
            folders_by_id[folder_id] = {**folder, "parent_id": target_parent_id}
        if not dry_run:
            snap = {"name": col_name, "parent_collection_key": parent_col_key}
            db_upsert_zotero_link(
                username,
                "collection",
                folder_id,
                library_key,
                col_key,
                last_synced_version=col_ver,
                base_snapshot=snap,
                local_hash=_sha256_obj({"name": col_name, "parent_id": target_parent_id}),
            )
            unlinked_tombstone = db_get_zotero_link_by_local(username, "collection_unlinked", folder_id)
            if unlinked_tombstone is not None:
                db_delete_zotero_link(unlinked_tombstone["id"], username=username)

    return col_to_folder, synced_count


def _select_pdf_attachment(attachments: list[dict]) -> Optional[dict]:
    for att in attachments or []:
        data = _unwrap_zotero_data(att)
        if data.get("deleted"):
            continue
        content_type = str(data.get("contentType") or "").lower()
        filename = str(data.get("filename") or data.get("title") or "").lower()
        if content_type == "application/pdf" or filename.endswith(".pdf"):
            return att
    return None


def _candidate_oa_pdf_url(bib: dict) -> Optional[str]:
    arxiv_id = str(bib.get("arxiv_id") or "").strip()
    if arxiv_id:
        return f"https://arxiv.org/pdf/{arxiv_id}.pdf"
    url = str(bib.get("url") or "").strip()
    if url and url.lower().endswith(".pdf"):
        return url
    return None


async def _resolve_pdf_for_remote_item(
    item_key: str,
    bib: dict,
    attachments: list[dict],
    *,
    library_key: str,
    library_prefix: str,
    conn: dict,
    web_client: Any,
    local_client: Any,
    backoff_tracker: Optional[_BackoffTracker] = None,
) -> tuple[Optional[bytes], str, Optional[str]]:
    """Resolve PDF bytes in spec order:
    (a) Zotero 7 Local API (personal library + prefer_local_api),
    (b) Zotero Cloud File Storage (if sync_pdfs),
    (c) OA PDF via SSRF-safe `web_import.fetch_url` (if sync_pdfs).
    """
    pdf_att = _select_pdf_attachment(attachments)
    att_key = str(pdf_att.get("key") or (_unwrap_zotero_data(pdf_att).get("key")) or "").strip() if pdf_att else ""
    att_filename = (
        str(_unwrap_zotero_data(pdf_att).get("filename") or _unwrap_zotero_data(pdf_att).get("title") or "").strip()
        if pdf_att
        else ""
    ) or f"{bib.get('citekey') or item_key}.pdf"

    # (a) Zotero 7 Local API first when local & preferred
    if local_client is not None and conn.get("prefer_local_api") and library_key.startswith("user:"):
        local_att_key = att_key
        if not local_att_key:
            try:
                children = await local_client.fetch_item_children(item_key)
                local_att = _select_pdf_attachment(
                    [c for c in children if (_unwrap_zotero_data(c).get("itemType") == "attachment")]
                )
                if local_att:
                    local_att_key = str(local_att.get("key") or "").strip()
                    att_filename = str(
                        _unwrap_zotero_data(local_att).get("filename") or att_filename
                    ).strip() or att_filename
            except (ZoteroLocalError, Exception):
                local_att_key = ""
        if local_att_key:
            try:
                data = await local_client.download_attachment_pdf(local_att_key)
                if data and data.startswith(b"%PDF-"):
                    return data, att_filename, None
            except (ZoteroLocalError, KeyError, Exception):
                pass

    # (b) Zotero Cloud File Storage
    if conn.get("sync_pdfs") and att_key:
        att_data = _unwrap_zotero_data(pdf_att)
        link_mode = str(att_data.get("linkMode") or "imported_file").strip().lower()
        if link_mode in ("", "imported_file", "imported_url"):
            try:
                data = await web_client.download_attachment_pdf(library_prefix, att_key)
                if backoff_tracker is not None:
                    backoff_tracker.observe(web_client)
                if data and data.startswith(b"%PDF-"):
                    return data, att_filename, None
            except ZoteroRateLimitError:
                if backoff_tracker is not None:
                    backoff_tracker.observe(web_client)
                raise
            except (ZoteroAPIError, KeyError, Exception):
                if backoff_tracker is not None:
                    backoff_tracker.observe(web_client)

    # (c) OA PDF fallback via SSRF-safe web_import.fetch_url
    oa_url = _candidate_oa_pdf_url(bib)
    if conn.get("sync_pdfs") and oa_url:
        result = None
        try:
            result = await asyncio.to_thread(web_import.fetch_url, oa_url)
            if result.kind == "remote_pdf":
                raw = result.read_bytes()
                if raw and raw.startswith(b"%PDF-"):
                    return raw, att_filename, oa_url
        except Exception:
            pass
        finally:
            if result is not None:
                result.cleanup()

    return None, att_filename, oa_url


def _build_external_note_entries_from_zotero(
    existing_notes: list[dict],
    note_items: list[dict],
    *,
    linked_note_keys: set[str],
) -> tuple[list[dict], bool]:
    """Merge hand-written Zotero child notes into `external_notes` keyed by `zotero_key`."""
    notes = normalize_external_notes(existing_notes)
    by_zkey = {n["zotero_key"]: idx for idx, n in enumerate(notes) if n.get("zotero_key")}
    now_iso = _now_utc().isoformat()
    changed = False

    for note_item in note_items or []:
        if _is_managed_zotero_note(note_item, linked_note_keys=linked_note_keys):
            continue
        data = _unwrap_zotero_data(note_item)
        if data.get("deleted"):
            continue
        nkey = str(note_item.get("key") or data.get("key") or "").strip()
        note_html = str(data.get("note") or "")
        md = html_note_to_markdown(note_html)
        if not md:
            continue
        title = _extract_note_title(md)
        if nkey and nkey in by_zkey:
            idx = by_zkey[nkey]
            cur = notes[idx]
            if cur.get("content_md") != md or cur.get("title") != title:
                notes[idx] = {**cur, "title": title, "content_md": md, "updated_at": now_iso}
                changed = True
        else:
            new_entry = {
                "id": f"zotero_{nkey}" if nkey else f"note_{uuid.uuid4().hex[:12]}",
                "source": "zotero",
                "title": title,
                "content_md": md,
                "zotero_key": nkey or None,
                "updated_at": now_iso,
            }
            if nkey:
                by_zkey[nkey] = len(notes)
            notes.append(new_entry)
            changed = True

    return normalize_external_notes(notes), changed


def _upsert_pending_import(
    username: str,
    *,
    source: str,
    external_key: str,
    bib: dict,
    folder_id: Optional[str],
    tags: list[str],
    note_html: Optional[str],
    pdf_url: Optional[str],
    existing_by_ext: dict[str, dict],
    dry_run: bool = False,
) -> bool:
    """Create or update a `pending_imports` entry keyed by `external_key`. Returns True if created/updated."""
    title = str(bib.get("title") or "Untitled").strip() or "Untitled"
    existing = existing_by_ext.get(external_key)
    if existing:
        if not dry_run:
            db_update_pending_import(
                existing["id"],
                username=username,
                title=title,
                bibliography=bib,
                folder_id=folder_id,
                tags=tags,
                note_html=note_html,
                pdf_url=pdf_url,
            )
        return False
    if not dry_run:
        created = db_create_pending_import(
            username,
            source,
            title,
            bib,
            external_key=external_key,
            folder_id=folder_id,
            tags=tags,
            note_html=note_html,
            pdf_url=pdf_url,
        )
        existing_by_ext[external_key] = created
    return True


def _upsert_external_note_by_zotero_key(
    doc_id: str,
    doc: dict,
    zotero_key: str,
    content_md: str,
) -> dict:
    """Update or append a Zotero note entry in `metadata["external_notes"]` without touching memos/annotations."""
    cur_meta = _doc_metadata(doc)
    cur_notes = normalize_external_notes(cur_meta.get("external_notes") or [])
    now_iso = _now_utc().isoformat()
    title = _extract_note_title(content_md)
    updated_existing = False
    for idx, entry in enumerate(cur_notes):
        if entry.get("zotero_key") == zotero_key:
            cur_notes[idx] = {**entry, "title": title, "content_md": content_md, "updated_at": now_iso}
            updated_existing = True
            break
    if not updated_existing:
        cur_notes.append(
            {
                "id": f"zotero_{zotero_key}",
                "source": "zotero",
                "title": title,
                "content_md": content_md,
                "zotero_key": zotero_key,
                "updated_at": now_iso,
            }
        )
    db_patch_document_metadata(doc_id, {"external_notes": normalize_external_notes(cur_notes)})
    return db_get_document(doc_id) or doc


def _record_existing_managed_note_link(
    username: str,
    doc_id: str,
    library_key: str,
    parent_item_key: str,
    note_items: list[dict],
) -> None:
    if db_get_zotero_link_by_local(username, "note", doc_id) is not None:
        return
    for n_item in note_items or []:
        if not _is_managed_zotero_note(n_item, linked_note_keys=set()):
            continue
        nk = str(n_item.get("key") or _unwrap_zotero_data(n_item).get("key") or "").strip()
        nv = int(n_item.get("version") or _unwrap_zotero_data(n_item).get("version") or 0)
        nh = _sha256_text(str(_unwrap_zotero_data(n_item).get("note") or ""))
        if nk:
            db_upsert_zotero_link(
                username,
                "note",
                doc_id,
                library_key,
                nk,
                last_synced_version=nv,
                base_snapshot={
                    "note_hash": nh,
                    "remote_hash": nh,
                    "parent_item_key": parent_item_key,
                },
                local_hash=nh,
            )
            return


def _process_remote_notes_for_doc(
    username: str,
    doc: dict,
    *,
    library_key: str,
    parent_item_key: str,
    note_items: list[dict],
    open_note_conflict_docs: set[str],
    summary: dict[str, Any],
    dry_run: bool = False,
) -> None:
    doc_id = doc["id"]
    existing_note_link = db_get_zotero_link_by_local(username, "note", doc_id)
    linked_note_keys: set[str] = set()
    if existing_note_link and existing_note_link["zotero_library"] == library_key:
        linked_note_keys.add(existing_note_link["zotero_key"])

    # 1. Hand-written Zotero notes -> `metadata["external_notes"]` (never overwrite on Zotero)
    meta = _doc_metadata(doc)
    merged_ext, ext_changed = _build_external_note_entries_from_zotero(
        meta.get("external_notes") or [],
        note_items,
        linked_note_keys=linked_note_keys,
    )
    if ext_changed and not dry_run:
        db_patch_document_metadata(doc_id, {"external_notes": merged_ext})
        doc = db_get_document(doc_id) or doc

    # 2. Managed child note conflict / pull detection
    for note_item in note_items:
        if not _is_managed_zotero_note(note_item, linked_note_keys=linked_note_keys):
            continue
        data = _unwrap_zotero_data(note_item)
        if data.get("deleted"):
            continue
        nkey = str(note_item.get("key") or data.get("key") or "").strip()
        nver = int(note_item.get("version") or data.get("version") or 0)
        remote_html = str(data.get("note") or "")
        remote_hash = _sha256_text(remote_html)

        annotations = db_get_annotations(doc_id) or {}
        memos = db_get_memos(doc_id) or {}
        briefing = _load_briefing_for_doc(doc_id, doc)
        local_html, local_hash = render_managed_child_note(
            doc, annotations=annotations, memos=memos, briefing=briefing
        )

        if existing_note_link is None:
            if not dry_run:
                db_upsert_zotero_link(
                    username,
                    "note",
                    doc_id,
                    library_key,
                    nkey,
                    last_synced_version=nver,
                    base_snapshot={
                        "note_hash": remote_hash,
                        "remote_hash": remote_hash,
                        "parent_item_key": parent_item_key,
                    },
                    local_hash=local_hash,
                )
            break

        base_snap = existing_note_link.get("base_snapshot") or {}
        base_remote_hash = str(base_snap.get("remote_hash") or base_snap.get("note_hash") or "")
        base_local_hash = str(existing_note_link.get("local_hash") or base_snap.get("note_hash") or "")

        remote_changed = remote_hash != base_remote_hash
        local_changed = local_hash != base_local_hash

        if remote_changed and local_changed and remote_hash != local_hash:
            if doc_id not in open_note_conflict_docs:
                if not dry_run:
                    db_create_zotero_conflict(
                        username,
                        "note",
                        doc_id,
                        library_key,
                        nkey,
                        "note_edit",
                        base={
                            "note_hash": base_remote_hash,
                            "parent_item_key": parent_item_key,
                        },
                        local={
                            "html": local_html,
                            "hash": local_hash,
                        },
                        remote={
                            "html": remote_html,
                            "markdown": html_note_to_markdown(remote_html),
                            "hash": remote_hash,
                            "version": nver,
                            "parent_item_key": parent_item_key,
                        },
                    )
                open_note_conflict_docs.add(doc_id)
                summary["conflicts_opened"] += 1
        elif remote_changed and not local_changed:
            # Remote-only edit to managed note: save into external_notes without touching memos/annotations
            remote_md = html_note_to_markdown(remote_html)
            if remote_md and not dry_run:
                doc = _upsert_external_note_by_zotero_key(doc_id, doc, nkey, remote_md)
                _, new_local_hash = render_managed_child_note(
                    doc, annotations=annotations, memos=memos, briefing=briefing
                )
                db_upsert_zotero_link(
                    username,
                    "note",
                    doc_id,
                    library_key,
                    nkey,
                    last_synced_version=nver,
                    base_snapshot={
                        "note_hash": new_local_hash,
                        "remote_hash": remote_hash,
                        "parent_item_key": parent_item_key,
                    },
                    local_hash=new_local_hash,
                )
            summary["pulled"] += 1
        elif nver > existing_note_link["last_synced_version"] and not dry_run:
            db_upsert_zotero_link(
                username,
                "note",
                doc_id,
                library_key,
                nkey,
                last_synced_version=nver,
                base_snapshot=base_snap,
                local_hash=existing_note_link.get("local_hash", ""),
            )
        break


def _has_local_item_changes(
    doc: dict,
    link: dict,
    *,
    local_primary_col_key: Optional[str],
    sync_tags: bool,
    sync_collections: bool,
) -> bool:
    base_snap = link.get("base_snapshot") or {}
    base_bib = base_snap.get("bibliography") or {}
    local_bib = _extract_synced_bib(_doc_to_bibliography(doc))
    if local_bib != base_bib:
        return True
    if sync_tags:
        meta = _doc_metadata(doc)
        local_tags = {t.lower() for t in normalize_user_tags(meta.get("user_tags") or [])}
        base_tags = {t.lower() for t in normalize_user_tags(base_snap.get("user_tags") or [])}
        if local_tags != base_tags:
            return True
    if sync_collections:
        if local_primary_col_key != base_snap.get("primary_collection_key"):
            return True
    return False


def _process_remote_deletions(
    username: str,
    *,
    library_key: str,
    deleted_payload: dict,
    conn: dict,
    folder_to_col: dict[str, str],
    doc_folder_map: dict[str, Optional[str]],
    open_item_conflict_docs: set[str],
    summary: dict[str, Any],
    dry_run: bool = False,
) -> None:
    policy = str(conn.get("remote_delete_policy") or "trash").strip().lower()

    for deleted_key in deleted_payload.get("items") or []:
        dkey = str(deleted_key or "").strip()
        if not dkey:
            continue

        # Check managed note deletion first
        note_link = db_get_zotero_link_by_remote(username, "note", library_key, dkey)
        if note_link is not None:
            if not dry_run:
                db_delete_zotero_link(note_link["id"], username=username)
            continue

        item_link = db_get_zotero_link_by_remote(username, "item", library_key, dkey)
        if item_link is None:
            continue

        doc_id = item_link["local_id"]
        doc = db_get_document(doc_id)
        if doc is None or doc.get("is_deleted"):
            if not dry_run:
                db_delete_zotero_link(item_link["id"], username=username)
                nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if nl:
                    db_delete_zotero_link(nl["id"], username=username)
            continue

        if has_local_only([doc]):
            # Privacy boundary: never soft-delete a local_only doc or expose its local metadata in a conflict.
            if not dry_run:
                db_delete_zotero_link(item_link["id"], username=username)
                nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if nl:
                    db_delete_zotero_link(nl["id"], username=username)
            continue

        if policy == "unlink_only":
            if not dry_run:
                db_delete_zotero_link(item_link["id"], username=username)
                nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if nl:
                    db_delete_zotero_link(nl["id"], username=username)
                # Mark locally unlinked so subsequent push passes do not resurrect the deleted Zotero item.
                db_patch_document_metadata(doc_id, {"zotero_unlinked": True})
            continue

        # Default policy: 'trash' (unless locally modified -> open edit_vs_remote_delete conflict)
        local_folder_id = doc_folder_map.get(doc_id)
        local_col_key = folder_to_col.get(local_folder_id) if local_folder_id else None
        locally_modified = _has_local_item_changes(
            doc,
            item_link,
            local_primary_col_key=local_col_key,
            sync_tags=bool(conn.get("sync_tags", True)),
            sync_collections=bool(conn.get("sync_collections", True)),
        )
        if locally_modified:
            if doc_id not in open_item_conflict_docs:
                if not dry_run:
                    meta = _doc_metadata(doc)
                    db_create_zotero_conflict(
                        username,
                        "item",
                        doc_id,
                        library_key,
                        dkey,
                        "edit_vs_remote_delete",
                        base=item_link.get("base_snapshot") or {},
                        local={
                            "bibliography": _extract_synced_bib(_doc_to_bibliography(doc)),
                            "user_tags": normalize_user_tags(meta.get("user_tags") or []),
                            "primary_collection_key": local_col_key,
                        },
                        remote={"deleted": True},
                    )
                open_item_conflict_docs.add(doc_id)
                summary["conflicts_opened"] += 1
        else:
            if not dry_run:
                db_soft_delete_document(doc_id)
                db_delete_zotero_link(item_link["id"], username=username)
                nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if nl:
                    db_delete_zotero_link(nl["id"], username=username)
            summary["pulled"] += 1

    # Deleted collections
    for deleted_col_key in deleted_payload.get("collections") or []:
        ckey = str(deleted_col_key or "").strip()
        if not ckey:
            continue
        col_link = db_get_zotero_link_by_remote(username, "collection", library_key, ckey)
        if col_link is None:
            continue
        if not dry_run:
            folder_id = col_link["local_id"]
            db_delete_zotero_link(col_link["id"], username=username)
            if policy == "trash":
                db_delete_folder(folder_id, username, delete_papers=False)
            elif policy == "unlink_only":
                # Persist an unlinked-folder tombstone so subsequent push phases do not resurrect it on Zotero.
                db_upsert_zotero_link(
                    username,
                    "collection_unlinked",
                    folder_id,
                    "unlinked",
                    f"unlinked:{folder_id}",
                    last_synced_version=0,
                    base_snapshot={"deleted_library": library_key, "deleted_collection_key": ckey},
                    local_hash="",
                )


# ── Pull Phase (Per Library) ─────────────────────────────────────────────────


async def _pull_library(
    username: str,
    *,
    library_key: str,
    library_prefix: str,
    since: int,
    conn: dict,
    web_client: Any,
    local_client: Any,
    open_item_conflict_docs: set[str],
    open_note_conflict_docs: set[str],
    summary: dict[str, Any],
    backoff_tracker: _BackoffTracker,
    dry_run: bool = False,
    dry_run_linked_doc_ids: Optional[set[str]] = None,
) -> int:
    """Pull collections, items, notes, and deletions for a single Zotero library.

    Returns `new_library_version`.
    """
    col_not_modified = True
    col_version = since
    collections: list[dict] = []

    if conn.get("sync_collections", True):
        collections, col_version, col_not_modified = await web_client.fetch_collections(
            library_prefix, since=since
        )
        backoff_tracker.observe(web_client)

    items, items_version, items_not_modified = await web_client.fetch_items(
        library_prefix, since=since
    )
    backoff_tracker.observe(web_client)

    # If both collections and items returned 304 Not Modified (at since > 0), nothing changed.
    if since > 0 and col_not_modified and items_not_modified:
        return max(since, col_version, items_version)

    deleted_payload: dict[str, Any] = {"collections": [], "items": []}
    deleted_version = since
    if since > 0:
        deleted_payload, deleted_version = await web_client.fetch_deleted(library_prefix, since=since)
        backoff_tracker.observe(web_client)

    new_version = max(since, col_version, items_version, deleted_version)

    # 1. Collections
    if conn.get("sync_collections", True) and not col_not_modified:
        col_to_folder, _ = _upsert_collections_from_zotero(
            username, library_key, collections, dry_run=dry_run
        )
    else:
        col_links = db_list_zotero_links(username, entity_type="collection", zotero_library=library_key)
        col_to_folder = {l["zotero_key"]: l["local_id"] for l in col_links}
        if library_key.startswith("user:"):
            for l in db_list_zotero_links(username, entity_type="collection", zotero_library=_LOCAL_LIBRARY_KEY):
                col_to_folder.setdefault(l["zotero_key"], l["local_id"])

    folder_to_col = {fid: ckey for ckey, fid in col_to_folder.items()}

    # 2. Partition items into top-level, attachments, notes, and inline-deleted keys
    top_level_items: list[dict] = []
    attachments_by_parent: dict[str, list[dict]] = {}
    notes_by_parent: dict[str, list[dict]] = {}
    inline_deleted_keys: list[str] = []

    for item in items or []:
        if not isinstance(item, dict):
            continue
        data = _unwrap_zotero_data(item)
        ikey = str(item.get("key") or data.get("key") or "").strip()
        if not ikey:
            continue
        if data.get("deleted"):
            inline_deleted_keys.append(ikey)
            continue
        itype = str(data.get("itemType") or "").strip()
        if itype == "attachment":
            parent = str(data.get("parentItem") or "").strip()
            if parent:
                attachments_by_parent.setdefault(parent, []).append(item)
        elif itype == "note":
            parent = str(data.get("parentItem") or "").strip()
            if parent:
                notes_by_parent.setdefault(parent, []).append(item)
        elif itype == "annotation":
            continue
        else:
            top_level_items.append(item)

    if inline_deleted_keys:
        merged_del_items = list(dict.fromkeys([*(deleted_payload.get("items") or []), *inline_deleted_keys]))
        deleted_payload = {**deleted_payload, "items": merged_del_items}

    active_docs = db_list_documents(username, document_mode="research")
    doc_folder_map = db_get_document_folder_map(username)
    existing_pending_by_ext = {
        p["external_key"]: p
        for p in db_list_pending_imports(username)
        if p.get("external_key")
    }
    sync_tags = bool(conn.get("sync_tags", True))
    sync_auto_tags = bool(conn.get("sync_auto_tags", False))
    sync_collections = bool(conn.get("sync_collections", True))
    sync_notes = bool(conn.get("sync_notes", True))

    # 3. Process top-level items
    for item in top_level_items:
        data = _unwrap_zotero_data(item)
        zkey = str(item.get("key") or data.get("key") or "").strip()
        zver = int(item.get("version") or data.get("version") or 0)
        remote_bib_full = zotero_item_to_bibliography(data)
        remote_bib = _extract_synced_bib(remote_bib_full)
        remote_explicit_citekey = _extract_explicit_citekey_from_zotero(data)
        remote_item_type = str(data.get("itemType") or "").strip() or None
        remote_unmanaged_extra = _extract_unmanaged_extra_lines(data.get("extra"))
        remote_non_author_creators = _extract_non_author_creators(data.get("creators"))
        remote_manual_tags, remote_auto_tags = _split_zotero_tags(data.get("tags"))
        remote_effective_tags = (
            normalize_user_tags(remote_manual_tags + remote_auto_tags)
            if sync_auto_tags
            else list(remote_manual_tags)
        )
        remote_raw_cols = [str(c).strip() for c in (data.get("collections") or []) if str(c).strip()]

        link = _find_remote_link_with_local_upgrade(
            username, "item", library_key, zkey, dry_run=dry_run
        )

        # 3a. Already linked item -> 3-way diff
        if link is not None:
            doc_id = link["local_id"]
            doc = db_get_document(doc_id)
            if doc is None:
                if not dry_run:
                    db_delete_zotero_link(link["id"], username=username)
                continue
            if doc.get("is_deleted") or has_local_only([doc]):
                continue
            if doc_id in open_item_conflict_docs:
                # Parent item has an open field_edit conflict; still import/update child notes in this delta!
                if sync_notes and notes_by_parent.get(zkey):
                    _process_remote_notes_for_doc(
                        username,
                        doc,
                        library_key=library_key,
                        parent_item_key=zkey,
                        note_items=notes_by_parent[zkey],
                        open_note_conflict_docs=open_note_conflict_docs,
                        summary=summary,
                        dry_run=dry_run,
                    )
                continue

            base_snap = dict(link.get("base_snapshot") or {})
            base_primary_col = base_snap.get("primary_collection_key")
            remote_primary_col, remote_secondary_cols = _compute_primary_and_secondary_collections(
                remote_raw_cols,
                col_to_folder,
                current_primary_key=base_primary_col,
            )

            meta = _doc_metadata(doc)
            local_folder_id = doc_folder_map.get(doc_id)
            local_primary_col = folder_to_col.get(local_folder_id) if local_folder_id else None
            local_snap = {
                "bibliography": _extract_synced_bib(_doc_to_bibliography(doc)),
                "user_tags": normalize_user_tags(meta.get("user_tags") or []),
                "primary_collection_key": local_primary_col,
            }
            # Exclude previously pushed AI tags from remote_effective_tags when comparing user_tags
            pushed_ai = {t.lower() for t in (base_snap.get("pushed_ai_tags") or [])}
            local_user_lower = {t.lower() for t in local_snap["user_tags"]}
            effective_remote_user_tags = [
                t for t in remote_effective_tags if t.lower() not in (pushed_ai - local_user_lower)
            ]

            remote_snap = {
                "bibliography": remote_bib,
                "user_tags": effective_remote_user_tags,
                "remote_auto_tags": remote_auto_tags,
                "primary_collection_key": remote_primary_col,
                "secondary_collection_keys": remote_secondary_cols,
                "pushed_ai_tags": list(base_snap.get("pushed_ai_tags") or []),
                "remote_item_type": remote_item_type,
                "unmanaged_extra_lines": remote_unmanaged_extra,
                "non_author_creators": remote_non_author_creators,
                "explicit_citekey": remote_explicit_citekey,
                "version": zver,
            }

            diff = _three_way_diff_item(
                base_snap,
                local_snap,
                remote_snap,
                sync_tags=sync_tags,
                sync_collections=sync_collections,
            )

            if diff["conflicting_fields"]:
                if not dry_run:
                    db_create_zotero_conflict(
                        username,
                        "item",
                        doc_id,
                        library_key,
                        zkey,
                        "field_edit",
                        base=base_snap,
                        local=local_snap,
                        remote=remote_snap,
                    )
                open_item_conflict_docs.add(doc_id)
                summary["conflicts_opened"] += 1
                # Still import hand-written child notes delivered in the same delta!
                if sync_notes and notes_by_parent.get(zkey):
                    _process_remote_notes_for_doc(
                        username,
                        doc,
                        library_key=library_key,
                        parent_item_key=zkey,
                        note_items=notes_by_parent[zkey],
                        open_note_conflict_docs=open_note_conflict_docs,
                        summary=summary,
                        dry_run=dry_run,
                    )
                continue

            if diff["local_needs_update"]:
                # Both disjoint auto-merge (local_needs_update & remote_needs_push) and remote-only updates:
                # apply merged fields locally, keeping base_snapshot = remote_snap so Push sends local-only edits.
                if not dry_run:
                    existing_keys = collect_user_citekeys(username, exclude_doc_id=doc_id)
                    extra_meta = {"user_tags": diff["merged_tags"]} if sync_tags else None
                    meta_updates = _apply_bib_to_doc_metadata(
                        doc,
                        diff["merged_bib"],
                        remote_explicit_citekey=remote_explicit_citekey,
                        existing_keys=existing_keys,
                        extra_updates=extra_meta,
                    )
                    db_patch_document_metadata(doc_id, meta_updates)
                    merged_col = diff["merged_primary_collection_key"]
                    if sync_collections and merged_col != local_primary_col:
                        target_fid = col_to_folder.get(merged_col) if merged_col else None
                        db_move_documents_to_folder([doc_id], username, target_fid)
                        doc_folder_map[doc_id] = target_fid
                    db_upsert_zotero_link(
                        username,
                        "item",
                        doc_id,
                        library_key,
                        zkey,
                        last_synced_version=zver,
                        base_snapshot={k: v for k, v in remote_snap.items() if k not in ("version", "explicit_citekey")},
                        local_hash=_sha256_obj(remote_bib if diff["remote_needs_push"] else diff["merged_bib"]),
                    )
                if diff["remote_needs_push"]:
                    summary["merged"] += 1
                else:
                    summary["pulled"] += 1
            else:
                # Only local changed or no change: refresh remote version, secondary keys, & remote metadata preservation fields
                if not dry_run:
                    updated_base = {
                        **base_snap,
                        "remote_auto_tags": remote_auto_tags,
                        "secondary_collection_keys": remote_secondary_cols,
                        "remote_item_type": remote_item_type,
                        "unmanaged_extra_lines": remote_unmanaged_extra,
                        "non_author_creators": remote_non_author_creators,
                    }
                    if zver > link["last_synced_version"] or updated_base != base_snap:
                        db_upsert_zotero_link(
                            username,
                            "item",
                            doc_id,
                            library_key,
                            zkey,
                            last_synced_version=max(zver, link["last_synced_version"]),
                            base_snapshot=updated_base,
                            local_hash=link.get("local_hash", ""),
                        )

            if sync_notes and notes_by_parent.get(zkey):
                refreshed = db_get_document(doc_id) or doc
                _process_remote_notes_for_doc(
                    username,
                    refreshed,
                    library_key=library_key,
                    parent_item_key=zkey,
                    note_items=notes_by_parent[zkey],
                    open_note_conflict_docs=open_note_conflict_docs,
                    summary=summary,
                    dry_run=dry_run,
                )
            continue

        # 3b. Unlinked remote item -> deduplicate against user's active non-local_only docs
        dedup_candidates = [d for d in active_docs if not has_local_only([d])]
        matched_doc = find_matching_document(dedup_candidates, remote_bib_full)
        remote_primary_col, remote_secondary_cols = _compute_primary_and_secondary_collections(
            remote_raw_cols, col_to_folder
        )
        primary_folder_id = col_to_folder.get(remote_primary_col) if remote_primary_col else None

        if matched_doc is not None:
            doc_id = matched_doc["id"]
            existing_local_link = db_get_zotero_link_by_local(username, "item", doc_id)
            if existing_local_link is not None:
                # Personal library ALWAYS wins deduplication over Group libraries!
                if existing_local_link["zotero_library"].startswith("user:") and library_key.startswith("group:"):
                    continue
                if existing_local_link["zotero_library"].startswith("group:") and library_key.startswith("user:"):
                    if not dry_run:
                        db_delete_zotero_link(existing_local_link["id"], username=username)
                        existing_note_link = db_get_zotero_link_by_local(username, "note", doc_id)
                        if existing_note_link is not None and existing_note_link["zotero_library"] != library_key:
                            db_delete_zotero_link(existing_note_link["id"], username=username)
                else:
                    # Already linked in same library (different key) -> skip to prevent duplicates
                    continue

            if not dry_run:
                meta = _doc_metadata(matched_doc)
                cur_bib = _extract_synced_bib(_doc_to_bibliography(matched_doc))
                merged_bib = dict(cur_bib)
                for field in SYNCED_BIB_FIELDS:
                    if not merged_bib.get(field) and remote_bib.get(field):
                        merged_bib[field] = remote_bib[field]
                extra_meta: dict[str, Any] = {}
                if sync_tags:
                    cur_tags = normalize_user_tags(meta.get("user_tags") or [])
                    extra_meta["user_tags"] = normalize_user_tags(cur_tags + remote_effective_tags)
                if sync_notes and notes_by_parent.get(zkey):
                    merged_ext, ext_changed = _build_external_note_entries_from_zotero(
                        meta.get("external_notes") or [],
                        notes_by_parent[zkey],
                        linked_note_keys=set(),
                    )
                    if ext_changed:
                        extra_meta["external_notes"] = merged_ext
                existing_keys = collect_user_citekeys(username, exclude_doc_id=doc_id)
                meta_updates = _apply_bib_to_doc_metadata(
                    matched_doc,
                    merged_bib,
                    remote_explicit_citekey=remote_explicit_citekey,
                    existing_keys=existing_keys,
                    extra_updates=extra_meta or None,
                )
                db_patch_document_metadata(doc_id, meta_updates, remove_keys=("zotero_unlinked",))
                if sync_collections and primary_folder_id and not doc_folder_map.get(doc_id):
                    db_move_documents_to_folder([doc_id], username, primary_folder_id)
                    doc_folder_map[doc_id] = primary_folder_id
                db_upsert_zotero_link(
                    username,
                    "item",
                    doc_id,
                    library_key,
                    zkey,
                    last_synced_version=zver,
                    base_snapshot={
                        "bibliography": remote_bib,
                        "user_tags": remote_effective_tags,
                        "remote_auto_tags": remote_auto_tags,
                        "primary_collection_key": remote_primary_col,
                        "secondary_collection_keys": remote_secondary_cols,
                        "pushed_ai_tags": [],
                        "remote_item_type": remote_item_type,
                        "unmanaged_extra_lines": remote_unmanaged_extra,
                        "non_author_creators": remote_non_author_creators,
                    },
                    local_hash=_sha256_obj(remote_bib),
                )
                if sync_notes and notes_by_parent.get(zkey):
                    _record_existing_managed_note_link(
                        username, doc_id, library_key, zkey, notes_by_parent[zkey]
                    )
            elif dry_run_linked_doc_ids is not None:
                dry_run_linked_doc_ids.add(doc_id)
            summary["merged"] += 1
            continue

        # 3c. Brand-new remote item -> resolve PDF or queue pending_imports
        pdf_bytes: Optional[bytes] = None
        att_filename = f"{remote_bib_full.get('citekey') or zkey}.pdf"
        oa_url: Optional[str] = None
        if not dry_run:
            pdf_bytes, att_filename, oa_url = await _resolve_pdf_for_remote_item(
                zkey,
                remote_bib_full,
                attachments_by_parent.get(zkey) or [],
                library_key=library_key,
                library_prefix=library_prefix,
                conn=conn,
                web_client=web_client,
                local_client=local_client,
                backoff_tracker=backoff_tracker,
            )
        else:
            if _select_pdf_attachment(attachments_by_parent.get(zkey) or []):
                summary["pulled"] += 1
            else:
                summary["pending_pdfs"] += 1
            continue

        item_notes = notes_by_parent.get(zkey) or []
        ext_notes: list[dict] = []
        if sync_notes and item_notes:
            ext_notes, _ = _build_external_note_entries_from_zotero(
                [], item_notes, linked_note_keys=set()
            )

        if pdf_bytes is not None:
            try:
                ingested = await ingest_pdf_with_bibliography(
                    username,
                    pdf_bytes,
                    att_filename,
                    remote_bib_full,
                    folder_id=primary_folder_id if sync_collections else None,
                    user_tags=remote_effective_tags if sync_tags else None,
                    external_notes=ext_notes if sync_notes else None,
                    document_mode="research",
                )
            except Exception as exc:
                logger.warning("Failed to ingest Zotero PDF for item %s: %s", zkey, exc)
                pdf_bytes = None
            else:
                doc_id = ingested["id"]
                active_docs.append(ingested)
                doc_folder_map[doc_id] = primary_folder_id if sync_collections else None
                db_upsert_zotero_link(
                    username,
                    "item",
                    doc_id,
                    library_key,
                    zkey,
                    last_synced_version=zver,
                    base_snapshot={
                        "bibliography": _extract_synced_bib(ingested["bibliography"]),
                        "user_tags": remote_effective_tags if sync_tags else [],
                        "remote_auto_tags": remote_auto_tags,
                        "primary_collection_key": remote_primary_col,
                        "secondary_collection_keys": remote_secondary_cols,
                        "pushed_ai_tags": [],
                        "remote_item_type": remote_item_type,
                        "unmanaged_extra_lines": remote_unmanaged_extra,
                        "non_author_creators": remote_non_author_creators,
                    },
                    local_hash=_sha256_obj(_extract_synced_bib(ingested["bibliography"])),
                )
                # Remove any stale pending_imports entry for this zotero key
                if zkey in existing_pending_by_ext:
                    db_delete_pending_import(existing_pending_by_ext[zkey]["id"], username=username)
                    existing_pending_by_ext.pop(zkey, None)

                # Record managed child note link if remote already had one
                if sync_notes and item_notes:
                    _record_existing_managed_note_link(
                        username, doc_id, library_key, zkey, item_notes
                    )
                summary["pulled"] += 1
                continue

        # No obtainable PDF -> queue in pending_imports preserving Zotero link context & all notes
        existing_pending_row = existing_pending_by_ext.get(zkey)
        existing_pending_lib = (
            ((existing_pending_row.get("bibliography") or {}).get("_zotero_pending_link") or {}).get("zotero_library")
            if isinstance(existing_pending_row, dict)
            else None
        )
        if not (
            isinstance(existing_pending_lib, str)
            and existing_pending_lib.startswith("user:")
            and library_key.startswith("group:")
        ):
            pending_bib = {
                **remote_bib_full,
                "_zotero_pending_link": {
                    "zotero_library": library_key,
                    "zotero_key": zkey,
                    "last_synced_version": zver,
                    "base_snapshot": {
                        "bibliography": remote_bib,
                        "user_tags": remote_effective_tags if sync_tags else [],
                        "remote_auto_tags": remote_auto_tags,
                        "primary_collection_key": remote_primary_col,
                        "secondary_collection_keys": remote_secondary_cols,
                        "pushed_ai_tags": [],
                        "remote_item_type": remote_item_type,
                        "unmanaged_extra_lines": remote_unmanaged_extra,
                        "non_author_creators": remote_non_author_creators,
                    },
                },
            }
            pending_note_html = json.dumps(ext_notes, ensure_ascii=False) if ext_notes else None
            _upsert_pending_import(
                username,
                source="zotero_web",
                external_key=zkey,
                bib=pending_bib,
                folder_id=primary_folder_id if sync_collections else None,
                tags=remote_effective_tags if sync_tags else [],
                note_html=pending_note_html,
                pdf_url=oa_url,
                existing_by_ext=existing_pending_by_ext,
                dry_run=dry_run,
            )
            summary["pending_pdfs"] += 1

    # 4. Process notes attached to ALREADY-LINKED items that were NOT themselves in top_level_items
    if sync_notes:
        seen_top_keys = {
            str(it.get("key") or _unwrap_zotero_data(it).get("key") or "").strip()
            for it in top_level_items
        }
        for parent_key, p_notes in notes_by_parent.items():
            if parent_key in seen_top_keys:
                continue
            parent_link = _find_remote_link_with_local_upgrade(
                username, "item", library_key, parent_key, dry_run=dry_run
            )
            if parent_link is None:
                continue
            doc = db_get_document(parent_link["local_id"])
            if doc is None or doc.get("is_deleted") or has_local_only([doc]):
                continue
            _process_remote_notes_for_doc(
                username,
                doc,
                library_key=library_key,
                parent_item_key=parent_key,
                note_items=p_notes,
                open_note_conflict_docs=open_note_conflict_docs,
                summary=summary,
                dry_run=dry_run,
            )

    # 5. Process remote deletions
    if deleted_payload.get("items") or deleted_payload.get("collections"):
        _process_remote_deletions(
            username,
            library_key=library_key,
            deleted_payload=deleted_payload,
            conn=conn,
            folder_to_col=folder_to_col,
            doc_folder_map=doc_folder_map,
            open_item_conflict_docs=open_item_conflict_docs,
            summary=summary,
            dry_run=dry_run,
        )

    return new_version


# ── Push Phase Helpers ───────────────────────────────────────────────────────


def _topological_sort_folders(folders: list[dict]) -> list[dict]:
    by_id = {f["id"]: f for f in folders}
    visited: set[str] = set()
    ordered: list[dict] = []

    def _visit(fid: str, stack: set[str]) -> None:
        if fid in visited or fid in stack:
            return
        folder = by_id.get(fid)
        if not folder:
            return
        stack.add(fid)
        pid = folder.get("parent_id")
        if pid and pid in by_id:
            _visit(pid, stack)
        stack.discard(fid)
        visited.add(fid)
        ordered.append(folder)

    for f in folders:
        _visit(f["id"], set())
    return ordered


def _extract_write_result(resp: dict, index: int = 0) -> tuple[Optional[str], Optional[int], Any]:
    idx = str(index)
    failed = (resp.get("failed") or {}).get(idx)
    if failed is not None:
        return None, None, failed
    successful_obj = (resp.get("successful") or {}).get(idx)
    key: Optional[str] = None
    ver: Optional[int] = None
    if isinstance(successful_obj, dict):
        key = str(successful_obj.get("key") or (successful_obj.get("data") or {}).get("key") or "").strip() or None
        raw_v = successful_obj.get("version")
        if not isinstance(raw_v, int) or isinstance(raw_v, bool):
            raw_v = (successful_obj.get("data") or {}).get("version")
        if isinstance(raw_v, int) and not isinstance(raw_v, bool):
            ver = raw_v
    if not key:
        raw_key = (resp.get("success") or {}).get(idx)
        key = str(raw_key).strip() if raw_key else None
    if ver is None:
        lmv = resp.get("last_modified_version")
        if isinstance(lmv, int) and not isinstance(lmv, bool):
            ver = lmv
    return key, ver, None


async def _push_folders(
    username: str,
    *,
    conn: dict,
    personal_library: str,
    personal_prefix: str,
    web_client: Any,
    summary: dict[str, Any],
    backoff_tracker: _BackoffTracker,
    dry_run: bool = False,
) -> tuple[dict[tuple[str, str], str], dict[str, int], dict[str, int]]:
    """Push new folders exclusively to personal library, and updated linked folders where allowed.

    Returns `(folder_to_col_by_lib, pushed_versions_by_lib, pushed_counts_by_lib)`.
    """
    all_col_links = db_list_zotero_links(username, entity_type="collection")
    link_by_folder: dict[str, dict] = {l["local_id"]: l for l in all_col_links}
    folder_to_col: dict[tuple[str, str], str] = {}
    for l in all_col_links:
        folder_to_col[(l["zotero_library"], l["local_id"])] = l["zotero_key"]
        if l["zotero_library"] == _LOCAL_LIBRARY_KEY:
            folder_to_col.setdefault((personal_library, l["local_id"]), l["zotero_key"])
    pushed_versions: dict[str, int] = {}
    pushed_counts: dict[str, int] = {}

    if not conn.get("sync_collections", True):
        return folder_to_col, pushed_versions, pushed_counts

    allow_group_push = bool(conn.get("allow_group_folder_push", False))
    unlinked_folder_ids = {
        l["local_id"]
        for l in db_list_zotero_links(username, entity_type="collection_unlinked")
    }
    folders = _topological_sort_folders(db_list_folders(username))

    for folder in folders:
        fid = folder["id"]
        link = link_by_folder.get(fid)
        parent_id = folder.get("parent_id")

        if link is None:
            if fid in unlinked_folder_ids:
                continue
            # Brand-new local folder ALWAYS pushes exclusively to personal library!
            parent_col_key = folder_to_col.get((personal_library, parent_id)) if parent_id else None
            payload = {"name": folder["name"], "parentCollection": parent_col_key or False}
            if dry_run:
                summary["pushed"] += 1
                continue
            resp = await web_client.write_collections(personal_prefix, [payload])
            backoff_tracker.observe(web_client)
            new_key, new_ver, fail = _extract_write_result(resp, 0)
            if fail is not None or not new_key:
                summary["errors"].append({"code": "zotero_collection_push_failed", "folder_id": fid, "detail": str(fail)})
                continue
            ver = int(new_ver or 0)
            db_upsert_zotero_link(
                username,
                "collection",
                fid,
                personal_library,
                new_key,
                last_synced_version=ver,
                base_snapshot={"name": folder["name"], "parent_collection_key": parent_col_key},
                local_hash=_sha256_obj({"name": folder["name"], "parent_id": parent_id}),
            )
            folder_to_col[(personal_library, fid)] = new_key
            pushed_versions[personal_library] = max(pushed_versions.get(personal_library, 0), ver)
            pushed_counts[personal_library] = pushed_counts.get(personal_library, 0) + 1
            summary["pushed"] += 1
        else:
            target_lib = link["zotero_library"]
            if target_lib == _LOCAL_LIBRARY_KEY:
                target_lib = personal_library
            if target_lib.startswith("group:") and not allow_group_push:
                continue
            base_snap = link.get("base_snapshot") or {}
            parent_col_key = folder_to_col.get((target_lib, parent_id)) if parent_id else None
            if folder["name"] == base_snap.get("name") and parent_col_key == base_snap.get("parent_collection_key"):
                continue
            if dry_run:
                summary["pushed"] += 1
                continue
            target_prefix = _library_key_to_prefix(target_lib)
            payload = {
                "key": link["zotero_key"],
                "version": link["last_synced_version"],
                "name": folder["name"],
                "parentCollection": parent_col_key or False,
            }
            resp = await web_client.write_collections(target_prefix, [payload])
            backoff_tracker.observe(web_client)
            upd_key, upd_ver, fail = _extract_write_result(resp, 0)
            if fail is not None:
                summary["errors"].append({"code": "zotero_collection_push_failed", "folder_id": fid, "detail": str(fail)})
                continue
            ver = int(upd_ver or link["last_synced_version"])
            final_col_key = upd_key or link["zotero_key"]
            _replace_zotero_link(
                username,
                "collection",
                fid,
                target_lib,
                final_col_key,
                existing_link=link,
                last_synced_version=ver,
                base_snapshot={"name": folder["name"], "parent_collection_key": parent_col_key},
                local_hash=_sha256_obj({"name": folder["name"], "parent_id": parent_id}),
            )
            folder_to_col[(target_lib, fid)] = final_col_key
            pushed_versions[target_lib] = max(pushed_versions.get(target_lib, 0), ver)
            pushed_counts[target_lib] = pushed_counts.get(target_lib, 0) + 1
            summary["pushed"] += 1

    return folder_to_col, pushed_versions, pushed_counts


async def _push_managed_note_for_doc(
    username: str,
    doc: dict,
    *,
    item_link: dict,
    target_lib: str,
    target_prefix: str,
    web_client: Any,
    open_note_conflict_docs: set[str],
    pushed_versions: dict[str, int],
    pushed_counts: dict[str, int],
    backoff_tracker: _BackoffTracker,
    summary: dict[str, Any],
    dry_run: bool = False,
) -> None:
    doc_id = doc["id"]
    if doc_id in open_note_conflict_docs:
        return

    annotations = db_get_annotations(doc_id) or {}
    memos = db_get_memos(doc_id) or {}
    briefing = _load_briefing_for_doc(doc_id, doc)
    note_link = db_get_zotero_link_by_local(username, "note", doc_id)

    # Guard against stale cross-library note links (e.g. group:* note after item upgraded to user:*)
    if note_link is not None and note_link["zotero_library"] not in (target_lib, _LOCAL_LIBRARY_KEY):
        if not dry_run:
            db_delete_zotero_link(note_link["id"], username=username)
        note_link = None

    if note_link is None and not _has_easypaper_authored_notes(
        doc, annotations=annotations, memos=memos, briefing=briefing
    ):
        return

    note_html, note_hash = render_managed_child_note(
        doc, annotations=annotations, memos=memos, briefing=briefing
    )

    if note_link is None:
        if dry_run:
            summary["pushed"] += 1
            return
        payload = {
            "itemType": "note",
            "parentItem": item_link["zotero_key"],
            "note": note_html,
            "tags": [{"tag": MANAGED_NOTE_TAG}],
        }
        resp = await web_client.write_items(target_prefix, [payload])
        backoff_tracker.observe(web_client)
        new_key, new_ver, fail = _extract_write_result(resp, 0)
        if fail is not None or not new_key:
            summary["errors"].append({"code": "zotero_note_push_failed", "doc_id": doc_id, "detail": str(fail)})
            return
        ver = int(new_ver or 0)
        db_upsert_zotero_link(
            username,
            "note",
            doc_id,
            target_lib,
            new_key,
            last_synced_version=ver,
            base_snapshot={
                "note_hash": note_hash,
                "remote_hash": note_hash,
                "parent_item_key": item_link["zotero_key"],
            },
            local_hash=note_hash,
        )
        pushed_versions[target_lib] = max(pushed_versions.get(target_lib, 0), ver)
        pushed_counts[target_lib] = pushed_counts.get(target_lib, 0) + 1
        summary["pushed"] += 1
        return

    base_local_hash = str(note_link.get("local_hash") or (note_link.get("base_snapshot") or {}).get("note_hash") or "")
    if note_hash == base_local_hash:
        return

    if dry_run:
        summary["pushed"] += 1
        return

    try:
        new_ver = await web_client.patch_item(
            target_prefix,
            note_link["zotero_key"],
            {"note": note_html, "tags": [{"tag": MANAGED_NOTE_TAG}]},
            version=note_link["last_synced_version"],
        )
        backoff_tracker.observe(web_client)
    except ZoteroPreconditionError:
        backoff_tracker.observe(web_client)
        summary["errors"].append(
            {
                "code": "zotero_precondition_failed",
                "entity_type": "note",
                "doc_id": doc_id,
                "zotero_key": note_link["zotero_key"],
            }
        )
        return

    _replace_zotero_link(
        username,
        "note",
        doc_id,
        target_lib,
        note_link["zotero_key"],
        existing_link=note_link,
        last_synced_version=new_ver,
        base_snapshot={
            "note_hash": note_hash,
            "remote_hash": note_hash,
            "parent_item_key": item_link["zotero_key"],
        },
        local_hash=note_hash,
    )
    pushed_versions[target_lib] = max(pushed_versions.get(target_lib, 0), new_ver)
    pushed_counts[target_lib] = pushed_counts.get(target_lib, 0) + 1
    summary["pushed"] += 1


async def _push_documents_and_notes(
    username: str,
    *,
    conn: dict,
    personal_library: str,
    personal_prefix: str,
    folder_to_col: dict[tuple[str, str], str],
    open_item_conflict_docs: set[str],
    open_note_conflict_docs: set[str],
    web_client: Any,
    summary: dict[str, Any],
    backoff_tracker: _BackoffTracker,
    dry_run: bool = False,
    dry_run_linked_doc_ids: Optional[set[str]] = None,
) -> tuple[dict[str, int], dict[str, int]]:
    pushed_versions: dict[str, int] = {}
    pushed_counts: dict[str, int] = {}
    allow_group_push = bool(conn.get("allow_group_folder_push", False))
    sync_tags = bool(conn.get("sync_tags", True))
    sync_auto_tags = bool(conn.get("sync_auto_tags", False))
    push_ai_tags = bool(conn.get("push_ai_tags", False))
    sync_collections = bool(conn.get("sync_collections", True))
    sync_notes = bool(conn.get("sync_notes", True))
    local_delete_policy = str(conn.get("local_delete_policy") or "unlink_only").strip().lower()

    all_docs = db_list_documents(username, include_deleted=True, document_mode="research")
    doc_folder_map = db_get_document_folder_map(username)

    for doc in all_docs:
        doc_id = doc["id"]

        # Privacy boundary: local_only documents NEVER leave the machine.
        if has_local_only([doc]):
            summary["excluded_local_only"] += 1
            continue

        if doc_id in open_item_conflict_docs:
            continue

        link = db_get_zotero_link_by_local(username, "item", doc_id)

        # Case A: Locally trashed document
        if doc.get("is_deleted"):
            if link is None:
                continue
            target_lib = personal_library if link["zotero_library"] == _LOCAL_LIBRARY_KEY else link["zotero_library"]
            if local_delete_policy == "unlink_only":
                if not dry_run:
                    db_delete_zotero_link(link["id"], username=username)
                    nl = db_get_zotero_link_by_local(username, "note", doc_id)
                    if nl:
                        db_delete_zotero_link(nl["id"], username=username)
                continue

            if local_delete_policy == "mirror_trash":
                if target_lib.startswith("group:") and not allow_group_push:
                    continue
                if dry_run:
                    summary["pushed"] += 1
                    continue
                target_prefix = _library_key_to_prefix(target_lib)
                try:
                    new_ver = await web_client.patch_item(
                        target_prefix,
                        link["zotero_key"],
                        {"deleted": 1},
                        version=link["last_synced_version"],
                    )
                    backoff_tracker.observe(web_client)
                except ZoteroPreconditionError:
                    backoff_tracker.observe(web_client)
                    db_create_zotero_conflict(
                        username,
                        "item",
                        doc_id,
                        target_lib,
                        link["zotero_key"],
                        "edit_vs_local_delete",
                        base=link.get("base_snapshot") or {},
                        local={"deleted": True},
                        remote={"version_mismatch": True},
                    )
                    open_item_conflict_docs.add(doc_id)
                    summary["conflicts_opened"] += 1
                    continue
                db_delete_zotero_link(link["id"], username=username)
                nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if nl:
                    db_delete_zotero_link(nl["id"], username=username)
                pushed_versions[target_lib] = max(pushed_versions.get(target_lib, 0), new_ver)
                pushed_counts[target_lib] = pushed_counts.get(target_lib, 0) + 1
                summary["pushed"] += 1
            continue

        meta = _doc_metadata(doc)
        bib_full = _doc_to_bibliography(doc)
        bib_synced = _extract_synced_bib(bib_full)
        local_user_tags = normalize_user_tags(meta.get("user_tags") or [])
        local_ai_tags = _extract_ai_tags(meta) if push_ai_tags else []
        doc_folder_id = doc_folder_map.get(doc_id)

        # Case B: Active unlinked document -> push EXCLUSIVELY to personal library!
        if link is None:
            if meta.get("zotero_unlinked"):
                continue
            if dry_run and dry_run_linked_doc_ids and doc_id in dry_run_linked_doc_ids:
                continue
            primary_col_key = (
                folder_to_col.get((personal_library, doc_folder_id))
                if (sync_collections and doc_folder_id)
                else None
            )
            outbound_cols = [primary_col_key] if primary_col_key else []
            outbound_tags = (
                _build_outbound_zotero_tags(
                    local_user_tags,
                    ai_tags=local_ai_tags,
                    remote_auto_tags=[],
                    sync_auto_tags=sync_auto_tags,
                )
                if sync_tags
                else []
            )
            payload = bibliography_to_zotero_item(
                bib_full, tags=outbound_tags, collections=outbound_cols
            )
            if dry_run:
                summary["pushed"] += 1
                continue
            resp = await web_client.write_items(personal_prefix, [payload])
            backoff_tracker.observe(web_client)
            new_key, new_ver, fail = _extract_write_result(resp, 0)
            if fail is not None or not new_key:
                summary["errors"].append({"code": "zotero_item_push_failed", "doc_id": doc_id, "detail": str(fail)})
                continue
            ver = int(new_ver or 0)
            link = db_upsert_zotero_link(
                username,
                "item",
                doc_id,
                personal_library,
                new_key,
                last_synced_version=ver,
                base_snapshot={
                    "bibliography": bib_synced,
                    "user_tags": local_user_tags if sync_tags else [],
                    "remote_auto_tags": [],
                    "primary_collection_key": primary_col_key,
                    "secondary_collection_keys": [],
                    "pushed_ai_tags": local_ai_tags if sync_tags else [],
                    "remote_item_type": payload["itemType"],
                    "unmanaged_extra_lines": [],
                    "non_author_creators": [],
                },
                local_hash=_sha256_obj(bib_synced),
            )
            pushed_versions[personal_library] = max(pushed_versions.get(personal_library, 0), ver)
            pushed_counts[personal_library] = pushed_counts.get(personal_library, 0) + 1
            summary["pushed"] += 1

            if sync_notes:
                await _push_managed_note_for_doc(
                    username,
                    doc,
                    item_link=link,
                    target_lib=personal_library,
                    target_prefix=personal_prefix,
                    web_client=web_client,
                    open_note_conflict_docs=open_note_conflict_docs,
                    pushed_versions=pushed_versions,
                    pushed_counts=pushed_counts,
                    backoff_tracker=backoff_tracker,
                    summary=summary,
                    dry_run=dry_run,
                )
            continue

        # Case C: Active linked document
        target_lib = personal_library if link["zotero_library"] == _LOCAL_LIBRARY_KEY else link["zotero_library"]
        if target_lib.startswith("group:") and not allow_group_push:
            continue
        target_prefix = _library_key_to_prefix(target_lib)

        base_snap = dict(link.get("base_snapshot") or {})
        base_bib = base_snap.get("bibliography") or {}
        base_user_tags = normalize_user_tags(base_snap.get("user_tags") or [])
        base_pushed_ai = normalize_user_tags(base_snap.get("pushed_ai_tags") or [])
        base_primary_col = base_snap.get("primary_collection_key")
        secondary_cols = [str(k).strip() for k in (base_snap.get("secondary_collection_keys") or []) if str(k).strip()]
        remote_auto_tags = normalize_user_tags(base_snap.get("remote_auto_tags") or [])

        local_primary_col = (
            folder_to_col.get((target_lib, doc_folder_id))
            if (sync_collections and doc_folder_id)
            else None
        )

        bib_changed = bib_synced != base_bib
        tags_changed = sync_tags and (
            {t.lower() for t in local_user_tags} != {t.lower() for t in base_user_tags}
            or {t.lower() for t in local_ai_tags} != {t.lower() for t in base_pushed_ai}
        )
        folder_changed = sync_collections and (local_primary_col != base_primary_col)

        if bib_changed or tags_changed or folder_changed:
            # Multi-collection preservation: ALWAYS union primary key with secondary keys!
            outbound_cols = _build_outbound_collections(local_primary_col, secondary_cols)
            outbound_tags = _build_outbound_zotero_tags(
                local_user_tags,
                ai_tags=local_ai_tags,
                remote_auto_tags=remote_auto_tags,
                sync_auto_tags=sync_auto_tags,
            )
            payload = _build_patch_payload_for_linked_item(
                bib_full,
                bib_synced,
                base_bib,
                bib_changed=bib_changed,
                tags_changed=tags_changed,
                folder_changed=folder_changed,
                outbound_tags=outbound_tags,
                outbound_cols=outbound_cols,
                sync_tags=sync_tags,
                sync_collections=sync_collections,
                base_snap=base_snap,
            )

            if payload:
                if dry_run:
                    summary["pushed"] += 1
                else:
                    try:
                        new_ver = await web_client.patch_item(
                            target_prefix,
                            link["zotero_key"],
                            payload,
                            version=link["last_synced_version"],
                        )
                        backoff_tracker.observe(web_client)
                    except ZoteroPreconditionError:
                        backoff_tracker.observe(web_client)
                        summary["errors"].append(
                            {
                                "code": "zotero_precondition_failed",
                                "entity_type": "item",
                                "doc_id": doc_id,
                                "zotero_key": link["zotero_key"],
                            }
                        )
                        continue

                    preserved_secondary = [k for k in secondary_cols if k != local_primary_col]
                    new_item_type = payload.get("itemType") or base_snap.get("remote_item_type")
                    link = _replace_zotero_link(
                        username,
                        "item",
                        doc_id,
                        target_lib,
                        link["zotero_key"],
                        existing_link=link,
                        last_synced_version=new_ver,
                        base_snapshot={
                            "bibliography": bib_synced,
                            "user_tags": local_user_tags if sync_tags else base_user_tags,
                            "remote_auto_tags": remote_auto_tags,
                            "primary_collection_key": local_primary_col if sync_collections else base_primary_col,
                            "secondary_collection_keys": preserved_secondary,
                            "pushed_ai_tags": local_ai_tags if sync_tags else base_pushed_ai,
                            "remote_item_type": new_item_type,
                            "unmanaged_extra_lines": list(base_snap.get("unmanaged_extra_lines") or []),
                            "non_author_creators": list(base_snap.get("non_author_creators") or []),
                        },
                        local_hash=_sha256_obj(bib_synced),
                    )
                    pushed_versions[target_lib] = max(pushed_versions.get(target_lib, 0), new_ver)
                    pushed_counts[target_lib] = pushed_counts.get(target_lib, 0) + 1
                    summary["pushed"] += 1
            elif not dry_run:
                # Only a field unsupported by remote_item_type changed: update base_snapshot without empty PATCH
                preserved_secondary = [k for k in secondary_cols if k != local_primary_col]
                link = _replace_zotero_link(
                    username,
                    "item",
                    doc_id,
                    target_lib,
                    link["zotero_key"],
                    existing_link=link,
                    last_synced_version=link["last_synced_version"],
                    base_snapshot={
                        **base_snap,
                        "bibliography": bib_synced,
                        "secondary_collection_keys": preserved_secondary,
                    },
                    local_hash=_sha256_obj(bib_synced),
                )

        # Case D: Managed child note push
        if sync_notes:
            await _push_managed_note_for_doc(
                username,
                doc,
                item_link=link,
                target_lib=target_lib,
                target_prefix=target_prefix,
                web_client=web_client,
                open_note_conflict_docs=open_note_conflict_docs,
                pushed_versions=pushed_versions,
                pushed_counts=pushed_counts,
                backoff_tracker=backoff_tracker,
                summary=summary,
                dry_run=dry_run,
            )

    return pushed_versions, pushed_counts


# ── Public Orchestrators ─────────────────────────────────────────────────────


async def sync_user_library(
    username: str,
    *,
    app: Any = None,
    request: Any = None,
    dry_run: bool = False,
    force: bool = False,
    web_client: Any = None,
    local_client: Any = None,
) -> dict[str, Any]:
    """Run a bidirectional delta sync cycle for `username`.

    Returns `{pulled, pushed, merged, pending_pdfs, conflicts_opened, excluded_local_only, errors}`.
    """
    _ensure_sync_authority(username, app=app)

    summary: dict[str, Any] = {
        "pulled": 0,
        "pushed": 0,
        "merged": 0,
        "pending_pdfs": 0,
        "conflicts_opened": 0,
        "excluded_local_only": 0,
        "errors": [],
    }

    async with _get_user_sync_lock(username):
        conn = db_get_zotero_connection(username)
        if conn is None:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "zotero_not_configured",
                    "params": {},
                    "fallback": "Zotero connection is not configured.",
                },
            )

        if not force and _is_backoff_active(conn.get("backoff_until")):
            summary["errors"].append(
                {
                    "code": "zotero_backoff_active",
                    "backoff_until": conn["backoff_until"],
                }
            )
            return summary

        owns_web_client = web_client is None
        client = web_client
        if client is None:
            api_key = _get_api_key_for_user(username)
            client = ZoteroWebClient(api_key)

        owns_local_client = False
        effective_local_client = local_client
        if effective_local_client is None and conn.get("prefer_local_api") and is_local_instance(app, request):
            probe = ZoteroLocalClient()
            try:
                status = await probe.check_status()
                if status.get("available"):
                    effective_local_client = probe
                    owns_local_client = True
                else:
                    await probe.aclose()
            except Exception:
                await probe.aclose()

        personal_library = f"user:{conn['user_id']}"
        personal_prefix = f"users/{conn['user_id']}"
        group_ids = [str(g).strip() for g in (conn.get("group_ids") or []) if str(g).strip()]
        group_versions: dict[str, int] = {
            str(k): int(v or 0) for k, v in (conn.get("group_versions") or {}).items()
        }

        open_conflicts = db_list_zotero_conflicts(username, status="open")
        open_item_conflict_docs = {c["local_id"] for c in open_conflicts if c["entity_type"] == "item"}
        open_note_conflict_docs = {c["local_id"] for c in open_conflicts if c["entity_type"] == "note"}

        backoff_tracker = _BackoffTracker()
        pull_versions: dict[str, int] = {}

        try:
            # 1. PULL PHASE: Personal library FIRST, then each selected group library
            libraries_to_pull: list[tuple[str, str, int, Optional[str]]] = [
                (
                    personal_library,
                    personal_prefix,
                    0 if force else int(conn.get("last_library_version") or 0),
                    None,
                )
            ]
            for gid in group_ids:
                libraries_to_pull.append(
                    (
                        f"group:{gid}",
                        f"groups/{gid}",
                        0 if force else int(group_versions.get(gid, 0)),
                        gid,
                    )
                )

            dry_run_linked_doc_ids: set[str] = set()
            for lib_key, lib_prefix, since_ver, gid in libraries_to_pull:
                new_ver = await _pull_library(
                    username,
                    library_key=lib_key,
                    library_prefix=lib_prefix,
                    since=since_ver,
                    conn=conn,
                    web_client=client,
                    local_client=effective_local_client if gid is None else None,
                    open_item_conflict_docs=open_item_conflict_docs,
                    open_note_conflict_docs=open_note_conflict_docs,
                    summary=summary,
                    backoff_tracker=backoff_tracker,
                    dry_run=dry_run,
                    dry_run_linked_doc_ids=dry_run_linked_doc_ids,
                )
                pull_versions[lib_key] = new_ver

            # 2. PUSH PHASE: Folders, then documents + managed notes
            folder_to_col, folder_push_vers, folder_push_counts = await _push_folders(
                username,
                conn=conn,
                personal_library=personal_library,
                personal_prefix=personal_prefix,
                web_client=client,
                summary=summary,
                backoff_tracker=backoff_tracker,
                dry_run=dry_run,
            )
            doc_push_vers, doc_push_counts = await _push_documents_and_notes(
                username,
                conn=conn,
                personal_library=personal_library,
                personal_prefix=personal_prefix,
                folder_to_col=folder_to_col,
                open_item_conflict_docs=open_item_conflict_docs,
                open_note_conflict_docs=open_note_conflict_docs,
                web_client=client,
                summary=summary,
                backoff_tracker=backoff_tracker,
                dry_run=dry_run,
                dry_run_linked_doc_ids=dry_run_linked_doc_ids,
            )
            backoff_tracker.observe(client)

            # Advance library version watermarks strictly per library:
            # Only adopt pushed_ver when this specific library performed >= 1 write AND
            # the version advance does not exceed that library's own push count.
            final_personal_ver = pull_versions.get(personal_library, int(conn.get("last_library_version") or 0))
            pushed_personal_ver = max(
                folder_push_vers.get(personal_library, 0),
                doc_push_vers.get(personal_library, 0),
            )
            personal_push_count = (
                folder_push_counts.get(personal_library, 0) + doc_push_counts.get(personal_library, 0)
            )
            if (
                personal_push_count > 0
                and pushed_personal_ver > final_personal_ver
                and pushed_personal_ver <= final_personal_ver + personal_push_count
            ):
                final_personal_ver = pushed_personal_ver

            final_group_vers = dict(group_versions)
            for gid in group_ids:
                gkey = f"group:{gid}"
                g_ver = pull_versions.get(gkey, int(group_versions.get(gid, 0)))
                gp_ver = max(folder_push_vers.get(gkey, 0), doc_push_vers.get(gkey, 0))
                g_push_count = folder_push_counts.get(gkey, 0) + doc_push_counts.get(gkey, 0)
                if g_push_count > 0 and gp_ver > g_ver and gp_ver <= g_ver + g_push_count:
                    g_ver = gp_ver
                final_group_vers[gid] = g_ver

            if not dry_run:
                max_backoff_seconds = backoff_tracker.max_seconds
                backoff_until_val = (
                    (_now_utc() + timedelta(seconds=max_backoff_seconds)).isoformat()
                    if max_backoff_seconds > 0
                    else None
                )
                status_str = "ok" if not summary["errors"] else "partial"
                last_err = (
                    json.dumps(summary["errors"][0], ensure_ascii=False)
                    if summary["errors"]
                    else None
                )
                _persist_connection_if_unchanged(
                    username,
                    conn["user_id"],
                    last_library_version=final_personal_ver,
                    group_versions=final_group_vers,
                    last_synced_at=_now_utc().isoformat(),
                    last_status=status_str,
                    last_error=last_err,
                    backoff_until=backoff_until_val,
                )

        except ZoteroRateLimitError as exc:
            backoff_tracker.observe(client)
            delay = max(
                int(exc.backoff_seconds or 0),
                backoff_tracker.max_seconds,
                _DEFAULT_RATE_LIMIT_BACKOFF_S,
            )
            backoff_until_val = (_now_utc() + timedelta(seconds=delay)).isoformat()
            if not dry_run:
                _persist_connection_if_unchanged(
                    username,
                    conn["user_id"],
                    backoff_until=backoff_until_val,
                    last_status="rate_limited",
                    last_error=str(exc),
                )
            summary["errors"].append(
                {
                    "code": "zotero_rate_limited",
                    "backoff_seconds": delay,
                    "backoff_until": backoff_until_val,
                }
            )
        except ZoteroAPIError as exc:
            backoff_tracker.observe(client)
            delay = _compute_error_cooldown_seconds(
                conn,
                observed_backoff_s=max(int(exc.backoff_seconds or 0), backoff_tracker.max_seconds),
            )
            backoff_until_val = (_now_utc() + timedelta(seconds=delay)).isoformat()
            if not dry_run:
                _persist_connection_if_unchanged(
                    username,
                    conn["user_id"],
                    last_status="error",
                    last_error=str(exc),
                    backoff_until=backoff_until_val,
                )
            summary["errors"].append(
                {
                    "code": exc.code,
                    "status_code": exc.status_code,
                    "message": str(exc),
                    "backoff_until": backoff_until_val,
                }
            )
        finally:
            if owns_web_client:
                await client.aclose()
            if owns_local_client and effective_local_client is not None:
                await effective_local_client.aclose()

    return summary


async def resolve_zotero_conflict(
    username: str,
    conflict_id: str,
    resolution: Literal["keep_local", "keep_remote", "keep_both"],
    *,
    app: Any = None,
    web_client: Any = None,
) -> dict[str, Any]:
    """Resolve an open Zotero conflict owned by `username` under the per-user sync lock."""
    _ensure_sync_authority(username, app=app)

    if resolution not in ("keep_local", "keep_remote", "keep_both"):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "zotero_invalid_resolution",
                "params": {},
                "fallback": "Resolution must be keep_local, keep_remote, or keep_both.",
            },
        )

    async with _get_user_sync_lock(username):
        return await _resolve_zotero_conflict_locked(
            username,
            conflict_id,
            resolution,
            web_client=web_client,
        )


async def _resolve_zotero_conflict_locked(
    username: str,
    conflict_id: str,
    resolution: Literal["keep_local", "keep_remote", "keep_both"],
    *,
    web_client: Any = None,
) -> dict[str, Any]:
    conflict = db_get_zotero_conflict(conflict_id, username=username)
    if conflict is None:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "zotero_conflict_not_found",
                "params": {},
                "fallback": "Zotero conflict not found.",
            },
        )
    if conflict["status"] != "open":
        raise HTTPException(
            status_code=409,
            detail={
                "code": "zotero_conflict_already_resolved",
                "params": {},
                "fallback": "Zotero conflict is already resolved.",
            },
        )

    kind = conflict["conflict_kind"]
    if resolution == "keep_both" and kind != "note_edit":
        raise HTTPException(
            status_code=400,
            detail={
                "code": "zotero_resolution_not_supported",
                "params": {},
                "fallback": "keep_both is only supported for note_edit conflicts.",
            },
        )

    doc_id = conflict["local_id"]
    doc = db_get_document(doc_id)
    conn = db_get_zotero_connection(username) or {}
    library_key = conflict["zotero_library"]
    zkey = conflict["zotero_key"]

    needs_remote_write = (
        (kind == "field_edit" and resolution == "keep_local")
        or (kind == "note_edit" and resolution in ("keep_local", "keep_both"))
        or (kind == "edit_vs_remote_delete" and resolution == "keep_local")
        or (kind == "edit_vs_local_delete" and resolution == "keep_local")
    )

    if needs_remote_write and doc is not None and has_local_only([doc]):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "external_processing_blocked",
                "params": {},
                "fallback": "This document allows local processing only and cannot be pushed to Zotero.",
            },
        )

    can_redirect_group_recreate = (
        kind == "edit_vs_remote_delete"
        and resolution == "keep_local"
        and bool(str(conn.get("user_id") or "").strip())
    )
    if (
        needs_remote_write
        and library_key.startswith("group:")
        and not conn.get("allow_group_folder_push")
        and not can_redirect_group_recreate
    ):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "zotero_group_push_disabled",
                "params": {},
                "fallback": "Pushing changes to a Zotero Group Library requires enabling allow_group_folder_push.",
            },
        )

    owns_client = False
    client = web_client
    if needs_remote_write and client is None:
        client = ZoteroWebClient(_get_api_key_for_user(username))
        owns_client = True

    try:
        if kind == "field_edit":
            link = db_get_zotero_link_by_local(username, "item", doc_id)
            remote_snap = conflict.get("remote") or {}
            sync_tags = bool(conn.get("sync_tags", True))
            sync_auto_tags = bool(conn.get("sync_auto_tags", False))
            push_ai_tags = bool(conn.get("push_ai_tags", False))
            sync_collections = bool(conn.get("sync_collections", True))
            col_links = db_list_zotero_links(username, entity_type="collection", zotero_library=library_key)
            col_to_folder = {l["zotero_key"]: l["local_id"] for l in col_links}
            folder_to_col = {l["local_id"]: l["zotero_key"] for l in col_links}

            if resolution == "keep_remote":
                if doc is not None:
                    existing_keys = collect_user_citekeys(username, exclude_doc_id=doc_id)
                    extra_meta = (
                        {"user_tags": normalize_user_tags(remote_snap.get("user_tags") or [])}
                        if sync_tags
                        else None
                    )
                    meta_updates = _apply_bib_to_doc_metadata(
                        doc,
                        remote_snap.get("bibliography") or {},
                        remote_explicit_citekey=remote_snap.get("explicit_citekey"),
                        existing_keys=existing_keys,
                        extra_updates=extra_meta,
                    )
                    db_patch_document_metadata(doc_id, meta_updates)
                    r_col = remote_snap.get("primary_collection_key")
                    if sync_collections:
                        target_fid = col_to_folder.get(r_col) if r_col else None
                        if r_col is None or target_fid is not None:
                            db_move_documents_to_folder([doc_id], username, target_fid)
                new_ver = int(remote_snap.get("version") or (link["last_synced_version"] if link else 0))
                _replace_zotero_link(
                    username,
                    "item",
                    doc_id,
                    library_key,
                    zkey,
                    existing_link=link,
                    last_synced_version=new_ver,
                    base_snapshot={k: v for k, v in remote_snap.items() if k not in ("version", "explicit_citekey")},
                    local_hash=_sha256_obj(remote_snap.get("bibliography") or {}),
                )
            else:  # keep_local
                if doc is None:
                    raise HTTPException(
                        status_code=404,
                        detail={
                            "code": "document_not_found",
                            "params": {},
                            "fallback": "Document not found.",
                        },
                    )
                meta = _doc_metadata(doc)
                bib_full = _doc_to_bibliography(doc)
                bib_synced = _extract_synced_bib(bib_full)
                local_user_tags = normalize_user_tags(meta.get("user_tags") or [])
                local_ai_tags = _extract_ai_tags(meta) if push_ai_tags else []
                remote_auto_tags = normalize_user_tags(remote_snap.get("remote_auto_tags") or [])
                doc_folder_map = db_get_document_folder_map(username)
                local_primary_col = folder_to_col.get(doc_folder_map.get(doc_id))
                secondary_cols = list(
                    remote_snap.get("secondary_collection_keys")
                    or ((link or {}).get("base_snapshot") or {}).get("secondary_collection_keys")
                    or []
                )
                outbound_cols = _build_outbound_collections(local_primary_col, secondary_cols)
                outbound_tags = _build_outbound_zotero_tags(
                    local_user_tags,
                    ai_tags=local_ai_tags,
                    remote_auto_tags=remote_auto_tags,
                    sync_auto_tags=sync_auto_tags,
                )
                remote_bib = remote_snap.get("bibliography") or {}
                remote_user_tags = normalize_user_tags(remote_snap.get("user_tags") or [])
                remote_pushed_ai = normalize_user_tags(remote_snap.get("pushed_ai_tags") or [])
                patch_snap = {
                    **((link or {}).get("base_snapshot") or {}),
                    **remote_snap,
                }
                bib_changed = bib_synced != remote_bib
                tags_changed = sync_tags and (
                    {t.lower() for t in local_user_tags} != {t.lower() for t in remote_user_tags}
                    or {t.lower() for t in local_ai_tags} != {t.lower() for t in remote_pushed_ai}
                )
                folder_changed = sync_collections and (local_primary_col != remote_snap.get("primary_collection_key"))
                payload = _build_patch_payload_for_linked_item(
                    bib_full,
                    bib_synced,
                    remote_bib,
                    bib_changed=bib_changed,
                    tags_changed=tags_changed,
                    folder_changed=folder_changed,
                    outbound_tags=outbound_tags,
                    outbound_cols=outbound_cols,
                    sync_tags=sync_tags,
                    sync_collections=sync_collections,
                    base_snap=patch_snap,
                )
                expected_ver = max(
                    int((link or {}).get("last_synced_version") or 0),
                    int(remote_snap.get("version") or 0),
                )
                if payload:
                    new_ver = await client.patch_item(
                        _library_key_to_prefix(library_key),
                        zkey,
                        payload,
                        version=expected_ver,
                    )
                else:
                    new_ver = expected_ver
                _replace_zotero_link(
                    username,
                    "item",
                    doc_id,
                    library_key,
                    zkey,
                    existing_link=link,
                    last_synced_version=new_ver,
                    base_snapshot={
                        "bibliography": bib_synced,
                        "user_tags": local_user_tags,
                        "remote_auto_tags": remote_auto_tags,
                        "primary_collection_key": local_primary_col,
                        "secondary_collection_keys": [k for k in secondary_cols if k != local_primary_col],
                        "pushed_ai_tags": local_ai_tags,
                        "remote_item_type": payload.get("itemType") or patch_snap.get("remote_item_type"),
                        "unmanaged_extra_lines": list(patch_snap.get("unmanaged_extra_lines") or []),
                        "non_author_creators": list(patch_snap.get("non_author_creators") or []),
                    },
                    local_hash=_sha256_obj(bib_synced),
                )

        elif kind == "note_edit":
            if doc is None:
                raise HTTPException(
                    status_code=404,
                    detail={
                        "code": "document_not_found",
                        "params": {},
                        "fallback": "Document not found.",
                    },
                )
            note_link = db_get_zotero_link_by_local(username, "note", doc_id)
            item_link = db_get_zotero_link_by_local(username, "item", doc_id)
            remote_info = conflict.get("remote") or {}
            base_info = conflict.get("base") or {}
            remote_html = str(remote_info.get("html") or "")
            remote_md = str(remote_info.get("markdown") or html_note_to_markdown(remote_html))
            remote_hash = str(remote_info.get("hash") or _sha256_text(remote_html))
            remote_ver = int(remote_info.get("version") or (note_link["last_synced_version"] if note_link else 0))
            parent_item_key = str(
                remote_info.get("parent_item_key")
                or base_info.get("parent_item_key")
                or (item_link["zotero_key"] if item_link else "")
            ).strip()

            annotations = db_get_annotations(doc_id) or {}
            memos = db_get_memos(doc_id) or {}
            briefing = _load_briefing_for_doc(doc_id, doc)

            if resolution == "keep_remote":
                # Update ONLY `metadata["external_notes"]`; NEVER mutate PDF memos or annotations!
                refreshed_doc = _upsert_external_note_by_zotero_key(doc_id, doc, zkey, remote_md)
                _, new_local_hash = render_managed_child_note(
                    refreshed_doc, annotations=annotations, memos=memos, briefing=briefing
                )
                db_upsert_zotero_link(
                    username,
                    "note",
                    doc_id,
                    library_key,
                    zkey,
                    last_synced_version=remote_ver,
                    base_snapshot={
                        "note_hash": new_local_hash,
                        "remote_hash": remote_hash,
                        "parent_item_key": parent_item_key,
                    },
                    local_hash=new_local_hash,
                )

            elif resolution == "keep_local":
                local_html, local_hash = render_managed_child_note(
                    doc, annotations=annotations, memos=memos, briefing=briefing
                )
                new_ver = await client.patch_item(
                    _library_key_to_prefix(library_key),
                    zkey,
                    {"note": local_html, "tags": [{"tag": MANAGED_NOTE_TAG}]},
                    version=remote_ver,
                )
                db_upsert_zotero_link(
                    username,
                    "note",
                    doc_id,
                    library_key,
                    zkey,
                    last_synced_version=new_ver,
                    base_snapshot={
                        "note_hash": local_hash,
                        "remote_hash": local_hash,
                        "parent_item_key": parent_item_key,
                    },
                    local_hash=local_hash,
                )

            else:  # keep_both
                prefix = _library_key_to_prefix(library_key)
                # 1. Create an unlinked Zotero child note copy preserving remote content
                unlinked_html = _strip_managed_note_header(remote_html) or f"<p>{_escape_html(remote_md)}</p>"
                copy_payload = {
                    "itemType": "note",
                    "parentItem": parent_item_key,
                    "note": unlinked_html,
                    "tags": [],
                }
                copy_resp = await client.write_items(prefix, [copy_payload])
                copy_key, _, copy_fail = _extract_write_result(copy_resp, 0)
                if copy_fail is not None:
                    raise ZoteroAPIError(
                        f"Failed to preserve remote Zotero note copy: {copy_fail}",
                        code="zotero_note_copy_failed",
                    )

                # 2. Preserve remote content in EasyPaper's `external_notes` (leaving memos/annotations intact)
                cur_meta = _doc_metadata(doc)
                cur_notes = normalize_external_notes(cur_meta.get("external_notes") or [])
                now_iso = _now_utc().isoformat()
                cur_notes.append(
                    {
                        "id": f"zotero_{copy_key}" if copy_key else f"note_{uuid.uuid4().hex[:12]}",
                        "source": "zotero",
                        "title": _extract_note_title(remote_md),
                        "content_md": remote_md,
                        "zotero_key": copy_key or None,
                        "updated_at": now_iso,
                    }
                )
                db_patch_document_metadata(doc_id, {"external_notes": normalize_external_notes(cur_notes)})

                # 3. Push EasyPaper's managed child note (`easypaper-sync`)
                refreshed_doc = db_get_document(doc_id) or doc
                local_html, local_hash = render_managed_child_note(
                    refreshed_doc, annotations=annotations, memos=memos, briefing=briefing
                )
                new_ver = await client.patch_item(
                    prefix,
                    zkey,
                    {"note": local_html, "tags": [{"tag": MANAGED_NOTE_TAG}]},
                    version=remote_ver,
                )
                db_upsert_zotero_link(
                    username,
                    "note",
                    doc_id,
                    library_key,
                    zkey,
                    last_synced_version=new_ver,
                    base_snapshot={
                        "note_hash": local_hash,
                        "remote_hash": local_hash,
                        "parent_item_key": parent_item_key,
                    },
                    local_hash=local_hash,
                )

        elif kind == "edit_vs_remote_delete":
            link = db_get_zotero_link_by_local(username, "item", doc_id)
            if resolution == "keep_remote":
                if doc is not None:
                    db_soft_delete_document(doc_id)
                if link:
                    db_delete_zotero_link(link["id"], username=username)
                nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if nl:
                    db_delete_zotero_link(nl["id"], username=username)
            else:  # keep_local: re-create item on Zotero
                if doc is None:
                    raise HTTPException(
                        status_code=404,
                        detail={
                            "code": "document_not_found",
                            "params": {},
                            "fallback": "Document not found.",
                        },
                    )
                meta = _doc_metadata(doc)
                bib_full = _doc_to_bibliography(doc)
                bib_synced = _extract_synced_bib(bib_full)
                sync_tags = bool(conn.get("sync_tags", True))
                sync_collections = bool(conn.get("sync_collections", True))
                local_user_tags = normalize_user_tags(meta.get("user_tags") or [])
                local_ai_tags = _extract_ai_tags(meta) if conn.get("push_ai_tags") else []
                outbound_tags = (
                    _build_outbound_zotero_tags(
                        local_user_tags,
                        ai_tags=local_ai_tags,
                        remote_auto_tags=[],
                        sync_auto_tags=bool(conn.get("sync_auto_tags")),
                    )
                    if sync_tags
                    else []
                )
                personal_uid = str(conn.get("user_id") or "").strip()
                if library_key.startswith("group:") and not conn.get("allow_group_folder_push"):
                    if not personal_uid:
                        raise HTTPException(
                            status_code=409,
                            detail={
                                "code": "zotero_group_push_disabled",
                                "params": {},
                                "fallback": "Pushing changes to a Zotero Group Library requires enabling allow_group_folder_push.",
                            },
                        )
                    target_lib = f"user:{personal_uid}"
                else:
                    target_lib = library_key

                local_primary_col: Optional[str] = None
                if sync_collections:
                    doc_folder_id = db_get_document_folder_map(username).get(doc_id)
                    if doc_folder_id:
                        target_col_links = db_list_zotero_links(
                            username, entity_type="collection", zotero_library=target_lib
                        )
                        folder_to_target_col = {l["local_id"]: l["zotero_key"] for l in target_col_links}
                        if target_lib.startswith("user:"):
                            for l in db_list_zotero_links(
                                username, entity_type="collection", zotero_library=_LOCAL_LIBRARY_KEY
                            ):
                                folder_to_target_col.setdefault(l["local_id"], l["zotero_key"])
                        local_primary_col = folder_to_target_col.get(doc_folder_id)

                outbound_cols = [local_primary_col] if local_primary_col else []
                payload = bibliography_to_zotero_item(
                    bib_full, tags=outbound_tags, collections=outbound_cols
                )
                resp = await client.write_items(_library_key_to_prefix(target_lib), [payload])
                new_key, new_ver, fail = _extract_write_result(resp, 0)
                if fail is not None or not new_key:
                    raise ZoteroAPIError(f"Failed to re-create Zotero item: {fail}")
                if link:
                    db_delete_zotero_link(link["id"], username=username)
                stale_nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if stale_nl is not None:
                    db_delete_zotero_link(stale_nl["id"], username=username)
                db_upsert_zotero_link(
                    username,
                    "item",
                    doc_id,
                    target_lib,
                    new_key,
                    last_synced_version=int(new_ver or 0),
                    base_snapshot={
                        "bibliography": bib_synced,
                        "user_tags": local_user_tags if sync_tags else [],
                        "remote_auto_tags": [],
                        "primary_collection_key": local_primary_col,
                        "secondary_collection_keys": [],
                        "pushed_ai_tags": local_ai_tags if sync_tags else [],
                        "remote_item_type": payload["itemType"],
                        "unmanaged_extra_lines": [],
                        "non_author_creators": [],
                    },
                    local_hash=_sha256_obj(bib_synced),
                )

        elif kind == "edit_vs_local_delete":
            link = db_get_zotero_link_by_local(username, "item", doc_id)
            if resolution == "keep_remote":
                if doc is not None:
                    db_restore_document(doc_id)
            else:  # keep_local
                if link:
                    prefix = _library_key_to_prefix(library_key)
                    try:
                        await client.patch_item(
                            prefix,
                            zkey,
                            {"deleted": 1},
                            version=link["last_synced_version"],
                        )
                    except ZoteroPreconditionError:
                        # Refresh remote version so explicit keep_local delete succeeds past the concurrent edit
                        fresh_items, _, _ = await client.fetch_items(
                            prefix, since=link["last_synced_version"]
                        )
                        fresh_ver = next(
                            (
                                int(it.get("version") or _unwrap_zotero_data(it).get("version") or 0)
                                for it in fresh_items
                                if str(it.get("key") or _unwrap_zotero_data(it).get("key") or "") == zkey
                            ),
                            None,
                        )
                        if fresh_ver is None:
                            raise
                        await client.patch_item(prefix, zkey, {"deleted": 1}, version=fresh_ver)
                    db_delete_zotero_link(link["id"], username=username)
                nl = db_get_zotero_link_by_local(username, "note", doc_id)
                if nl:
                    db_delete_zotero_link(nl["id"], username=username)

        resolved = db_resolve_zotero_conflict(conflict_id, resolution, username=username)
        return resolved or {**conflict, "status": "resolved", "resolution": resolution}
    finally:
        if owns_client and client is not None:
            await client.aclose()


async def import_from_zotero_local(
    username: str,
    *,
    collection_keys: list[str] | None = None,
    fetch_pdfs: bool = True,
    app: Any = None,
    local_client: Any = None,
) -> dict[str, Any]:
    """Import items, collections, notes, tags, and local PDFs from Zotero 7 Local API.

    Records `zotero_links` (using `user:<id>` if a Zotero Web connection already
    exists, otherwise `local:0`) so a later Zotero Web API sync pairs immediately
    by `zotero_key` with zero duplicates.
    """
    _ensure_sync_authority(username, app=app)

    summary: dict[str, Any] = {
        "imported": 0,
        "merged": 0,
        "pending_pdfs": 0,
        "collections_synced": 0,
        "errors": [],
    }

    async with _get_user_sync_lock(username):
        conn = db_get_zotero_connection(username)
        library_key = f"user:{conn['user_id']}" if (conn and conn.get("user_id")) else _LOCAL_LIBRARY_KEY
        sync_auto_tags = bool(conn.get("sync_auto_tags", False)) if conn else False

        owns_client = local_client is None
        client = local_client or ZoteroLocalClient()

        try:
            collections = await client.list_collections()
            if collection_keys is not None:
                wanted = set(collection_keys)
                by_key = {
                    str(c.get("key") or _unwrap_zotero_data(c).get("key") or ""): c
                    for c in collections
                    if isinstance(c, dict)
                }
                expanded: set[str] = set(wanted)
                for key in list(wanted):
                    cur = key
                    while cur and cur in by_key:
                        parent = _unwrap_zotero_data(by_key[cur]).get("parentCollection")
                        if isinstance(parent, str) and parent.strip() and parent not in expanded:
                            expanded.add(parent.strip())
                            cur = parent.strip()
                        else:
                            break
                collections = [c for k, c in by_key.items() if k in expanded]

            col_to_folder, cols_synced = _upsert_collections_from_zotero(
                username, library_key, collections, dry_run=False
            )
            summary["collections_synced"] = cols_synced

            raw_items = await client.fetch_items(collection_keys=collection_keys)
            top_items: list[dict] = []
            attachments_by_parent: dict[str, list[dict]] = {}
            notes_by_parent: dict[str, list[dict]] = {}

            for item in raw_items or []:
                if not isinstance(item, dict):
                    continue
                data = _unwrap_zotero_data(item)
                if data.get("deleted"):
                    continue
                itype = str(data.get("itemType") or "").strip()
                if itype == "attachment":
                    parent = str(data.get("parentItem") or "").strip()
                    if parent:
                        attachments_by_parent.setdefault(parent, []).append(item)
                elif itype == "note":
                    parent = str(data.get("parentItem") or "").strip()
                    if parent:
                        notes_by_parent.setdefault(parent, []).append(item)
                elif itype == "annotation":
                    continue
                else:
                    top_items.append(item)

            active_docs = db_list_documents(username, document_mode="research")
            doc_folder_map = db_get_document_folder_map(username)
            existing_pending_by_ext = {
                p["external_key"]: p
                for p in db_list_pending_imports(username)
                if p.get("external_key")
            }

            for item in top_items:
                data = _unwrap_zotero_data(item)
                zkey = str(item.get("key") or data.get("key") or "").strip()
                if not zkey:
                    continue
                zver = int(item.get("version") or data.get("version") or 0)

                # Fetch children via `/items/{key}/children` if not already included in batch
                item_attachments = list(attachments_by_parent.get(zkey) or [])
                item_notes = list(notes_by_parent.get(zkey) or [])
                if not item_attachments and not item_notes:
                    try:
                        children = await client.fetch_item_children(zkey)
                    except ZoteroLocalError as exc:
                        summary["errors"].append({"code": exc.code, "zotero_key": zkey, "message": str(exc)})
                        children = []
                    for child in children or []:
                        cdata = _unwrap_zotero_data(child)
                        if cdata.get("deleted"):
                            continue
                        ctype = str(cdata.get("itemType") or "").strip()
                        if ctype == "attachment":
                            item_attachments.append(child)
                        elif ctype == "note":
                            item_notes.append(child)

                bib_full = zotero_item_to_bibliography(data)
                bib_synced = _extract_synced_bib(bib_full)
                local_item_type = str(data.get("itemType") or "").strip() or None
                local_unmanaged_extra = _extract_unmanaged_extra_lines(data.get("extra"))
                local_non_author_creators = _extract_non_author_creators(data.get("creators"))
                remote_manual_tags, remote_auto_tags = _split_zotero_tags(data.get("tags"))
                user_tags = (
                    normalize_user_tags(remote_manual_tags + remote_auto_tags)
                    if sync_auto_tags
                    else list(remote_manual_tags)
                )
                raw_cols = [str(c).strip() for c in (data.get("collections") or []) if str(c).strip()]
                primary_col_key, secondary_col_keys = _compute_primary_and_secondary_collections(
                    raw_cols, col_to_folder
                )
                primary_folder_id = col_to_folder.get(primary_col_key) if primary_col_key else None

                # Check existing link by zotero_key (both current library_key and local:0)
                existing_link = db_get_zotero_link_by_remote(username, "item", library_key, zkey)
                if existing_link is None and library_key != _LOCAL_LIBRARY_KEY:
                    existing_link = db_get_zotero_link_by_remote(username, "item", _LOCAL_LIBRARY_KEY, zkey)

                matched_doc: Optional[dict] = None
                if existing_link is not None:
                    matched_doc = db_get_document(existing_link["local_id"])
                    if matched_doc is None or matched_doc.get("is_deleted"):
                        # Remove stale link to missing/trashed doc so re-import never hits UNIQUE IntegrityError
                        stale_doc_id = existing_link["local_id"]
                        db_delete_zotero_link(existing_link["id"], username=username)
                        stale_note_link = db_get_zotero_link_by_local(username, "note", stale_doc_id)
                        if stale_note_link is not None:
                            db_delete_zotero_link(stale_note_link["id"], username=username)
                        existing_link = None
                        matched_doc = None
                if matched_doc is None:
                    matched_doc = find_matching_document(active_docs, bib_full)

                if matched_doc is not None and not matched_doc.get("is_deleted"):
                    doc_id = matched_doc["id"]
                    meta = _doc_metadata(matched_doc)
                    cur_bib = _extract_synced_bib(_doc_to_bibliography(matched_doc))
                    merged_bib = dict(cur_bib)
                    for field in SYNCED_BIB_FIELDS:
                        if not merged_bib.get(field) and bib_synced.get(field):
                            merged_bib[field] = bib_synced[field]
                    extra_meta: dict[str, Any] = {
                        "user_tags": normalize_user_tags(list(meta.get("user_tags") or []) + user_tags),
                    }
                    if item_notes:
                        merged_ext, ext_changed = _build_external_note_entries_from_zotero(
                            meta.get("external_notes") or [], item_notes, linked_note_keys=set()
                        )
                        if ext_changed:
                            extra_meta["external_notes"] = merged_ext
                    existing_keys = collect_user_citekeys(username, exclude_doc_id=doc_id)
                    meta_updates = _apply_bib_to_doc_metadata(
                        matched_doc,
                        merged_bib,
                        remote_explicit_citekey=_extract_explicit_citekey_from_zotero(data),
                        existing_keys=existing_keys,
                        extra_updates=extra_meta,
                    )
                    db_patch_document_metadata(doc_id, meta_updates, remove_keys=("zotero_unlinked",))
                    if primary_folder_id and not doc_folder_map.get(doc_id):
                        db_move_documents_to_folder([doc_id], username, primary_folder_id)
                        doc_folder_map[doc_id] = primary_folder_id
                    current_local_link = db_get_zotero_link_by_local(username, "item", doc_id)
                    if current_local_link is None or (
                        current_local_link["zotero_library"] == _LOCAL_LIBRARY_KEY
                        and library_key != _LOCAL_LIBRARY_KEY
                    ):
                        _replace_zotero_link(
                            username,
                            "item",
                            doc_id,
                            library_key,
                            zkey,
                            existing_link=current_local_link,
                            last_synced_version=zver,
                            base_snapshot={
                                "bibliography": bib_synced,
                                "user_tags": user_tags,
                                "remote_auto_tags": remote_auto_tags,
                                "primary_collection_key": primary_col_key,
                                "secondary_collection_keys": secondary_col_keys,
                                "pushed_ai_tags": [],
                                "remote_item_type": local_item_type,
                                "unmanaged_extra_lines": local_unmanaged_extra,
                                "non_author_creators": local_non_author_creators,
                            },
                            local_hash=_sha256_obj(bib_synced),
                        )
                    summary["merged"] += 1
                    continue

                # Unmatched local item -> download local PDF if requested
                pdf_bytes: Optional[bytes] = None
                pdf_att = _select_pdf_attachment(item_attachments)
                att_filename = f"{bib_full.get('citekey') or zkey}.pdf"
                if fetch_pdfs and pdf_att is not None:
                    att_data = _unwrap_zotero_data(pdf_att)
                    att_key = str(pdf_att.get("key") or att_data.get("key") or "").strip()
                    att_filename = str(att_data.get("filename") or att_data.get("title") or att_filename).strip() or att_filename
                    if att_key:
                        try:
                            raw_pdf = await client.download_attachment_pdf(att_key)
                            if raw_pdf and raw_pdf.startswith(b"%PDF-"):
                                pdf_bytes = raw_pdf
                        except ZoteroLocalError as exc:
                            summary["errors"].append({"code": exc.code, "zotero_key": zkey, "message": str(exc)})

                ext_notes, _ = _build_external_note_entries_from_zotero([], item_notes, linked_note_keys=set())

                if pdf_bytes is not None:
                    try:
                        ingested = await ingest_pdf_with_bibliography(
                            username,
                            pdf_bytes,
                            att_filename,
                            bib_full,
                            folder_id=primary_folder_id,
                            user_tags=user_tags,
                            external_notes=ext_notes,
                            document_mode="research",
                        )
                    except Exception as exc:
                        summary["errors"].append({"code": "zotero_local_ingest_failed", "zotero_key": zkey, "message": str(exc)})
                        pdf_bytes = None
                    else:
                        doc_id = ingested["id"]
                        active_docs.append(ingested)
                        doc_folder_map[doc_id] = primary_folder_id
                        ingested_bib_synced = _extract_synced_bib(ingested["bibliography"])
                        db_upsert_zotero_link(
                            username,
                            "item",
                            doc_id,
                            library_key,
                            zkey,
                            last_synced_version=zver,
                            base_snapshot={
                                "bibliography": ingested_bib_synced,
                                "user_tags": user_tags,
                                "remote_auto_tags": remote_auto_tags,
                                "primary_collection_key": primary_col_key,
                                "secondary_collection_keys": secondary_col_keys,
                                "pushed_ai_tags": [],
                                "remote_item_type": local_item_type,
                                "unmanaged_extra_lines": local_unmanaged_extra,
                                "non_author_creators": local_non_author_creators,
                            },
                            local_hash=_sha256_obj(ingested_bib_synced),
                        )
                        if zkey in existing_pending_by_ext:
                            db_delete_pending_import(existing_pending_by_ext[zkey]["id"], username=username)
                            existing_pending_by_ext.pop(zkey, None)
                        summary["imported"] += 1
                        continue

                pending_bib = {
                    **bib_full,
                    "_zotero_pending_link": {
                        "zotero_library": library_key,
                        "zotero_key": zkey,
                        "last_synced_version": zver,
                        "base_snapshot": {
                            "bibliography": bib_synced,
                            "user_tags": user_tags,
                            "remote_auto_tags": remote_auto_tags,
                            "primary_collection_key": primary_col_key,
                            "secondary_collection_keys": secondary_col_keys,
                            "pushed_ai_tags": [],
                            "remote_item_type": local_item_type,
                            "unmanaged_extra_lines": local_unmanaged_extra,
                            "non_author_creators": local_non_author_creators,
                        },
                    },
                }
                pending_note_html = json.dumps(ext_notes, ensure_ascii=False) if ext_notes else None
                _upsert_pending_import(
                    username,
                    source="zotero_local",
                    external_key=zkey,
                    bib=pending_bib,
                    folder_id=primary_folder_id,
                    tags=user_tags,
                    note_html=pending_note_html,
                    pdf_url=_candidate_oa_pdf_url(bib_full),
                    existing_by_ext=existing_pending_by_ext,
                    dry_run=False,
                )
                summary["pending_pdfs"] += 1
        finally:
            if owns_client:
                await client.aclose()

    return summary


def link_promoted_pending_import(
    username: str,
    pending: dict,
    ingested: dict,
    *,
    zotero_link_ctx: Optional[dict] = None,
) -> Optional[dict]:
    """Create the `zotero_links` item row after promoting a Zotero `pending_imports` entry.

    Preserves personal-vs-group precedence and avoids UNIQUE `IntegrityError` if an
    active link already exists for either the local document or remote Zotero key.
    """
    source = str((pending or {}).get("source") or "").strip().lower()
    if source not in ("zotero_web", "zotero_local"):
        return None

    doc_id = str((ingested or {}).get("id") or "").strip()
    if not doc_id:
        return None

    ctx = zotero_link_ctx if isinstance(zotero_link_ctx, dict) else {}
    zotero_library = str(ctx.get("zotero_library") or "").strip()
    zotero_key = str(ctx.get("zotero_key") or (pending or {}).get("external_key") or "").strip()
    raw_version = ctx.get("last_synced_version")
    last_synced_version = (
        int(raw_version)
        if isinstance(raw_version, int) and not isinstance(raw_version, bool)
        else 0
    )

    if not zotero_library and zotero_key:
        conn = db_get_zotero_connection(username)
        uid = str((conn or {}).get("user_id") or "").strip()
        if uid:
            zotero_library = f"user:{uid}"
        elif source == "zotero_local":
            zotero_library = _LOCAL_LIBRARY_KEY

    if not zotero_library or not zotero_key:
        return None

    # Respect personal-vs-group precedence and prevent UNIQUE(username, entity_type, local_id) conflicts.
    existing_local = db_get_zotero_link_by_local(username, "item", doc_id)
    if existing_local is not None:
        same_pair = (
            existing_local["zotero_library"] == zotero_library
            and existing_local["zotero_key"] == zotero_key
        )
        if not same_pair:
            if existing_local["zotero_library"].startswith("user:") and zotero_library.startswith("group:"):
                return existing_local
            if existing_local["zotero_library"].startswith("group:") and zotero_library.startswith("user:"):
                db_delete_zotero_link(existing_local["id"], username=username)
                stale_note = db_get_zotero_link_by_local(username, "note", doc_id)
                if stale_note is not None and stale_note["zotero_library"] != zotero_library:
                    db_delete_zotero_link(stale_note["id"], username=username)
            else:
                return existing_local

    # Prevent UNIQUE(username, entity_type, zotero_library, zotero_key) IntegrityError.
    existing_remote = db_get_zotero_link_by_remote(username, "item", zotero_library, zotero_key)
    if existing_remote is not None and existing_remote["local_id"] != doc_id:
        other_doc = db_get_document(existing_remote["local_id"])
        if other_doc is None or other_doc.get("is_deleted"):
            stale_doc_id = existing_remote["local_id"]
            db_delete_zotero_link(existing_remote["id"], username=username)
            stale_note = db_get_zotero_link_by_local(username, "note", stale_doc_id)
            if stale_note is not None:
                db_delete_zotero_link(stale_note["id"], username=username)
        else:
            return None

    ingested_bib = ingested.get("bibliography") if isinstance(ingested.get("bibliography"), dict) else {}
    ingested_bib_synced = _extract_synced_bib(ingested_bib)
    raw_snapshot = ctx.get("base_snapshot")
    base_snapshot: dict[str, Any] = dict(raw_snapshot) if isinstance(raw_snapshot, dict) else {}
    base_snapshot["bibliography"] = ingested_bib_synced
    base_snapshot.setdefault("user_tags", normalize_user_tags((pending or {}).get("tags") or []))
    base_snapshot.setdefault("remote_auto_tags", [])
    base_snapshot.setdefault("primary_collection_key", None)
    base_snapshot.setdefault("secondary_collection_keys", [])
    base_snapshot.setdefault("pushed_ai_tags", [])
    base_snapshot.setdefault("remote_item_type", None)
    base_snapshot.setdefault("unmanaged_extra_lines", [])
    base_snapshot.setdefault("non_author_creators", [])

    return db_upsert_zotero_link(
        username,
        "item",
        doc_id,
        zotero_library,
        zotero_key,
        last_synced_version=last_synced_version,
        base_snapshot=base_snapshot,
        local_hash=_sha256_obj(ingested_bib_synced),
    )


# ── Background Periodic Sync Scheduler ───────────────────────────────────────

ZOTERO_SCHEDULER_INTERVAL_SECONDS = 60.0


async def run_zotero_scheduler_tick(
    app: Any = None,
    *,
    now: Optional[datetime] = None,
) -> int:
    """Run a single background scheduler tick across all due enabled Zotero connections.

    Respects:
    - Single-authority rule: skips all users when `is_remote_desktop_client(app)` is True.
    - Offline isolation: skips any `offline-*` username.
    - Per-connection interval: skips manual-only (`auto_sync_interval_min <= 0`) and
      recently synced connections (`last_synced_at + auto_sync_interval_min > now`).
    - Rate-limit backoff: skips connections with active `backoff_until`.
    - Concurrency: skips users whose sync lock is already held by an active sync.

    Returns the number of user libraries synced during this tick.
    """
    if is_remote_desktop_client(app):
        return 0

    current_time = now or _now_utc()
    connections = db_list_enabled_zotero_connections()
    synced_count = 0

    for conn in connections:
        username = str(conn.get("username") or "").strip()
        if not username or username.startswith("offline-"):
            continue

        interval_min = int(conn.get("auto_sync_interval_min") or 0)
        if interval_min <= 0:
            continue

        if _is_backoff_active(conn.get("backoff_until"), now=current_time):
            continue

        last_synced = _parse_iso_datetime(conn.get("last_synced_at"))
        if last_synced is not None and last_synced + timedelta(minutes=interval_min) > current_time:
            continue

        if _get_user_sync_lock(username).locked():
            continue

        try:
            summary = await sync_user_library(username, app=app)
            errors = summary.get("errors") if isinstance(summary, dict) else None
            has_fatal_error = bool(
                isinstance(errors, list)
                and any(
                    isinstance(err, dict)
                    and (err.get("code") in _FATAL_SYNC_ERROR_CODES or "backoff_until" in err)
                    for err in errors
                )
            )
            if not has_fatal_error:
                synced_count += 1
        except asyncio.CancelledError:
            raise
        except HTTPException as exc:
            logger.debug(
                "Skipping scheduled Zotero sync for user %s (HTTP %s)",
                username,
                exc.status_code,
            )
        except Exception as exc:
            logger.exception("Scheduled Zotero sync failed for user %s", username)
            cooldown_s = _compute_error_cooldown_seconds(conn)
            backoff_until_val = (current_time + timedelta(seconds=cooldown_s)).isoformat()
            try:
                async with _get_user_sync_lock(username):
                    _persist_connection_if_unchanged(
                        username,
                        conn["user_id"],
                        last_status="error",
                        last_error=f"Scheduled sync failed: {type(exc).__name__}",
                        backoff_until=backoff_until_val,
                    )
            except Exception:
                logger.debug("Failed to persist Zotero scheduler cooldown for user %s", username)

    return synced_count


async def zotero_scheduler_loop(
    app: Any,
    *,
    interval_seconds: float = ZOTERO_SCHEDULER_INTERVAL_SECONDS,
) -> None:
    """Periodic background loop invoking `run_zotero_scheduler_tick` until cancelled."""
    sleep_s = max(1.0, float(interval_seconds))
    while True:
        await asyncio.sleep(sleep_s)
        try:
            await run_zotero_scheduler_tick(app)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Zotero background scheduler tick encountered an error")
