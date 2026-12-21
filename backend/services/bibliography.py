"""Shared rich bibliography normalization, citekey generation, deduplication,
freeform user tags/external notes helpers, and DOI/arXiv identifier resolution."""

from __future__ import annotations

import json
import logging
import re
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

_CITEKEY_UNSAFE_RE = re.compile(r"[\s,{}\"()=\\]+")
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
