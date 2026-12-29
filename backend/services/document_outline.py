"""Sections of a document: where each one starts and ends, and which ones a question names.

The parsed text decides first, because its headings give exact positions. PDF bookmarks and the
contents of a web article only name pages, so they are used when the text has no numbered headings."""
from __future__ import annotations

import json
import re
from bisect import bisect_right
from dataclasses import dataclass
from typing import Sequence

from services.reference_parser import find_reference_start_page_index

MAX_OUTLINE_CHARS = 6_000


@dataclass(frozen=True)
class Section:
    number: str  # "2.2", "A.1", "II-B"; "" for a bookmark without a number
    title: str
    level: int
    start_page: int
    start: int  # position in the text of start_page
    end_page: int
    end: int  # position in the text of end_page


_ROMAN = r"(?:X{0,2}(?:IX|IV|V?I{1,3}|V)|X{1,2})"
_DECIMAL_RE = re.compile(r"^((?:\d{1,2}|[A-Z](?=\.\d))(?:\.\d{1,2}){0,3})\.?\s+(\S.*)$")
_ROMAN_RE = re.compile(rf"^({_ROMAN})\s?\.\s*(\S.*)$")
_LETTER_RE = re.compile(r"^([A-Z])\s?\.\s*(\S.*)$")
_APPENDIX_RE = re.compile(r"^(?:(?:appendix|부록|付録|附录)\s*([A-Z])\b[.:]?\s*(.*)|([A-Z])\.?\s+(\S.*))$", re.I)
_BACK_MATTER_RE = re.compile(r"^(?:references|bibliography|참고\s*문헌|参考文献|acknowledge?ments?)\s*:?$", re.I)
_NUMBER_ONLY_RE = re.compile(r"^(\d{1,2}(?:\.\d{1,2}){0,3}|[A-Z](?:\.\d{1,2}){0,2})\.?$")
_CONTENTS_PAGE_NUMBER_RE = re.compile(r"[\s.·…]+\d{1,4}$")
_LIST_GAP_LETTERS, _LIST_MIN_LINES = 150, 5
_APPENDIX_BASE = 1000  # appendix letters sort after every numbered section


def _roman_value(text: str) -> int:
    values = {"I": 1, "V": 5, "X": 10}
    return sum(-values[c] if values[c] < values[text[i + 1]] else values[c]
               for i, c in enumerate(text[:-1])) + values[text[-1]]


def _parts(number: str) -> tuple[int, ...]:
    return tuple(int(p) if p.isdigit() else _APPENDIX_BASE + ord(p) for p in number.split("."))


def _title(text: str, *, long_line: bool) -> str:
    """The heading text, or "" when the line reads like a sentence, a list item or table cells."""
    text = _CONTENTS_PAGE_NUMBER_RE.sub("", re.sub(r"\s+", " ", text)).strip()
    first = text.lstrip("\"'“‘`(")[:1]
    if not first.isalpha() or first.islower() or sum(c.isalpha() for c in text) < 3:
        return ""
    if len(text) > 120:
        # Some parsers join a run-in heading with the paragraph after it: "3.2 Setup. We train ...".
        return re.split(r"(?<=\w)[.:]\s", text, maxsplit=1)[0][:80].strip() if long_line else ""
    return "" if text.endswith((",", ";")) else text


