"""Pure-Python BibTeX, RIS, and CSL-JSON parser and serializer.

Zero third-party dependencies (Python stdlib only). Designed to parse real-world
academic BibTeX (nested braces, @string macros, # concatenation, LaTeX accents,
Zotero/JabRef file fields, and malformed/unclosed entries) safely in linear time
without catastrophic regex backtracking.
"""

from __future__ import annotations

import json
import re
import unicodedata
from typing import Any

STANDARD_ENTRY_TYPES: frozenset[str] = frozenset(
    {
        "article",
        "inproceedings",
        "incollection",
        "book",
        "phdthesis",
        "mastersthesis",
        "techreport",
        "misc",
    }
)

_ENTRY_TYPE_ALIASES: dict[str, str] = {
    "conference": "inproceedings",
    "inbook": "incollection",
    "thesis": "phdthesis",
    "report": "techreport",
    "electronic": "misc",
    "online": "misc",
    "webpage": "misc",
    "preprint": "misc",
    "unpublished": "misc",
    "dataset": "misc",
    "software": "misc",
    "booklet": "misc",
    "manual": "misc",
    "proceedings": "misc",
}

_BIBTEX_TO_RIS_TYPE: dict[str, str] = {
    "article": "JOUR",
    "inproceedings": "CONF",
    "incollection": "CHAP",
    "book": "BOOK",
    "phdthesis": "THES",
    "mastersthesis": "THES",
    "techreport": "RPRT",
    "misc": "GEN",
}

_BIBTEX_TO_CSL_TYPE: dict[str, str] = {
    "article": "article-journal",
    "inproceedings": "paper-conference",
    "incollection": "chapter",
    "book": "book",
    "phdthesis": "thesis",
    "mastersthesis": "thesis",
    "techreport": "report",
    "misc": "document",
}

_CSL_TO_BIBTEX_TYPE: dict[str, str] = {
    "article-journal": "article",
    "article-magazine": "article",
    "article-newspaper": "article",
    "paper-conference": "inproceedings",
    "chapter": "incollection",
    "book": "book",
    "thesis": "phdthesis",
    "report": "techreport",
    "article": "misc",
    "document": "misc",
    "manuscript": "misc",
    "webpage": "misc",
    "dataset": "misc",
    "software": "misc",
}

_DEFAULT_STRINGS: dict[str, str] = {
    "jan": "January",
    "feb": "February",
    "mar": "March",
    "apr": "April",
    "may": "May",
    "jun": "June",
    "jul": "July",
    "aug": "August",
    "sep": "September",
    "oct": "October",
    "nov": "November",
    "dec": "December",
}

_SYMBOL_ACCENTS: dict[str, str] = {
    '"': "\u0308",
    "'": "\u0301",
    "`": "\u0300",
    "^": "\u0302",
    "~": "\u0303",
    "=": "\u0304",
    ".": "\u0307",
}

_LETTER_ACCENTS: dict[str, str] = {
    "c": "\u0327",
    "v": "\u030c",
    "u": "\u0306",
    "H": "\u030b",
    "r": "\u030a",
    "k": "\u0328",
    "d": "\u0323",
    "b": "\u0331",
    "t": "\u0361",
}

_STANDALONE_COMMANDS: dict[str, str] = {
    "o": "ø",
    "O": "Ø",
    "ss": "ß",
    "SS": "ẞ",
    "aa": "å",
    "AA": "Å",
    "ae": "æ",
    "AE": "Æ",
    "oe": "œ",
    "OE": "Œ",
    "l": "ł",
    "L": "Ł",
    "dh": "ð",
    "DH": "Ð",
    "th": "þ",
    "TH": "Þ",
    "dj": "đ",
    "DJ": "Đ",
    "i": "ı",
    "j": "ȷ",
    "textasciitilde": "~",
    "textasciicircum": "^",
    "textbackslash": "\\",
    "textendash": "–",
    "textemdash": "—",
    "textquotedblleft": "“",
    "textquotedblright": "”",
    "textquoteleft": "‘",
    "textquoteright": "’",
    "ldots": "…",
    "dots": "…",
}

_ESCAPED_PUNCT: dict[str, str] = {
    "%": "%",
    "&": "&",
    "_": "_",
    "#": "#",
    "$": "$",
    "{": "{",
    "}": "}",
    " ": " ",
    ",": " ",
    ";": " ",
    ":": " ",
    "!": "",
    "-": "",
    "/": "",
    "\\": " ",
}

_FORMAT_WRAPPER_COMMANDS: frozenset[str] = frozenset(
    {
        "emph",
        "textit",
        "textbf",
        "texttt",
        "textrm",
        "textsf",
        "textsc",
        "mathrm",
        "mathbf",
        "mathit",
        "underline",
    }
)

_NAME_PARTICLES: frozenset[str] = frozenset(
    {
        "van",
        "von",
        "der",
        "den",
        "de",
        "del",
        "della",
        "di",
        "da",
        "dos",
        "das",
        "du",
        "la",
        "le",
        "les",
        "ten",
        "ter",
        "el",
        "al",
        "bin",
        "ibn",
        "st",
        "st.",
    }
)

_NAME_SUFFIXES: frozenset[str] = frozenset(
    {"jr", "jr.", "sr", "sr.", "ii", "iii", "iv", "v", "phd", "md"}
)

_CORPORATE_SUFFIXES: frozenset[str] = frozenset(
    {"inc", "inc.", "llc", "ltd", "ltd.", "corp", "corp.", "gmbh", "co", "co."}
)

