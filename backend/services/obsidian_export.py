"""Obsidian Markdown literature note & vault ZIP exporter.

Pure Python stdlib implementation (zero third-party dependencies, zero network
calls). Strictly local generation from SQLite + local document metadata so it
works seamlessly for `local_only` documents.
"""

from __future__ import annotations

import io
import json
import os
import re
import zipfile
from typing import Any, Optional

from services.bibtex import serialize_bibtex
from services.bibliography import (
    _sanitize_citekey,
    generate_citekey,
    normalize_bibliography,
    normalize_external_notes,
    normalize_user_tags,
)
from services.db import (
    db_get_annotations,
    db_get_concepts_for_docs,
    db_get_document_folder_map,
    db_get_memos,
    db_list_documents,
    db_list_folders,
    db_list_page_insights_for_docs,
    extract_translation_text,
    get_db,
)
from services.languages import normalize_ui_locale, resolve_output_language

_OBSIDIAN_FORBIDDEN_RE = re.compile(r'[\x00-\x1f\x7f\\/:*?"<>|\[\]#^]+')
_FOLDER_FORBIDDEN_RE = re.compile(r'[\x00-\x1f\x7f\\/:*?"<>|]+')
_MULTI_DOT_RE = re.compile(r"\.{2,}")
_TAG_INVALID_RE = re.compile(r'[\x00-\x1f\x7f"\'`,:;!?*<>|\\\[\]{}()#^]+')
_YAML_SPECIAL_RE = re.compile(
    r'[:#"\'\\{}\[\],&*!|>%@`?\n\r\t\x00-\x1f\x7f\u0085\u2028\u2029]'
)
_YAML_NUMBER_RE = re.compile(
    r"^[+-]?(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?$|^0[xXoObB][0-9A-Fa-f_]+$"
)
_YAML_DATE_PREFIX_RE = re.compile(r"^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$")
_YAML_RESERVED_WORDS: frozenset[str] = frozenset(
    {
        "true",
        "false",
        "yes",
        "no",
        "y",
        "n",
        "on",
        "off",
        "null",
        "~",
        ".inf",
        "+.inf",
        "-.inf",
        ".nan",
    }
)
_WINDOWS_RESERVED_NAMES: frozenset[str] = frozenset(
    {
        "CON",
        "PRN",
        "AUX",
        "NUL",
        "COM1",
        "COM2",
        "COM3",
        "COM4",
        "COM5",
        "COM6",
        "COM7",
        "COM8",
        "COM9",
        "LPT1",
        "LPT2",
        "LPT3",
        "LPT4",
        "LPT5",
        "LPT6",
        "LPT7",
        "LPT8",
        "LPT9",
    }
)

_MAX_STEM_CHARS = 100
_MAX_STEM_UTF8_BYTES = 180
_MAX_FOLDER_CHARS = 80
_MAX_FOLDER_UTF8_BYTES = 140
_EDGE_QUERY_CHUNK_SIZE = 400

_LEGACY_TARGET_LANG_ALIASES: dict[str, str] = {
    "ko": "한국어",
    "en": "영어",
    "ja": "일본어",
    "zh-Hans": "중국어",
}
_MODERN_TRANS_TAIL_RE = re.compile(r"_math[01]_table[01]_refs[01](?:_lab_[0-9a-f]+)?$")
_SRC_TARGET_LANG_RE = re.compile(r"(?:^|_)src[^_]+_([^_]+)_")
_VER_TARGET_LANG_RE = re.compile(r"[-_]v\d+_([^_]+)_")

_COLOR_LABELS: dict[str, str] = {
    "#fef08a": "yellow",
    "#fde047": "yellow",
    "#eab308": "yellow",
    "#bbf7d0": "green",
    "#86efac": "green",
    "#22c55e": "green",
    "#bfdbfe": "blue",
    "#93c5fd": "blue",
    "#3b82f6": "blue",
    "#fbcfe8": "pink",
    "#f9a8d4": "pink",
    "#ec4899": "pink",
    "#e9d5ff": "purple",
    "#c084fc": "purple",
    "#a855f7": "purple",
    "#fecaca": "red",
    "#ef4444": "red",
    "#fed7aa": "orange",
    "#fb923c": "orange",
}

_OBSIDIAN_LABELS: dict[str, dict[str, str]] = {
    "en": {
        "overview": "Overview",
        "concepts": "Key Concepts",
        "highlights": "Highlights & Underlines",
        "memos": "Memos",
        "document_notes": "Document Notes",
        "related_papers": "Related Papers",
        "translation": "Translation",
        "page_label": "Page {n}",
        "section_label": "Section {n}",
        "highlight_kind": "Highlight",
        "underline_kind": "Underline",
        "authors": "Authors",
        "year": "Year",
        "venue": "Venue",
        "relation_cites": "cites",
        "relation_cited_by": "cited by",
        "relation_citation": "citation",
        "relation_user_link": "linked",
        "relation_verified_relation": "related",
    },
    "ko": {
        "overview": "개요",
        "concepts": "핵심 개념",
        "highlights": "하이라이트 및 밑줄",
        "memos": "메모",
        "document_notes": "문서 노트",
        "related_papers": "관련 논문",
        "translation": "번역",
        "page_label": "{n}페이지",
        "section_label": "섹션 {n}",
        "highlight_kind": "하이라이트",
        "underline_kind": "밑줄",
        "authors": "저자",
        "year": "연도",
        "venue": "학회/저널",
        "relation_cites": "인용",
        "relation_cited_by": "피인용",
        "relation_citation": "인용",
        "relation_user_link": "직접 연결",
        "relation_verified_relation": "연관",
    },
    "ja": {
        "overview": "概要",
        "concepts": "主要概念",
        "highlights": "ハイライト・下線",
        "memos": "メモ",
        "document_notes": "ドキュメントノート",
        "related_papers": "関連論文",
        "translation": "翻訳",
        "page_label": "{n}ページ",
        "section_label": "セクション {n}",
        "highlight_kind": "ハイライト",
        "underline_kind": "下線",
        "authors": "著者",
        "year": "年",
        "venue": "掲載誌/会議",
        "relation_cites": "引用",
        "relation_cited_by": "被引用",
        "relation_citation": "引用",
        "relation_user_link": "リンク",
        "relation_verified_relation": "関連",
    },
    "zh-Hans": {
        "overview": "概述",
        "concepts": "核心概念",
        "highlights": "高亮与下划线",
        "memos": "笔记",
        "document_notes": "文档笔记",
        "related_papers": "相关论文",
        "translation": "译文",
        "page_label": "第 {n} 页",
        "section_label": "第 {n} 节",
        "highlight_kind": "高亮",
        "underline_kind": "下划线",
        "authors": "作者",
        "year": "年份",
        "venue": "期刊/会议",
        "relation_cites": "引用",
        "relation_cited_by": "被引",
        "relation_citation": "引用",
        "relation_user_link": "关联",
        "relation_verified_relation": "相关",
    },
}