def _headings(pages: Sequence[dict], reference_index: int | None) -> tuple[list[tuple], list[int], int]:
    """([(offset, parts, number, title)] in reading order, offsets of the back matter, total length)."""
    decimal, roman, appendix, back, split = [], [], [], [], []
    offset = 0
    chapter = 0
    letters, letters_before = 0, {}  # how much text stands before each line
    alone = None  # a number on a line of its own; the title may be the next line
    for index, page in enumerate(pages):
        after_references = reference_index is not None and index >= reference_index and bool(back)
        for line in str(page.get("text") or "").splitlines(keepends=True):
            clean = re.sub(r"[*#]+", "", line).strip()
            if alone and clean:
                if len(clean) <= 80 and (title := _title(clean, long_line=False)) and (
                        alone[1][0].isdigit() or after_references and "." not in title):
                    split.append((alone[0], _parts(alone[1]), alone[1], title))
                alone = None
            if match := _NUMBER_ONLY_RE.match(clean):
                alone = (offset, match.group(1))
            elif _BACK_MATTER_RE.match(clean):
                back.append(offset)
                after_references = reference_index is not None and index >= reference_index
            elif match := _DECIMAL_RE.match(clean):
                number = match.group(1)
                if title := _title(match.group(2), long_line="." in number):
                    decimal.append((offset, _parts(number), number, title))
            elif (match := _ROMAN_RE.match(clean)) and not back and (title := _title(match.group(2), long_line=False)) \
                    and _roman_value(match.group(1)) == chapter + 1:
                chapter += 1
                roman.append((offset, (chapter,), match.group(1), title))
            elif chapter and not back and (match := _LETTER_RE.match(clean)) and (title := _title(match.group(2), long_line=False)):
                roman.append((offset, (chapter, ord(match.group(1)) - 64), f"{roman_number(chapter)}-{match.group(1)}", title))
            elif match := _APPENDIX_RE.match(clean):
                named = bool(match.group(1))
                letter = (match.group(1) or match.group(3)).upper()
                title = _title(match.group(2) or match.group(4) or "", long_line=False)
                # Without the word "Appendix", "A Proofs" is a heading only behind the references, where
                # "A Vaswani. Attention is all you need" is an entry of the list.
                bare = after_references and title and clean[0].isupper() and not re.search(r"\.\s|,\s[A-Z]\b", title)
                if (named or bare) and len(clean) <= 120:
                    appendix.append((offset, _parts(letter), letter, title or clean))
            letters_before[offset] = letters
            letters += sum(c.isalpha() for c in clean)
            offset += len(line)
        offset += 1
    # A paper is numbered one way. Letters under a Roman chapter would collide with appendix letters.
    main = roman if chapter >= 2 and len(roman) > len({h[1] for h in decimal if len(h[1]) <= 2}) else decimal
    found = sorted(main + appendix)
    known = {h[1] for h in found}
    if main is decimal:  # numbers in figures and tables also stand alone, so these only fill gaps
        found = sorted(found + [h for h in split if h[1] not in known])
    return _without_lists(found, letters_before), back, offset


def _without_lists(headings: list[tuple], letters_before: dict[int, int]) -> list[tuple]:
    """Leave out contents pages and numbered lists: many numbered lines with no text between them."""
    kept, run = [], []
    for heading in [*headings, None]:
        if (heading and run and letters_before[heading[0]] - letters_before[run[-1][0]] <= _LIST_GAP_LETTERS
                and heading[1] not in {h[1] for h in run}):
            run.append(heading)
            continue
        if len(run) < _LIST_MIN_LINES:
            kept += run
        run = [heading]
    return kept