_DOI_PREFIX_RE = re.compile(
    r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)",
    re.IGNORECASE,
)
_ARXIV_MODERN_ID = r"\d{4}\.\d{4,5}(?:v\d+)?"
_ARXIV_LEGACY_ID = r"[a-z-]+(?:\.[A-Za-z]{2})?/\d{7}(?:v\d+)?"
_ARXIV_ANY_ID = rf"(?:{_ARXIV_MODERN_ID}|{_ARXIV_LEGACY_ID})"
_ARXIV_STRICT_RE = re.compile(rf"^(?:arxiv:\s*)?({_ARXIV_ANY_ID})$", re.IGNORECASE)
_ARXIV_DOI_RE = re.compile(rf"^10\.48550/arxiv\.({_ARXIV_ANY_ID})$", re.IGNORECASE)
_ARXIV_URL_RE = re.compile(
    rf"arxiv\.org/(?:abs|pdf|html)/({_ARXIV_ANY_ID})(?:\.pdf|/)?(?:[?#].*)?$",
    re.IGNORECASE,
)
_ARXIV_INLINE_RE = re.compile(rf"\barxiv:\s*({_ARXIV_ANY_ID})\b", re.IGNORECASE)
_YEAR_RE = re.compile(r"\b(\d{4})\b")
_PAGE_RANGE_RE = re.compile(r"\s*(?:---?|[–—−])\s*")
_SIMPLE_PAGE_RANGE_RE = re.compile(r"^([A-Za-z]?\d+)-([A-Za-z]?\d+)$")
_ACRONYM_TOKEN_RE = re.compile(r"[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*")
_CITEKEY_UNSAFE_RE = re.compile(r"[\s,{}\"()=\\#%~]+")
_VERBATIM_ESCAPABLE: frozenset[str] = frozenset({"\\", "{", "}", "_", "%", "&", "#"})
_MAX_ACCENT_DEPTH = 64


def _normalize_entry_type(raw: Any) -> str:
    if not raw or not isinstance(raw, str):
        return "misc"
    lowered = raw.strip().lower()
    if lowered in STANDARD_ENTRY_TYPES:
        return lowered
    return _ENTRY_TYPE_ALIASES.get(lowered, "misc")


