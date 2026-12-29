"""Bibliography, citation export/import, identifier import, and Pending PDFs router."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import re
import stat
import zipfile
from pathlib import PurePosixPath
from typing import Any, Optional
from urllib.parse import quote

from bs4 import BeautifulSoup
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field

from services import bibliography as bibliography_service
from services import web_import as web_import_service
from services.auth import get_current_user
from services.bibtex import (
    STANDARD_ENTRY_TYPES,
    _extract_year,
    _normalize_entry_type,
    parse_bibtex,
    parse_csl_json,
    serialize_bibtex,
    serialize_csl_json,
    serialize_ris,
)
from services.bibliography import (
    _sanitize_citekey,
    collect_user_citekeys,
    extract_identifier,
    find_matching_document,
    ingest_pdf_with_bibliography,
    normalize_bibliography,
    normalize_external_notes,
    normalize_user_tags,
)
from services.db import (
    db_create_pending_import,
    db_delete_pending_import,
    db_get_document_folder_map,
    db_get_folder,
    db_get_paper_edges_for_docs,
    db_get_pending_import,
    db_list_documents,
    db_list_folders,
    db_list_pending_imports,
    db_update_pending_import,
)
from services.languages import resolve_output_language
from services.library import get_page_insight, patch_document_metadata
from services.obsidian_export import export_obsidian_zip, export_single_obsidian_markdown
from services.ownership import require_owned_document, require_owned_documents
from services.processing_policy import has_local_only
from services.rate_limiter import enforce_rate_limit
from services.web_import import MAX_PDF_BYTES, WebImportError

logger = logging.getLogger(__name__)
router = APIRouter()

MAX_CITATION_BATCH_ENTRIES = 200
MAX_CITATION_ARCHIVE_BYTES = 200 * 1024 * 1024  # 200 MB compressed & expanded cap
MAX_CITATION_TEXT_BYTES = 20 * 1024 * 1024
_MAX_ZIP_MEMBERS = 5000
_MAX_EXTERNAL_REF_ENRICH = 10

_FORMAT_ALIASES: dict[str, str] = {
    "bibtex": "bibtex",
    "bib": "bibtex",
    "ris": "ris",
    "csl-json": "csl-json",
    "csl": "csl-json",
}

_FORMAT_META: dict[str, tuple[str, str]] = {
    "bibtex": ("application/x-bibtex; charset=utf-8", ".bib"),
    "ris": ("application/x-research-info-systems; charset=utf-8", ".ris"),
    "csl-json": ("application/vnd.citationstyles.csl+json; charset=utf-8", ".json"),
}

_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_YEAR_IN_TEXT_RE = re.compile(r"\b((?:19|20)\d{2})\b")
_HTML_TAG_RE = re.compile(r"<[A-Za-z][^>]*>")
_DOWNLOAD_FORBIDDEN_RE = re.compile(r'[\x00-\x1f\x7f\\/:*?"<>|;]+')


class ExportCitationsRequest(BaseModel):
    doc_ids: Optional[list[str]] = None
    folder_id: Optional[str] = None
    scope: Optional[str] = None
    format: str = "bibtex"


class ExportObsidianSingleRequest(BaseModel):
    include_translation: bool = False
    ui_locale: Optional[str] = None


class ExportObsidianBatchRequest(BaseModel):
    doc_ids: Optional[list[str]] = None
    folder_id: Optional[str] = None
    scope: Optional[str] = None
    preserve_folders: bool = True
    include_bibtex: bool = True
    include_translation: bool = False
    ui_locale: Optional[str] = None


class BibliographyPatchRequest(BaseModel):
    citekey: Optional[str] = None
    citekey_locked: Optional[bool] = None
    entry_type: Optional[str] = None
    title: Optional[str] = None
    authors: Optional[list[str]] = None
    year: Optional[int] = None
    venue: Optional[str] = None
    booktitle: Optional[str] = None
    journal: Optional[str] = None
    volume: Optional[str] = None
    issue: Optional[str] = None
    pages: Optional[str] = None
    publisher: Optional[str] = None
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None
    url: Optional[str] = None
    citation_count: Optional[int] = None
    source: Optional[str] = None


class UserTagsUpdateRequest(BaseModel):
    tags: list[str] = Field(default_factory=list)


class ExternalNotesUpdateRequest(BaseModel):
    notes: list[dict[str, Any]] = Field(default_factory=list)
    # id -> updated_at of the notes the page had loaded; without it the list replaces what is stored.
    known: Optional[dict[str, str]] = None


class ImportIdentifierRequest(BaseModel):
    identifier: str = Field(min_length=1, max_length=500)
    folder_id: Optional[str] = None
    document_mode: str = "research"


def _normalize_export_format(raw_format: str) -> str:
    fmt = _FORMAT_ALIASES.get((raw_format or "").strip().lower())
    if not fmt:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "unsupported_citation_format",
                "params": {"format": raw_format},
                "fallback": "Supported citation formats are bibtex, ris, and csl-json.",
            },
        )
    return fmt


def _invalid_archive_error(reason: str, fallback: str) -> HTTPException:
    return HTTPException(
        status_code=400,
        detail={
            "code": "citation_import_invalid_archive",
            "params": {"reason": reason},
            "fallback": fallback,
        },
    )


def _safe_download_stem(name: str, fallback: str = "citations") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", (name or "").strip()).strip("._")
    return cleaned[:80] or fallback


def _safe_unicode_download_stem(name: str, fallback: str = "citations") -> str:
    cleaned = _DOWNLOAD_FORBIDDEN_RE.sub("_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    return cleaned[:80] or fallback


def _content_disposition_attachment(filename: str, fallback_name: str) -> str:
    ascii_stem, ext = os.path.splitext(filename)
    safe_ascii = _safe_download_stem(ascii_stem, fallback=os.path.splitext(fallback_name)[0])
    safe_ext = re.sub(r"[^A-Za-z0-9.]+", "", ext) or os.path.splitext(fallback_name)[1]
    encoded = quote(filename)
    return f'attachment; filename="{safe_ascii}{safe_ext}"; filename*=UTF-8\'\'{encoded}'


def _doc_to_export_entry(doc: dict, used_keys: set[str]) -> dict:
    meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
    raw_bib = dict(meta.get("bibliography")) if isinstance(meta.get("bibliography"), dict) else {}
    fallback_title = (
        str(raw_bib.get("title") or "").strip()
        or str(meta.get("title") or "").strip()
        or os.path.splitext(str(doc.get("filename") or ""))[0].strip()
    )
    if not raw_bib.get("authors") and isinstance(meta.get("author"), str) and meta["author"].strip():
        raw_author = meta["author"].strip()
        if ";" in raw_author:
            raw_bib["authors"] = [a.strip() for a in raw_author.split(";") if a.strip()]
        elif " and " in raw_author:
            raw_bib["authors"] = [a.strip() for a in raw_author.split(" and ") if a.strip()]
        else:
            raw_bib["authors"] = [raw_author]
    if not raw_bib.get("url"):
        url = doc.get("canonical_url") or doc.get("source_url")
        if url:
            raw_bib["url"] = url

    raw_key = _sanitize_citekey(raw_bib.get("citekey"))
    if raw_bib.get("citekey_locked") and raw_key and raw_key.lower() in used_keys:
        raw_bib["citekey_locked"] = False

    entry = normalize_bibliography(raw_bib, fallback_title=fallback_title, existing_keys=used_keys)
    used_keys.add(entry["citekey"].lower())

    user_tags = normalize_user_tags(meta.get("user_tags") or [])
    if user_tags:
        entry["tags"] = user_tags
    return entry


def _serialize_citations_response(
    entries: list[dict],
    fmt: str,
    filename_stem: str,
    *,
    fallback_stem: str = "citations",
) -> Response:
    media_type, ext = _FORMAT_META[fmt]
    unicode_stem = _safe_unicode_download_stem(filename_stem, fallback=fallback_stem)
    headers = {
        "Content-Disposition": _content_disposition_attachment(
            f"{unicode_stem}{ext}", f"{fallback_stem}{ext}"
        )
    }
    if fmt == "bibtex":
        body = serialize_bibtex(entries)
    elif fmt == "ris":
        body = serialize_ris(entries)
    else:
        body = json.dumps(serialize_csl_json(entries), ensure_ascii=False, indent=2)
    return Response(content=body, media_type=media_type, headers=headers)


def _folder_subtree_ids(username: str, root_folder_id: str) -> set[str]:
    folders = db_list_folders(username)
    children_by_parent: dict[Optional[str], list[str]] = {}
    for f in folders:
        children_by_parent.setdefault(f.get("parent_id"), []).append(f["id"])
    result: set[str] = set()
    stack = [root_folder_id]
    while stack:
        curr = stack.pop()
        if curr in result:
            continue
        result.add(curr)
        stack.extend(children_by_parent.get(curr, []))
    return result


def _sync_live_session_metadata(doc_id: str, persisted_meta: Optional[dict]) -> None:
    if persisted_meta is None:
        return
    try:
        from routers.upload import sessions
        if doc_id in sessions:
            sessions[doc_id]["metadata"] = persisted_meta
    except Exception:
        pass


def _pending_note_html_to_external_notes(note_html: Optional[str], source: str) -> list[dict]:
    if not note_html or not note_html.strip():
        return []
    raw = note_html.strip()

    src_lower = (source or "").strip().lower()
    if "zotero" in src_lower:
        note_source = "zotero"
    elif src_lower in ("bibtex", "csl-json", "zip"):
        note_source = "bibtex"
    else:
        note_source = "manual"

    if raw.startswith("["):
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                prepared: list[dict] = []
                for entry in parsed:
                    if not isinstance(entry, dict):
                        continue
                    item = dict(entry)
                    raw_item_src = str(item.get("source") or "").strip().lower()
                    if not raw_item_src:
                        item["source"] = note_source
                    elif "zotero" in raw_item_src:
                        item["source"] = "zotero"
                    prepared.append(item)
                return normalize_external_notes(prepared)
        except (TypeError, ValueError):
            pass

    if _HTML_TAG_RE.search(raw):
        soup = BeautifulSoup(raw, "html.parser")
        for br in soup.find_all("br"):
            br.replace_with("\n")
        content_md = re.sub(r"\n{3,}", "\n\n", soup.get_text("\n", strip=True)).strip()
    else:
        content_md = raw

    if not content_md:
        return []

    return normalize_external_notes(
        [{"source": note_source, "title": "", "content_md": content_md}]
    )


def _find_matching_pending(pending_rows: list[dict], bib: dict) -> Optional[dict]:
    pseudo_docs = [
        {"id": row["id"], "metadata": {"title": row.get("title") or "", "bibliography": row.get("bibliography") or {}}}
        for row in pending_rows
    ]
    matched = find_matching_document(pseudo_docs, bib)
    if not matched:
        return None
    return next((row for row in pending_rows if row["id"] == matched["id"]), None)


def _merge_bibliography_for_enrichment(
    existing_bib: dict,
    incoming: dict,
    *,
    fallback_title: str,
    other_keys: set[str],
    source_kind: str,
) -> dict:
    locked_key = (
        str(existing_bib.get("citekey")).strip()
        if existing_bib.get("citekey_locked") and existing_bib.get("citekey")
        else None
    )
    merged = dict(existing_bib)
    fill_fields = (
        "title", "authors", "year", "venue", "booktitle", "journal",
        "volume", "issue", "pages", "publisher", "doi", "arxiv_id", "url",
    )
    for field in fill_fields:
        curr_val = merged.get(field)
        new_val = incoming.get(field)
        if (curr_val is None or curr_val == "" or curr_val == []) and new_val not in (None, "", []):
            merged[field] = new_val

    curr_type = str(merged.get("entry_type") or "").strip().lower()
    new_type = str(incoming.get("entry_type") or "").strip().lower()
    if (not curr_type or curr_type == "misc") and new_type and new_type != "misc":
        merged["entry_type"] = new_type

    if not merged.get("citekey") and incoming.get("citekey"):
        merged["citekey"] = incoming["citekey"]
    if not merged.get("source"):
        merged["source"] = source_kind

    return normalize_bibliography(
        merged,
        fallback_title=fallback_title,
        existing_keys=other_keys,
        keep_locked_citekey=locked_key,
    )


async def _read_upload_bounded(file: UploadFile, max_bytes: int, exc_factory) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise exc_factory()
        chunks.append(chunk)
    return b"".join(chunks)


def _validate_zip_member_path(raw_name: str) -> str:
    if not raw_name or "\x00" in raw_name:
        raise _invalid_archive_error("zip_slip", "Archive contains an invalid path.")
    if raw_name.startswith(("/", "\\")) or _WINDOWS_DRIVE_RE.match(raw_name):
        raise _invalid_archive_error("zip_slip", "Archive contains an unsafe absolute or drive path.")
    normalized = raw_name.replace("\\", "/")
    if normalized.startswith("/") or _WINDOWS_DRIVE_RE.match(normalized):
        raise _invalid_archive_error("zip_slip", "Archive contains an unsafe path.")
    posix = PurePosixPath(normalized)
    if posix.is_absolute() or ".." in posix.parts:
        raise _invalid_archive_error("zip_slip", "Archive contains path traversal ('..').")
    if posix.parts and ":" in posix.parts[0]:
        raise _invalid_archive_error("zip_slip", "Archive contains an invalid drive prefix.")
    return posix.as_posix()


def _validate_and_index_zip(
    raw_bytes: bytes,
) -> tuple[list[dict], str, dict[str, zipfile.ZipInfo], dict[str, list[zipfile.ZipInfo]], str]:
    """Validate an uploaded citation ZIP strictly BEFORE any file or DB write.

    Enforces zip-slip protection, symlink/special-file rejection, per-PDF MAX_PDF_BYTES cap,
    200 MB compressed & expanded archive cap (both ZipInfo metadata and actual streamed bytes),
    and max 200 parsed citation entries.
    """
    if len(raw_bytes) > MAX_CITATION_ARCHIVE_BYTES:
        raise _invalid_archive_error("archive_too_large", "Archive exceeds the 200 MB size limit.")

    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes), "r")
    except (zipfile.BadZipFile, RuntimeError, ValueError) as exc:
        raise _invalid_archive_error("bad_zip", "Uploaded file is not a valid ZIP archive.") from exc

    with zf:
        infos = zf.infolist()
        if len(infos) > _MAX_ZIP_MEMBERS:
            raise _invalid_archive_error("too_many_archive_members", "Archive contains too many files.")

        total_compressed = 0
        total_declared_expanded = 0
        validated_members: list[tuple[str, zipfile.ZipInfo]] = []

        for info in infos:
            norm_path = _validate_zip_member_path(info.filename)
            unix_mode = info.external_attr >> 16
            file_type = stat.S_IFMT(unix_mode)
            if file_type != 0 and file_type not in (stat.S_IFREG, stat.S_IFDIR):
                raise _invalid_archive_error("unsafe_zip_member", "Archive contains symlinks or special files.")

            if info.compress_size < 0 or info.file_size < 0:
                raise _invalid_archive_error("invalid_zip_sizes", "Archive contains invalid member sizes.")

            total_compressed += info.compress_size
            total_declared_expanded += info.file_size
            if total_compressed > MAX_CITATION_ARCHIVE_BYTES or total_declared_expanded > MAX_CITATION_ARCHIVE_BYTES:
                raise _invalid_archive_error("archive_too_large", "Archive exceeds the 200 MB size limit.")

            if not info.is_dir() and norm_path.lower().endswith(".pdf"):
                if info.file_size > MAX_PDF_BYTES:
                    raise _invalid_archive_error("pdf_too_large", "A PDF inside the archive exceeds the 50 MB limit.")

            validated_members.append((norm_path, info))

        # Stream-verify actual decompressed sizes against spoofed ZipInfo headers before any writes
        actual_expanded = 0
        bib_candidates: list[tuple[int, str, zipfile.ZipInfo]] = []
        json_candidates: list[tuple[int, str, zipfile.ZipInfo]] = []
        pdf_by_path: dict[str, zipfile.ZipInfo] = {}
        pdf_by_basename: dict[str, list[zipfile.ZipInfo]] = {}

        for norm_path, info in validated_members:
            if info.is_dir():
                continue
            parts = PurePosixPath(norm_path).parts
            is_macosx = bool(parts and parts[0] == "__MACOSX") or (bool(parts) and parts[-1].startswith("._"))
            is_pdf = norm_path.lower().endswith(".pdf")
            ext = os.path.splitext(norm_path)[1].lower()

            member_size = 0
            try:
                with zf.open(info, "r") as stream:
                    while True:
                        chunk = stream.read(256 * 1024)
                        if not chunk:
                            break
                        member_size += len(chunk)
                        actual_expanded += len(chunk)
                        if actual_expanded > MAX_CITATION_ARCHIVE_BYTES:
                            raise _invalid_archive_error("archive_too_large", "Archive exceeds the 200 MB expanded limit.")
                        if is_pdf and member_size > MAX_PDF_BYTES:
                            raise _invalid_archive_error("pdf_too_large", "A PDF inside the archive exceeds the 50 MB limit.")
            except HTTPException:
                raise
            except (zipfile.BadZipFile, RuntimeError, OSError) as exc:
                raise _invalid_archive_error("corrupt_zip_member", "Archive contains an unreadable or encrypted file.") from exc

            if is_macosx:
                continue
            if is_pdf:
                pdf_by_path[norm_path.lower()] = info
                basename = PurePosixPath(norm_path).name.lower()
                pdf_by_basename.setdefault(basename, []).append(info)
            elif ext in (".bib", ".bibtex"):
                if member_size > MAX_CITATION_TEXT_BYTES:
                    raise _invalid_archive_error("citation_file_too_large", "Citation file inside archive is too large.")
                bib_candidates.append((len(parts), norm_path, info))
            elif ext in (".json", ".csl"):
                if member_size > MAX_CITATION_TEXT_BYTES:
                    raise _invalid_archive_error("citation_file_too_large", "Citation file inside archive is too large.")
                json_candidates.append((len(parts), norm_path, info))

        if bib_candidates:
            bib_candidates.sort(key=lambda item: (item[0], item[1]))
            _, chosen_path, chosen_info = bib_candidates[0]
            raw_citation = zf.read(chosen_info).decode("utf-8-sig", errors="replace")
            entries = parse_bibtex(raw_citation)
            source_kind = "bibtex"
        elif json_candidates:
            json_candidates.sort(key=lambda item: (item[0], item[1]))
            _, chosen_path, chosen_info = json_candidates[0]
            try:
                raw_citation = zf.read(chosen_info).decode("utf-8-sig", errors="strict")
                entries = parse_csl_json(raw_citation)
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                raise _invalid_archive_error("invalid_json", "Invalid CSL-JSON file inside archive.") from exc
            source_kind = "csl-json"
        else:
            raise _invalid_archive_error(
                "missing_citation_file",
                "Archive must contain a .bib or CSL-JSON .json citation file.",
            )

        if len(entries) > MAX_CITATION_BATCH_ENTRIES:
            raise _invalid_archive_error(
                "too_many_entries",
                f"Batch exceeds maximum of {MAX_CITATION_BATCH_ENTRIES} citation entries.",
            )

        bib_parent = PurePosixPath(chosen_path).parent.as_posix()
        if bib_parent == ".":
            bib_parent = ""
        return entries, source_kind, pdf_by_path, pdf_by_basename, bib_parent


def _match_zip_pdf_member(
    entry: dict,
    pdf_by_path: dict[str, zipfile.ZipInfo],
    pdf_by_basename: dict[str, list[zipfile.ZipInfo]],
    bib_parent: str,
) -> Optional[zipfile.ZipInfo]:
    files = entry.get("files") or []
    if not isinstance(files, list) or not files:
        return None

    candidates: list[str] = []
    for item in files:
        if not isinstance(item, dict):
            continue
        raw_path = str(item.get("path") or "").strip()
        mime = str(item.get("mime") or "").strip().lower()
        if not raw_path:
            continue
        if mime == "application/pdf" or raw_path.lower().endswith(".pdf"):
            candidates.append(raw_path)

    for raw_path in candidates:
        if "\x00" in raw_path:
            continue
        cleaned = raw_path.replace("\\", "/").lstrip("./")
        if ".." in PurePosixPath(cleaned).parts:
            continue
        cleaned_lower = cleaned.lower()

        if bib_parent:
            rel_candidate = f"{bib_parent.lower()}/{cleaned_lower}"
            if rel_candidate in pdf_by_path:
                return pdf_by_path[rel_candidate]

        if cleaned_lower in pdf_by_path:
            return pdf_by_path[cleaned_lower]

        # Suffix match (e.g., Zotero absolute path ending in files/123/paper.pdf)
        parts = [p for p in cleaned_lower.split("/") if p]
        for tail_len in (3, 2):
            if len(parts) >= tail_len:
                suffix = "/" + "/".join(parts[-tail_len:])
                suffix_matches = [
                    info for key, info in pdf_by_path.items()
                    if key.endswith(suffix) or key == suffix.lstrip("/")
                ]
                if len(suffix_matches) == 1:
                    return suffix_matches[0]

        if parts:
            base_matches = pdf_by_basename.get(parts[-1]) or []
            if len(base_matches) == 1:
                return base_matches[0]

    return None


def _load_reference_list_safe(doc: dict) -> Optional[dict]:
    from services.reference_parser import load_reference_list
    try:
        return load_reference_list(doc)
    except (FileNotFoundError, RuntimeError):
        return None


def _parse_reference_text_local(
    ref_text: str,
    cached_ref_url: Optional[dict] = None,
) -> dict:
    """Parse a raw reference string into a bibliography dict using purely local heuristics (zero network)."""
    from services.reference_linker import _extract_search_query
    from services.reference_parser import extract_arxiv_id, extract_doi

    text = re.sub(r"\s+", " ", (ref_text or "").strip())
    doi = extract_doi(text)
    arxiv_id = extract_arxiv_id(text)
    year_match = _YEAR_IN_TEXT_RE.search(text)
    year = int(year_match.group(1)) if year_match else _extract_year((cached_ref_url or {}).get("year"))
    title = (
        str((cached_ref_url or {}).get("title") or "").strip()
        or _extract_search_query(text)
        or text[:160]
    )
    url = (
        str((cached_ref_url or {}).get("url") or "").strip() or None
        or (f"https://arxiv.org/abs/{arxiv_id}" if arxiv_id else None)
        or (f"https://doi.org/{doi}" if doi else None)
    )

    authors: list[str] = []
    if title and title in text:
        prefix = text[: text.index(title)].strip()
        prefix = re.sub(r"^\s*(?:\[[^\]]+\]|\d+[.)])\s*", "", prefix)
        prefix = re.sub(r"\s*\(?(?:19|20)\d{2}[a-z]?\)?\.?\s*$", "", prefix).strip(" .,;:")
        if prefix and len(prefix) <= 220:
            if " and " in prefix:
                raw_parts = re.split(r",\s+and\s+|\s+and\s+|,\s+", prefix)
            else:
                raw_parts = [p.strip() for p in prefix.split(",")]
            cleaned_authors = [p.strip(" .") for p in raw_parts if p.strip(" .") and len(p.strip(" .")) >= 2]
            if cleaned_authors and all(len(a) <= 60 for a in cleaned_authors[:8]):
                authors = cleaned_authors[:8]

    return {
        "entry_type": "misc",
        "title": title,
        "authors": authors,
        "year": year,
        "doi": doi,
        "arxiv_id": arxiv_id,
        "url": url,
        "note": text[:400] if not authors else None,
        "source": "parsed_reference",
    }


def _map_ingest_value_error(exc: ValueError) -> HTTPException:
    code = str(exc)
    if code == "folder_not_found":
        return HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")
    if code == "pdf_too_large":
        return HTTPException(status_code=413, detail="PDF 파일 크기가 허용 한도(50MB)를 초과합니다.")
    return HTTPException(status_code=400, detail="유효한 PDF 파일이 아닙니다.")


# ── Static library routes (MUST be defined before /{doc_id} routes) ──────────


@router.post("/library/export-citations")
async def export_citations_batch(
    body: ExportCitationsRequest,
    current_user: str = Depends(get_current_user),
):
    """Export citations for selected doc_ids, a folder subtree, or all owned documents."""
    fmt = _normalize_export_format(body.format)

    if body.scope not in (None, "all", "selected", "folder", "research"):
        raise HTTPException(status_code=400, detail="유효하지 않은 내보내기 범위입니다.")

    folder_id = (body.folder_id or "").strip() or None
    filename_stem = "easypaper-citations"
    fallback_stem = "easypaper-citations"

    if body.scope == "selected":
        if not body.doc_ids:
            raise HTTPException(status_code=400, detail="내보낼 문서를 선택해 주세요.")
        unique_ids = list(dict.fromkeys(body.doc_ids))
        docs = require_owned_documents(unique_ids, current_user)
    elif body.scope == "folder":
        if not folder_id:
            raise HTTPException(status_code=400, detail="내보낼 폴더를 지정해 주세요.")
        folder = db_get_folder(folder_id, current_user)
        if not folder:
            raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")
        folder_ids = _folder_subtree_ids(current_user, folder_id)
        folder_map = db_get_document_folder_map(current_user)
        docs = [
            doc for doc in db_list_documents(current_user)
            if folder_map.get(doc["id"]) in folder_ids
        ]
        filename_stem = _safe_unicode_download_stem(folder.get("name") or "", fallback="folder-citations")
        fallback_stem = "folder-citations"
    elif body.scope == "all":
        docs = db_list_documents(current_user)
    elif body.scope == "research":
        docs = db_list_documents(current_user, document_mode="research")
    else:
        if body.doc_ids is not None:
            unique_ids = list(dict.fromkeys(body.doc_ids))
            docs = require_owned_documents(unique_ids, current_user)
        elif folder_id is not None:
            folder = db_get_folder(folder_id, current_user)
            if not folder:
                raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")
            folder_ids = _folder_subtree_ids(current_user, folder_id)
            folder_map = db_get_document_folder_map(current_user)
            docs = [
                doc for doc in db_list_documents(current_user)
                if folder_map.get(doc["id"]) in folder_ids
            ]
            filename_stem = _safe_unicode_download_stem(folder.get("name") or "", fallback="folder-citations")
            fallback_stem = "folder-citations"
        else:
            docs = db_list_documents(current_user)

    used_keys: set[str] = set()
    entries = [_doc_to_export_entry(doc, used_keys) for doc in docs]
    return _serialize_citations_response(
        entries, fmt, filename_stem=filename_stem, fallback_stem=fallback_stem
    )


@router.post("/library/export-obsidian")
async def export_obsidian_vault_zip(
    body: Optional[ExportObsidianBatchRequest] = None,
    current_user: str = Depends(get_current_user),
):
    """Export selected documents, a folder subtree, or the library as an Obsidian vault `.zip`."""
    req = body or ExportObsidianBatchRequest()

    if req.scope not in (None, "all", "selected", "folder", "research"):
        raise HTTPException(status_code=400, detail="유효하지 않은 내보내기 범위입니다.")

    folder_id = (req.folder_id or "").strip() or None
    filename_stem = "easypaper-obsidian-vault"

    if req.scope == "selected":
        if not req.doc_ids:
            raise HTTPException(status_code=400, detail="내보낼 문서를 선택해 주세요.")
        unique_ids = list(dict.fromkeys(req.doc_ids))
        docs = require_owned_documents(unique_ids, current_user)
    elif req.scope == "folder":
        if not folder_id:
            raise HTTPException(status_code=400, detail="내보낼 폴더를 지정해 주세요.")
        folder = db_get_folder(folder_id, current_user)
        if not folder:
            raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")
        folder_ids = _folder_subtree_ids(current_user, folder_id)
        folder_map = db_get_document_folder_map(current_user)
        docs = [
            doc for doc in db_list_documents(current_user)
            if folder_map.get(doc["id"]) in folder_ids
        ]
        filename_stem = _safe_unicode_download_stem(folder.get("name") or "", fallback="obsidian-vault")
    elif req.scope == "all":
        docs = db_list_documents(current_user)
    elif req.scope == "research":
        docs = db_list_documents(current_user, document_mode="research")
    else:
        if req.doc_ids is not None:
            unique_ids = list(dict.fromkeys(req.doc_ids))
            docs = require_owned_documents(unique_ids, current_user)
        elif folder_id is not None:
            folder = db_get_folder(folder_id, current_user)
            if not folder:
                raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")
            folder_ids = _folder_subtree_ids(current_user, folder_id)
            folder_map = db_get_document_folder_map(current_user)
            docs = [
                doc for doc in db_list_documents(current_user)
                if folder_map.get(doc["id"]) in folder_ids
            ]
            filename_stem = _safe_unicode_download_stem(folder.get("name") or "", fallback="obsidian-vault")
        else:
            docs = db_list_documents(current_user)

    ui_locale = resolve_output_language(
        scope="ui", requested=req.ui_locale, username=current_user
    )
    zip_bytes = await asyncio.to_thread(
        export_obsidian_zip,
        current_user,
        [doc["id"] for doc in docs],
        preserve_folders=req.preserve_folders,
        include_bibtex=req.include_bibtex,
        include_translation=req.include_translation,
        ui_locale=ui_locale,
    )
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={
            "Content-Disposition": _content_disposition_attachment(
                f"{filename_stem}.zip", "easypaper-obsidian-vault.zip"
            )
        },
    )


@router.post("/library/import-identifier")
async def import_by_identifier(
    body: ImportIdentifierRequest,
    current_user: str = Depends(get_current_user),
):
    """Import a paper by DOI or arXiv identifier; downloads OA PDF or queues a pending import."""
    enforce_rate_limit("upload", current_user)

    folder_id = (body.folder_id or "").strip() or None
    if folder_id is not None and not db_get_folder(folder_id, current_user):
        raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")

    from services.document_policy import feature_enabled

    mode = (body.document_mode or "research").strip().lower()
    if mode not in ("research", "general"):
        raise HTTPException(status_code=400, detail="유효하지 않은 문서 모드입니다.")
    if mode == "general" and not feature_enabled("general_document_mode"):
        raise HTTPException(status_code=400, detail="일반 문서 모드가 아직 활성화되지 않았습니다.")

    parsed = extract_identifier(body.identifier)
    if not parsed["doi"] and not parsed["arxiv_id"]:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "invalid_identifier",
                "params": {"identifier": body.identifier},
                "fallback": "Enter a valid DOI or arXiv identifier.",
            },
        )

    owned_docs = db_list_documents(current_user)
    existing = find_matching_document(owned_docs, parsed)
    if existing:
        existing_bib = (existing.get("metadata") or {}).get("bibliography") or {}
        return {
            "status": "duplicate",
            "doc_id": existing["id"],
            "bibliography": existing_bib,
        }

    resolved = await bibliography_service.resolve_identifier_metadata(body.identifier)
    if not resolved:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "identifier_not_found",
                "params": {"identifier": body.identifier},
                "fallback": "Could not resolve bibliography metadata for that identifier.",
            },
        )

    existing_after = find_matching_document(owned_docs, resolved)
    if existing_after:
        existing_bib = (existing_after.get("metadata") or {}).get("bibliography") or {}
        return {
            "status": "duplicate",
            "doc_id": existing_after["id"],
            "bibliography": existing_bib,
        }

    oa_pdf_url = str(resolved.get("oa_pdf_url") or "").strip() or None
    existing_keys = collect_user_citekeys(current_user)
    normalized_bib = normalize_bibliography(resolved, existing_keys=existing_keys)
    error_code: Optional[str] = None

    if oa_pdf_url:
        fetched = None
        try:
            fetched = await asyncio.to_thread(web_import_service.fetch_url, oa_pdf_url)
            if fetched.kind == "remote_pdf":
                pdf_bytes = fetched.read_bytes()
                ingested = await ingest_pdf_with_bibliography(
                    current_user,
                    pdf_bytes,
                    f"{normalized_bib['citekey']}.pdf",
                    resolved,
                    folder_id=folder_id,
                    document_mode=mode,
                )
                return {
                    "status": "imported",
                    "doc_id": ingested["id"],
                    "bibliography": ingested["bibliography"],
                }
            error_code = "oa_pdf_not_pdf"
        except WebImportError as exc:
            error_code = exc.code
        except ValueError as exc:
            error_code = str(exc)
        except Exception as exc:
            logger.warning("OA PDF download failed for %s: %s", body.identifier, exc)
            error_code = "oa_fetch_failed"
        finally:
            if fetched is not None:
                fetched.cleanup()
    else:
        error_code = "oa_pdf_not_found"

    existing_pending = db_list_pending_imports(current_user)
    dup_pending = _find_matching_pending(existing_pending, normalized_bib)
    if dup_pending:
        return {
            "status": "pending_pdf",
            "pending_import_id": dup_pending["id"],
            "bibliography": dup_pending["bibliography"],
        }

    source_name = "doi" if parsed["doi"] else "arxiv"
    pending = db_create_pending_import(
        current_user,
        source_name,
        normalized_bib.get("title") or body.identifier.strip(),
        normalized_bib,
        external_key=normalized_bib.get("doi") or normalized_bib.get("arxiv_id") or body.identifier.strip(),
        folder_id=folder_id,
        pdf_url=oa_pdf_url,
        status="awaiting_pdf",
        error_code=error_code,
    )
    return {
        "status": "pending_pdf",
        "pending_import_id": pending["id"],
        "bibliography": pending["bibliography"],
    }


@router.post("/library/import-citations")
async def import_citations_batch(
    request: Request,
    file: UploadFile = File(...),
    folder_id: Optional[str] = Form(default=None),
    fetch_oa_pdfs: Optional[bool] = Form(default=None),
    current_user: str = Depends(get_current_user),
):
    """Import citations from .bib, CSL-JSON (.json), or an offline Zotero/JabRef .zip archive."""
    enforce_rate_limit("upload", current_user)

    raw_folder_id = folder_id if folder_id is not None else request.query_params.get("folder_id")
    resolved_folder_id = (raw_folder_id or "").strip() or None
    if resolved_folder_id is not None and not db_get_folder(resolved_folder_id, current_user):
        raise HTTPException(status_code=404, detail="폴더를 찾을 수 없습니다.")

    if fetch_oa_pdfs is None:
        qp_fetch = (request.query_params.get("fetch_oa_pdfs") or "").strip().lower()
        do_fetch_oa = qp_fetch in ("1", "true", "yes")
    else:
        do_fetch_oa = bool(fetch_oa_pdfs)

    filename = (file.filename or "").strip()
    ext = os.path.splitext(filename)[1].lower()
    if ext not in (".bib", ".bibtex", ".json", ".csl", ".zip"):
        raise _invalid_archive_error(
            "unsupported_file_type",
            "Upload a .bib, CSL-JSON (.json), or .zip file.",
        )

    is_zip = ext == ".zip"
    max_upload = MAX_CITATION_ARCHIVE_BYTES if is_zip else MAX_CITATION_TEXT_BYTES
    raw_bytes = await _read_upload_bounded(
        file,
        max_upload,
        lambda: _invalid_archive_error("archive_too_large", "Uploaded file exceeds the size limit."),
    )

    pdf_by_path: dict[str, zipfile.ZipInfo] = {}
    pdf_by_basename: dict[str, list[zipfile.ZipInfo]] = {}
    bib_parent = ""

    if is_zip:
        entries, source_kind, pdf_by_path, pdf_by_basename, bib_parent = await asyncio.to_thread(
            _validate_and_index_zip, raw_bytes
        )
    elif ext in (".bib", ".bibtex"):
        text = raw_bytes.decode("utf-8-sig", errors="replace")
        entries = parse_bibtex(text)
        source_kind = "bibtex"
        if len(entries) > MAX_CITATION_BATCH_ENTRIES:
            raise _invalid_archive_error(
                "too_many_entries",
                f"Batch exceeds maximum of {MAX_CITATION_BATCH_ENTRIES} citation entries.",
            )
    else:
        try:
            text = raw_bytes.decode("utf-8-sig", errors="strict")
            entries = parse_csl_json(text)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            raise _invalid_archive_error("invalid_json", "Invalid CSL-JSON file.") from exc
        source_kind = "csl-json"
        if len(entries) > MAX_CITATION_BATCH_ENTRIES:
            raise _invalid_archive_error(
                "too_many_entries",
                f"Batch exceeds maximum of {MAX_CITATION_BATCH_ENTRIES} citation entries.",
            )

    # All pre-flight validations passed. Now process entries cleanly.
    owned_docs = db_list_documents(current_user)
    existing_pending = db_list_pending_imports(current_user)
    used_keys = collect_user_citekeys(current_user)

    imported: list[dict] = []
    enriched: list[dict] = []
    pending_pdfs: list[dict] = []
    skipped: list[dict] = []
    errors: list[dict] = []

    zip_handle = zipfile.ZipFile(io.BytesIO(raw_bytes), "r") if is_zip else None
    try:
        for idx, raw_entry in enumerate(entries):
            if not isinstance(raw_entry, dict):
                skipped.append({"index": idx, "citekey": "", "title": "", "reason": "invalid_entry"})
                continue

            has_signal = any(
                raw_entry.get(k) for k in ("title", "doi", "arxiv_id", "authors")
            )
            if not has_signal:
                skipped.append(
                    {
                        "index": idx,
                        "citekey": str(raw_entry.get("citekey") or ""),
                        "title": "",
                        "reason": "empty_entry",
                    }
                )
                continue

            entry_tags = normalize_user_tags(raw_entry.get("tags") or [])
            raw_note = str(raw_entry.get("note") or "").strip() or None
            entry_notes = (
                normalize_external_notes(
                    [{"source": "bibtex", "title": "", "content_md": raw_note}]
                )
                if raw_note
                else []
            )

            matched_doc = find_matching_document(owned_docs, raw_entry)
            if matched_doc is not None:
                doc_id = matched_doc["id"]
                doc_meta = matched_doc.get("metadata") if isinstance(matched_doc.get("metadata"), dict) else {}
                existing_bib = doc_meta.get("bibliography") if isinstance(doc_meta.get("bibliography"), dict) else {}
                other_keys = {
                    k for k in used_keys
                    if k.lower() != str(existing_bib.get("citekey") or "").strip().lower()
                }
                fallback_title = str(doc_meta.get("title") or matched_doc.get("filename") or "")
                merged_bib = _merge_bibliography_for_enrichment(
                    existing_bib,
                    raw_entry,
                    fallback_title=fallback_title,
                    other_keys=other_keys,
                    source_kind=source_kind,
                )
                used_keys.add(merged_bib["citekey"])

                updates: dict[str, Any] = {"bibliography": merged_bib}
                if entry_tags:
                    merged_tags = normalize_user_tags([*(doc_meta.get("user_tags") or []), *entry_tags])
                    updates["user_tags"] = merged_tags
                if entry_notes:
                    existing_notes = list(doc_meta.get("external_notes") or [])
                    existing_bodies = {
                        str(n.get("content_md") or "").strip()
                        for n in existing_notes if isinstance(n, dict)
                    }
                    new_notes = [n for n in entry_notes if n["content_md"] not in existing_bodies]
                    if new_notes:
                        updates["external_notes"] = normalize_external_notes([*existing_notes, *new_notes])

                persisted_meta = patch_document_metadata(doc_id, updates)
                if persisted_meta is not None:
                    matched_doc["metadata"] = persisted_meta
                    _sync_live_session_metadata(doc_id, persisted_meta)

                enriched.append(
                    {
                        "doc_id": doc_id,
                        "citekey": merged_bib["citekey"],
                        "title": merged_bib["title"],
                    }
                )
                continue

            # Unmatched entry: try ZIP PDF first
            pdf_bytes: Optional[bytes] = None
            pdf_filename = ""
            if zip_handle is not None:
                matched_info = _match_zip_pdf_member(raw_entry, pdf_by_path, pdf_by_basename, bib_parent)
                if matched_info is not None:
                    pdf_bytes = zip_handle.read(matched_info)
                    pdf_filename = PurePosixPath(matched_info.filename.replace("\\", "/")).name

            oa_pdf_url: Optional[str] = None
            if pdf_bytes is None and do_fetch_oa:
                if raw_entry.get("arxiv_id"):
                    oa_pdf_url = f"https://arxiv.org/pdf/{raw_entry['arxiv_id']}.pdf"
                elif raw_entry.get("doi") or raw_entry.get("title"):
                    from services.reference_linker import resolve_paper_metadata
                    resolved = await resolve_paper_metadata(
                        raw_entry.get("title") or "",
                        doi=raw_entry.get("doi"),
                        arxiv_id=raw_entry.get("arxiv_id"),
                    )
                    if resolved:
                        oa_pdf_url = str(resolved.get("oa_pdf_url") or "").strip() or None

                if oa_pdf_url:
                    fetched = None
                    try:
                        fetched = await asyncio.to_thread(web_import_service.fetch_url, oa_pdf_url)
                        if fetched.kind == "remote_pdf":
                            pdf_bytes = fetched.read_bytes()
                            pdf_filename = f"{_sanitize_citekey(raw_entry.get('citekey')) or 'paper'}.pdf"
                    except Exception as exc:
                        logger.info("Batch OA PDF fetch failed for entry %s: %s", idx, exc)
                    finally:
                        if fetched is not None:
                            fetched.cleanup()

            if pdf_bytes is not None:
                try:
                    ingested = await ingest_pdf_with_bibliography(
                        current_user,
                        pdf_bytes,
                        pdf_filename or "paper.pdf",
                        {**raw_entry, "source": source_kind},
                        folder_id=resolved_folder_id,
                        user_tags=entry_tags or None,
                        external_notes=entry_notes or None,
                        document_mode="research",
                    )
                    owned_docs.append(ingested)
                    used_keys.add(ingested["bibliography"]["citekey"])
                    imported.append(
                        {
                            "doc_id": ingested["id"],
                            "citekey": ingested["bibliography"]["citekey"],
                            "title": ingested["bibliography"]["title"],
                        }
                    )
                except ValueError as exc:
                    errors.append(
                        {
                            "index": idx,
                            "citekey": str(raw_entry.get("citekey") or ""),
                            "title": str(raw_entry.get("title") or ""),
                            "code": str(exc),
                            "message": "Attached PDF could not be imported.",
                        }
                    )
                continue

            # Queue as pending PDF
            norm_bib = normalize_bibliography(
                {**raw_entry, "source": source_kind},
                existing_keys=used_keys,
            )
            dup_pending = _find_matching_pending(existing_pending, norm_bib)
            if dup_pending is not None:
                skipped.append(
                    {
                        "index": idx,
                        "citekey": norm_bib["citekey"],
                        "title": norm_bib["title"],
                        "reason": "already_pending",
                        "pending_import_id": dup_pending["id"],
                    }
                )
                continue

            used_keys.add(norm_bib["citekey"])
            pending = db_create_pending_import(
                current_user,
                source_kind,
                norm_bib.get("title") or norm_bib["citekey"] or "Untitled",
                norm_bib,
                external_key=norm_bib.get("doi") or norm_bib.get("arxiv_id") or norm_bib["citekey"],
                folder_id=resolved_folder_id,
                tags=entry_tags,
                note_html=raw_note,
                pdf_url=oa_pdf_url,
                status="awaiting_pdf",
            )
            existing_pending.append(pending)
            pending_pdfs.append(
                {
                    "pending_import_id": pending["id"],
                    "citekey": norm_bib["citekey"],
                    "title": pending["title"],
                }
            )
    finally:
        if zip_handle is not None:
            zip_handle.close()

    return {
        "imported": imported,
        "enriched": enriched,
        "pending_pdfs": pending_pdfs,
        "skipped": skipped,
        "errors": errors,
    }


@router.get("/library/pending-imports")
async def list_pending_imports(
    status: Optional[str] = Query(default=None),
    current_user: str = Depends(get_current_user),
):
    """List pending PDF imports owned by the current user."""
    items = db_list_pending_imports(current_user, status=status)
    sanitized_items: list[dict] = []
    for item in items:
        row = dict(item)
        bib = row.get("bibliography")
        if isinstance(bib, dict) and any(str(k).startswith("_") for k in bib):
            row["bibliography"] = {k: v for k, v in bib.items() if not str(k).startswith("_")}
        sanitized_items.append(row)
    return {"pending_imports": sanitized_items, "total": len(sanitized_items)}


@router.post("/library/pending-imports/{pending_id}/attach-pdf")
async def attach_pdf_to_pending_import(
    pending_id: str,
    file: UploadFile = File(...),
    current_user: str = Depends(get_current_user),
):
    """Attach a local PDF to a pending_imports row, promoting it to a full document."""
    enforce_rate_limit("upload", current_user)
    pending = db_get_pending_import(pending_id, current_user)
    if not pending:
        raise HTTPException(status_code=404, detail="대기 중인 가져오기 항목을 찾을 수 없습니다.")

    pdf_bytes = await _read_upload_bounded(
        file,
        MAX_PDF_BYTES,
        lambda: HTTPException(status_code=413, detail="PDF 파일 크기가 허용 한도(50MB)를 초과합니다."),
    )
    if not pdf_bytes.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="유효한 PDF 파일이 아닙니다.")

    folder_id = pending.get("folder_id")
    if folder_id is not None and not db_get_folder(folder_id, current_user):
        folder_id = None

    bib = dict(pending.get("bibliography") or {})
    zotero_link_ctx = bib.pop("_zotero_pending_link", None)
    if not bib.get("title") and pending.get("title"):
        bib["title"] = pending["title"]
    external_notes = _pending_note_html_to_external_notes(
        pending.get("note_html"), pending.get("source") or ""
    )
    filename = (file.filename or "").strip() or f"{bib.get('citekey') or pending_id}.pdf"

    try:
        ingested = await ingest_pdf_with_bibliography(
            current_user,
            pdf_bytes,
            filename,
            bib,
            folder_id=folder_id,
            user_tags=pending.get("tags") or None,
            external_notes=external_notes or None,
            document_mode="research",
        )
    except ValueError as exc:
        raise _map_ingest_value_error(exc) from exc

    if pending.get("source") in ("zotero_web", "zotero_local"):
        from services.zotero_sync import link_promoted_pending_import
        link_promoted_pending_import(
            current_user,
            pending,
            ingested,
            zotero_link_ctx=zotero_link_ctx if isinstance(zotero_link_ctx, dict) else None,
        )

    db_delete_pending_import(pending_id, current_user)
    return {
        "status": "imported",
        "doc_id": ingested["id"],
        "bibliography": ingested["bibliography"],
        "document": ingested,
    }


@router.post("/library/pending-imports/{pending_id}/fetch-oa")
async def retry_oa_fetch_for_pending_import(
    pending_id: str,
    current_user: str = Depends(get_current_user),
):
    """Retry Open Access PDF resolution/download for a pending_imports row."""
    enforce_rate_limit("upload", current_user)
    pending = db_get_pending_import(pending_id, current_user)
    if not pending:
        raise HTTPException(status_code=404, detail="대기 중인 가져오기 항목을 찾을 수 없습니다.")

    bib = dict(pending.get("bibliography") or {})
    zotero_link_ctx = bib.pop("_zotero_pending_link", None)
    if not bib.get("title") and pending.get("title"):
        bib["title"] = pending["title"]

    oa_pdf_url = str(pending.get("pdf_url") or "").strip() or None
    if not oa_pdf_url:
        if bib.get("arxiv_id"):
            oa_pdf_url = f"https://arxiv.org/pdf/{bib['arxiv_id']}.pdf"
        elif bib.get("doi"):
            resolved = await bibliography_service.resolve_identifier_metadata(bib["doi"])
            if resolved:
                oa_pdf_url = str(resolved.get("oa_pdf_url") or "").strip() or None
                for key, val in resolved.items():
                    if key != "oa_pdf_url" and not bib.get(key) and val not in (None, "", []):
                        bib[key] = val
        elif bib.get("title"):
            from services.reference_linker import resolve_paper_metadata
            resolved = await resolve_paper_metadata(bib["title"])
            if resolved:
                oa_pdf_url = str(resolved.get("oa_pdf_url") or "").strip() or None

    if not oa_pdf_url:
        updated = db_update_pending_import(
            pending_id, current_user, status="failed", error_code="oa_pdf_not_found"
        )
        return {
            "status": "failed",
            "pending_import_id": pending_id,
            "error_code": "oa_pdf_not_found",
            "pending_import": updated,
        }

    fetched = None
    error_code: Optional[str] = None
    try:
        fetched = await asyncio.to_thread(web_import_service.fetch_url, oa_pdf_url)
        if fetched.kind == "remote_pdf":
            pdf_bytes = fetched.read_bytes()
            folder_id = pending.get("folder_id")
            if folder_id is not None and not db_get_folder(folder_id, current_user):
                folder_id = None
            external_notes = _pending_note_html_to_external_notes(
                pending.get("note_html"), pending.get("source") or ""
            )
            ingested = await ingest_pdf_with_bibliography(
                current_user,
                pdf_bytes,
                f"{_sanitize_citekey(bib.get('citekey')) or pending_id}.pdf",
                bib,
                folder_id=folder_id,
                user_tags=pending.get("tags") or None,
                external_notes=external_notes or None,
                document_mode="research",
            )
            if pending.get("source") in ("zotero_web", "zotero_local"):
                from services.zotero_sync import link_promoted_pending_import
                link_promoted_pending_import(
                    current_user,
                    pending,
                    ingested,
                    zotero_link_ctx=zotero_link_ctx if isinstance(zotero_link_ctx, dict) else None,
                )
            db_delete_pending_import(pending_id, current_user)
            return {
                "status": "imported",
                "doc_id": ingested["id"],
                "bibliography": ingested["bibliography"],
                "document": ingested,
            }
        error_code = "oa_pdf_not_pdf"
    except WebImportError as exc:
        error_code = exc.code
    except ValueError as exc:
        error_code = str(exc)
    except Exception as exc:
        logger.warning("Pending OA retry failed for %s: %s", pending_id, exc)
        error_code = "oa_fetch_failed"
    finally:
        if fetched is not None:
            fetched.cleanup()

    updated = db_update_pending_import(
        pending_id,
        current_user,
        pdf_url=oa_pdf_url,
        status="failed",
        error_code=error_code or "oa_fetch_failed",
    )
    return {
        "status": "failed",
        "pending_import_id": pending_id,
        "error_code": error_code or "oa_fetch_failed",
        "pending_import": updated,
    }


@router.delete("/library/pending-imports/{pending_id}")
async def delete_pending_import(
    pending_id: str,
    current_user: str = Depends(get_current_user),
):
    """Delete a pending_imports row owned by the current user."""
    if not db_delete_pending_import(pending_id, current_user):
        raise HTTPException(status_code=404, detail="대기 중인 가져오기 항목을 찾을 수 없습니다.")
    return {"status": "deleted", "pending_import_id": pending_id}


# ── Per-document routes ──────────────────────────────────────────────────────


@router.get("/library/{doc_id}/citation")
async def export_single_citation(
    doc_id: str,
    format: str = Query("bibtex"),
    current_user: str = Depends(get_current_user),
):
    """Export a single document's citation in BibTeX, RIS, or CSL-JSON format."""
    doc = require_owned_document(doc_id, current_user)
    fmt = _normalize_export_format(format)
    entry = _doc_to_export_entry(doc, set())
    return _serialize_citations_response([entry], fmt, filename_stem=entry["citekey"])