def get_obsidian_labels(ui_locale: str = "en") -> dict[str, str]:
    """Return localized Obsidian section headings & chrome labels (fallback `en`)."""
    try:
        canonical = normalize_ui_locale(ui_locale)
    except ValueError:
        canonical = "en"
    return _OBSIDIAN_LABELS.get(canonical, _OBSIDIAN_LABELS["en"])


def _truncate_utf8(text: str, max_chars: int, max_bytes: int) -> str:
    trimmed = text[:max_chars]
    encoded = trimmed.encode("utf-8")
    if len(encoded) <= max_bytes:
        return trimmed
    # Trim cleanly on character boundaries
    out_chars: list[str] = []
    used = 0
    for ch in trimmed:
        ch_bytes = len(ch.encode("utf-8"))
        if used + ch_bytes > max_bytes:
            break
        out_chars.append(ch)
        used += ch_bytes
    return "".join(out_chars)


def sanitize_obsidian_filename(name: str) -> str:
    """Sanitize a note filename stem for macOS/Windows/Linux and Obsidian `[[wikilinks]]`."""
    raw = str(name or "")
    cleaned = _OBSIDIAN_FORBIDDEN_RE.sub(" ", raw)
    cleaned = _MULTI_DOT_RE.sub(".", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    cleaned = _truncate_utf8(cleaned, _MAX_STEM_CHARS, _MAX_STEM_UTF8_BYTES).strip(" .")
    if not cleaned:
        return "untitled"
    head = cleaned.split(".", 1)[0].strip().upper()
    if head in _WINDOWS_RESERVED_NAMES:
        cleaned = _truncate_utf8(f"_{cleaned}", _MAX_STEM_CHARS, _MAX_STEM_UTF8_BYTES).strip(" .")
    return cleaned


def _sanitize_folder_segment(name: str, folder_id: str = "") -> str:
    raw = str(name or "")
    cleaned = _FOLDER_FORBIDDEN_RE.sub(" ", raw)
    cleaned = _MULTI_DOT_RE.sub(".", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    cleaned = _truncate_utf8(cleaned, _MAX_FOLDER_CHARS, _MAX_FOLDER_UTF8_BYTES).strip(" .")
    if not cleaned or cleaned in (".", ".."):
        suffix = re.sub(r"[^A-Za-z0-9_-]+", "", folder_id)[:8]
        return f"folder_{suffix}" if suffix else "folder"
    head = cleaned.split(".", 1)[0].strip().upper()
    if head in _WINDOWS_RESERVED_NAMES:
        cleaned = _truncate_utf8(f"_{cleaned}", _MAX_FOLDER_CHARS, _MAX_FOLDER_UTF8_BYTES).strip(" .")
    return cleaned


def _doc_metadata(doc: dict) -> dict:
    meta = doc.get("metadata")
    if isinstance(meta, dict):
        return meta
    if isinstance(meta, str) and meta.strip():
        try:
            parsed = json.loads(meta)
            return parsed if isinstance(parsed, dict) else {}
        except (TypeError, ValueError):
            return {}
    return {}


def _doc_bibliography(doc: dict, meta: dict) -> dict:
    raw_bib = meta.get("bibliography")
    bib = dict(raw_bib) if isinstance(raw_bib, dict) else {}
    if not bib.get("title"):
        bib["title"] = (
            str(meta.get("title") or "").strip()
            or str(doc.get("title") or "").strip()
            or os.path.splitext(os.path.basename(str(doc.get("filename") or "").replace("\\", "/")))[0].strip()
        )
    if not bib.get("authors") and isinstance(meta.get("author"), str) and meta["author"].strip():
        raw_author = meta["author"].strip()
        if ";" in raw_author:
            bib["authors"] = [a.strip() for a in raw_author.split(";") if a.strip()]
        elif " and " in raw_author:
            bib["authors"] = [a.strip() for a in raw_author.split(" and ") if a.strip()]
        else:
            bib["authors"] = [raw_author]
    if not bib.get("url"):
        url = doc.get("canonical_url") or doc.get("source_url")
        if url:
            bib["url"] = url
    return bib


def _doc_title(doc: dict) -> str:
    meta = _doc_metadata(doc)
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    for candidate in (
        bib.get("title"),
        meta.get("title"),
        doc.get("title"),
        os.path.splitext(os.path.basename(str(doc.get("filename") or "").replace("\\", "/")))[0],
        doc.get("id") or doc.get("doc_id"),
    ):
        text = str(candidate or "").strip()
        if text:
            return text
    return "Untitled"


def _derive_doc_stem(doc: dict) -> str:
    meta = _doc_metadata(doc)
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    candidates = [
        bib.get("citekey"),
        doc.get("citekey"),
        bib.get("title"),
        meta.get("title"),
        doc.get("title"),
        os.path.splitext(os.path.basename(str(doc.get("filename") or "").replace("\\", "/")))[0],
        doc.get("id") or doc.get("doc_id"),
    ]
    raw_stem = ""
    for item in candidates:
        text = str(item or "").strip()
        if text:
            raw_stem = text
            break
    if raw_stem.lower().endswith(".md"):
        raw_stem = raw_stem[:-3]
    return sanitize_obsidian_filename(raw_stem)


def compute_vault_filenames(docs: list[dict]) -> dict[str, str]:
    """Pre-compute collision-free `.md` basenames per `doc_id` before rendering.

    Deduplication is case-insensitive so exported vaults stay unambiguous on
    macOS/Windows filesystems and in Obsidian's `[[wikilink]]` resolution.
    """
    result: dict[str, str] = {}
    used_lower: set[str] = set()

    for doc in docs or []:
        if not isinstance(doc, dict):
            continue
        doc_id = str(doc.get("id") or doc.get("doc_id") or "").strip()
        if not doc_id or doc_id in result:
            continue

        base = _derive_doc_stem(doc)
        if base.lower() not in used_lower:
            chosen = base
        else:
            counter = 2
            while True:
                suffix = f"_{counter}"
                prefix = _truncate_utf8(
                    base,
                    _MAX_STEM_CHARS - len(suffix),
                    _MAX_STEM_UTF8_BYTES - len(suffix),
                ).strip(" .") or "untitled"
                candidate = f"{prefix}{suffix}"
                if candidate.lower() not in used_lower:
                    chosen = candidate
                    break
                counter += 1

        used_lower.add(chosen.lower())
        result[doc_id] = f"{chosen}.md"

    return result


def _yaml_double_quote(value: str) -> str:
    escaped = (
        str(value)
        .replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
        .replace("\u0085", "\\u0085")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )
    escaped = re.sub(
        r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]",
        lambda m: f"\\u{ord(m.group(0)):04x}",
        escaped,
    )
    return f'"{escaped}"'


def _yaml_scalar(value: str, *, always_quote: bool = False) -> str:
    text = str(value)
    if always_quote or not text:
        return _yaml_double_quote(text)
    if text != text.strip():
        return _yaml_double_quote(text)
    if text[0] in ("-", "?", ":"):
        return _yaml_double_quote(text)
    if text.lower() in _YAML_RESERVED_WORDS:
        return _yaml_double_quote(text)
    if _YAML_NUMBER_RE.match(text) or _YAML_DATE_PREFIX_RE.match(text):
        return _yaml_double_quote(text)
    if _YAML_SPECIAL_RE.search(text):
        return _yaml_double_quote(text)
    return text


def _normalize_obsidian_tags(meta: dict) -> list[str]:
    raw_tags: list[str] = []
    raw_tags.extend(normalize_user_tags(meta.get("user_tags") or []))
    categories = meta.get("categories")
    if isinstance(categories, list):
        for cat in categories:
            if isinstance(cat, str) and cat.strip():
                raw_tags.append(cat.strip())

    seen: set[str] = set()
    normalized: list[str] = []
    for raw in raw_tags:
        cleaned = raw.strip().lstrip("#").strip()
        if not cleaned:
            continue
        cleaned = re.sub(r"\s+", "-", cleaned)
        cleaned = _TAG_INVALID_RE.sub("-", cleaned)
        cleaned = re.sub(r"-{2,}", "-", cleaned)
        cleaned = re.sub(r"/{2,}", "/", cleaned)
        cleaned = cleaned.strip("-/")
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen:
            continue
        seen.add(key)
        normalized.append(cleaned)
    return normalized


def _unwrap_mirror_dict(blob: Any) -> dict:
    if not isinstance(blob, dict):
        return {}
    if isinstance(blob.get("data"), dict) and any(
        k in blob for k in ("revision", "updated_at", "item_versions", "tombstones")
    ):
        return blob["data"]
    return blob


def _page_sort_key(page_key: str) -> tuple[int, int, str]:
    text = str(page_key or "")
    m_page = re.match(r"^page_(\d+)$", text)
    if m_page:
        return (0, int(m_page.group(1)), text)
    m_sec = re.match(r"^section_(\d+)$", text)
    if m_sec:
        return (1, int(m_sec.group(1)), text)
    if text.isdigit():
        return (0, int(text), text)
    return (2, 0, text)


def _format_page_label(page_key: str, labels: dict[str, str]) -> str:
    text = str(page_key or "")
    m_page = re.match(r"^page_(\d+)$", text)
    if m_page:
        return labels["page_label"].format(n=m_page.group(1))
    m_sec = re.match(r"^section_(\d+)$", text)
    if m_sec:
        return labels["section_label"].format(n=m_sec.group(1))
    if text.isdigit():
        return labels["page_label"].format(n=text)
    return text or labels["page_label"].format(n="?")


def _format_color_badge(raw_color: Any) -> str:
    color = str(raw_color or "").strip().lower()
    if not color:
        return ""
    if color in _COLOR_LABELS:
        return _COLOR_LABELS[color]
    if re.fullmatch(r"#[0-9a-f]{3,8}", color):
        return color
    return re.sub(r"[\r\n]+", " ", color)[:24]


def _quote_lines(text: str) -> list[str]:
    lines = str(text).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return [f"> {line}" if line else ">" for line in lines]


def _safe_wikilink_alias(title: str) -> str:
    cleaned = re.sub(r"[\r\n]+", " ", str(title or "")).strip()
    cleaned = cleaned.replace("|", "-").replace("[[", "(").replace("]]", ")")
    cleaned = cleaned.replace("[", "(").replace("]", ")")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or "Untitled"


def _render_briefing_lines(briefing: Optional[dict]) -> list[str]:
    if not isinstance(briefing, dict) or not briefing:
        return []

    lines: list[str] = []
    headline = ""
    for key in ("headline", "hook", "one_line_summary", "summary", "overview"):
        val = briefing.get(key)
        if isinstance(val, str) and val.strip():
            headline = val.strip()
            break
    if headline:
        lines.append(headline)

    sections = briefing.get("sections")
    if isinstance(sections, list):
        for sec in sections:
            if not isinstance(sec, dict):
                continue
            if sec.get("kind") == "citation_graph":
                continue
            sec_title = str(sec.get("title") or "").strip()
            content = str(sec.get("content") or "").strip()
            items = sec.get("items") if isinstance(sec.get("items"), list) else []
            item_lines: list[str] = []
            for item in items:
                if isinstance(item, str):
                    txt = item.strip()
                    if txt:
                        item_lines.append(f"- {txt}")
                elif isinstance(item, dict):
                    label = ""
                    for lk in ("title", "label", "term", "name", "heading", "question"):
                        lv = str(item.get(lk) or "").strip()
                        if lv:
                            label = lv
                            break
                    detail = ""
                    for dk in ("detail", "summary", "description", "text", "definition", "answer", "content", "focus"):
                        dv = str(item.get(dk) or "").strip()
                        if dv and dv != label:
                            detail = dv
                            break
                    if label and detail:
                        item_lines.append(f"- **{label}**: {detail}")
                    elif label:
                        item_lines.append(f"- {label}")
                    elif detail:
                        item_lines.append(f"- {detail}")
                    else:
                        joined = " — ".join(str(v).strip() for v in item.values() if str(v or "").strip())
                        if joined:
                            item_lines.append(f"- {joined}")
            if not content and not item_lines:
                continue
            if lines:
                lines.append("")
            if sec_title:
                lines.append(f"### {sec_title}")
            if content:
                lines.append(content)
            if item_lines:
                if content:
                    lines.append("")
                lines.extend(item_lines)

    # Legacy primer fallback if no v3 sections were present
    if not sections:
        feynman = briefing.get("feynman")
        if isinstance(feynman, str) and feynman.strip() and feynman.strip() != headline:
            if lines:
                lines.append("")
            lines.append(feynman.strip())
        key_points = briefing.get("key_points")
        if isinstance(key_points, list):
            kp_lines = [f"- {str(p).strip()}" for p in key_points if str(p or "").strip()]
            if kp_lines:
                if lines:
                    lines.append("")
                lines.extend(kp_lines)

    return lines


def _format_relation_label(raw_relation: str, labels: dict[str, str]) -> str:
    rel = str(raw_relation or "").strip()
    if not rel:
        return ""
    key = f"relation_{rel.lower()}"
    return labels.get(key, rel)


def render_paper_markdown(
    doc: dict,
    *,
    annotations: dict,
    memos: dict,
    briefing: dict | None,
    concepts: list[str],
    linked_docs: list[dict],
    filename_map: dict[str, str] | None = None,
    citekey_override: str | None = None,
    include_translation: bool = False,
    translations: dict[int, str] | None = None,
    ui_locale: str = "en",
) -> tuple[str, str]:
    """Render a single paper as a self-contained Obsidian Markdown literature note.

    Returns `(safe_filename, markdown_content)`.
    """
    labels = get_obsidian_labels(ui_locale)
    meta = _doc_metadata(doc)
    raw_bib = _doc_bibliography(doc, meta)
    doc_id = str(doc.get("id") or doc.get("doc_id") or "").strip()

    # Preserve exact raw title (including newlines/punctuation) for lossless YAML round-trip
    raw_title = (
        str(raw_bib.get("title") or "").strip()
        or str(meta.get("title") or "").strip()
        or _doc_title(doc)
    )
    single_line_title = re.sub(r"\s+", " ", raw_title).strip() or "Untitled"

    norm_bib = normalize_bibliography(raw_bib, fallback_title=single_line_title)
    resolved_override = _sanitize_citekey(citekey_override) if citekey_override else ""
    citekey = (
        resolved_override
        or _sanitize_citekey(raw_bib.get("citekey"))
        or norm_bib.get("citekey")
        or generate_citekey(raw_bib, set())
    )

    authors: list[str] = []
    raw_authors = raw_bib.get("authors")
    if isinstance(raw_authors, list):
        authors = [str(a).strip() for a in raw_authors if isinstance(a, str) and a.strip()]
    elif norm_bib.get("authors"):
        authors = list(norm_bib["authors"])

    year = norm_bib.get("year")
    venue = (
        str(raw_bib.get("venue") or "").strip()
        or str(raw_bib.get("journal") or "").strip()
        or str(raw_bib.get("booktitle") or "").strip()
        or norm_bib.get("venue")
        or ""
    )
    doi = norm_bib.get("doi") or ""
    arxiv_id = norm_bib.get("arxiv_id") or ""
    url = norm_bib.get("url") or ""
    tags = _normalize_obsidian_tags(meta)

    aliases: list[str] = [raw_title]
    if citekey and citekey != raw_title:
        aliases.append(citekey)

    raw_status = str(doc.get("status") or meta.get("status") or "").strip()
    is_read = bool(meta.get("read")) or bool(doc.get("read")) or raw_status.lower() == "read"
    status = raw_status or ("read" if is_read else "unread")
    created_at = str(doc.get("created_at") or "").strip()

    # Determine output .md basename
    if filename_map and doc_id and doc_id in filename_map:
        mapped = filename_map[doc_id]
        filename = mapped if mapped.lower().endswith(".md") else f"{mapped}.md"
    else:
        filename = f"{_derive_doc_stem(doc)}.md"

    # ── YAML Frontmatter ─────────────────────────────────────────────────────
    fm_lines: list[str] = [
        "---",
        f"citekey: {_yaml_scalar(citekey)}",
        f"title: {_yaml_double_quote(raw_title)}",
    ]
    if authors:
        fm_lines.append("authors:")
        for author in authors:
            fm_lines.append(f"  - {_yaml_double_quote(author)}")
    else:
        fm_lines.append("authors: []")

    if year is not None:
        fm_lines.append(f"year: {int(year)}")
    if venue:
        fm_lines.append(f"venue: {_yaml_double_quote(venue)}")
    if doi:
        fm_lines.append(f"doi: {_yaml_scalar(doi)}")
    if arxiv_id:
        fm_lines.append(f"arxiv: {_yaml_scalar(arxiv_id)}")
    if url:
        fm_lines.append(f"url: {_yaml_scalar(url)}")

    if tags:
        fm_lines.append("tags:")
        for tag in tags:
            fm_lines.append(f"  - {_yaml_scalar(tag)}")
    else:
        fm_lines.append("tags: []")

    fm_lines.append("aliases:")
    for alias in aliases:
        fm_lines.append(f"  - {_yaml_double_quote(alias)}")

    if doc_id:
        fm_lines.append(f"easypaper_id: {_yaml_scalar(doc_id)}")
    fm_lines.append(f"status: {_yaml_scalar(status)}")
    fm_lines.append(f"read: {'true' if is_read else 'false'}")
    if created_at:
        fm_lines.append(f"created_at: {_yaml_scalar(created_at)}")
    fm_lines.append("---")

    # ── Document Body ────────────────────────────────────────────────────────
    body_blocks: list[str] = [f"# {single_line_title}"]

    meta_parts: list[str] = []
    if authors:
        meta_parts.append(f"**{labels['authors']}:** {', '.join(authors)}")
    if year is not None:
        meta_parts.append(f"**{labels['year']}:** {year}")
    if venue:
        clean_venue = re.sub(r"\s+", " ", venue)
        meta_parts.append(f"**{labels['venue']}:** {clean_venue}")
    if doi:
        meta_parts.append(f"**DOI:** [{doi}](https://doi.org/{doi})")
    if arxiv_id:
        meta_parts.append(f"**arXiv:** [{arxiv_id}](https://arxiv.org/abs/{arxiv_id})")
    if meta_parts:
        body_blocks.append(" · ".join(meta_parts))

    # 1. Overview (Adaptive Briefing / Primer)
    overview_lines = _render_briefing_lines(briefing)
    if overview_lines:
        body_blocks.append(f"## {labels['overview']}\n\n" + "\n".join(overview_lines))

    # 2. Key Concepts
    clean_concepts: list[str] = []
    seen_concepts: set[str] = set()
    for c in concepts or []:
        name = c.get("name") if isinstance(c, dict) else c
        text = str(name or "").strip()
        if not text:
            continue
        key = text.lower()
        if key not in seen_concepts:
            seen_concepts.add(key)
            clean_concepts.append(text)
    if clean_concepts:
        concept_line = ", ".join(f"`{c.replace('`', '')}`" for c in clean_concepts)
        body_blocks.append(f"## {labels['concepts']}\n\n{concept_line}")

    # 3. Highlights & Underlines
    ann_map = _unwrap_mirror_dict(annotations)
    highlight_blocks: list[str] = []
    for page_key in sorted(ann_map.keys(), key=_page_sort_key):
        items = ann_map.get(page_key)
        if not isinstance(items, list):
            continue
        page_label = _format_page_label(page_key, labels)
        for item in items:
            if not isinstance(item, dict):
                continue
            text = (item.get("text") or (item.get("anchor") or {}).get("exact") or "").strip()
            if not text:
                continue
            ann_type = str(item.get("type") or "highlight").strip().lower()
            kind_label = labels["underline_kind"] if ann_type == "underline" else labels["highlight_kind"]
            color_badge = _format_color_badge(item.get("color"))
            header_meta_parts = []
            if ann_type == "underline":
                header_meta_parts.append(kind_label)
            if color_badge:
                header_meta_parts.append(color_badge)
            callout_header = f"> [!quote] {page_label}"
            if header_meta_parts:
                callout_header += f" ({', '.join(header_meta_parts)})"
            highlight_blocks.append("\n".join([callout_header, *_quote_lines(text)]))
    if highlight_blocks:
        body_blocks.append(f"## {labels['highlights']}\n\n" + "\n\n".join(highlight_blocks))

    # 4. Memos
    memo_map = _unwrap_mirror_dict(memos)
    memo_sections: list[str] = []
    for page_key in sorted(memo_map.keys(), key=_page_sort_key):
        items = memo_map.get(page_key)
        if not isinstance(items, list):
            continue
        page_entries: list[str] = []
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
            entry_parts: list[str] = []
            if anchor:
                entry_parts.append("\n".join(_quote_lines(anchor)))
            entry_parts.append(content)
            page_entries.append("\n\n".join(entry_parts))
        if page_entries:
            page_label = _format_page_label(page_key, labels)
            memo_sections.append(f"### {page_label}\n\n" + "\n\n".join(page_entries))
    if memo_sections:
        body_blocks.append(f"## {labels['memos']}\n\n" + "\n\n".join(memo_sections))

    # 5. Document Notes (`metadata["external_notes"]`)
    external_notes = normalize_external_notes(meta.get("external_notes") or [])
    if external_notes:
        note_blocks: list[str] = []
        for note in external_notes:
            note_title = note.get("title") or ""
            note_body = note.get("content_md") or ""
            note_source = note.get("source") or ""
            parts: list[str] = []
            if note_title:
                heading = f"### {note_title}"
                if note_source and note_source != "manual":
                    heading += f" *({note_source})*"
                parts.append(heading)
            elif note_source and note_source != "manual":
                parts.append(f"### {note_source.capitalize()}")
            if note_body:
                parts.append(note_body)
            if parts:
                note_blocks.append("\n\n".join(parts))
        if note_blocks:
            body_blocks.append(f"## {labels['document_notes']}\n\n" + "\n\n".join(note_blocks))

    # 6. Related Papers (`[[target_file|Target Title]]`)
    related_lines: list[str] = []
    seen_targets: set[str] = set()
    for target in linked_docs or []:
        if not isinstance(target, dict):
            continue
        target_id = str(target.get("id") or target.get("doc_id") or "").strip()
        if target_id and target_id == doc_id:
            continue
        dedupe_key = target_id or _doc_title(target).lower()
        if dedupe_key in seen_targets:
            continue
        seen_targets.add(dedupe_key)

        if filename_map and target_id and target_id in filename_map:
            target_filename = filename_map[target_id]
        else:
            target_filename = f"{_derive_doc_stem(target)}.md"
        target_stem = (
            target_filename[:-3]
            if target_filename.lower().endswith(".md")
            else target_filename
        )
        safe_title = _safe_wikilink_alias(_doc_title(target))

        raw_rels = target.get("relations")
        if isinstance(raw_rels, list) and raw_rels:
            rel_labels = [
                _format_relation_label(str(r), labels)
                for r in raw_rels
                if str(r or "").strip()
            ]
            rel_labels = list(dict.fromkeys(rel_labels))
        else:
            rel_str = str(target.get("relation") or target.get("edge_type") or "").strip()
            rel_labels = [_format_relation_label(rel_str, labels)] if rel_str else []

        line = f"- [[{target_stem}|{safe_title}]]"
        if rel_labels:
            line += f" *({', '.join(rel_labels)})*"
        reason = str(target.get("reason") or "").strip()
        if reason:
            clean_reason = re.sub(r"\s+", " ", reason)
            line += f" — {clean_reason}"
        related_lines.append(line)
    if related_lines:
        body_blocks.append(f"## {labels['related_papers']}\n\n" + "\n".join(related_lines))

    # 7. Optional Translation
    if include_translation and isinstance(translations, dict) and translations:
        normalized_pages: list[tuple[int, str]] = []
        for raw_page, raw_text in translations.items():
            try:
                page_num = int(raw_page)
            except (TypeError, ValueError):
                continue
            text = extract_translation_text(raw_text)
            if text:
                normalized_pages.append((page_num, text))
        normalized_pages.sort(key=lambda item: item[0])
        if normalized_pages:
            trans_sections = [
                f"### {labels['page_label'].format(n=page_num)}\n\n{text}"
                for page_num, text in normalized_pages
            ]
            body_blocks.append(f"## {labels['translation']}\n\n" + "\n\n".join(trans_sections))

    markdown = "\n".join(fm_lines) + "\n\n" + "\n\n".join(body_blocks) + "\n"
    return filename, markdown


# ── Local DB loaders (pure SQLite, zero network calls) ───────────────────────


def _select_best_briefing(
    rows_by_kind: dict[str, list[tuple[str, str]]],
    preferred_langs: tuple[str, ...],
) -> Optional[dict]:
    # 1. Adaptive briefing v3 (preferred)
    v3_rows = list(rows_by_kind.get("adaptive_briefing_v3") or [])
    if v3_rows:
        def _lang_rank(row: tuple[str, str]) -> int:
            parts = row[0].split(":")
            row_lang = parts[2] if len(parts) > 2 else ""
            for idx, lang in enumerate(preferred_langs):
                if lang and row_lang == lang:
                    return idx
            return len(preferred_langs)

        v3_rows.sort(key=_lang_rank)
        for _suffix, raw in v3_rows:
            try:
                parsed = json.loads(raw)
            except (TypeError, ValueError):
                continue
            if isinstance(parsed, dict) and parsed.get("schema_version") == 3:
                return parsed

    # 2. Legacy primer_v2 / document_overview_v2 fallback
    for kind in ("primer_v2", "document_overview_v2"):
        for _suffix, raw in rows_by_kind.get(kind) or []:
            try:
                parsed = json.loads(raw)
            except (TypeError, ValueError):
                continue
            if isinstance(parsed, dict) and parsed:
                return parsed
    return None


def _load_briefings_for_docs(
    doc_ids: list[str],
    docs_by_id: dict[str, dict],
    ui_locale: str,
) -> dict[str, Optional[dict]]:
    if not doc_ids:
        return {}
    v3_map: dict[str, list[tuple[str, str]]] = {}
    primer_map: dict[str, list[tuple[str, str]]] = {}
    overview_map: dict[str, list[tuple[str, str]]] = {}
    for start in range(0, len(doc_ids), 400):
        chunk = doc_ids[start : start + 400]
        v3_map.update(db_list_page_insights_for_docs(chunk, "adaptive_briefing_v3"))
        primer_map.update(db_list_page_insights_for_docs(chunk, "primer_v2"))
        overview_map.update(db_list_page_insights_for_docs(chunk, "document_overview_v2"))

    result: dict[str, Optional[dict]] = {}
    for did in doc_ids:
        doc = docs_by_id.get(did) or {}
        preferred = tuple(
            lang
            for lang in (ui_locale, doc.get("preferred_target_language"))
            if isinstance(lang, str) and lang.strip()
        )
        result[did] = _select_best_briefing(
            {
                "adaptive_briefing_v3": v3_map.get(did) or [],
                "primer_v2": primer_map.get(did) or [],
                "document_overview_v2": overview_map.get(did) or [],
            },
            preferred,
        )
    return result


def _translation_suffix_matches_lang(suffix: str, preferred_lang: str) -> bool:
    """Match legacy, colon-delimited, and modern `translation_cache_suffix` strings for `preferred_lang`.

    Modern format: `mode{v}_{mode}_{type}_{prompt_ver}_[src{src}_]{target_lang}_{style}_math{0|1}_table{0|1}_refs{0|1}`.
    Avoids false-matching `src{lang}_` when `source_lang == preferred_lang`.
    """
    if not suffix or not preferred_lang:
        return False
    alias = _LEGACY_TARGET_LANG_ALIASES.get(preferred_lang)
    candidates = (preferred_lang, alias) if alias else (preferred_lang,)

    if suffix in candidates:
        return True
    for lang in candidates:
        if f":{lang}:" in suffix or suffix.startswith(f"{lang}_"):
            return True

    if _MODERN_TRANS_TAIL_RE.search(suffix):
        head = _MODERN_TRANS_TAIL_RE.sub("", suffix)
        src_match = _SRC_TARGET_LANG_RE.search(head)
        if src_match:
            return src_match.group(1) in candidates
        ver_match = _VER_TARGET_LANG_RE.search(head)
        if ver_match:
            return ver_match.group(1) in candidates
        return any(f"_{lang}_" in head for lang in candidates)

    return False


def _load_translations_for_doc(doc_id: str, doc: dict) -> dict[int, str]:
    preferred_lang = str(doc.get("preferred_target_language") or "").strip()
    with get_db() as conn:
        rows = conn.execute(
            """SELECT t.page_num, t.suffix, t.translation, t.saved_at
               FROM translations t
               JOIN documents d ON d.id = t.doc_id
               WHERE t.doc_id = ? AND t.content_revision = d.content_revision
               ORDER BY t.page_num ASC, t.saved_at DESC""",
            (doc_id,),
        ).fetchall()

    by_page: dict[int, list[tuple[str, str]]] = {}
    for row in rows:
        by_page.setdefault(int(row["page_num"]), []).append(
            (str(row["suffix"] or ""), str(row["translation"] or ""))
        )

    result: dict[int, str] = {}
    for page_num in sorted(by_page.keys()):
        candidates = by_page[page_num]
        chosen_raw = candidates[0][1]
        if preferred_lang and len(candidates) > 1:
            for suffix, raw in candidates:
                if _translation_suffix_matches_lang(suffix, preferred_lang):
                    chosen_raw = raw
                    break
        text = extract_translation_text(chosen_raw)
        if text:
            result[page_num] = text
    return result


def _is_active_verified_relation(detail: Any) -> bool:
    if not isinstance(detail, dict) or not detail:
        return True
    if detail.get("related") is False:
        return False
    axis = str(detail.get("axis") or "").strip().lower()
    if axis == "none":
        return False
    if axis in {"both", "domain", "method"}:
        return True
    if detail.get("same_domain") or detail.get("same_method"):
        return True
    if detail.get("same_domain") is False and detail.get("same_method") is False:
        return False
    return bool(detail.get("relation"))


def _fetch_paper_edges_for_targets(target_doc_ids: list[str]) -> list[dict]:
    """Fetch `paper_edges` incident to `target_doc_ids` in bounded SQLite parameter chunks."""
    unique_ids = list(dict.fromkeys(did for did in target_doc_ids if did))
    if not unique_ids:
        return []

    edges: list[dict] = []
    seen_keys: set[tuple[str, str, str]] = set()
    with get_db() as conn:
        for start in range(0, len(unique_ids), _EDGE_QUERY_CHUNK_SIZE):
            chunk = unique_ids[start : start + _EDGE_QUERY_CHUNK_SIZE]
            placeholders = ",".join("?" for _ in chunk)
            rows = conn.execute(
                f"""SELECT doc_id_a, doc_id_b, edge_type, detail, created_at
                    FROM paper_edges
                    WHERE doc_id_a IN ({placeholders}) OR doc_id_b IN ({placeholders})""",
                chunk + chunk,
            ).fetchall()
            for r in rows:
                row = dict(r)
                edge_key = (
                    str(row.get("doc_id_a") or ""),
                    str(row.get("doc_id_b") or ""),
                    str(row.get("edge_type") or ""),
                )
                if edge_key in seen_keys:
                    continue
                seen_keys.add(edge_key)
                raw_detail = row.get("detail")
                if raw_detail:
                    try:
                        parsed = json.loads(raw_detail)
                        row["detail"] = parsed if isinstance(parsed, dict) else None
                    except (TypeError, ValueError):
                        row["detail"] = None
                else:
                    row["detail"] = None
                edges.append(row)
    return edges


def _build_linked_docs_map(
    target_doc_ids: list[str],
    owned_by_id: dict[str, dict],
) -> dict[str, list[dict]]:
    """Build per-doc linked document lists strictly within the user's active owned library."""
    target_set = set(target_doc_ids)
    result: dict[str, list[dict]] = {did: [] for did in target_doc_ids}
    if not target_set or not owned_by_id:
        return result

    edges = _fetch_paper_edges_for_targets(target_doc_ids)
    dismissed_pairs: set[tuple[str, str]] = set()
    for edge in edges:
        if (edge.get("edge_type") or "") == "dismissed_link":
            a = str(edge.get("doc_id_a") or "")
            b = str(edge.get("doc_id_b") or "")
            if a and b and a != b:
                dismissed_pairs.add((min(a, b), max(a, b)))

    # (source_id, target_id) -> {"relations": [...], "reason": str}
    grouped: dict[str, dict[str, dict[str, Any]]] = {did: {} for did in target_doc_ids}

    def _record(src: str, tgt: str, relation: str, reason: str = "") -> None:
        if src not in target_set or tgt not in owned_by_id or src == tgt:
            return
        entry = grouped[src].setdefault(tgt, {"relations": [], "reason": ""})
        if relation and relation not in entry["relations"]:
            entry["relations"].append(relation)
        if reason and not entry["reason"]:
            entry["reason"] = reason

    for edge in edges:
        a = str(edge.get("doc_id_a") or "")
        b = str(edge.get("doc_id_b") or "")
        if not a or not b or a == b:
            continue
        if a not in owned_by_id or b not in owned_by_id:
            continue
        if (min(a, b), max(a, b)) in dismissed_pairs:
            continue

        edge_type = str(edge.get("edge_type") or "citation").strip()
        if edge_type == "dismissed_link":
            continue
        detail = edge.get("detail") if isinstance(edge.get("detail"), dict) else {}

        if edge_type == "citation":
            _record(a, b, "cites")
            _record(b, a, "cited_by")
        elif edge_type == "user_link":
            rel = str(detail.get("relation") or "user_link").strip() or "user_link"
            reason = str(detail.get("reason") or detail.get("note") or "").strip()
            _record(a, b, rel, reason)
            _record(b, a, rel, reason)
        elif edge_type == "verified_relation":
            if not _is_active_verified_relation(detail):
                continue
            rel = str(detail.get("relation") or "verified_relation").strip() or "verified_relation"
            reason = str(detail.get("reason") or "").strip()
            _record(a, b, rel, reason)
            _record(b, a, rel, reason)
        else:
            _record(a, b, edge_type)
            _record(b, a, edge_type)

    for src in target_doc_ids:
        linked_list: list[dict] = []
        for tgt_id, info in grouped[src].items():
            target_doc = dict(owned_by_id[tgt_id])
            target_doc["relations"] = info["relations"]
            if info["relations"]:
                target_doc["relation"] = info["relations"][0]
            if info["reason"]:
                target_doc["reason"] = info["reason"]
            linked_list.append(target_doc)
        result[src] = linked_list

    return result


def _resolve_folder_segments(
    folder_id: Optional[str],
    folders_by_id: dict[str, dict],
) -> tuple[str, ...]:
    """Resolve nested folder path segments with cycle protection and path sanitization."""
    if not folder_id:
        return ()
    segments: list[str] = []
    visited: set[str] = set()
    curr_id: Optional[str] = folder_id
    while curr_id and curr_id not in visited:
        visited.add(curr_id)
        folder = folders_by_id.get(curr_id)
        if not folder:
            break
        segments.append(_sanitize_folder_segment(folder.get("name") or "", folder_id=curr_id))
        parent = folder.get("parent_id")
        curr_id = str(parent) if parent else None
    segments.reverse()
    return tuple(segments)


def _doc_to_bibtex_entry(doc: dict, used_keys: set[str]) -> dict:
    meta = _doc_metadata(doc)
    raw_bib = _doc_bibliography(doc, meta)
    fallback_title = _doc_title(doc)

    raw_key = _sanitize_citekey(raw_bib.get("citekey"))
    if raw_bib.get("citekey_locked") and raw_key and raw_key.lower() in used_keys:
        raw_bib["citekey_locked"] = False

    entry = normalize_bibliography(raw_bib, fallback_title=fallback_title, existing_keys=used_keys)
    used_keys.add(entry["citekey"].lower())
    user_tags = normalize_user_tags(meta.get("user_tags") or [])
    if user_tags:
        entry["tags"] = user_tags
    return entry


def export_single_obsidian_markdown(
    username: str,
    doc_id: str,
    *,
    include_translation: bool = False,
    ui_locale: str = "en",
) -> tuple[str, str]:
    """Load local DB state for an owned document and render its Obsidian Markdown note."""
    effective_locale = resolve_output_language(scope="ui", requested=ui_locale, username=username)
    owned_docs = db_list_documents(username)
    owned_by_id = {d["id"]: d for d in owned_docs}
    doc = owned_by_id.get(doc_id)
    if not doc:
        raise KeyError(doc_id)

    filename_map = compute_vault_filenames(owned_docs)
    annotations = (db_get_annotations(doc_id) or {}).get("data") or {}
    memos = (db_get_memos(doc_id) or {}).get("data") or {}
    briefings = _load_briefings_for_docs([doc_id], owned_by_id, effective_locale)
    concept_rows = db_get_concepts_for_docs([doc_id])
    concepts = [str(row.get("name") or "").strip() for row in concept_rows if row.get("name")]
    linked_map = _build_linked_docs_map([doc_id], owned_by_id)
    translations = _load_translations_for_doc(doc_id, doc) if include_translation else None

    return render_paper_markdown(
        doc,
        annotations=annotations,
        memos=memos,
        briefing=briefings.get(doc_id),
        concepts=concepts,
        linked_docs=linked_map.get(doc_id) or [],
        filename_map=filename_map,
        include_translation=include_translation,
        translations=translations,
        ui_locale=effective_locale,
    )


def export_obsidian_zip(
    username: str,
    doc_ids: list[str],
    *,
    preserve_folders: bool = True,
    include_bibtex: bool = True,
    include_translation: bool = False,
    ui_locale: str = "en",
) -> bytes:
    """Export selected owned documents as a structured Obsidian vault `.zip` archive."""
    effective_locale = resolve_output_language(scope="ui", requested=ui_locale, username=username)

    # Strictly scope to active documents owned by `username`
    owned_docs = db_list_documents(username)
    owned_by_id = {d["id"]: d for d in owned_docs}

    selected_docs: list[dict] = []
    seen_selected: set[str] = set()
    for did in doc_ids or []:
        if did in owned_by_id and did not in seen_selected:
            seen_selected.add(did)
            selected_docs.append(owned_by_id[did])

    selected_ids = [d["id"] for d in selected_docs]

    # Pre-compute globally unique `.md` basenames BEFORE rendering so every [[wikilink]]
    # matches the exact exported filename even across nested folder layouts.
    ordered_for_names = selected_docs + [d for d in owned_docs if d["id"] not in seen_selected]
    filename_map = compute_vault_filenames(ordered_for_names)

    # Batch-load local SQLite metadata (zero network calls)
    concepts_by_doc: dict[str, list[str]] = {did: [] for did in selected_ids}
    for start in range(0, len(selected_ids), 400):
        for row in db_get_concepts_for_docs(selected_ids[start : start + 400]):
            did = row.get("doc_id")
            name = str(row.get("name") or "").strip()
            if did in concepts_by_doc and name:
                concepts_by_doc[did].append(name)

    briefings_by_doc = _load_briefings_for_docs(selected_ids, owned_by_id, effective_locale)
    linked_by_doc = _build_linked_docs_map(selected_ids, owned_by_id)

    folders_by_id: dict[str, dict] = {}
    doc_folder_map: dict[str, Optional[str]] = {}
    if preserve_folders:
        folders_by_id = {f["id"]: f for f in db_list_folders(username)}
        doc_folder_map = db_get_document_folder_map(username)

    # Pre-compute deduplicated BibTeX entries & citekeys so YAML frontmatter matches references.bib identically.
    used_bib_keys: set[str] = set()
    bib_entries: list[dict] = []
    resolved_citekeys: dict[str, str] = {}
    for doc in selected_docs:
        entry = _doc_to_bibtex_entry(doc, used_bib_keys)
        bib_entries.append(entry)
        resolved_citekeys[doc["id"]] = entry["citekey"]

    buf = io.BytesIO()
    written_paths: set[str] = set()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for doc in selected_docs:
            did = doc["id"]
            annotations = (db_get_annotations(did) or {}).get("data") or {}
            memos = (db_get_memos(did) or {}).get("data") or {}
            translations = _load_translations_for_doc(did, doc) if include_translation else None

            md_filename, md_content = render_paper_markdown(
                doc,
                annotations=annotations,
                memos=memos,
                briefing=briefings_by_doc.get(did),
                concepts=concepts_by_doc.get(did) or [],
                linked_docs=linked_by_doc.get(did) or [],
                filename_map=filename_map,
                citekey_override=resolved_citekeys.get(did),
                include_translation=include_translation,
                translations=translations,
                ui_locale=effective_locale,
            )

            if preserve_folders:
                folder_segments = _resolve_folder_segments(doc_folder_map.get(did), folders_by_id)
                rel_path = "/".join((*folder_segments, md_filename)) if folder_segments else md_filename
            else:
                rel_path = md_filename

            # Final ZIP path hygiene check
            rel_path = rel_path.lstrip("/")
            if "\\" in rel_path or "\x00" in rel_path or ".." in rel_path.split("/"):
                rel_path = md_filename

            if rel_path.lower() in written_paths:
                # Defensive guard (already impossible with unique basenames)
                stem, ext = os.path.splitext(rel_path)
                idx = 2
                while f"{stem}_{idx}{ext}".lower() in written_paths:
                    idx += 1
                rel_path = f"{stem}_{idx}{ext}"

            written_paths.add(rel_path.lower())
            zf.writestr(rel_path, md_content.encode("utf-8"))

        if include_bibtex:
            bib_text = serialize_bibtex(bib_entries)
            zf.writestr("references.bib", bib_text.encode("utf-8"))

    return buf.getvalue()