def _clean_optional_str(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _extract_year(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if 0 < value < 10000 else None
    match = _YEAR_RE.search(str(value))
    if not match:
        return None
    return int(match.group(1))


def _unescape_bibtex_verbatim(value: str) -> str:
    """Unescape verbatim BibTeX fields (doi, url, eprint) symmetrically in a single pass."""
    if "\\" not in value:
        return value
    out: list[str] = []
    n = len(value)
    i = 0
    while i < n:
        ch = value[i]
        if ch == "\\" and i + 1 < n and value[i + 1] in _VERBATIM_ESCAPABLE:
            out.append(value[i + 1])
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _normalize_doi(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    if cleaned.startswith("<") and cleaned.endswith(">"):
        cleaned = cleaned[1:-1].strip()
    cleaned = _DOI_PREFIX_RE.sub("", cleaned).strip()
    return cleaned or None


def _normalize_url(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    return cleaned or None


def _normalize_pages(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = _PAGE_RANGE_RE.sub("-", raw.strip())
    cleaned = re.sub(r"\s*-\s*", "-", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or None


def _extract_arxiv_id(
    *,
    arxiv_field: str | None = None,
    eprint: str | None = None,
    archive_prefix: str | None = None,
    doi: str | None = None,
    url: str | None = None,
    note: str | None = None,
) -> str | None:
    if arxiv_field:
        candidate = arxiv_field.strip()
        match = _ARXIV_STRICT_RE.match(candidate)
        if match:
            return match.group(1)
        url_match = _ARXIV_URL_RE.search(candidate)
        if url_match:
            return url_match.group(1)
        cleaned = re.sub(r"^arxiv:\s*", "", candidate, flags=re.IGNORECASE).strip()
        if cleaned:
            return cleaned

    if eprint:
        candidate = eprint.strip()
        prefix_lower = (archive_prefix or "").strip().lower()
        if prefix_lower == "arxiv":
            cleaned = re.sub(r"^arxiv:\s*", "", candidate, flags=re.IGNORECASE).strip()
            if cleaned:
                return cleaned
        elif not prefix_lower:
            match = _ARXIV_STRICT_RE.match(candidate)
            if match:
                return match.group(1)

    if doi:
        match = _ARXIV_DOI_RE.match(doi.strip())
        if match:
            return match.group(1)

    if url:
        match = _ARXIV_URL_RE.search(url.strip())
        if match:
            return match.group(1)

    if note:
        match = _ARXIV_INLINE_RE.search(note)
        if match:
            return match.group(1)

    return None


def _finalize_accent_buffer(
    content: str,
    combining: str,
    accent_symbol: str | None = None,
) -> str:
    cleaned = content.strip()
    if not cleaned:
        return accent_symbol or ""
    base = cleaned[0]
    if base == "ı":
        base = "i"
    elif base == "ȷ":
        base = "j"
    return unicodedata.normalize("NFC", base + combining) + cleaned[1:]


def _decode_latex(text: str, *, convert_dashes: bool = True) -> str:
    """Iteratively decode common LaTeX accents, commands, escapes, dashes, and braces."""
    if not text:
        return ""

    # Each frame: [output_chunks, combining_mark | None, accent_symbol | None, brace_depth]
    stack: list[list[Any]] = [[[], None, None, 0]]
    n = len(text)
    i = 0

    while i < n:
        ch = text[i]

        if ch == "{":
            stack[-1][3] += 1
            i += 1
            continue

        if ch == "}":
            if stack[-1][3] > 0:
                stack[-1][3] -= 1
            elif len(stack) > 1:
                buf, combining, accent_symbol, _ = stack.pop()
                stack[-1][0].append(
                    _finalize_accent_buffer("".join(buf), combining, accent_symbol)
                )
            i += 1
            continue

        if ch == "~":
            stack[-1][0].append(" ")
            i += 1
            continue

        if convert_dashes and len(stack) == 1 and ch == "-":
            if i + 2 < n and text[i + 1] == "-" and text[i + 2] == "-":
                stack[-1][0].append("—")
                i += 3
                continue
            if i + 1 < n and text[i + 1] == "-":
                stack[-1][0].append("–")
                i += 2
                continue
            stack[-1][0].append(ch)
            i += 1
            continue

        if ch != "\\" or i + 1 >= n:
            stack[-1][0].append(ch)
            i += 1
            continue

        nxt = text[i + 1]

        # Symbol accents: \", \', \`, \^, \~, \=, \.
        if nxt in _SYMBOL_ACCENTS:
            combining = _SYMBOL_ACCENTS[nxt]
            j = i + 2
            if j < n and text[j] == "{":
                if len(stack) - 1 < _MAX_ACCENT_DEPTH:
                    stack.append([[], combining, nxt, 0])
                else:
                    stack[-1][3] += 1
                i = j + 1
                continue
            if j + 1 < n and text[j] == "\\" and text[j + 1] in ("i", "j") and (
                j + 2 >= n or not text[j + 2].isalpha()
            ):
                stack[-1][0].append(unicodedata.normalize("NFC", text[j + 1] + combining))
                i = j + 2
                continue
            if j < n and text[j].isalpha():
                stack[-1][0].append(unicodedata.normalize("NFC", text[j] + combining))
                i = j + 1
                continue
            stack[-1][0].append(nxt)
            i = j
            continue

        # Escaped punctuation: \%, \&, \_, \#, \$, \{, \}, \\, etc.
        if nxt in _ESCAPED_PUNCT:
            stack[-1][0].append(_ESCAPED_PUNCT[nxt])
            i += 2
            continue

        # Control word: \[A-Za-z]+
        if nxt.isalpha():
            j = i + 1
            while j < n and text[j].isalpha():
                j += 1
            cmd = text[i + 1 : j]

            # Single-letter accent commands: \c{c}, \v{s}, \H{o}, \c c, etc.
            if cmd in _LETTER_ACCENTS:
                combining = _LETTER_ACCENTS[cmd]
                k = j
                while k < n and text[k] == " ":
                    k += 1
                if k < n and text[k] == "{":
                    if len(stack) - 1 < _MAX_ACCENT_DEPTH:
                        stack.append([[], combining, None, 0])
                    else:
                        stack[-1][3] += 1
                    i = k + 1
                    continue
                if k < n and text[k].isalpha():
                    stack[-1][0].append(unicodedata.normalize("NFC", text[k] + combining))
                    i = k + 1
                    continue

            # Standalone commands: \o, \ss, \aa, \textbackslash, etc.
            if cmd in _STANDALONE_COMMANDS:
                stack[-1][0].append(_STANDALONE_COMMANDS[cmd])
                if j + 1 < n and text[j] == "{" and text[j + 1] == "}":
                    j += 2
                else:
                    while j < n and text[j] == " ":
                        j += 1
                i = j
                continue

            # Formatting wrappers: \emph{...}, \textbf{...}, etc.
            if cmd in _FORMAT_WRAPPER_COMMANDS and j < n and text[j] == "{":
                i = j
                continue

            # Unknown control word: preserve verbatim.
            stack[-1][0].append(text[i:j])
            i = j
            continue

        stack[-1][0].append(ch)
        i += 1

    while len(stack) > 1:
        buf, combining, accent_symbol, _ = stack.pop()
        stack[-1][0].append(
            _finalize_accent_buffer("".join(buf), combining, accent_symbol)
        )

    return re.sub(r"\s+", " ", "".join(stack[0][0])).strip()


def _split_top_level_and(raw: str) -> list[str]:
    """Split a BibTeX author field on case-insensitive whitespace-'and'-whitespace at brace depth 0."""
    parts: list[str] = []
    n = len(raw)
    depth = 0
    start = 0
    i = 0

    while i < n:
        ch = raw[i]
        if ch == "\\" and i + 1 < n and raw[i + 1] in ("\\", "{", "}"):
            i += 2
            continue
        if ch == "{":
            depth += 1
            i += 1
            continue
        if ch == "}":
            if depth > 0:
                depth -= 1
            i += 1
            continue
        if depth == 0 and ch.isspace():
            ws_start = i
            while i < n and raw[i].isspace():
                i += 1
            if i + 3 < n and raw[i : i + 3].lower() == "and" and raw[i + 3].isspace():
                parts.append(raw[start:ws_start])
                i += 3
                while i < n and raw[i].isspace():
                    i += 1
                start = i
                continue
            continue
        i += 1

    parts.append(raw[start:])
    return [p.strip() for p in parts if p.strip()]


def _split_top_level_delims(raw: str, delims: str) -> list[str]:
    """Split `raw` on any char in `delims` occurring at brace depth 0."""
    parts: list[str] = []
    n = len(raw)
    depth = 0
    start = 0
    i = 0

    while i < n:
        ch = raw[i]
        if ch == "\\" and i + 1 < n and raw[i + 1] in ("\\", "{", "}"):
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            if depth > 0:
                depth -= 1
        elif depth == 0 and ch in delims:
            parts.append(raw[start:i])
            start = i + 1
        i += 1

    parts.append(raw[start:])
    return parts


def _parse_bibtex_authors(raw: str) -> list[str]:
    if not raw or not raw.strip():
        return []
    authors: list[str] = []
    for chunk in _split_top_level_and(raw):
        comma_parts = _split_top_level_delims(chunk, ",")
        if len(comma_parts) == 1:
            name = _decode_latex(comma_parts[0], convert_dashes=False)
        elif len(comma_parts) == 2:
            last = _decode_latex(comma_parts[0], convert_dashes=False)
            first = _decode_latex(comma_parts[1], convert_dashes=False)
            name = f"{first} {last}".strip()
        else:
            last = _decode_latex(comma_parts[0], convert_dashes=False)
            jr = _decode_latex(comma_parts[1], convert_dashes=False)
            first = _decode_latex(" ".join(comma_parts[2:]), convert_dashes=False)
            base = f"{first} {last}".strip()
            name = f"{base}, {jr}".strip(", ") if jr else base
        if name:
            authors.append(name)
    return authors


def _parse_keywords(raw: str | list[Any] | None) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, list):
        candidates = [str(item).strip() for item in raw]
    else:
        candidates = [
            _decode_latex(part, convert_dashes=False)
            for part in _split_top_level_delims(str(raw), ",;")
        ]
    seen: set[str] = set()
    tags: list[str] = []
    for tag in candidates:
        cleaned = re.sub(r"\s+", " ", tag).strip()
        if not cleaned:
            continue
        key = cleaned.lower()
        if key not in seen:
            seen.add(key)
            tags.append(cleaned)
    return tags


def _split_escaped(text: str, delimiter: str) -> list[str]:
    """Split `text` on unescaped `delimiter`, keeping backslashes for downstream unescaping."""
    parts: list[str] = []
    buf: list[str] = []
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n:
            buf.append(ch)
            buf.append(text[i + 1])
            i += 2
            continue
        if ch == delimiter:
            parts.append("".join(buf))
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    parts.append("".join(buf))
    return parts


def _unescape_file_component(text: str) -> str:
    out: list[str] = []
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n and text[i + 1] in ("\\", ":", ";", "{", "}"):
            out.append(text[i + 1])
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out).strip()


def parse_bibtex_file_field(value: str) -> list[dict]:
    """Parse Zotero/JabRef `desc:path:mime;...` escaped entries into dicts."""
    if not value or not value.strip():
        return []

    results: list[dict] = []
    for segment in _split_escaped(value.strip(), ";"):
        if not segment.strip():
            continue
        raw_parts = _split_escaped(segment, ":")
        parts = [_unescape_file_component(p) for p in raw_parts]

        if len(parts) >= 3:
            description = parts[0]
            mime = parts[-1]
            path = ":".join(parts[1:-1]).strip()
        elif len(parts) == 2:
            if len(parts[0]) == 1 and parts[0].isalpha() and parts[1].startswith(("/", "\\")):
                description = ""
                path = f"{parts[0]}:{parts[1]}"
                mime = ""
            elif "/" in parts[1] and parts[1].split("/", 1)[0] in (
                "application",
                "text",
                "image",
                "audio",
                "video",
            ):
                description = ""
                path = parts[0]
                mime = parts[1]
            else:
                description = parts[0]
                path = parts[1]
                mime = ""
        else:
            description = ""
            path = parts[0]
            mime = ""

        if path or description or mime:
            results.append({"description": description, "path": path, "mime": mime})
    return results


def _escape_file_component(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace(":", "\\:")
        .replace(";", "\\;")
        .replace("{", r"\{")
        .replace("}", r"\}")
    )


def _serialize_bibtex_file_field(files: list[dict]) -> str:
    segments: list[str] = []
    for item in files:
        if not isinstance(item, dict):
            continue
        desc = _escape_file_component(str(item.get("description") or ""))
        path = _escape_file_component(str(item.get("path") or ""))
        mime = _escape_file_component(str(item.get("mime") or ""))
        if desc or path or mime:
            segments.append(f"{desc}:{path}:{mime}")
    return ";".join(segments)


class _BibTeXParser:
    """Linear-time recursive-descent parser for BibTeX documents."""

    def __init__(self, text: str) -> None:
        self.text = text.lstrip("\ufeff")
        self.n = len(self.text)
        self.pos = 0
        self.strings: dict[str, str] = dict(_DEFAULT_STRINGS)

    def parse(self) -> list[tuple[str, str, dict[str, str]]]:
        entries: list[tuple[str, str, dict[str, str]]] = []
        while self.pos < self.n:
            next_at = self.text.find("@", self.pos)
            if next_at == -1:
                break
            # Skip %-commented lines outside entries so `% @article{...}` is ignored.
            line_start = self.text.rfind("\n", 0, next_at) + 1
            prefix = self.text[line_start:next_at]
            if prefix.lstrip().startswith("%"):
                nl = self.text.find("\n", next_at)
                self.pos = self.n if nl == -1 else nl + 1
                continue

            self.pos = next_at + 1
            raw_type = self._read_identifier()
            if not raw_type:
                continue
            entry_type = raw_type.lower()
            self._skip_ws_and_comments()
            if self.pos >= self.n:
                break

            if entry_type == "comment":
                if self.text[self.pos] in ("{", "("):
                    open_ch = self.text[self.pos]
                    close_ch = "}" if open_ch == "{" else ")"
                    self._skip_balanced(open_ch, close_ch)
                continue

            if self.text[self.pos] not in ("{", "("):
                continue

            open_ch = self.text[self.pos]
            close_ch = "}" if open_ch == "{" else ")"

            if entry_type == "preamble":
                self._skip_balanced(open_ch, close_ch)
                continue

            if entry_type == "string":
                self._parse_string_macro(open_ch, close_ch)
                continue

            parsed = self._parse_entry(entry_type, open_ch, close_ch)
            if parsed is not None:
                entries.append(parsed)
        return entries

    def _skip_ws_and_comments(self) -> None:
        while self.pos < self.n:
            ch = self.text[self.pos]
            if ch.isspace():
                self.pos += 1
            elif ch == "%":
                nl = self.text.find("\n", self.pos)
                self.pos = self.n if nl == -1 else nl + 1
            else:
                break

    def _read_identifier(self) -> str:
        start = self.pos
        while self.pos < self.n:
            ch = self.text[self.pos]
            if ch.isalnum() or ch in ("_", "-", ":"):
                self.pos += 1
            else:
                break
        return self.text[start : self.pos]

    def _read_name(self) -> str:
        start = self.pos
        while self.pos < self.n:
            ch = self.text[self.pos]
            if ch.isspace() or ch in (",", "=", "#", "{", "}", "(", ")", '"', "%"):
                break
            self.pos += 1
        return self.text[start : self.pos]

    def _skip_balanced(self, open_ch: str, close_ch: str) -> None:
        self.pos += 1  # consume open_ch
        depth = 1
        brace_depth = 0
        in_quote = False

        while self.pos < self.n and depth > 0:
            ch = self.text[self.pos]
            if ch == "\\" and self.pos + 1 < self.n and self.text[self.pos + 1] in ("\\", "{", "}", '"'):
                self.pos += 2
                continue
            if open_ch == "{":
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
            else:
                if ch == '"' and brace_depth == 0:
                    in_quote = not in_quote
                elif not in_quote:
                    if ch == "{":
                        brace_depth += 1
                    elif ch == "}" and brace_depth > 0:
                        brace_depth -= 1
                    elif brace_depth == 0:
                        if ch == "(":
                            depth += 1
                        elif ch == ")":
                            depth -= 1
            self.pos += 1

    def _parse_string_macro(self, open_ch: str, close_ch: str) -> None:
        self.pos += 1  # consume open_ch
        self._skip_ws_and_comments()
        name = self._read_name()
        self._skip_ws_and_comments()
        if self.pos < self.n and self.text[self.pos] == "=":
            self.pos += 1
            val = self._parse_value(close_ch)
            if name:
                self.strings[name.lower()] = val
        self._skip_until_entry_close(close_ch)

    def _skip_until_entry_close(self, close_ch: str) -> None:
        brace_depth = 0
        in_quote = False
        while self.pos < self.n:
            ch = self.text[self.pos]
            if ch == "\\" and self.pos + 1 < self.n and self.text[self.pos + 1] in ("\\", "{", "}", '"'):
                self.pos += 2
                continue
            if ch == '"' and brace_depth == 0:
                in_quote = not in_quote
            elif not in_quote:
                if brace_depth == 0 and ch == "%":
                    nl = self.text.find("\n", self.pos)
                    self.pos = self.n if nl == -1 else nl + 1
                    continue
                if ch == "{":
                    brace_depth += 1
                elif ch == "}":
                    if brace_depth == 0 and close_ch == "}":
                        self.pos += 1
                        return
                    if brace_depth > 0:
                        brace_depth -= 1
                elif ch == close_ch and brace_depth == 0:
                    self.pos += 1
                    return
            self.pos += 1

    def _recover_to_next_field(self, close_ch: str) -> None:
        brace_depth = 0
        in_quote = False
        while self.pos < self.n:
            ch = self.text[self.pos]
            if ch == "\\" and self.pos + 1 < self.n and self.text[self.pos + 1] in ("\\", "{", "}", '"'):
                self.pos += 2
                continue
            if ch == '"' and brace_depth == 0:
                in_quote = not in_quote
            elif not in_quote:
                if brace_depth == 0 and ch == "%":
                    nl = self.text.find("\n", self.pos)
                    self.pos = self.n if nl == -1 else nl + 1
                    continue
                if ch == "{":
                    brace_depth += 1
                elif ch == "}":
                    if brace_depth == 0 and close_ch == "}":
                        return
                    if brace_depth > 0:
                        brace_depth -= 1
                elif brace_depth == 0:
                    if ch == ",":
                        self.pos += 1
                        return
                    if ch == close_ch:
                        return
            self.pos += 1

    def _parse_entry(
        self,
        entry_type: str,
        open_ch: str,
        close_ch: str,
    ) -> tuple[str, str, dict[str, str]] | None:
        self.pos += 1  # consume open_ch
        self._skip_ws_and_comments()

        key_start = self.pos
        while self.pos < self.n:
            ch = self.text[self.pos]
            if ch.isspace() or ch in (",", close_ch, "%"):
                break
            self.pos += 1
        citekey = self.text[key_start : self.pos].strip()

        self._skip_ws_and_comments()
        fields: dict[str, str] = {}

        if self.pos < self.n and self.text[self.pos] == close_ch:
            self.pos += 1
            return (entry_type, citekey, fields) if citekey else None

        if self.pos < self.n and self.text[self.pos] == ",":
            self.pos += 1

        while self.pos < self.n:
            while self.pos < self.n:
                ch = self.text[self.pos]
                if ch.isspace() or ch == ",":
                    self.pos += 1
                elif ch == "%":
                    nl = self.text.find("\n", self.pos)
                    self.pos = self.n if nl == -1 else nl + 1
                else:
                    break
            if self.pos >= self.n:
                break
            if self.text[self.pos] == close_ch:
                self.pos += 1
                break

            loop_start = self.pos
            field_name = self._read_name()
            self._skip_ws_and_comments()

            if not field_name or self.pos >= self.n or self.text[self.pos] != "=":
                self._recover_to_next_field(close_ch)
                if self.pos == loop_start:
                    self.pos += 1
                continue

            self.pos += 1  # consume '='
            value = self._parse_value(close_ch)
            fields[field_name.lower()] = value

            self._skip_ws_and_comments()
            if self.pos < self.n and self.text[self.pos] == ",":
                self.pos += 1

        if not citekey and not fields:
            return None
        return (entry_type, citekey, fields)

    def _parse_value(self, entry_close_ch: str) -> str:
        parts: list[str] = []
        while self.pos < self.n:
            self._skip_ws_and_comments()
            if self.pos >= self.n:
                break
            ch = self.text[self.pos]
            if ch == "{":
                parts.append(self._parse_braced())
            elif ch == '"':
                parts.append(self._parse_quoted())
            elif ch in (",", entry_close_ch):
                break
            else:
                token = self._read_name()
                if not token:
                    break
                if token.isdigit():
                    parts.append(token)
                else:
                    parts.append(self.strings.get(token.lower(), token))

            self._skip_ws_and_comments()
            if self.pos < self.n and self.text[self.pos] == "#":
                self.pos += 1
                continue
            break
        return "".join(parts)

    def _parse_braced(self) -> str:
        self.pos += 1  # consume '{'
        depth = 1
        out: list[str] = []
        while self.pos < self.n and depth > 0:
            ch = self.text[self.pos]
            if ch == "\\" and self.pos + 1 < self.n and self.text[self.pos + 1] in ("\\", "{", "}"):
                out.append(self.text[self.pos : self.pos + 2])
                self.pos += 2
                continue
            if ch == "{":
                depth += 1
                out.append(ch)
            elif ch == "}":
                depth -= 1
                if depth > 0:
                    out.append(ch)
            else:
                out.append(ch)
            self.pos += 1
        return "".join(out)

    def _parse_quoted(self) -> str:
        self.pos += 1  # consume '"'
        brace_depth = 0
        out: list[str] = []
        while self.pos < self.n:
            ch = self.text[self.pos]
            if ch == "\\" and self.pos + 1 < self.n:
                nxt = self.text[self.pos + 1]
                if nxt in ("\\", "{", "}"):
                    out.append(self.text[self.pos : self.pos + 2])
                    self.pos += 2
                    continue
                if nxt == '"':
                    if brace_depth == 0 and not (
                        self.pos + 2 < self.n and self.text[self.pos + 2] == "{"
                    ):
                        out.append('"')
                    else:
                        out.append('\\"')
                    self.pos += 2
                    continue
                out.append(ch)
                self.pos += 1
                continue
            if ch == "{":
                brace_depth += 1
                out.append(ch)
            elif ch == "}":
                if brace_depth > 0:
                    brace_depth -= 1
                out.append(ch)
            elif ch == '"' and brace_depth == 0:
                self.pos += 1
                break
            else:
                out.append(ch)
            self.pos += 1
        return "".join(out)


def _normalize_parsed_entry(
    citekey: str,
    entry_type: str,
    fields: dict[str, str],
) -> dict[str, Any]:
    norm_type = _normalize_entry_type(entry_type)
    title = _decode_latex(fields.get("title", ""))
    raw_authors = fields.get("author") or fields.get("editor") or ""
    authors = _parse_bibtex_authors(raw_authors)

    year = _extract_year(fields.get("year") or fields.get("date"))
    journal = _clean_optional_str(_decode_latex(fields.get("journal") or fields.get("journaltitle") or ""))
    booktitle = _clean_optional_str(_decode_latex(fields.get("booktitle") or ""))
    school = _clean_optional_str(_decode_latex(fields.get("school") or ""))
    institution = _clean_optional_str(_decode_latex(fields.get("institution") or ""))
    howpublished = _clean_optional_str(_decode_latex(fields.get("howpublished") or ""))
    venue = journal or booktitle or school or institution or howpublished

    volume = _clean_optional_str(_decode_latex(fields.get("volume") or "", convert_dashes=False))
    issue = _clean_optional_str(
        _decode_latex(fields.get("number") or fields.get("issue") or "", convert_dashes=False)
    )
    pages = _normalize_pages(_decode_latex(fields.get("pages") or "", convert_dashes=False))
    publisher = _clean_optional_str(
        _decode_latex(fields.get("publisher") or fields.get("organization") or "")
    )

    raw_doi = fields.get("doi")
    raw_url = fields.get("url")
    doi = _normalize_doi(_unescape_bibtex_verbatim(raw_doi) if raw_doi else None)
    url = _normalize_url(_unescape_bibtex_verbatim(raw_url) if raw_url else None)
    note = _clean_optional_str(_decode_latex(fields.get("note") or fields.get("annote") or ""))
    raw_arxiv = fields.get("arxiv") or fields.get("arxivid") or fields.get("arxiv_id")
    raw_eprint = fields.get("eprint")
    arxiv_id = _extract_arxiv_id(
        arxiv_field=_unescape_bibtex_verbatim(raw_arxiv) if raw_arxiv else None,
        eprint=_unescape_bibtex_verbatim(raw_eprint) if raw_eprint else None,
        archive_prefix=fields.get("archiveprefix") or fields.get("eprinttype"),
        doi=doi,
        url=url,
    )

    tags = _parse_keywords(
        fields.get("keywords") or fields.get("tags") or fields.get("mendeley-tags")
    )
    files = parse_bibtex_file_field(fields.get("file", ""))

    return {
        "citekey": citekey,
        "entry_type": norm_type,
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
        "tags": tags,
        "files": files,
        "note": note,
    }


def parse_bibtex(text: str) -> list[dict]:
    """Parse a BibTeX string into normalized bibliography entry dicts."""
    if not text or not isinstance(text, str):
        return []
    parser = _BibTeXParser(text)
    return [
        _normalize_parsed_entry(citekey, entry_type, fields)
        for entry_type, citekey, fields in parser.parse()
    ]


def _escape_bibtex_text(text: str) -> str:
    """Escape TeX special characters while preserving UTF-8."""
    out: list[str] = []
    for ch in text:
        if ch == "\\":
            out.append(r"\textbackslash{}")
        elif ch == "{":
            out.append(r"\{")
        elif ch == "}":
            out.append(r"\}")
        elif ch == "%":
            out.append(r"\%")
        elif ch == "&":
            out.append(r"\&")
        elif ch == "_":
            out.append(r"\_")
        elif ch == "#":
            out.append(r"\#")
        elif ch == "$":
            out.append(r"\$")
        elif ch == "~":
            out.append(r"\textasciitilde{}")
        elif ch == "^":
            out.append(r"\textasciicircum{}")
        else:
            out.append(ch)
    return "".join(out)


def _needs_case_protection(token: str) -> bool:
    """Return True if a title token is an acronym or mixed-case term that BibTeX should preserve."""
    upper_count = sum(1 for c in token if "A" <= c <= "Z")
    if upper_count >= 2:
        return True
    if upper_count == 1:
        if any("A" <= c <= "Z" for c in token[1:]):
            return True
        if any(c.isdigit() for c in token):
            return True
    return False


def _format_bibtex_title(title: str) -> str:
    """Escape a BibTeX title and wrap uppercase acronyms/mixed-case tokens in braces."""
    parts: list[str] = []
    last = 0
    for match in _ACRONYM_TOKEN_RE.finditer(title):
        start, end = match.span()
        if start > last:
            parts.append(_escape_bibtex_text(title[last:start]))
        token = match.group(0)
        escaped = _escape_bibtex_text(token)
        if _needs_case_protection(token):
            parts.append("{" + escaped + "}")
        else:
            parts.append(escaped)
        last = end
    if last < len(title):
        parts.append(_escape_bibtex_text(title[last:]))
    return "".join(parts)


def _format_bibtex_author(author: str) -> str:
    escaped = _escape_bibtex_text(author)
    if "," in author or re.search(r"\band\b", author, re.IGNORECASE):
        return "{" + escaped + "}"
    return escaped


def _format_bibtex_pages(pages: str) -> str:
    norm = _normalize_pages(pages) or pages.strip()
    match = _SIMPLE_PAGE_RANGE_RE.match(norm)
    if match:
        return f"{match.group(1)}--{match.group(2)}"
    return _escape_bibtex_text(norm)


def _sanitize_citekey(raw: Any, fallback_index: int) -> str:
    cleaned = _CITEKEY_UNSAFE_RE.sub("", str(raw or "").strip())
    return cleaned or f"entry{fallback_index}"


def _escape_bibtex_verbatim(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace("{", r"\{")
        .replace("}", r"\}")
    )


def serialize_bibtex(entries: list[dict]) -> str:
    """Serialize normalized bibliography dicts into canonical BibTeX."""
    if not entries:
        return ""

    blocks: list[str] = []
    for idx, entry in enumerate(entries, start=1):
        entry_type = _normalize_entry_type(entry.get("entry_type"))
        citekey = _sanitize_citekey(entry.get("citekey"), idx)

        fields: list[tuple[str, str]] = []

        authors = [str(a).strip() for a in (entry.get("authors") or []) if str(a).strip()]
        if authors:
            fields.append(("author", " and ".join(_format_bibtex_author(a) for a in authors)))

        title = _clean_optional_str(entry.get("title"))
        if title:
            fields.append(("title", _format_bibtex_title(title)))

        journal = _clean_optional_str(entry.get("journal"))
        booktitle = _clean_optional_str(entry.get("booktitle"))
        venue = _clean_optional_str(entry.get("venue"))

        if entry_type in ("inproceedings", "incollection"):
            bt = booktitle or venue
            if bt:
                fields.append(("booktitle", _escape_bibtex_text(bt)))
            if journal:
                fields.append(("journal", _escape_bibtex_text(journal)))
        elif entry_type == "article":
            jn = journal or venue
            if jn:
                fields.append(("journal", _escape_bibtex_text(jn)))
            if booktitle:
                fields.append(("booktitle", _escape_bibtex_text(booktitle)))
        elif entry_type in ("phdthesis", "mastersthesis"):
            if venue:
                fields.append(("school", _escape_bibtex_text(venue)))
        elif entry_type == "techreport":
            if venue:
                fields.append(("institution", _escape_bibtex_text(venue)))
        else:
            if journal:
                fields.append(("journal", _escape_bibtex_text(journal)))
            elif booktitle:
                fields.append(("booktitle", _escape_bibtex_text(booktitle)))
            elif venue:
                fields.append(("howpublished", _escape_bibtex_text(venue)))

        year = _extract_year(entry.get("year"))
        if year is not None:
            fields.append(("year", str(year)))

        volume = _clean_optional_str(entry.get("volume"))
        if volume:
            fields.append(("volume", _escape_bibtex_text(volume)))

        issue = _clean_optional_str(entry.get("issue"))
        if issue:
            fields.append(("number", _escape_bibtex_text(issue)))

        pages = _clean_optional_str(entry.get("pages"))
        if pages:
            fields.append(("pages", _format_bibtex_pages(pages)))

        publisher = _clean_optional_str(entry.get("publisher"))
        if publisher:
            fields.append(("publisher", _escape_bibtex_text(publisher)))

        doi = _normalize_doi(_clean_optional_str(entry.get("doi")))
        if doi:
            fields.append(("doi", _escape_bibtex_verbatim(doi)))

        arxiv_id = _clean_optional_str(entry.get("arxiv_id"))
        if arxiv_id:
            clean_arxiv = re.sub(r"^arxiv:\s*", "", arxiv_id, flags=re.IGNORECASE).strip()
            if clean_arxiv:
                fields.append(("eprint", _escape_bibtex_verbatim(clean_arxiv)))
                fields.append(("archiveprefix", "arXiv"))

        url = _normalize_url(_clean_optional_str(entry.get("url")))
        if url:
            fields.append(("url", _escape_bibtex_verbatim(url)))

        tags = _parse_keywords(entry.get("tags"))
        if tags:
            fields.append(("keywords", ", ".join(_escape_bibtex_text(t) for t in tags)))

        files = entry.get("files") or []
        if isinstance(files, list) and files:
            serialized_files = _serialize_bibtex_file_field(files)
            if serialized_files:
                fields.append(("file", serialized_files))

        note = _clean_optional_str(entry.get("note"))
        if note:
            fields.append(("note", _escape_bibtex_text(note)))

        if fields:
            lines = [f"@{entry_type}{{{citekey},"]
            for field_idx, (key, val) in enumerate(fields):
                comma = "," if field_idx < len(fields) - 1 else ""
                lines.append(f"  {key} = {{{val}}}{comma}")
            lines.append("}")
            blocks.append("\n".join(lines))
        else:
            blocks.append(f"@{entry_type}{{{citekey}}}")

    return "\n\n".join(blocks) + "\n"


def _split_author_name(name: str) -> dict[str, str]:
    """Split a normalized author name into CSL/RIS components."""
    cleaned = re.sub(r"\s+", " ", (name or "").strip())
    if not cleaned:
        return {}

    if "," in cleaned:
        left, right = [part.strip() for part in cleaned.split(",", 1)]
        right_lower = right.lower()
        if right_lower in _CORPORATE_SUFFIXES:
            return {"literal": cleaned}
        if right_lower in _NAME_SUFFIXES:
            base = _split_author_name(left)
            if "family" in base:
                base["suffix"] = right
                return base
            return {"literal": cleaned}
        if left and right:
            return {"family": left, "given": right}
        return {"literal": cleaned}

    tokens = cleaned.split(" ")
    if len(tokens) == 1:
        return {"family": tokens[0]}

    family_start = len(tokens) - 1
    while family_start > 1 and tokens[family_start - 1].lower() in _NAME_PARTICLES:
        family_start -= 1

    given = " ".join(tokens[:family_start])
    family = " ".join(tokens[family_start:])
    return {"family": family, "given": given}


def _ris_line(tag: str, value: str) -> str:
    clean_val = re.sub(r"[\r\n]+", " ", value).strip()
    return f"{tag}  - {clean_val}"


def _format_ris_author(author: str) -> str:
    parts = _split_author_name(author)
    if "literal" in parts:
        return parts["literal"]
    family = parts.get("family", "")
    given = parts.get("given", "")
    suffix = parts.get("suffix", "")
    if family and given:
        return f"{family}, {given}, {suffix}" if suffix else f"{family}, {given}"
    return family or author.strip()


def serialize_ris(entries: list[dict]) -> str:
    """Serialize normalized bibliography dicts into RIS format."""
    if not entries:
        return ""

    records: list[str] = []
    for entry in entries:
        entry_type = _normalize_entry_type(entry.get("entry_type"))
        ris_type = _BIBTEX_TO_RIS_TYPE.get(entry_type, "GEN")
        lines = [_ris_line("TY", ris_type)]

        citekey = _clean_optional_str(entry.get("citekey"))
        if citekey:
            lines.append(_ris_line("ID", citekey))

        title = _clean_optional_str(entry.get("title"))
        if title:
            lines.append(_ris_line("TI", title))

        for author in entry.get("authors") or []:
            author_str = str(author).strip()
            if author_str:
                lines.append(_ris_line("AU", _format_ris_author(author_str)))

        year = _extract_year(entry.get("year"))
        if year is not None:
            lines.append(_ris_line("PY", str(year)))

        journal = _clean_optional_str(entry.get("journal"))
        booktitle = _clean_optional_str(entry.get("booktitle"))
        venue = _clean_optional_str(entry.get("venue"))

        if entry_type == "article":
            if journal or venue:
                lines.append(_ris_line("JO", journal or venue or ""))
            if booktitle:
                lines.append(_ris_line("T2", booktitle))
        else:
            if journal:
                lines.append(_ris_line("JO", journal))
            if booktitle or venue:
                lines.append(_ris_line("T2", booktitle or venue or ""))

        volume = _clean_optional_str(entry.get("volume"))
        if volume:
            lines.append(_ris_line("VL", volume))

        issue = _clean_optional_str(entry.get("issue"))
        if issue:
            lines.append(_ris_line("IS", issue))

        pages = _normalize_pages(_clean_optional_str(entry.get("pages")))
        if pages:
            if "-" in pages:
                start_page, end_page = pages.split("-", 1)
                if start_page.strip():
                    lines.append(_ris_line("SP", start_page.strip()))
                if end_page.strip():
                    lines.append(_ris_line("EP", end_page.strip()))
            else:
                lines.append(_ris_line("SP", pages))

        publisher = _clean_optional_str(entry.get("publisher"))
        if publisher:
            lines.append(_ris_line("PB", publisher))

        doi = _normalize_doi(_clean_optional_str(entry.get("doi")))
        if doi:
            lines.append(_ris_line("DO", doi))

        url = _normalize_url(_clean_optional_str(entry.get("url")))
        if url:
            lines.append(_ris_line("UR", url))

        for tag in _parse_keywords(entry.get("tags")):
            lines.append(_ris_line("KW", tag))

        note = _clean_optional_str(entry.get("note"))
        if note:
            lines.append(_ris_line("N1", note))

        lines.append("ER  - ")
        records.append("\n".join(lines))

    return "\n\n".join(records) + "\n"


def serialize_csl_json(entries: list[dict]) -> list[dict]:
    """Serialize normalized bibliography dicts into CSL-JSON item dicts."""
    if not entries:
        return []

    items: list[dict] = []
    for idx, entry in enumerate(entries, start=1):
        entry_type = _normalize_entry_type(entry.get("entry_type"))
        csl_type = _BIBTEX_TO_CSL_TYPE.get(entry_type, "document")
        item: dict[str, Any] = {
            "id": _sanitize_citekey(entry.get("citekey"), idx),
            "type": csl_type,
        }

        if entry_type == "mastersthesis":
            item["genre"] = "Master's thesis"

        title = _clean_optional_str(entry.get("title"))
        if title:
            item["title"] = title

        csl_authors: list[dict[str, str]] = []
        for author in entry.get("authors") or []:
            author_str = str(author).strip()
            if not author_str:
                continue
            parsed_author = _split_author_name(author_str)
            if parsed_author:
                csl_authors.append(parsed_author)
        if csl_authors:
            item["author"] = csl_authors

        year = _extract_year(entry.get("year"))
        if year is not None:
            item["issued"] = {"date-parts": [[year]]}

        container = (
            _clean_optional_str(entry.get("journal"))
            or _clean_optional_str(entry.get("booktitle"))
            or _clean_optional_str(entry.get("venue"))
        )
        if container:
            item["container-title"] = container

        volume = _clean_optional_str(entry.get("volume"))
        if volume:
            item["volume"] = volume

        issue = _clean_optional_str(entry.get("issue"))
        if issue:
            item["issue"] = issue

        pages = _normalize_pages(_clean_optional_str(entry.get("pages")))
        if pages:
            item["page"] = pages

        publisher = _clean_optional_str(entry.get("publisher"))
        if publisher:
            item["publisher"] = publisher

        doi = _normalize_doi(_clean_optional_str(entry.get("doi")))
        if doi:
            item["DOI"] = doi

        url = _normalize_url(_clean_optional_str(entry.get("url")))
        if url:
            item["URL"] = url

        tags = _parse_keywords(entry.get("tags"))
        if tags:
            item["keyword"] = ", ".join(tags)

        note = _clean_optional_str(entry.get("note"))
        if note:
            item["note"] = note

        items.append(item)

    return items


def _parse_csl_authors(raw_authors: Any) -> list[str]:
    if not isinstance(raw_authors, list):
        return []
    authors: list[str] = []
    for author in raw_authors:
        if isinstance(author, str):
            cleaned = author.strip()
            if cleaned:
                authors.append(cleaned)
            continue
        if not isinstance(author, dict):
            continue
        literal = _clean_optional_str(author.get("literal"))
        if literal:
            authors.append(literal)
            continue
        given = str(author.get("given") or "").strip()
        family_parts = [
            str(author.get(k) or "").strip()
            for k in ("dropping-particle", "non-dropping-particle", "family")
            if str(author.get(k) or "").strip()
        ]
        family = " ".join(family_parts)
        suffix = str(author.get("suffix") or "").strip()
        base = f"{given} {family}".strip()
        if suffix and base:
            base = f"{base}, {suffix}"
        if base:
            authors.append(base)
    return authors


def _extract_csl_year(item: dict[str, Any]) -> int | None:
    issued = item.get("issued")
    if isinstance(issued, dict):
        date_parts = issued.get("date-parts")
        if isinstance(date_parts, list) and date_parts:
            first = date_parts[0]
            if isinstance(first, list) and first:
                year = _extract_year(first[0])
                if year is not None:
                    return year
        for key in ("raw", "literal"):
            year = _extract_year(issued.get(key))
            if year is not None:
                return year
    return _extract_year(item.get("year"))


def parse_csl_json(data: list[dict] | str) -> list[dict]:
    """Parse CSL-JSON (list of dicts or JSON string) into normalized bibliography dicts."""
    if isinstance(data, str):
        stripped = data.strip()
        if not stripped:
            return []
        parsed = json.loads(stripped)
    else:
        parsed = data

    if isinstance(parsed, dict):
        if isinstance(parsed.get("items"), list):
            raw_items = parsed["items"]
        else:
            raw_items = [parsed]
    elif isinstance(parsed, list):
        raw_items = parsed
    else:
        raise ValueError("CSL-JSON must be a JSON array or object")

    results: list[dict] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        raw_type = str(item.get("type") or "").strip().lower()
        entry_type = _CSL_TO_BIBTEX_TYPE.get(raw_type, "misc")
        if entry_type == "phdthesis" and "master" in str(item.get("genre") or "").lower():
            entry_type = "mastersthesis"

        container = _clean_optional_str(item.get("container-title"))
        journal = container if entry_type == "article" else None
        booktitle = container if entry_type in ("inproceedings", "incollection") else None
        venue = container

        doi = _normalize_doi(_clean_optional_str(item.get("DOI") or item.get("doi")))
        url = _normalize_url(_clean_optional_str(item.get("URL") or item.get("url")))
        note = _clean_optional_str(item.get("note"))
        arxiv_id = _extract_arxiv_id(
            arxiv_field=_clean_optional_str(item.get("arxiv_id") or item.get("arxiv")),
            doi=doi,
            url=url,
            note=note,
        )

        results.append(
            {
                "citekey": str(item.get("id") or "").strip(),
                "entry_type": entry_type,
                "title": str(item.get("title") or "").strip(),
                "authors": _parse_csl_authors(item.get("author") or item.get("editor")),
                "year": _extract_csl_year(item),
                "venue": venue,
                "booktitle": booktitle,
                "journal": journal,
                "volume": _clean_optional_str(item.get("volume")),
                "issue": _clean_optional_str(item.get("issue")),
                "pages": _normalize_pages(_clean_optional_str(item.get("page") or item.get("pages"))),
                "publisher": _clean_optional_str(item.get("publisher")),
                "doi": doi,
                "arxiv_id": arxiv_id,
                "url": url,
                "tags": _parse_keywords(item.get("keyword") or item.get("keywords")),
                "files": [],
                "note": note,
            }
        )

    return results