@router.post("/library/{doc_id}/export-obsidian")
async def export_single_obsidian(
    doc_id: str,
    body: Optional[ExportObsidianSingleRequest] = None,
    current_user: str = Depends(get_current_user),
):
    """Export a single owned paper as an Obsidian Markdown literature note."""
    require_owned_document(doc_id, current_user)
    req = body or ExportObsidianSingleRequest()
    ui_locale = resolve_output_language(
        scope="ui", requested=req.ui_locale, username=current_user
    )
    try:
        filename, markdown = await asyncio.to_thread(
            export_single_obsidian_markdown,
            current_user,
            doc_id,
            include_translation=req.include_translation,
            ui_locale=ui_locale,
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="문서를 찾을 수 없습니다.")

    return Response(
        content=markdown.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": _content_disposition_attachment(filename, "note.md")
        },
    )


@router.get("/library/{doc_id}/related-references/export")
async def export_related_references(
    doc_id: str,
    format: str = Query("bibtex"),
    current_user: str = Depends(get_current_user),
):
    """Export BibTeX (or RIS/CSL-JSON) for a paper's related references.

    Strictly honors `local_only` policy: when `has_local_only([doc])` is True,
    NEVER calls OpenAlex or any external network — builds entries purely from
    linked owned library documents and locally parsed reference text.
    """
    doc = require_owned_document(doc_id, current_user)
    fmt = _normalize_export_format(format)
    local_only = has_local_only([doc])

    owned_docs = db_list_documents(current_user)
    owned_by_id = {d["id"]: d for d in owned_docs}

    ref_items: list[tuple[str, str, Optional[str]]] = []

    from services.reference_ranking import ranking_view, stored_rankings

    rankings = stored_rankings([doc], current_user)
    if doc_id in rankings and rankings[doc_id].get("items"):
        view = ranking_view(doc_id, rankings[doc_id], current_user)
        items_map = view.get("items") or {}
        selected_keys: list[str] = []
        seen_keys: set[str] = set()
        for key in view.get("top") or []:
            if key in items_map and key not in seen_keys:
                selected_keys.append(key)
                seen_keys.add(key)
        for key, item in items_map.items():
            if item.get("library_doc_id") and key not in seen_keys:
                selected_keys.append(key)
                seen_keys.add(key)
        if not selected_keys:
            selected_keys = list(items_map.keys())
        for key in selected_keys:
            item = items_map[key]
            ref_items.append((key, str(item.get("text") or ""), item.get("library_doc_id")))
    else:
        ref_list = await asyncio.to_thread(_load_reference_list_safe, doc)
        ref_map = (ref_list or {}).get("references") or {}
        if ref_map:
            from services.primer import _match_library_references
            matched_links = {
                m["ref_num"]: m["doc_id"]
                for m in _match_library_references(ref_map, doc_id, current_user)
            }
            for key, text in ref_map.items():
                ref_items.append((str(key), str(text or ""), matched_links.get(key)))
        else:
            edges = db_get_paper_edges_for_docs(list(owned_by_id.keys()))
            for edge in edges:
                if edge.get("doc_id_a") == doc_id and edge.get("edge_type") == "citation":
                    target_id = edge.get("doc_id_b")
                    if target_id and target_id in owned_by_id:
                        ref_items.append(("", "", target_id))

    entries: list[dict] = []
    used_keys: set[str] = set()
    seen_linked_ids: set[str] = set()
    external_enrichment_count = 0

    for ref_key, ref_text, linked_doc_id in ref_items:
        if linked_doc_id and linked_doc_id in owned_by_id:
            if linked_doc_id in seen_linked_ids:
                continue
            seen_linked_ids.add(linked_doc_id)
            entries.append(_doc_to_export_entry(owned_by_id[linked_doc_id], used_keys))
            continue

        if not ref_text.strip():
            continue

        cached_ref_url: Optional[dict] = None
        if ref_key:
            cached_raw = get_page_insight(doc_id, 0, "reference_url", suffix=f"v3_{ref_key}")
            if cached_raw:
                try:
                    parsed_cached = json.loads(cached_raw)
                    if isinstance(parsed_cached, dict) and parsed_cached:
                        cached_ref_url = parsed_cached
                except (TypeError, ValueError):
                    pass

        parsed_bib = _parse_reference_text_local(ref_text, cached_ref_url=cached_ref_url)

        if not local_only and external_enrichment_count < _MAX_EXTERNAL_REF_ENRICH:
            external_enrichment_count += 1
            try:
                from services.reference_linker import resolve_paper_metadata
                enriched_meta = await resolve_paper_metadata(
                    parsed_bib.get("title") or "",
                    doi=parsed_bib.get("doi"),
                    arxiv_id=parsed_bib.get("arxiv_id"),
                )
                if isinstance(enriched_meta, dict):
                    for field, val in enriched_meta.items():
                        if field == "oa_pdf_url":
                            continue
                        if val not in (None, "", []):
                            parsed_bib[field] = val
                    if enriched_meta.get("authors"):
                        parsed_bib.pop("note", None)
            except Exception as exc:
                logger.debug("External reference enrichment skipped for %s/%s: %s", doc_id, ref_key, exc)

        norm_entry = normalize_bibliography(parsed_bib, existing_keys=used_keys)
        if parsed_bib.get("note"):
            norm_entry["note"] = parsed_bib["note"]
        used_keys.add(norm_entry["citekey"].lower())
        entries.append(norm_entry)

    doc_bib = (doc.get("metadata") or {}).get("bibliography") or {}
    stem = f"{doc_bib.get('citekey') or doc_id}-references"
    return _serialize_citations_response(entries, fmt, filename_stem=stem)


