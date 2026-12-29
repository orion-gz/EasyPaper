"""Find in-text citations and the reference keys they point at.

frontend/src/citationMarkers.js applies the same rules to the rendered page.
Both are tested against backend/tests/fixtures/citation_cases.json.
"""
import re
import unicodedata
from collections.abc import Iterator, Mapping
from typing import Literal

CitationStyle = Literal['bracket', 'superscript', 'author-year']

_DASH = r'[-–—‑−~∼〜]'

# Chinese and Japanese papers print "［１，３－５］", too.
HALF_WIDTH = {code: code - 0xFEE0 for code in range(0xFF01, 0xFF5F)}

# "12", "BCV13", and "van der Maaten 08" or "奥村12" of Japanese journals
LABEL = r"(?:\d{1,3}|[A-Za-z]{1,6}\+?\d{2,4}[a-z]?|[^\W\d_](?:[^\W\d_]|[\s.'’‑-]){0,40}\d{2}[a-z]?)"
_ITEM = rf'(?:\d{{1,3}}\s*{_DASH}\s*\d{{1,3}}|{LABEL})'
# The optional tail joins ranges printed as two brackets: [3]–[6].
_BRACKET = re.compile(
    rf'\[\s*({_ITEM}(?:\s*[,;]\s*{_ITEM})*)\s*\](?:\s*{_DASH}\s*\[\s*(\d{{1,3}})\s*\])?')

# ponytail: plain text has no font size, so "conv1" also looks like a superscript here. Only
# documents whose bibliography matches this style use it, and the viewer checks the glyph size.
_NO_CITATION = ''.join(rf'(?<!{word})' for word in (r'Fig\.', r'Figs\.', r'Eq\.', r'Eqs\.', r'Sec\.', r'Tab\.', r'Ref\.', r'No\.', '식', '그림', '표', '[式図表]'))
_SUPERSCRIPT = re.compile(
    r'(?:(?<=[a-z]{2})|(?<=[)\]”’"])|(?<=[^\d\s][.,;:]))' + _NO_CITATION +
    rf'(\d{{1,3}}(?:(?:,|{_DASH})\d{{1,3}})*)(?=[\s.,;:)\]]|$)'
    # Korean and Japanese journals raise "(1)", "(4~6)" or "1),2)".
    r'|(?:(?<=[a-z]{2})|(?<=[가-힣\u3041-\u30ff\u3400-\u9fff”’"])|(?<=[^\d\s][.,;:]))' + _NO_CITATION +
    rf'(\(?\d{{1,3}}\)?(?:(?:,\s?|{_DASH})\(?\d{{1,3}}\)?)*(?<=\)))')

# PDFs often keep an accent as its own character next to the letter: "Aky¨urek".
_ACCENTS = '¨´`ˇ˜¸ˆ˚˘˙˝˛̀-ͯ'
_UPPER = 'A-Z' + ''.join(chr(code) for code in range(0xC0, 0x250) if chr(code).isupper())
# Python counts two of them as letters. They must fit only one side of "letter or accent" inside a
# repetition, or a run of them takes exponential time.
_MARKS = _ACCENTS.replace('ˇ', '').replace('ˆ', '')
SURNAME = rf"(?:[{_ACCENTS}]\s?)?[{_UPPER}](?:[^\W\d_]|[{_MARKS}'’‑\xad-])+"
PARTICLES = r'(?:(?:van|von|der|den|de|del|della|di|da|dos|du|la|le|ten|ter|el|al|bin|ibn)\s+)*'
# Co-authors may have a two-word surname: "Felleman and Van Essen 1991".
_NAME = rf'{PARTICLES}{SURNAME}(?:\s+{SURNAME})?'
_YEAR = r'(?:19|20)\d{2}'
_YEARS = (rf'{_YEAR}(?:[a-z](?:\s*,\s*[a-z]\b)+|[a-z]?\b)'
          rf'(?:\s*(?:,|and|&)\s*{_YEAR}[a-z]?\b)*')
_ET_AL = r'\s+et\s+al\b\.?'
_LAST_AUTHOR = rf',?\s+(?:and|&)\s+(?:{PARTICLES}{SURNAME}{_ET_AL}|{_NAME})'  # "Fridovich-Keil and Yu et al."
_MORE_AUTHORS = rf'(?:\s*,\s+(?:[{_UPPER}]\.\s*)*{_NAME}){{1,20}}'

_PARENTHETICAL = re.compile(rf'[(\[]([^()\[\]]*\b{_YEAR}[^()\[\]]*)[)\]]')
# Inside parentheses the names may stand right before the year without "et al." or "and".
_INNER = re.compile(rf'{PARTICLES}({SURNAME})'
                    rf'(?:,?{_ET_AL}|{_MORE_AUTHORS}(?:{_LAST_AUTHOR}|,{_ET_AL})|{_LAST_AUTHOR})?,?\s+({_YEARS})')
_CLAUSE_START = re.compile(rf'\s*{PARTICLES}({SURNAME})')
_FIRST_YEARS = re.compile(rf'\b({_YEARS})')
# In running text a bare "June 2026" is a date, so a joined author or a parenthesis is required.
_NARRATIVE = [re.compile(rf"\b{PARTICLES}({SURNAME}){rest}\s*({_YEARS})") for rest in (
    rf"(?:(?:,?{_ET_AL}|{_LAST_AUTHOR})(?:['’]s)?,?\s*[(\[]?|(?:['’]s)?\s*[(\[])",
    rf"{_MORE_AUTHORS}(?:{_LAST_AUTHOR}|,{_ET_AL})(?:['’]s)?,?\s*[(\[]?",
)]


