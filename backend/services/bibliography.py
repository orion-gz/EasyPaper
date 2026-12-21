"""Shared rich bibliography normalization, citekey generation, deduplication,
freeform user tags/external notes helpers, and DOI/arXiv identifier resolution."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import unicodedata
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import unquote

import httpx

from services.bibtex import (
    STANDARD_ENTRY_TYPES,
    _clean_optional_str,
    _extract_year,
    _normalize_doi,
    _normalize_entry_type,
    _normalize_pages,
    _normalize_url,
    _split_author_name,
)
from services.reference_linker import resolve_paper_metadata

logger = logging.getLogger(__name__)

_ARXIV_API_URL = "https://export.arxiv.org/api/query"
_ARXIV_TIMEOUT_SECONDS = 10.0

_ATOM_NS = {"atom": "http://www.w3.org/2005/Atom", "arxiv": "http://arxiv.org/schemas/atom"}

_MAX_USER_TAG_LENGTH = 64
_MAX_USER_TAGS = 100
_VALID_NOTE_SOURCES = frozenset({"zotero", "bibtex", "manual"})

_CITEKEY_STOPWORDS: frozenset[str] = frozenset(
    {
        "a", "an", "the", "of", "on", "in", "to", "for", "with", "and", "or",
        "by", "from", "at", "as", "into", "is", "are", "was", "were", "be",
        "been", "being", "about", "over", "under", "between", "through", "via",
        "using", "towards", "toward", "beyond", "against", "without", "within",
        "its", "their", "our", "your", "this", "that", "these", "those",
        "how", "what", "why", "when", "where", "can", "do", "does",
    }
)

_LATIN_TRANSLITERATIONS = str.maketrans(
    {
        "ß": "ss",
        "ẞ": "ss",
        "æ": "ae",
        "Æ": "ae",
        "œ": "oe",
        "Œ": "oe",
        "ø": "o",
        "Ø": "o",
        "ł": "l",
        "Ł": "l",
        "đ": "d",
        "Đ": "d",
        "ð": "d",
        "Ð": "d",
        "þ": "th",
        "Þ": "th",
        "ı": "i",
        "ȷ": "j",
    }
)

_CITEKEY_UNSAFE_RE = re.compile(r"[\s,{}\"()=\\#%~]+")
_ARXIV_MODERN_ID = r"\d{4}\.\d{4,5}(?:v\d+)?"
_ARXIV_LEGACY_ID = r"[a-z-]+(?:\.[A-Za-z]{2})?/\d{7}(?:v\d+)?"
_ARXIV_ANY_ID = rf"(?:{_ARXIV_MODERN_ID}|{_ARXIV_LEGACY_ID})"
_ARXIV_URL_RE = re.compile(
    rf"(?:https?://)?(?:www\.)?arxiv\.org/(?:abs|pdf|html)/({_ARXIV_ANY_ID})(?:\.pdf)?(?:/|[?#].*)?$",
    re.IGNORECASE,
)
_ARXIV_BARE_RE = re.compile(rf"^(?:arxiv:\s*)?({_ARXIV_ANY_ID})$", re.IGNORECASE)
_ARXIV_DOI_RE = re.compile(rf"^10\.48550/arxiv\.({_ARXIV_ANY_ID})$", re.IGNORECASE)
_ARXIV_VERSION_RE = re.compile(r"v\d+$", re.IGNORECASE)
_DOI_URL_RE = re.compile(
    r"^(?:https?://)?(?:dx\.)?doi\.org/(10\.\d{4,9}/[^\s?#]+)",
    re.IGNORECASE,
)
_DOI_BARE_RE = re.compile(
    r"^(?:doi:\s*)?(10\.\d{4,9}/\S+)$",
    re.IGNORECASE,
)


def _ascii_fold(text: str) -> str:
    if not text:
        return ""
    translated = text.translate(_LATIN_TRANSLITERATIONS)
    decomposed = unicodedata.normalize("NFKD", translated)
    return decomposed.encode("ascii", "ignore").decode("ascii")


def _extract_surname_ascii(authors: Any) -> str:
    if isinstance(authors, str):
        authors = [authors]
    if not isinstance(authors, list):
        return ""
    for raw in authors:
        if not isinstance(raw, str):
            continue
        cleaned = raw.strip()
        if not cleaned:
            continue
        parts = _split_author_name(cleaned)
        family = parts.get("family") or parts.get("literal") or cleaned
        # For multi-word surnames like "van den Oord", keep ASCII alphanumerics
        tokens = re.findall(r"[a-z0-9]+", _ascii_fold(family).lower())
        if tokens:
            return "".join(tokens)
    return ""


def _extract_title_keyword_ascii(title: Any) -> str:
    if not title or not isinstance(title, str):
        return ""
    words = re.findall(r"[a-z0-9]+", _ascii_fold(title).lower())
    if not words:
        return ""
    for word in words:
        if word not in _CITEKEY_STOPWORDS and len(word) >= 2:
            return word
    for word in words:
        if word not in _CITEKEY_STOPWORDS:
            return word
    return words[0]


def _resolve_citekey_collision(base: str, existing_keys: set[str] | None) -> str:
    existing_lower = {str(k).strip().lower() for k in (existing_keys or set()) if str(k).strip()}
    if base.lower() not in existing_lower:
        return base
    for ch in "bcdefghijklmnopqrstuvwxyz":
        candidate = f"{base}{ch}"
        if candidate.lower() not in existing_lower:
            return candidate
    suffix = 2
    while True:
        candidate = f"{base}_{suffix}"
        if candidate.lower() not in existing_lower:
            return candidate
        suffix += 1


def generate_citekey(bib: dict, existing_keys: set[str]) -> str:
    """Generate a deterministic `{surname}{year}{keyword}` citekey with `b`..`z`, then `_2`, `_3` collision suffixes."""
    source = bib if isinstance(bib, dict) else {}
    surname = _extract_surname_ascii(source.get("authors"))
    year = _extract_year(source.get("year"))
    year_str = str(year) if year is not None else ""
    keyword = _extract_title_keyword_ascii(source.get("title"))

    if surname:
        base = f"{surname}{year_str}{keyword}"
    elif year_str or keyword:
        base = f"paper{year_str}{keyword}"
    else:
        base = "ref"

    return _resolve_citekey_collision(base or "ref", existing_keys)


def _sanitize_citekey(value: Any) -> str:
    return _CITEKEY_UNSAFE_RE.sub("", str(value or "").strip())


def _normalize_authors_list(raw_authors: Any) -> list[str]:
    if not raw_authors:
        return []
    if isinstance(raw_authors, str):
        candidates = [raw_authors]
    elif isinstance(raw_authors, list):
        candidates = raw_authors
    else:
        return []
    out: list[str] = []
    for item in candidates:
        if not isinstance(item, str):
            continue
        cleaned = re.sub(r"\s+", " ", item).strip()
        if cleaned:
            out.append(cleaned)
    return out


def _strip_trailing_doi_punct(raw: str) -> str:
    cleaned = raw.strip().rstrip(".,;>")
    while cleaned.endswith(")") and cleaned.count(")") > cleaned.count("("):
        cleaned = cleaned[:-1].rstrip(".,;>")
    return cleaned


def extract_identifier(raw: str) -> dict:
    """Parse raw DOI, doi.org URL, arXiv ID, or arxiv.org URL into `{"doi": ..., "arxiv_id": ...}`."""
    if not raw or not isinstance(raw, str):
        return {"doi": None, "arxiv_id": None}

    text = raw.strip()
    if not text:
        return {"doi": None, "arxiv_id": None}
    if text.startswith("<") and text.endswith(">"):
        text = text[1:-1].strip()

    # 1. arXiv URLs
    m_arxiv_url = _ARXIV_URL_RE.match(text)
    if m_arxiv_url:
        return {"doi": None, "arxiv_id": m_arxiv_url.group(1)}

    # 2. doi.org URLs
    m_doi_url = _DOI_URL_RE.match(text)
    if m_doi_url:
        doi = _strip_trailing_doi_punct(unquote(m_doi_url.group(1)))
        m_arxiv_doi = _ARXIV_DOI_RE.fullmatch(doi)
        return {"doi": doi or None, "arxiv_id": m_arxiv_doi.group(1) if m_arxiv_doi else None}

    # 3. Bare / prefixed DOI
    m_doi = _DOI_BARE_RE.match(text)
    if m_doi:
        doi = _strip_trailing_doi_punct(m_doi.group(1))
        m_arxiv_doi = _ARXIV_DOI_RE.fullmatch(doi)
        return {"doi": doi or None, "arxiv_id": m_arxiv_doi.group(1) if m_arxiv_doi else None}

    # 4. Bare / prefixed arXiv ID (modern or legacy)
    m_arxiv = _ARXIV_BARE_RE.match(text)
    if m_arxiv:
        return {"doi": None, "arxiv_id": m_arxiv.group(1)}

    return {"doi": None, "arxiv_id": None}


def _normalize_arxiv_id_value(
    raw_arxiv: Any,
    *,
    doi: Optional[str] = None,
    url: Optional[str] = None,
) -> Optional[str]:
    if raw_arxiv:
        parsed = extract_identifier(str(raw_arxiv))
        if parsed["arxiv_id"]:
            return parsed["arxiv_id"]
        cleaned = re.sub(r"^arxiv:\s*", "", str(raw_arxiv).strip(), flags=re.IGNORECASE).strip()
        if cleaned:
            return cleaned
    if doi:
        m = _ARXIV_DOI_RE.fullmatch(doi.strip())
        if m:
            return m.group(1)
    if url:
        m = _ARXIV_URL_RE.match(url.strip())
        if m:
            return m.group(1)
    return None


def normalize_bibliography(
    raw: dict,
    *,
    fallback_title: str = "",
    existing_keys: set[str] | None = None,
    keep_locked_citekey: str | None = None,
) -> dict:
    """Normalize a bibliography dict into the canonical `documents.metadata["bibliography"]` schema.

    Transient fields such as `oa_pdf_url` are intentionally omitted so persisted metadata stays clean.
    """
    data = raw if isinstance(raw, dict) else {}

    entry_type = _normalize_entry_type(data.get("entry_type"))
    if entry_type not in STANDARD_ENTRY_TYPES:
        entry_type = "misc"

    title = re.sub(r"\s+", " ", str(data.get("title") or fallback_title or "")).strip()
    authors = _normalize_authors_list(data.get("authors"))
    year = _extract_year(data.get("year"))

    journal = _clean_optional_str(data.get("journal"))
    booktitle = _clean_optional_str(data.get("booktitle"))
    venue = _clean_optional_str(data.get("venue")) or journal or booktitle
    if entry_type == "article" and not journal and venue:
        journal = venue
    elif entry_type in ("inproceedings", "incollection") and not booktitle and venue:
        booktitle = venue

    volume = _clean_optional_str(data.get("volume"))
    issue = _clean_optional_str(data.get("issue") if data.get("issue") is not None else data.get("number"))
    pages = _normalize_pages(_clean_optional_str(data.get("pages")))
    publisher = _clean_optional_str(data.get("publisher"))

    doi = _normalize_doi(_clean_optional_str(data.get("doi")))
    if doi:
        doi = _strip_trailing_doi_punct(doi) or None
    url = _normalize_url(_clean_optional_str(data.get("url")))
    arxiv_id = _normalize_arxiv_id_value(data.get("arxiv_id"), doi=doi, url=url)

    raw_citations = data.get("citation_count")
    citation_count: Optional[int] = None
    if isinstance(raw_citations, int) and not isinstance(raw_citations, bool):
        citation_count = raw_citations
    elif isinstance(raw_citations, str) and raw_citations.strip().isdigit():
        citation_count = int(raw_citations.strip())

    source = _clean_optional_str(data.get("source"))

    normalized: dict[str, Any] = {
        "citekey": "",
        "citekey_locked": False,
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
        "arxiv_id": arxiv_id,
        "url": url,
        "citation_count": citation_count,
        "source": source,
    }

    locked_key = _sanitize_citekey(keep_locked_citekey) if keep_locked_citekey else ""
    raw_citekey = _sanitize_citekey(data.get("citekey"))
    raw_locked = bool(data.get("citekey_locked"))

    if locked_key:
        normalized["citekey"] = locked_key
        normalized["citekey_locked"] = True
    elif raw_locked and raw_citekey:
        normalized["citekey"] = raw_citekey
        normalized["citekey_locked"] = True
    elif raw_citekey:
        normalized["citekey"] = _resolve_citekey_collision(raw_citekey, existing_keys)
        normalized["citekey_locked"] = False
    else:
        normalized["citekey"] = generate_citekey(normalized, existing_keys or set())
        normalized["citekey_locked"] = False

    return normalized


def _canonical_doi(raw: Any) -> Optional[str]:
    if not raw:
        return None
    doi = _normalize_doi(_clean_optional_str(raw))
    if not doi:
        return None
    doi = _strip_trailing_doi_punct(doi)
    return doi.lower() if doi else None


def _canonical_arxiv_base(
    arxiv_raw: Any,
    *,
    doi_raw: Any = None,
    url_raw: Any = None,
) -> Optional[str]:
    arxiv = _normalize_arxiv_id_value(
        arxiv_raw,
        doi=_canonical_doi(doi_raw),
        url=_clean_optional_str(url_raw),
    )
    if not arxiv:
        return None
    return _ARXIV_VERSION_RE.sub("", arxiv.strip()).lower()


def _canonical_title(raw: Any) -> str:
    if not raw or not isinstance(raw, str):
        return ""
    translated = raw.translate(_LATIN_TRANSLITERATIONS)
    no_marks = "".join(
        ch for ch in unicodedata.normalize("NFKD", translated)
        if unicodedata.category(ch) != "Mn"
    )
    nfc = unicodedata.normalize("NFC", no_marks).lower()
    cleaned = re.sub(r"[^\w\s]", " ", nfc, flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def _doc_metadata_dict(doc: dict) -> dict:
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


def find_matching_document(docs: list[dict], bib: dict) -> Optional[dict]:
    """Match an incoming bibliography record against owned documents with strict precedence:
    1. DOI (exact case-insensitive bare DOI)
    2. arXiv ID (version-stripped)
    3. Normalized title + exact publication year
    """
    if not docs or not isinstance(bib, dict):
        return None

    target_doi = _canonical_doi(bib.get("doi"))
    target_arxiv = _canonical_arxiv_base(
        bib.get("arxiv_id"),
        doi_raw=bib.get("doi"),
        url_raw=bib.get("url"),
    )
    target_title = _canonical_title(bib.get("title"))
    target_year = _extract_year(bib.get("year"))

    extracted_docs: list[tuple[dict, dict, dict]] = []
    for doc in docs:
        if not isinstance(doc, dict):
            continue
        meta = _doc_metadata_dict(doc)
        doc_bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
        extracted_docs.append((doc, meta, doc_bib))

    # Pass 1: DOI
    if target_doi:
        for doc, _meta, doc_bib in extracted_docs:
            doc_doi = _canonical_doi(doc_bib.get("doi"))
            if doc_doi and doc_doi == target_doi:
                return doc

    # Pass 2: arXiv ID (ignoring vN suffix)
    if target_arxiv:
        for doc, _meta, doc_bib in extracted_docs:
            doc_arxiv = _canonical_arxiv_base(
                doc_bib.get("arxiv_id"),
                doi_raw=doc_bib.get("doi"),
                url_raw=doc_bib.get("url") or doc.get("canonical_url") or doc.get("source_url"),
            )
            if doc_arxiv and doc_arxiv == target_arxiv:
                return doc

    # Pass 3: Normalized title + year (both title and year must match)
    if target_title and target_year is not None:
        for doc, meta, doc_bib in extracted_docs:
            doc_year = _extract_year(doc_bib.get("year"))
            if doc_year is None:
                doc_year = _extract_year(meta.get("year"))
            if doc_year is None or doc_year != target_year:
                continue
            cand_titles = {
                _canonical_title(doc_bib.get("title")),
                _canonical_title(meta.get("title")),
            }
            cand_titles.discard("")
            if target_title in cand_titles:
                return doc

    return None


def normalize_user_tags(tags: list[str]) -> list[str]:
    """Normalize freeform user tags: trimmed, case-preserving deduplicated, max 64 chars, max 100 tags."""
    if not isinstance(tags, list):
        return []
    seen: set[str] = set()
    result: list[str] = []
    for raw in tags:
        if not isinstance(raw, str):
            continue
        cleaned = re.sub(r"\s+", " ", raw).strip()
        if not cleaned:
            continue
        if len(cleaned) > _MAX_USER_TAG_LENGTH:
            cleaned = cleaned[:_MAX_USER_TAG_LENGTH].strip()
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen:
            continue
        seen.add(key)
        result.append(cleaned)
        if len(result) >= _MAX_USER_TAGS:
            break
    return result


def normalize_external_notes(notes: list[dict]) -> list[dict]:
    """Validate and normalize document-level `metadata["external_notes"]` entries."""
    if not isinstance(notes, list):
        return []
    now = datetime.now(timezone.utc).isoformat()
    seen_ids: set[str] = set()
    result: list[dict] = []
    for raw in notes:
        if not isinstance(raw, dict):
            continue
        title = str(raw.get("title") or "").strip()[:300]
        raw_content = raw.get("content_md") if raw.get("content_md") is not None else raw.get("content")
        content_md = str(raw_content or "").strip()
        if not title and not content_md:
            continue

        raw_source = str(raw.get("source") or "manual").strip().lower()
        source = raw_source if raw_source in _VALID_NOTE_SOURCES else "manual"

        raw_id = str(raw.get("id") or "").strip()
        note_id = raw_id if raw_id else f"note_{uuid.uuid4().hex[:12]}"
        if note_id in seen_ids:
            continue
        seen_ids.add(note_id)

        raw_zotero_key = raw.get("zotero_key")
        zotero_key = str(raw_zotero_key).strip() or None if raw_zotero_key is not None else None

        raw_updated = raw.get("updated_at")
        updated_at = str(raw_updated).strip() if isinstance(raw_updated, str) and raw_updated.strip() else now

        result.append(
            {
                "id": note_id,
                "source": source,
                "title": title,
                "content_md": content_md,
                "zotero_key": zotero_key,
                "updated_at": updated_at,
            }
        )
    return result


async def _fetch_arxiv_atom_metadata(arxiv_id: str) -> Optional[dict]:
    """Fallback lookup using the public arXiv Atom XML API via Python stdlib ElementTree."""
    try:
        async with httpx.AsyncClient(timeout=_ARXIV_TIMEOUT_SECONDS) as client:
            resp = await client.get(_ARXIV_API_URL, params={"id_list": arxiv_id})
            if resp.status_code != 200:
                logger.warning("arXiv Atom API lookup failed: status=%s id=%s", resp.status_code, arxiv_id)
                return None
            xml_text = resp.text or ""
    except Exception as exc:
        logger.warning("arXiv Atom API lookup error for %s: %s", arxiv_id, exc)
        return None

    if not xml_text.strip() or "<!DOCTYPE" in xml_text.upper() or "<!ENTITY" in xml_text.upper():
        return None

    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as exc:
        logger.warning("arXiv Atom XML parse error for %s: %s", arxiv_id, exc)
        return None

    entry = root.find("atom:entry", _ATOM_NS)
    if entry is None:
        return None

    raw_title = (entry.findtext("atom:title", default="", namespaces=_ATOM_NS) or "").strip()
    title = re.sub(r"\s+", " ", raw_title).strip()
    if not title or title.lower() == "error":
        return None

    authors: list[str] = []
    for author_el in entry.findall("atom:author", _ATOM_NS):
        name = (author_el.findtext("atom:name", default="", namespaces=_ATOM_NS) or "").strip()
        if name:
            authors.append(re.sub(r"\s+", " ", name))

    published = (entry.findtext("atom:published", default="", namespaces=_ATOM_NS) or "").strip()
    year = _extract_year(published)

    doi_text = (entry.findtext("arxiv:doi", default="", namespaces=_ATOM_NS) or "").strip()
    doi = _normalize_doi(doi_text) if doi_text else None

    pdf_url: Optional[str] = None
    for link_el in entry.findall("atom:link", _ATOM_NS):
        href = (link_el.attrib.get("href") or "").strip()
        if not href:
            continue
        if link_el.attrib.get("title") == "pdf" or link_el.attrib.get("type") == "application/pdf":
            if href.startswith("http://arxiv.org/"):
                href = "https://" + href[len("http://"):]
            pdf_url = href
            break
    if not pdf_url:
        pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"

    return {
        "title": title,
        "authors": authors,
        "year": year,
        "venue": "arXiv",
        "booktitle": None,
        "journal": None,
        "volume": None,
        "issue": None,
        "pages": None,
        "publisher": None,
        "entry_type": "misc",
        "doi": doi,
        "arxiv_id": arxiv_id,
        "url": f"https://arxiv.org/abs/{arxiv_id}",
        "citation_count": None,
        "oa_pdf_url": pdf_url,
        "source": "arxiv",
    }


async def resolve_identifier_metadata(identifier: str) -> Optional[dict]:
    """Resolve DOI or arXiv identifier metadata via OpenAlex with arXiv Atom XML fallback."""
    parsed = extract_identifier(identifier)
    doi = parsed["doi"]
    arxiv_id = parsed["arxiv_id"]
    if not doi and not arxiv_id:
        return None

    meta = await resolve_paper_metadata("", doi=doi, arxiv_id=arxiv_id)
    if meta:
        result = dict(meta)
        if doi and not result.get("doi"):
            result["doi"] = doi
        if arxiv_id and not result.get("arxiv_id"):
            result["arxiv_id"] = arxiv_id
        if result.get("arxiv_id") and not result.get("oa_pdf_url"):
            result["oa_pdf_url"] = f"https://arxiv.org/pdf/{result['arxiv_id']}.pdf"
        if result.get("arxiv_id") and not result.get("url"):
            result["url"] = f"https://arxiv.org/abs/{result['arxiv_id']}"
        return result

    if arxiv_id:
        return await _fetch_arxiv_atom_metadata(arxiv_id)

    return None


def collect_user_citekeys(
    username: str,
    *,
    exclude_doc_id: str | None = None,
    research_only: bool = True,
) -> set[str]:
    """Collect all non-empty citekeys currently used by active owned documents."""
    from services.db import db_list_documents

    docs = db_list_documents(
        username,
        document_mode="research" if research_only else None,
    )
    keys: set[str] = set()
    for doc in docs:
        if exclude_doc_id and doc.get("id") == exclude_doc_id:
            continue
        meta = _doc_metadata_dict(doc)
        bib = meta.get("bibliography")
        if isinstance(bib, dict):
            citekey = str(bib.get("citekey") or "").strip()
            if citekey:
                keys.add(citekey)
    return keys


def _sanitize_pdf_filename(raw_filename: str, fallback_stem: str = "document") -> str:
    base = os.path.basename((raw_filename or "").replace("\\", "/")).strip()
    base = re.sub(r"[\x00-\x1f<>:\"/\\|?*]+", "_", base).strip(" .")
    if not base:
        clean_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", (fallback_stem or "").strip()).strip(" .") or "document"
        base = f"{clean_stem}.pdf"
    elif not base.lower().endswith(".pdf"):
        base = f"{base}.pdf"
    if len(base) > 180:
        root, ext = os.path.splitext(base)
        base = f"{root[:176]}{ext}"
    return base


async def ingest_pdf_with_bibliography(
    username: str,
    pdf_bytes: bytes,
    filename: str,
    bib: dict,
    *,
    folder_id: str | None = None,
    user_tags: list[str] | None = None,
    external_notes: list[dict] | None = None,
    document_mode: str = "research",
) -> dict:
    """Validate and persist a PDF with canonical bibliography, user_tags, external_notes,
    and folder assignment.

    Shared by DOI/arXiv import, offline ZIP citation import, Pending PDF attach,
    Zotero Web sync, and Zotero 7 Local import. Validates PDF magic header and size
    up front, cleans up all staging/library files and DB rows on failure, registers
    a confirmed research document, and records a durable deferred parse task honoring
    Track 1's output language resolution and Source-Only mode.
    """
    from config import get_pdf_parser_engine
    from services import library as library_service
    from services.db import (
        db_delete_document,
        db_get_folder,
        db_get_language_settings,
        db_move_documents_to_folder,
    )
    from services.document_policy import feature_enabled, validate_classification
    from services.document_tasks import create_task
    from services.languages import resolve_output_language
    from services.parse_job import EXTRACTION_DEFERRED
    from services.pdf_diagnostics import parser_version
    from services.pdf_layout import RULE_VERSION
    from services.pdf_parser import get_pdf_metadata
    from services.web_import import MAX_PDF_BYTES

    if not isinstance(pdf_bytes, (bytes, bytearray)) or len(pdf_bytes) == 0:
        raise ValueError("invalid_pdf")
    raw_bytes = bytes(pdf_bytes)
    if len(raw_bytes) > MAX_PDF_BYTES:
        raise ValueError("pdf_too_large")
    if not raw_bytes.startswith(b"%PDF-"):
        raise ValueError("invalid_pdf")

    mode = (document_mode or "research").strip().lower()
    document_type = "research_paper" if mode == "research" else "other"
    validate_classification(mode, document_type, allow_deprecated=False)
    if mode == "general" and not feature_enabled("general_document_mode"):
        raise ValueError("general_document_mode_disabled")

    if folder_id is not None:
        if not db_get_folder(folder_id, username):
            raise ValueError("folder_not_found")

    doc_id = str(uuid.uuid4())
    upload_root = library_service.UPLOAD_DIR
    library_root = library_service.LIBRARY_DIR
    session_dir = os.path.join(upload_root, doc_id)
    library_doc_dir = os.path.join(library_root, doc_id)
    os.makedirs(session_dir, exist_ok=False)
    pdf_src_path = os.path.join(session_dir, "document.pdf")
    saved_to_db = False

    try:
        partial_path = os.path.join(session_dir, "document.pdf.part")
        with open(partial_path, "wb") as f:
            f.write(raw_bytes)
            f.flush()
            os.fsync(f.fileno())
        os.replace(partial_path, pdf_src_path)

        try:
            pdf_meta = dict(await asyncio.to_thread(get_pdf_metadata, pdf_src_path))
        except Exception as exc:
            raise ValueError("invalid_pdf") from exc

        total_pages = int(pdf_meta.get("total_pages") or 0)
        if total_pages <= 0:
            raise ValueError("invalid_pdf")

        existing_keys = collect_user_citekeys(username, research_only=(mode == "research"))
        existing_lower = {k.lower() for k in existing_keys}
        raw_bib = dict(bib) if isinstance(bib, dict) else {}
        raw_key = _sanitize_citekey(raw_bib.get("citekey"))
        if raw_bib.get("citekey_locked") and raw_key and raw_key.lower() in existing_lower:
            raw_bib["citekey_locked"] = False

        fallback_title = (
            str(pdf_meta.get("title") or "").strip()
            or os.path.splitext(os.path.basename((filename or "").replace("\\", "/")))[0].strip()
        )
        normalized_bib = normalize_bibliography(
            raw_bib,
            fallback_title=fallback_title,
            existing_keys=existing_keys,
        )
        safe_filename = _sanitize_pdf_filename(filename, fallback_stem=normalized_bib["citekey"])

        metadata: dict[str, Any] = dict(pdf_meta)
        resolved_title = (
            normalized_bib.get("title")
            or pdf_meta.get("title")
            or os.path.splitext(safe_filename)[0]
        )
        metadata["title"] = resolved_title
        if normalized_bib.get("authors") and not metadata.get("author"):
            metadata["author"] = ", ".join(normalized_bib["authors"])
        metadata["layout_rule_version"] = RULE_VERSION
        metadata[EXTRACTION_DEFERRED] = True
        metadata["bibliography"] = normalized_bib

        norm_tags = normalize_user_tags(user_tags) if user_tags is not None else []
        if norm_tags:
            metadata["user_tags"] = norm_tags

        norm_notes = normalize_external_notes(external_notes) if external_notes is not None else []
        if norm_notes:
            metadata["external_notes"] = norm_notes

        user_settings = db_get_language_settings(username)
        target_lang = resolve_output_language(
            scope="document",
            username=username,
            user_settings=user_settings,
        )
        parser_engine = get_pdf_parser_engine()
        p_version = parser_version(parser_engine)

        library_service.save_document(
            doc_id,
            safe_filename,
            pdf_src_path,
            total_pages,
            metadata,
            username=username,
            document_mode=mode,
            document_type=document_type,
            classification_status="confirmed",
            source_language="auto",
            detected_source_language="und",
            source_language_confidence=None,
            preferred_target_language=target_lang,
            content_revision=1,
            parser_engine=parser_engine,
            parser_version=p_version,
        )
        saved_to_db = True

        if folder_id is not None:
            db_move_documents_to_folder([doc_id], username, folder_id)

        parse_options = {
            "parser_engine": parser_engine,
            "defer_extraction": True,
            "filename": safe_filename,
            "file_size_mb": len(raw_bytes) / (1024 * 1024),
            "username": username,
            "target_lang": target_lang,
            "source_lang": "auto",
            "style": "academic",
            "ignore_math": False,
            "ignore_table": True,
            "ignore_refs": False,
            "translation_mode": "auto",
            "keyword_mode": "manual",
            "summary_mode": "manual",
            "figure_explanation_mode": "manual",
            "document_mode": mode,
            "document_type": document_type,
            "classification_method": "manual",
        }
        parse_task = create_task(doc_id, "parse", parse_options, status="succeeded")

        doc = library_service.get_document(doc_id)
        if not doc:
            raise RuntimeError("document_persist_failed")
        doc["folder_id"] = folder_id
        doc["doc_id"] = doc_id
        doc["bibliography"] = normalized_bib
        doc["task_id"] = parse_task["id"]
        return doc
    except BaseException:
        if saved_to_db:
            try:
                db_delete_document(doc_id)
            except Exception:
                pass
        shutil.rmtree(library_doc_dir, ignore_errors=True)
        raise
    finally:
        shutil.rmtree(session_dir, ignore_errors=True)