@router.patch("/library/{doc_id}/bibliography")
async def patch_library_bibliography(
    doc_id: str,
    body: BibliographyPatchRequest,
    current_user: str = Depends(get_current_user),
):
    """Edit structured bibliography fields; locks citekey on explicit edit and enforces uniqueness."""
    doc = require_owned_document(doc_id, current_user)
    meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
    existing_bib = dict(meta.get("bibliography")) if isinstance(meta.get("bibliography"), dict) else {}

    other_keys = collect_user_citekeys(current_user, exclude_doc_id=doc_id, research_only=True)
    other_keys_lower = {k.lower() for k in other_keys}

    fields_set = body.model_fields_set
    merged = dict(existing_bib)
    for field in fields_set - {"citekey", "citekey_locked"}:
        merged[field] = getattr(body, field)

    if "venue" in fields_set:
        effective_type = _normalize_entry_type(merged.get("entry_type"))
        if effective_type not in STANDARD_ENTRY_TYPES:
            effective_type = "misc"
        venue_val = (str(body.venue).strip() or None) if body.venue is not None else None
        merged["venue"] = venue_val
        if effective_type in ("inproceedings", "incollection"):
            if "booktitle" not in fields_set:
                merged["booktitle"] = venue_val
            if "journal" not in fields_set:
                merged["journal"] = None
        elif effective_type == "article":
            if "journal" not in fields_set:
                merged["journal"] = venue_val
            if "booktitle" not in fields_set:
                merged["booktitle"] = None
        else:
            if "booktitle" not in fields_set:
                merged["booktitle"] = None
            if "journal" not in fields_set:
                merged["journal"] = None

    keep_locked_citekey: Optional[str] = None
    if "citekey" in fields_set:
        if body.citekey is not None:
            cleaned_key = _sanitize_citekey(body.citekey)
            if not cleaned_key:
                raise HTTPException(status_code=400, detail="Citekey cannot be empty.")
            if cleaned_key.lower() in other_keys_lower:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "citation_citekey_duplicate",
                        "params": {"citekey": cleaned_key},
                        "fallback": f"Citekey '{cleaned_key}' is already used by another document.",
                    },
                )
            if body.citekey_locked is False:
                merged["citekey"] = cleaned_key
                merged["citekey_locked"] = False
            else:
                keep_locked_citekey = cleaned_key
        else:
            merged.pop("citekey", None)
            merged["citekey_locked"] = False
    elif "citekey_locked" in fields_set:
        if body.citekey_locked is False:
            merged["citekey_locked"] = False
        elif body.citekey_locked is True and existing_bib.get("citekey"):
            keep_locked_citekey = str(existing_bib["citekey"]).strip()
    elif existing_bib.get("citekey_locked") and existing_bib.get("citekey"):
        keep_locked_citekey = str(existing_bib["citekey"]).strip()

    edited = bool(fields_set - {"citekey", "citekey_locked"})
    if not merged.get("source") or (edited and merged["source"] == "openalex"):
        merged["source"] = "manual"

    fallback_title = str(meta.get("title") or doc.get("filename") or "")
    normalized = normalize_bibliography(
        merged,
        fallback_title=fallback_title,
        existing_keys=other_keys,
        keep_locked_citekey=keep_locked_citekey,
    )

    persisted_meta = patch_document_metadata(doc_id, {"bibliography": normalized})
    _sync_live_session_metadata(doc_id, persisted_meta)
    return {"status": "success", "bibliography": normalized, "metadata": persisted_meta}