def author_year_key(surname: str, year: str = '') -> str:
    """One spelling for every way an accented surname survives PDF extraction."""
    plain = unicodedata.normalize('NFKD', surname).replace('’', "'").replace('‑', '-')
    plain = ''.join(char for char in plain if char.isalpha() or char in "-'")
    return re.sub(r"'s$", '', plain).strip("-'").lower() + year  # "Smith's (2020)"


def key_forms(key: str) -> list[str]:
    """"gu+goel2022a" also finds an entry stored as "gu+goel2022", "gu2022a" or "gu2022"."""
    short = re.sub(r'\+\D+(?=\d{4})', '', key)
    return [form for name in (key, short) for form in (name, re.sub(r'(?<=\d{4})[a-z]$', '', name))]


def resolve_key(key: str, references: Mapping[str, str]) -> str | None:
    forms = key_forms(key)
    known = next((form for form in forms if form in references), None)
    if known or key.isdigit():
        return known
    # A line end can add a hyphen or a space to a name or take one away: "Le-Cun", "BenHamu".
    bare = {re.sub(r'[-\s]', '', form) for form in forms}
    return next((entry for entry in references if re.sub(r'[-\s]', '', entry) in bare), None)


def _number_keys(items: str) -> list[str]:
    keys = []
    for item in re.split(r'\s*[,;]\s*', items):
        span = re.fullmatch(rf'(\d{{1,3}})\s*{_DASH}\s*(\d{{1,3}})', item)
        if span:
            start, end = map(int, span.groups())
            if 0 <= end - start <= 50:
                keys.extend(str(number) for number in range(start, end + 1))
        else:
            keys.append(item)
    return keys


def _year_keys(surname: str, others: str, years: str) -> list[str]:
    """`others` is the text between the first surname and the year; its first name joins the key."""
    second = re.search(SURNAME, others)
    names = author_year_key(surname) + (f'+{author_year_key(second[0])}' if second else '')
    keys, base = [], ''
    for year, suffix, letter in re.findall(rf'({_YEAR})([a-z]?)|\b([a-z])\b', years):
        base = year or base
        keys.append(names + base + (suffix or letter))
    return keys


def _join_broken_names(text: str) -> str:
    """Read a name broken at the end of a line, "Schul- man", as one word. The length stays the same."""
    return re.sub(r'-(\s+)(?=([^\W\d_]))', lambda m: ('\xad' if m[2].islower() else '-') + '\xad' * len(m[1]), text)


def _author_year_matches(text):
    text, taken = _join_broken_names(text), []
    for match in _PARENTHETICAL.finditer(text):
        keys = []
        for clause in match[1].split(';'):
            mentions = [(m[1], clause[m.end(1):m.start(2)], m[2]) for m in _INNER.finditer(clause)]
            if not mentions:  # "(Smith, J., 2020)" or a note between the name and the year
                author, years = _CLAUSE_START.match(clause), _FIRST_YEARS.search(clause)
                mentions = [(author[1], '', years[1])] if author and years else []
            for mention in mentions:
                keys.extend(_year_keys(*mention))
        if keys:
            taken.append((match.start(), match.end()))
            yield match.start(), match.end(), keys
    for pattern in _NARRATIVE:
        position = 0
        while match := pattern.search(text, position):
            # The list is read again without its first name, which may be no author: "However, Li, Wu, and Xu (2020)".
            position = text.find(',', match.start(), match.end()) + 1 or match.end()
            if any(start <= match.start() < end for start, end in taken):
                continue
            end = match.end() + (text[match.end():match.end() + 1] in (')', ']'))
            yield match.start(), end, _year_keys(match[1], text[match.end(1):match.start(2)], match[2])


def citation_matches(text: str, style: CitationStyle | None = None) -> Iterator[tuple[int, int, list[str]]]:
    """Yield (start, end, keys). Keys are candidates: callers keep those their bibliography has.

    Without a style, bracket and author-year forms are both read. Superscripts are only read on
    request, because bare digits after a word are usually not citations.
    """
    text = text.translate(HALF_WIDTH)
    if style in (None, 'bracket'):
        for match in _BRACKET.finditer(text):
            keys = _number_keys(match[1])
            if match[2] and keys and keys[-1].isdigit():
                keys.extend(_number_keys(f'{keys[-1]}-{match[2]}')[1:])
            yield match.start(), match.end(), keys
    if style == 'superscript':
        for match in _SUPERSCRIPT.finditer(text):
            yield match.start(), match.end(), _number_keys(re.sub(r'[()]', '', match[0]))
    if style in (None, 'author-year'):
        yield from _author_year_matches(text)


def known_citations(text: str, style: CitationStyle | None, references: Mapping[str, str]
                    ) -> Iterator[tuple[int, int, list[str], bool]]:
    """Yield (start, end, entries, whether it names several works) for what the bibliography has, in reading order.

    "However, Tavanaei, Masquelier, and Maida (2018)" has several readings. The longest with an entry counts.
    """
    last_end = 0
    for start, end, cited in sorted(citation_matches(text, style)):
        entries = list(dict.fromkeys(filter(None, (resolve_key(key, references) for key in cited))))
        if entries and start >= last_end:
            last_end = end
            yield start, end, entries, len(cited) > 1