def roman_number(value: int) -> str:
    return "X" * (value // 10) + ("", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX")[value % 10]


def _next(parts: tuple[int, ...]) -> tuple[int, ...]:
    return parts[:-1] + (parts[-1] + 1,)


def _numbered_sections(headings: list[tuple], back: list[int], total: int) -> list[tuple]:
    """[(start, end, parts, number, title)]: one place for each number, and where it stops."""
    known = {h[1] for h in headings}
    # "50 A. Tavanaei et al.", "52 A. Tavanaei et al.": page numbers of a running header.
    numbers_of: dict[str, set] = {}
    for _, parts, _, title in headings:
        if len(parts) == 1:
            numbers_of.setdefault(title.casefold(), set()).add(parts)
    running = {parts for numbers in numbers_of.values() if len(numbers) > 1 for parts in numbers}

    def plausible(parts):
        last = parts[-1]
        return 0 not in parts and parts not in running and (last in (1, _APPENDIX_BASE + ord("A")) or any(
            parts[:-1] + (last + step,) in known for step in (-1, -2, 1)))

    places: dict[tuple, list[tuple]] = {}
    for heading in headings:
        if plausible(heading[1]):
            places.setdefault(heading[1], []).append(heading)

    def follower(parts, start, position):
        """Next heading at this level or above, read from `position(parts, start)`."""
        for depth in range(len(parts), 0, -1):
            found = position(_next(parts[:depth]), start)
            if found is not None:
                return found
        return None

    def first_after(parts, start):
        return next((h[0] for h in places.get(parts, ()) if h[0] > start), None)

    # Later numbers first, so that a section's children and followers are placed before it.
    chosen: dict[tuple, tuple] = {}
    for parts in sorted(places, reverse=True):
        candidates = places[parts]
        after = chosen.get(_next(parts))
        candidates = [h for h in candidates if after and h[0] < after[0]] or candidates
        child = chosen.get(parts + (1,))
        before_child = [h for h in candidates if child and h[0] < child[0]]
        # A list item or a contents line is followed at once by the next number; the real section is long.
        chosen[parts] = before_child[-1] if before_child else max(
            candidates, key=lambda h: (follower(parts, h[0], first_after) or total) - h[0])

    for parts in list(chosen):  # "1 Baseline" in a list or a figure, when the real heading 1 was not read
        after = chosen.get(_next(parts))
        if after and after[0] < chosen[parts][0]:
            del chosen[parts]

    def chosen_after(parts, start):
        return chosen[parts][0] if parts in chosen and chosen[parts][0] > start else None

    sections = []
    for parts, (start, _, number, title) in chosen.items():
        end = follower(parts, start, chosen_after)
        if end is None:
            end = min((h[0] for other, h in chosen.items()
                       if h[0] > start and other > parts and other[:len(parts)] != parts), default=total)
        end = min([end, *(position for position in back if position > start)])
        sections.append((start, end, parts, number, title))
    return sorted(sections)


def _bookmarks(source_path: str, content_kind: str) -> list[tuple[int, str, int]]:
    """[(level, title, page)] from the PDF or the saved web article."""
    try:
        if content_kind == "html_article":
            with open(source_path, encoding="utf-8") as handle:
                toc = json.load(handle).get("toc") or []
            return [(int(item.get("level") or 0), str(item.get("title") or ""), int(item.get("index") or 0))
                    for item in toc if not item.get("group")]
        import fitz
        with fitz.open(source_path) as pdf:
            return [(int(row[0]), str(row[1]), int(row[2])) for row in pdf.get_toc(simple=True)]
    except Exception:  # a missing or damaged file only means there is no outline
        return []


_BOOKMARK_NUMBER_RE = re.compile(rf"^((?:\d{{1,2}}|[A-Z])(?:\.\d{{1,2}})*|{_ROMAN}(?:-[A-Z])?)[.:]?\s+(?=\S)")


def _bookmark_sections(pages: Sequence[dict], source_path: str, content_kind: str) -> list[Section]:
    lengths = {int(page.get("page_num") or 0): len(str(page.get("text") or "")) for page in pages}
    last = max(lengths)
    rows = [(level, re.sub(r"\s+", " ", title).strip(), page)
            for level, title, page in _bookmarks(source_path, content_kind) if title.strip() and page in lengths]
    top = min((level for level, _, _ in rows), default=0)
    sections = []
    for index, (level, title, page) in enumerate(rows):
        # Bookmarks give only the page, so the page where the next section starts may still belong to this one.
        end = next((other for other_level, _, other in rows[index + 1:] if other_level <= level and other >= page), last)
        match = _BOOKMARK_NUMBER_RE.match(title)
        sections.append(Section(match.group(1) if match else "", title[match.end():] if match else title,
                                level - top + 1, page, 0, end, lengths[end]))
    return sections


def document_outline(pages: Sequence[dict], source_path: str = "", content_kind: str = "pdf") -> list[Section]:
    pages = [page for page in pages if int(page.get("page_num") or 0) > 0]
    if not pages:
        return []
    texts = [str(page.get("text") or "") for page in pages]
    found = _numbered_sections(*_headings(pages, find_reference_start_page_index(list(pages))))
    if len(found) < 2:
        return _bookmark_sections(pages, source_path, content_kind) if source_path else []

    starts, position = [], 0
    for text in texts:
        starts.append(position)
        position += len(text) + 1

    def place(offset: int) -> tuple[int, int]:
        index = bisect_right(starts, offset) - 1
        return index, min(offset - starts[index], len(texts[index]))

    sections = []
    for start, end, parts, number, title in found:
        start_index, start_in_page = place(start)
        end_index, end_in_page = place(end)
        # The next heading opens the page (a running header may stand above it): nothing of this section is there.
        if end_index > start_index and len(texts[end_index][:end_in_page].strip()) < 80:
            end_index -= 1
            end_in_page = len(texts[end_index])
        sections.append(Section(number, title, len(parts), int(pages[start_index]["page_num"]), start_in_page,
                                int(pages[end_index]["page_num"]), end_in_page))
    return sections


def format_outline(sections: Sequence[Section], limit: int = MAX_OUTLINE_CHARS) -> str:
    """One line per section. The deepest levels are left out until it fits."""
    text = ""
    for depth in range(max((s.level for s in sections), default=0), 0, -1):
        text = "\n".join(
            f"{'  ' * (s.level - 1)}{f'{s.number} {s.title}'.strip()[:100]} "
            f"(p.{s.start_page}{f'-{s.end_page}' if s.end_page > s.start_page else ''})"
            for s in sections if s.level <= depth)
        if len(text) <= limit:
            return text
    return text[:limit].rpartition("\n")[0]


_SECTION_WORD = r"(?:sections?|sec\.?|§+|섹션|절|부록|appendix|appendices|第|節|节|附录|付録)"
_NUMBER_RE = re.compile(rf"(?<![A-Za-z\d_.\-–])({_ROMAN}(?:[-.][A-Z])?|(?:\d{{1,2}}|[A-Z])(?:\.\d{{1,2}}){{0,3}})(?![A-Za-z\d]|[.\-]\d)")
_WORD_BEFORE_RE = re.compile(rf"{_SECTION_WORD}\s*$", re.I)
_WORD_AFTER_RE = re.compile(r"\s*(?:절|섹션|節|节|sections?\b)", re.I)
_LIST_BEFORE_RE = re.compile(r"^\s*(?:,|、|&|and|or|와|과|및|랑|이랑|하고|그리고|to|~|-|–|と|和|절|節|节|\s)+\s*$", re.I)
_OTHER_NUMBER_BEFORE_RE = re.compile(
    r"(?:fig(?:ure)?s?|tab(?:le)?s?|eqs?|equations?|alg(?:orithm)?s?|theorem|lemma|그림|도표|표|식|수식|알고리즘|정리|"
    r"페이지|pages?|pp?|versions?|ver|v|버전|図|表|式|图|版本|バージョン)[\s.]*\(?$", re.I)
_UNIT_AFTER_RE = re.compile(r"\s*(?:%|퍼센트|배|점|페이지|쪽|번|개|명|년|월|일|초|분|시간|장|×|x\b|times\b|pages?\b|points?\b|[KMGTBkmgt]\b)")
# "Llama 3.1" is a name, "Explain 3.1" is a question about a section.
_NAME_BEFORE_RE = re.compile(
    r"\b(?!(?:Explain|Summari[sz]e|Describe|Compare|Discuss|Translate|Read|See|In|About|And|What|Why|How|Is|Does)\b)"
    r"[A-Z][A-Za-z]+\s+$")
_PART_WORD_RE = re.compile(r"\s*(?:절|섹션|부분|파트|節|节|部分|sections?\b|part\b)", re.I)


_THIS_SECTION_RE = re.compile(
    r"(?:이|현재|지금|해당|이번)\s*(?:섹션|절(?![차대반])|챕터|소절)|\b(?:this|the current|current)\s+(?:sub)?section\b"
    r"|(?:この|現在の|今の)\s*(?:セクション|節)|(?:这一?|本|当前)\s*(?:小?节|章节|部分)", re.I)


def _sections_on_page(sections: Sequence[Section], page: int) -> list[Section]:
    """The innermost sections with text on the page."""
    here = [s for s in sections if s.start_page <= page <= s.end_page]
    return [s for i, s in enumerate(here) if not (i + 1 < len(here) and here[i + 1].level > s.level)]


def _number_key(number: str) -> str:
    return number.replace("-", ".").upper()


def sections_in_question(question: str, sections: Sequence[Section], current_page: int | None = None) -> list[Section]:
    """Sections the question clearly names, by number or by title. "This section" means the ones on
    the page on screen. Anything unclear is left to the model, which sees the outline and can ask for
    pages (services.page_reading)."""
    text = str(question or "")
    by_number = {_number_key(s.number): s for s in reversed(sections) if s.number}
    found: dict[int, Section] = {}
    previous_end = None
    for match in _NUMBER_RE.finditer(text):
        before, after = text[:match.start()], text[match.end():]
        section = by_number.get(_number_key(match.group(1)))
        listed = previous_end is not None and bool(_LIST_BEFORE_RE.match(text[previous_end:match.start()]))
        named = bool(_WORD_BEFORE_RE.search(before) or _WORD_AFTER_RE.match(after)) or listed
        plain = "." in match.group(1) or "-" in match.group(1)
        other = _OTHER_NUMBER_BEFORE_RE.search(before) or _UNIT_AFTER_RE.match(after) or (
            _NAME_BEFORE_RE.search(before) and not _WORD_BEFORE_RE.search(before))
        if section and (named or plain and not other) and not (listed and _UNIT_AFTER_RE.match(after)):
            found[match.start()] = section
            previous_end = match.end()
    folded = text.casefold()
    for section in sections:
        title = section.title.casefold()
        position = folded.find(title) if len(title) >= 4 else -1
        # A one-word title such as "Results" is also an ordinary word.
        if position >= 0 and (" " in title or _PART_WORD_RE.match(folded[position + len(title):])):
            found.setdefault(position, section)
    if not found and current_page and _THIS_SECTION_RE.search(text):
        return _sections_on_page(sections, current_page)
    return list(dict.fromkeys(found[position] for position in sorted(found)))