@router.put("/library/{doc_id}/user-tags")
async def put_library_user_tags(
    doc_id: str,
    body: UserTagsUpdateRequest,
    current_user: str = Depends(get_current_user),
):
    """Replace freeform user tags on a document without touching AI paper_tags or categories."""
    require_owned_document(doc_id, current_user)
    normalized = normalize_user_tags(body.tags)
    persisted_meta = patch_document_metadata(doc_id, {"user_tags": normalized})
    _sync_live_session_metadata(doc_id, persisted_meta)
    return {"status": "success", "user_tags": normalized, "metadata": persisted_meta}


@router.put("/library/{doc_id}/external-notes")
async def put_library_external_notes(
    doc_id: str,
    body: ExternalNotesUpdateRequest,
    current_user: str = Depends(get_current_user),
):
    """Save document-level external_notes without touching annotations, memos, or tags."""
    doc = require_owned_document(doc_id, current_user)
    normalized = normalize_external_notes(body.notes)
    if body.known is not None:
        # A note this page did not touch keeps its stored state: a Zotero sync or another device may have changed it.
        stored = {note["id"]: note for note in normalize_external_notes((doc.get("metadata") or {}).get("external_notes") or [])}
        sent = {note["id"] for note in normalized}
        normalized = [
            note if note["updated_at"] != body.known.get(note["id"]) else stored[note["id"]]
            for note in normalized if note["updated_at"] != body.known.get(note["id"]) or note["id"] in stored
        ] + [note for note_id, note in stored.items() if note_id not in body.known and note_id not in sent]
    persisted_meta = patch_document_metadata(doc_id, {"external_notes": normalized})
    _sync_live_session_metadata(doc_id, persisted_meta)
    return {"status": "success", "external_notes": normalized, "metadata": persisted_meta}
