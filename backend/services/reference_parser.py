"""
논문 원문 텍스트에서 References/참고문헌 섹션을 찾아 항목별로 파싱하는
순수 텍스트 처리 로직 (네트워크 호출 없음).

목록의 서식은 논문마다 다르고 겉모습만으로는 구분하기 어렵다. 그래서 parse_references는
가능한 해석(대괄호 번호, 평문 번호, 성이 먼저인 저자-연도, 이름이 먼저인 저자-연도,
저자 바로 뒤에 연도가 오는 형식)을 모두 만들어 보고, 본문에 실제로 나오는 인용 표기와
가장 많이 맞는 해석을 고른다. 저자-연도 항목의 키는 "첫 저자 성 + 연도"이며
(예: "vaswani2017") services/citation_matching.py의 author_year_key가 만든다.

대괄호 스타일은 순수 숫자(`[12]`)뿐 아니라 alpha 스타일 BibTeX가 흔히 쓰는
"저자 이니셜+연도" 키워드 키(`[BCV13]`, `[LBH+15]`, `[Dev86]` 등)도 그대로
키로 인정한다.

번호형(대괄호/평문) 항목 경계는 줄바꿈이 아니라 "항목 시작 표기" 자체를
전체 텍스트에서 직접 찾아 판정한다(아래 _extract_marker_entries 참고) -
2단 레이아웃 논문에서 실제로 관찰된 문제: pdf_parser.py의 블록 추출 결과가
참고문헌 항목 경계와 줄바꿈이 전혀 일치하지 않는 경우가 흔하다(항목 하나가
줄바꿈으로 쪼개지거나, 서로 다른 두 항목이 줄바꿈 없이 한 줄에 붙어버림).
"""

import json
import re
from bisect import bisect_right
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from itertools import accumulate, islice
from typing import Dict, List, Optional

from services.citation_matching import (
    _ACCENTS, _MARKS, _UPPER, HALF_WIDTH, LABEL, PARTICLES, SURNAME, CitationStyle, author_year_key, citation_matches, key_forms,
    resolve_key,
)
from services.pdf_parser import _INDENT_SENTINEL

# 헤더 단어의 글자 사이에 공백을 허용한다 - 드롭캡(첫 글자만 별도 폰트/굵기)
# 렌더링 시 "**R** **EFERENCES**"처럼 글자 사이에 공백이 끼어드는 경우까지
# 대응하기 위함이다(별표는 별도로 먼저 제거).
_HEADER_PREFIX_RE = re.compile(
    r"^\W*(?:r\s*e\s*f\s*e\s*r\s*e\s*n\s*c\s*e\s*s|b\s*i\s*b\s*l\s*i\s*o\s*g\s*r\s*a\s*p\s*h\s*y|"
    r"literature\s+cited|참\s*고\s*문\s*헌|[参參]\s*考\s*文\s*[献獻]|引\s*用\s*文\s*献)\b",
    re.IGNORECASE,
)
# 대괄호 키는 순수 숫자([12]) 또는 "저자 이니셜+연도" 꼴([BCV13], [Dev86],
# [LBH+15], [Lei 16], [奥村12])만 인정하고, 숫자가 전혀 없는 순수 알파벳 키는 거부한다 -
# 참고문헌 항목 안에는 "... 2021. [Online]. Available: ..." 처럼 서지
# 매체를 나타내는 대괄호 표기([Online], [Internet], [Software] 등)가 실제로
# 흔히 등장하는데, 이런 단어들이 새 항목의 시작으로 오인되면 그 뒤 진짜
# 항목들이 전부 직전 항목에 잘못 흡수되어 버린다.
_BRACKET_ENTRY_RE = re.compile(rf"^\s*\[({LABEL})\]\s*(.+)")
_PLAIN_NUMBERED_ENTRY_RE = re.compile(r"^\s*(\d{1,3})[.)]\s+(.+)")

# 아래 두 정규식은 줄 시작(^)에 앵커하지 않고 텍스트 전체에서 "항목이 시작하는
# 지점" 자체를 찾는 데 쓴다(_extract_marker_entries) - 매치와 매치 사이 구간을
# 그대로 항목 텍스트로 잘라내므로, 항목 중간에 줄바꿈이 끼어 있든 두 항목이
# 줄바꿈 없이 붙어 있든 항목 경계를 정확히 잡아낼 수 있다.
_BRACKET_MARKER_RE = re.compile(rf"\[({LABEL})\]")
# 평문 번호형은 대괄호보다 오탐 위험이 크다(항목 안에 흔한 "vol. 12," 같은
# 숫자+마침표와 구분이 안 됨) - 뒤에 대문자/한글이 바로 이어질 때만 후보로
# 인정하고, _extract_marker_entries에서 1부터 정확히 연속되는 번호만 채택해
# 우연히 일치하는 페이지/연도 숫자를 걸러낸다.
# "Šali", "van der Maaten"와 "wwPDB"로 시작하는 항목도 있고, 번호를 "(1)"로 쓰는 학회지도 있다.
_PLAIN_NUMBERED_MARKER_RE = re.compile(
    rf"(?:^|\s)\(?(\d{{1,3}})[.)]\s+(?={PARTICLES}[{_UPPER}가-힣]|[a-z]{{1,4}}[A-Z])")

# References 섹션 뒤에 곧바로 이어지는 Appendix나 저자 소개 표제 - 표제만 딱 담긴 줄에만
# 일치하도록(문장 중간의 "see Appendix B" 같은 언급과 구분) 줄 전체를 앵커링한다.
_APPENDIX_HEADER_RE = re.compile(
    r"^(?:appendix|supplementary material|supplemental material)(?:\s+[A-Z0-9]{1,3})?\.?$"
    r"|^\W*(?:(?:付\s*録|附\s*[录錄]|부\s*록)(?:[\s-]*[A-Z0-9]{1,3})?(?:[:.\s].{1,40})?|著\s*者\s*紹\s*介|作者[简簡]介|저\s*자\s*소\s*개)\W*$",
    re.IGNORECASE,
)

# "**A** **Data and prompts**", "**A. Experimental Details**"처럼 Appendix라는 말 없이 문자로만
# 시작하는 부록. 참고문헌 안에서만 확인하며, 본문의 "A ..." 제목과 섞이지 않게 굵은 줄 전체만 인정한다.
_LETTERED_APPENDIX_RE = re.compile(r"^\*\*A[.:]?(?:\*\*\s+\*\*|\s+)[A-Z].*\*\*$")

# (Author, Year) 스타일 항목의 시작 판별용 - "Surname, Initial..." 형태로
# 시작하는 구간을 새 항목의 시작으로 본다. 실제로 참고문헌 항목인지는 flush
# 시점에 텍스트 전체에서 연도가 발견되는지로 한 번 더 검증한다(오탐 방지).
#
# 첫 저자가 "Inception Labs," "Google DeepMind," 처럼 여러 단어로 된 기관명인
# 경우도 있어("Inception Labs, Khanna, S., ..." - 실제로 관찰된 문서), 성 뒤에
# 공백으로 이어지는 대문자 단어를 추가로 몇 개 더 허용한다. 키(=프론트엔드
# main.js의 extractAuthorYearClauses와 맞춰야 하는 부분)는 항상 첫 단어만
# 쓰므로 캡처 그룹은 첫 단어에만 건다.
#
# 다만 이 다중 단어 허용은 "In NeurIPS, 2020." "In ICML, 2015." 같은 학회명
# 인용구(항목 안의 문장이지 새 항목이 아님)까지 오탐하게 만든다 - "In"과
# "NeurIPS"가 둘 다 대문자로 시작해 SURNAME_SRC에 그대로 걸림. 실제 저자
# 목록은 콤마 뒤에 보통 이니셜("S.", "J. C.")이나 또 다른 저자 성이 이어지고
# 곧바로 4자리 숫자가 오지 않는 반면, 학회명 인용구는 콤마 뒤에 곧장 연도가
# 온다는 차이가 있어, 콤마 뒤에 이름이 이어질 때만 항목 시작으로 인정한다. "Below, we
# provide ..." 같은 부록의 문장도 같은 이유로 걸러진다(그 대가로 저자 이니셜 없이 "Google, 2023."처럼 곧장 연도가 오는
# 극히 드문 기관 저자 항목은 놓칠 수 있음).
_AUTHOR_YEAR_SURNAME_WORD_SRC = rf"[{_UPPER}](?:[^\W\d_]|[{_MARKS}'’‑-])*"  # "Cireşan", "O’Connor", "Marˆcelja"
_AUTHOR_YEAR_SURNAME_SRC = (
    "(" + _AUTHOR_YEAR_SURNAME_WORD_SRC + ")"
    r"(?:\s" + PARTICLES + _AUTHOR_YEAR_SURNAME_WORD_SRC + r")*"  # "Van der Maaten"
)
_AUTHOR_YEAR_SURNAME_END_SRC = rf",\s(?=[{_UPPER}{_ACCENTS}]|et\s|and\s|van\s|von\s|de\s|der\s)"
# 항목 경계 자체를 텍스트 전체에서 찾을 때 쓴다(_parse_author_year_entries 참고) -
# 문장 경계(마침표/느낌표/물음표 + 공백) 또는 텍스트 시작 바로 뒤에 "Surname,"
# 패턴이 오는 지점을 새 항목의 시작으로 본다. 항목 안의 공저자 나열은 보통
# 세미콜론이나 "&"로 구분되고 성 뒤에 곧바로 마침표+공백이 오는 경우가 거의
# 없어(이니셜 뒤에는 대개 쉼표나 세미콜론이 옴) 오탐 위험이 낮다.
#
# 일부 논문(backref 패키지 사용)은 각 항목 끝에 "이 문헌이 인용된 페이지 번호"
# 목록을 덧붙인다(예: "... 2023. 1" 또는 "... 2025. 8, 9, 10") - 이 숫자
# 목록이 마침표와 다음 항목의 "Surname," 사이에 끼어들면 경계를 못 찾고 다음
# 수십 개 항목 전체가 앞 항목 하나에 뭉쳐 흡수돼버리는 문제가 실제로 관찰됨.
# 마침표 뒤에 그런 숫자 목록이 있으면 건너뛰고 그 다음에서 Surname을 찾는다.
_AUTHOR_YEAR_CITED_PAGES_SRC = r"\d{1,4}(?:,\s*\d{1,4})*\s+"
# 출판사와 문장 첫머리는 저자 이름과 모양이 같지만 항목의 시작이 아니다.
_NOT_AUTHOR_SRC = (
    r"(?!(?:Curran|Springer|Elsevier|Association|Proceedings|Cambridge|Oxford|MIT Press|Morgan Kaufmann|"
    r"Academic Press|Accessed|Available|Retrieved|In)\b)"
)
_SURNAME_FIRST_SRC = _NOT_AUTHOR_SRC + PARTICLES + _AUTHOR_YEAR_SURNAME_SRC
_AUTHOR_YEAR_ENTRY_START_RE = re.compile(r"^\s*" + _SURNAME_FIRST_SRC + _AUTHOR_YEAR_SURNAME_END_SRC)
_SURNAME_FIRST_BOUNDARY_RE = re.compile(
    r"(?:(?:^|[.!?]\s+(?:" + _AUTHOR_YEAR_CITED_PAGES_SRC + r")?)"
    r"(?=" + _SURNAME_FIRST_SRC + _AUTHOR_YEAR_SURNAME_END_SRC + r")"
    # 앞 항목이 URL처럼 마침표 없이 끝나면 문단 경계에 기댄다. 줄이 바뀐 제목과 구분하려고
    # 쉼표 뒤가 대문자일 때만 인정한다.
    r"|(?<![,&])\n(?=" + _SURNAME_FIRST_SRC + r",\s[" + _UPPER + r"]))"
)

# "DeepMind. Gemini Diffusion, 2025."에는 저자임을 알려 줄 쉼표도 이니셜도 없다. 제목의 문장과 모양이
# 같으므로 본문이 인용한 기관일 때만 항목의 시작으로 본다(_split_organisations).
_ORGANISATION_RE = re.compile(
    rf"(?:^|(?<=[.!?,\d])\s)(?={_NOT_AUTHOR_SRC}{SURNAME}(?:\s(?:and\s)?{SURNAME}){{0,3}}\.\s)"
)

# 이름이 성보다 먼저 오는 목록: "Josh Achiam, Steven Adler, et al. Gpt-4 technical report. 2023."
_INITIALS_SRC = rf"[{_UPPER}]\.(?:-?[{_UPPER}]\.)*"
_GIVEN_SRC = rf"(?:{_INITIALS_SRC}|[{_UPPER}](?:[^\W_]|[{_MARKS}'’‑-])*)"
_PERSON_SRC = rf"(?:{_GIVEN_SRC}\s+){{1,4}}{PARTICLES}{SURNAME}"
_GIVEN_FIRST_BOUNDARY_RE = re.compile(
    r"(?:\A|(?<![,&])\n|(?<=\d\.)\s|(?<=\d[a-z]\.)\s|(?<=[)\]]\.)\s)"
    rf"(?={_NOT_AUTHOR_SRC}{_PERSON_SRC}"
    rf"(?:,\s+(?:{_PERSON_SRC}|et\s+al|and\s)|\s+(?:and|&)\s+{_PERSON_SRC}|\s+et\s+al\b|\.\s+[{_UPPER}\d“\"]))"
)
# 저자 바로 뒤에 연도가 오는 목록: "Anthropic. 2026. Claude ...", "Todd JT, Petrov AA. 2022. ..."
# 저자 이름만 이어지다가 ". 2026."을 만나는 구간이므로 항목이 한 줄에 붙어 있어도 시작점을 알 수 있다.
_AUTHOR_TOKEN_SRC = (
    rf"(?:{_INITIALS_SRC}|{SURNAME}|[{_UPPER}]\b|van|von|der|den|de|del|della|di|da|dos|du|la|le|ten|ter|el|al|bin|ibn"
    r"|and|&|et\s+al)"
)
_YEAR_AFTER_AUTHORS_BOUNDARY_RE = re.compile(
    rf"(?:^|(?<=\s))(?P<entry>{_NOT_AUTHOR_SRC}{PARTICLES}(?:{SURNAME}|{_INITIALS_SRC})"
    rf"(?:[,;]?\s+{_AUTHOR_TOKEN_SRC}){{0,400}})\.?\s+(?<=\.\s)(?:19|20)\d{{2}}[a-z]?\.\s"
)

# 연도는 APA류처럼 괄호로 싸인 경우("(2020)")뿐 아니라, AAAI/IJCAI류처럼
# 저자 목록 바로 뒤에 괄호 없이 오는 경우("... 2020. Title...")도 지원한다.
_YEAR_RE = re.compile(r"\(((?:19|20)\d{2}[a-z]?)\)|(?<!\d)((?:19|20)\d{2}[a-z]?)\.(?=\s|$)")
_ANY_YEAR_RE = re.compile(r"(?<![\d.:/])((?:19|20)\d{2}[a-z]?)\b(?!\.\d)")

# ICLR 심사용 원고의 줄 번호("**542** **543**"). 굵은 권 번호("**402**, 176")를 지우지 않도록
# 여러 개가 이어지거나 줄 전체가 번호일 때만 지운다.
_LINE_NUMBERS_RE = re.compile(r"(?:\*\*\d{3}\*\*\s*){2,}|^[ \t]*\*\*\d{3}\*\*[ \t]*$", re.MULTILINE)

_MAX_ENTRY_LENGTH = 500


def _match_section_header_prefix(line: str) -> Optional[str]:
    """줄이 References/Bibliography/참고문헌 헤더로 시작하면 그 뒤에 남는
    텍스트를 반환하고, 헤더로 시작하지 않으면 None을 반환합니다.

    일부 논문(특히 Nature류)은 헤더 다음에 개행 없이 바로 첫 항목이 이어져
    "**References** 48. Haist, F. ..."처럼 한 줄에 같이 붙어 나온다. 이
    경우 남는 텍스트("48. Haist, F. ...")가 실제로 참고문헌 항목의 시작처럼
    보일 때만 헤더로 인정한다 - 그냥 "References"로 시작하는 일반 문장을
    섹션 시작으로 오인하지 않기 위함이다. 헤더만 있고 뒤에 아무것도 없는
    깔끔한 줄은 그대로 빈 문자열을 반환한다.
    """
    no_asterisks = re.sub(r"\*+", "", line)
    m = _HEADER_PREFIX_RE.match(no_asterisks)
    if not m:
        return None

    remainder = no_asterisks[m.end():].strip()
    if not re.search(r"\w", remainder):  # "References:", "♢参 考 文 献♢"
        return ""
    if re.match(r"\W", remainder) and _HEADER_PREFIX_RE.match(remainder):  # "参考文献(References)"
        return _match_section_header_prefix(remainder)
    if (_BRACKET_ENTRY_RE.match(remainder) or _PLAIN_NUMBERED_ENTRY_RE.match(remainder)
            or _AUTHOR_YEAR_ENTRY_START_RE.match(remainder)):
        return remainder
    return None


def find_reference_start_page_index(pages: List[dict]) -> Optional[int]:
    """참고문헌 섹션이 시작하는 페이지의 0-based 인덱스를 찾습니다. 끝
    페이지부터 거꾸로 스캔해 실제 섹션 헤더(본문 중 우연히 "References"라는
    단어가 언급된 경우가 아니라 섹션 자체의 시작)를 찾습니다 - 결론 뒤에
    참고문헌이 오는 일반적인 논문 구조를 전제로, 뒤에서부터 찾는 편이 앞에서
    찾는 것보다 본문 중 언급과의 오탐이 적습니다. 찾지 못하면 None을
    반환합니다. extract_reference_list와 services.library.get_reference_start_page
    (읽은 페이지 수 계산에서 참고문헌 페이지를 제외하는 데 사용) 양쪽에서
    공유합니다."""
    for i in range(len(pages) - 1, -1, -1):
        text = pages[i].get("text", "") or ""
        if any(_match_section_header_prefix(line) is not None for line in text.split("\n")):
            return i
    return None


# Lines that stand for the missing heading and the end of a bibliography without one.
_LIST_START, _LIST_END = '\ue000', '\ue001'

# These are heading matches, not keyword searches inside ordinary sentences.
_SECTION_HEADINGS = {
    'intro_related': r'introduction|related work|background|서론|관련 연구|배경',
    'method': r'methods?|methodology|approach|materials and methods|proposed method|model architecture|training|optimization|방법|방법론|모델 구조|학습',
    'results': r'results?|experiments?|experimental setup|evaluation|실험|결과|실험 결과',
    'conclusion': r'conclusions?|discussion|limitations?|discussion and conclusions?|결론|논의|한계',
}
_SECTION_PATTERNS = {
    section: re.compile(rf'(?:{headings})(?:\s*[:–—-]\s*.+)?', re.IGNORECASE)
    for section, headings in _SECTION_HEADINGS.items()
}
# A wrapped title can leave "Training" or "Evaluation" alone on a line of the bibliography, so only
# the headings that journals really print after a reference list bring the body back.
_BODY_RESUMES_RE = re.compile(
    r'(?:online |materials and )?methods?|methodology|results?|conclusions?|discussion|방법|결과|결론', re.IGNORECASE)


def _section_heading(line, after_references=False):
    clean = re.sub(r'^#{1,6}\s*', '', line.replace('*', '').strip())
    clean = re.sub(r'^(?:\d+(?:\.\d+)*[.)]?|[IVX]+[.)]?)\s+', '', clean)
    if after_references and not _BODY_RESUMES_RE.fullmatch(clean):
        return None
    if clean.lower() == 'online methods':
        return 'method'
    return next((section for section, pattern in _SECTION_PATTERNS.items() if pattern.fullmatch(clean)), None)


def document_regions(pages) -> Iterator[tuple[int, str, int, str]]:
    """Yield contiguous (page_num, section, bibliography, text) regions.

    `bibliography` is 0 for body text and otherwise counts the reference lists met so far, so a
    paper that prints its list in two parts keeps them apart. Section state carries across pages,
    and body text is never joined across a removed bibliography.
    """
    texts = [page.get('text') or '' for page in pages]
    if not any(_match_section_header_prefix(line.strip()) is not None for text in texts for line in text.splitlines()):
        texts = _mark_headerless_lists(texts)
    bibliography, lists, section = 0, 0, 'unknown'
    for page_index, (page, text) in enumerate(zip(pages, texts)):
        page_num, lines = page.get('page_num', page_index + 1), []
        for line in text.splitlines():
            stripped = line.strip()
            if stripped == _LIST_END:
                if lines:
                    yield page_num, section, bibliography, '\n'.join(lines)
                lines, bibliography = [], 0
                continue
            remainder = '' if stripped == _LIST_START else _match_section_header_prefix(stripped)
            appendix = (_APPENDIX_HEADER_RE.fullmatch(stripped.replace('*', '').strip())
                        or (bibliography and _LETTERED_APPENDIX_RE.fullmatch(stripped)))
            heading = _section_heading(line, after_references=bool(bibliography))
            if remainder is not None or appendix or (heading and (bibliography or heading != section)):
                if lines:
                    yield page_num, section, bibliography, '\n'.join(lines)
                lines = []
                if remainder is not None:
                    lists += 1
                    bibliography = lists
                    if remainder:
                        lines.append(remainder)
                    continue
                bibliography = 0
                section = 'appendix' if appendix else heading
            lines.append(line)
        if lines:
            yield page_num, section, bibliography, '\n'.join(lines)


@dataclass
class ReferenceList:
    """The bibliography of one document, read the way its own body cites it."""
    entries: dict[str, str] = field(default_factory=dict)
    style: CitationStyle | None = None
    entry_pages: dict[str, int] = field(default_factory=dict)
    start_page: int | None = None
    # Author-year keys that more than one entry claims; their citations cannot be attributed.
    ambiguous: frozenset[str] = frozenset()


def _clean_bibliography(text: str) -> str:
    """Drop layout marks. Paragraph breaks stay as one newline because entries often start there."""
    # pdf_parser.py가 들여쓴 문단 앞에 붙이는 내부 표시(_INDENT_SENTINEL)는 hanging indent로
    # 줄이 바뀐 항목에도 붙는다. 그대로 두면 화면에 보이는 원문에 섞여 나온다.
    text = _LINE_NUMBERS_RE.sub('\n\n', text.replace(_INDENT_SENTINEL, '').translate(HALF_WIDTH))
    paragraphs = re.split(r'\n\s*\n', text.replace('**', ''))
    return '\n'.join(filter(None, (re.sub(r'\s+', ' ', paragraph).strip() for paragraph in paragraphs)))


def _without_page_number(line: str) -> str:
    return re.sub(r"^\d+\s+|\s+\d+$", "", line.strip())


def _running_heads(pages: List[dict]) -> set[str]:
    """Lines printed at the top or bottom of three or more pages, such as "Under review at ..."."""
    counts: Counter[str] = Counter()
    for page in pages:
        lines = [_without_page_number(line) for line in (page.get("text") or "").splitlines() if line.strip()]
        counts.update({*lines[:1], *lines[-1:]})
    return {line for line, count in counts.items() if count >= 3 and re.search(r"[^\W\d_]{4}", line)
            and _match_section_header_prefix(line) is None}


def parse_references(pages: List[dict]) -> ReferenceList:
    """참고문헌 목록을 파싱합니다. 찾지 못하거나 실패하면 빈 목록을 반환합니다(호출부가
    이 실패를 전체 기능 중단으로 이어가지 않도록)."""
    try:
        return _parse_references(pages)
    except Exception:
        return ReferenceList()


def extract_reference_list(pages: List[dict]) -> Dict[str, str]:
    """{"12": "Vaswani et al. Attention Is All You Need. 2017.", ...} 형태의 목록만 반환합니다."""
    return parse_references(pages).entries


def _parse_references(pages: List[dict]) -> ReferenceList:
    body, lists, heads = [], {}, _running_heads(pages)
    for page_num, _section, bibliography, text in document_regions(pages):
        if bibliography:
            text = '\n'.join(line for line in text.split('\n') if _without_page_number(line) not in heads)
            lists.setdefault(bibliography, []).append((page_num, _clean_bibliography(text)))
        else:
            body.append(text)
    if not lists:
        return ReferenceList()

    cited = {style: {key for text in body for _, _, keys in citation_matches(text, style) for key in keys}
             for style in ('bracket', 'superscript', 'author-year')}
    # The last list alone is how most papers print it. Reading every list together covers papers that
    # split it, and supplements that bring their own.
    options = [lists[max(lists)]]
    if len(lists) > 1:
        options.append([block for part in lists.values() for block in part])

    candidates = []
    for blocks in options:
        text = '\n'.join(block for _, block in blocks)
        bracket = _extract_marker_entries(text, _BRACKET_MARKER_RE), frozenset()
        plain = _extract_marker_entries(text, _PLAIN_NUMBERED_MARKER_RE, sequential=True), frozenset()
        readings = [(bracket, 'bracket'), (plain, 'bracket')]
        readings += [(_key_entries(_split_at(text, boundary), surname_first, cited['author-year']), 'author-year')
                     for boundary, surname_first in _AUTHOR_YEAR_READERS[:1]]
        readings += [(bracket, 'superscript'), (plain, 'superscript')]
        readings += [(_key_entries(_split_at(text, boundary), surname_first, cited['author-year']), 'author-year')
                     for boundary, surname_first in _AUTHOR_YEAR_READERS[1:]]
        # Some styles number the list although the body cites names and years.
        readings += [(_key_entries(list(entries.values()), False, cited['author-year'], numbers=list(entries)), 'author-year')
                     for entries, _ in (bracket, plain) if entries]
        for (entries, ambiguous), style in readings:
            if not entries:
                continue
            linked = len({resolve_key(key, entries) for key in cited[style]} - {None})
            # Bare digits after a word are weak evidence, so a few hits do not make a style.
            if style == 'superscript' and linked * 3 < len(entries):
                linked = 0
            candidates.append((linked, entries, ambiguous, style, blocks))
    if not candidates:
        return ReferenceList()

    best = max(candidates, key=lambda candidate: candidate[0])
    if best[0] == 0:  # nothing in the body to compare with: keep the usual order unless it clearly failed
        best = candidates[0]
        if len(best[1]) < 3:
            longest = max(candidates, key=lambda candidate: len(candidate[1]))
            best = longest if len(longest[1]) >= 5 else best
    _, entries, ambiguous, style, blocks = best

    offsets, position = [], 0
    for _, block in blocks:
        offsets.append(position)
        position += len(block) + 1
    return ReferenceList(
        entries={key: text for key, (_, text) in entries.items()},
        style=style,
        entry_pages={key: blocks[bisect_right(offsets, start) - 1][0] for key, (start, _) in entries.items()},
        start_page=blocks[0][0],
        ambiguous=ambiguous,
    )


def _number_chain(matches: list["re.Match"], latest: bool = False) -> list["re.Match"]:
    """The longest run of numbers that counts up from 1.

    Up to two numbers in a row may be missing, so one entry with an unusual start does not cost the
    rest of the list. Of equal runs the first one wins, or the last one with `latest`.
    """
    best: dict[int, list] = {}
    for match in matches:
        number = int(match[1])
        before = max((best.get(number - step, []) for step in (1, 2, 3)), key=len)
        if number != 1 and not before:
            continue
        chain = [*(before if number > 1 else []), match]
        if len(chain) + latest > len(best.get(number, [])):
            best[number] = chain
    return max(best.values(), key=len, default=[])


def _extract_marker_entries(text: str, marker_re: "re.Pattern", sequential: bool = False) -> Dict[str, tuple[int, str]]:
    """텍스트 전체에서 marker_re에 매칭되는 "항목 시작 표기"를 전부 찾아,
    연속된 두 매치 사이 구간을 {번호: (시작 위치, 항목 텍스트)}로 잘라낸다.

    sequential=True(평문 번호형)이면 오탐 방지를 위해 1부터 이어지는
    번호(1, 2, 3, ...)만 항목 시작으로 채택한다(_number_chain) - 실제 참고문헌
    번호는 항상 이렇게 증가하므로, 항목 본문 안의 우연한 숫자(페이지·연도
    등)를 걸러내는 데 이 제약만으로 충분하다.
    """
    matches = list(marker_re.finditer(text))
    if sequential:
        matches = _number_chain(matches)

    entries: Dict[str, tuple[int, str]] = {}
    for i, m in enumerate(matches):
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        entry_text = re.sub(r"\s+", " ", text[start:end]).strip()
        if entry_text and m.group(1) not in entries:
            entries[m.group(1)] = (m.start(1), entry_text[:_MAX_ENTRY_LENGTH])
    return entries


# (항목 시작 정규식, 첫 저자의 성이 먼저 오는지). 첫 번째가 기본 해석이다.
_AUTHOR_YEAR_READERS = (
    (_SURNAME_FIRST_BOUNDARY_RE, True),
    (_GIVEN_FIRST_BOUNDARY_RE, False),
    (_YEAR_AFTER_AUTHORS_BOUNDARY_RE, False),
)


def _split_at(text: str, boundary: "re.Pattern") -> list[tuple[int, str]]:
    """번호가 없는 목록을 항목의 시작 지점에서 나눈다.

    2단 레이아웃 논문은 여러 항목이 줄바꿈 없이 한 블록으로 추출되는 경우가 흔하므로,
    물리적 줄이 아니라 저자 이름이 시작되는 모양 자체를 텍스트 전체에서 찾는다."""
    # Boundaries that only look ahead end where the entry starts; the others name the entry itself.
    starts = {m.start("entry") if m.lastgroup == "entry" else m.end() for m in boundary.finditer(text)}
    starts = sorted(starts | {0} if _ORGANISATION_RE.match(text) else starts)
    return [(start, re.sub(r"\s+", " ", text[start:end]).strip())
            for start, end in zip(starts, starts[1:] + [len(text)])]


def _entry_keys(text: str, surname_first: bool) -> list[str]:
    """Every key this entry could be cited by, the most likely one first. Empty without a year."""
    if surname_first and not (_AUTHOR_YEAR_ENTRY_START_RE.match(text) or _ORGANISATION_RE.match(text)):
        return []
    printed = _YEAR_RE.search(text)
    years = [printed[1] or printed[2]] if printed else []
    years += [year for year in reversed(_ANY_YEAR_RE.findall(text)) if year not in years]
    first_author = re.split(r",|;|\s(?:and|&)\s|\set\sal\b|(?<!\b[A-Z])\.\s", text, maxsplit=1)[0]
    words = [word for word in first_author.rstrip('.').split() if re.match(SURNAME, word)]
    names = [word for word in words if not word.isupper()] or words
    if not names:
        return []
    ordered = [names[0], names[-1]] if surname_first else [names[-1], names[0]]
    if not surname_first and words[-1].isupper():  # "Todd JT": initials after the surname
        ordered.reverse()
    ordered += words  # "(TypeSafe AI, 2026)" is cited by the word next to the year
    return list(dict.fromkeys(author_year_key(name, year) for year in years for name in ordered))


def _second_author_keys(segments, options, cited) -> tuple[dict[int, str], set[str]]:
    """Keys such as "gu+goel2022" for papers that share the first author and the year.

    The body names the next author to tell them apart, so each such citation goes to the paper that
    lists this author first. Returns the keys by entry index and those that still fit two entries.
    """
    sharing: dict[str, list[int]] = {}
    for index, choices in enumerate(options):
        if choices:
            sharing.setdefault(choices[0], []).append(index)
    keys, unclear = {}, set()
    for key in sorted(key for key in cited if re.search(r"\+\D+\d{4}", key)):
        second = re.search(r"\+(\D+)", key)[1]
        indexes = next((sharing[form] for form in key_forms(key) if len(sharing.get(form, [])) > 1), [])
        places = {}
        for index in indexes:
            words = [author_year_key(word) for word in segments[index][1][:300].split()]
            if second in words:
                places[index] = words.index(second)
        nearest = [index for index, place in places.items() if place == min(places.values())]
        if nearest and nearest[0] not in keys:
            keys[nearest[0]] = key
            if len(nearest) > 1:
                unclear.add(key)
    return keys, unclear


def _split_organisations(segments: list[tuple[int, str]], cited: set[str]) -> Iterator[tuple[int, str]]:
    for start, text in segments:
        begin = 0
        for match in _ORGANISATION_RE.finditer(text):
            keys = _entry_keys(text[match.end():match.end() + _MAX_ENTRY_LENGTH], False)
            # Before the year of an entry such a word is its title.
            if cited.intersection(keys) and _ANY_YEAR_RE.search(text, begin, match.start()):
                yield start + begin, text[begin:match.start()]
                begin = match.end()
        yield start + begin, text[begin:]


def _key_entries(segments: list[tuple[int, str]], surname_first: bool, cited: set[str],
                 numbers: Optional[list[str]] = None):
    """Key each entry by the surname and year its own body uses.

    The most likely key of every entry is settled before any entry may take a second choice, so an
    entry that mentions another year cannot claim the citation of the paper that owns it. `numbers`
    are the printed numbers of a list whose body cites names; they mark the entries reliably.
    """
    cited = {form for key in cited for form in key_forms(key)}
    joined: list[tuple[int, str]] = []
    for start, text in segments if numbers else _split_organisations(segments, cited):
        # A title or a publisher can look like an author and cut an entry before its year.
        cut_off = not numbers and joined and not _ANY_YEAR_RE.search(joined[-1][1])
        if cut_off and not cited.intersection(_entry_keys(text, surname_first)):
            joined[-1] = (joined[-1][0], f"{joined[-1][1]} {text}")
        else:
            joined.append((start, text))
    segments = joined
    options = [_entry_keys(text, surname_first) for _, text in segments]
    by_second_author, ambiguous = _second_author_keys(segments, options, cited)
    keys: list[str | None] = [by_second_author.get(index) for index in range(len(segments))]
    taken: dict[str, int] = {key: index for index, key in by_second_author.items()}
    for index, choices in enumerate(options):
        if not keys[index] and choices and choices[0] in cited:
            if choices[0] in taken:
                ambiguous.add(choices[0])
            else:
                keys[index] = choices[0]
                taken[choices[0]] = index
    for index, choices in enumerate(options):
        if keys[index] or not choices or choices[0] in ambiguous:
            continue
        key = next((choice for choice in choices if choice in cited and choice not in taken), choices[0])
        if key in taken:
            ambiguous.add(key)
        else:
            keys[index] = key
            taken[key] = index
    # A paper that cannot be told apart from another one is still listed, but no citation points at it.
    for index, choices in enumerate(options):
        if not keys[index] and (numbers or choices):
            keys[index] = numbers[index] if numbers else f"{choices[0]}~{index}"
    entries = {key: (start, text[:_MAX_ENTRY_LENGTH]) for key, (start, text) in zip(keys, segments) if key}
    if numbers:
        return entries, frozenset(ambiguous)
    # In an alphabetical list, uncited "entries" after the last cited one that fall out of order are
    # sentences of an appendix that has no heading, such as "Thus, ViEEG ...".
    names = list(entries)
    last_cited = max((index for index, key in enumerate(names) if key in cited), default=0)
    in_order = sum(first <= second for first, second in zip(names[:last_cited], names[1:last_cited + 1]))
    if last_cited and in_order >= 0.9 * last_cited:
        for key in names[last_cited + 1:]:
            if key < names[last_cited]:
                del entries[key]
    return entries, frozenset(ambiguous)


def _dated(entries: Iterable[str], at_least: int = 5) -> bool:
    """Slides and reports are full of numbered lines and years; only a run with both is a bibliography."""
    entries = list(entries)
    return len(entries) >= at_least and sum(bool(_ANY_YEAR_RE.search(entry)) for entry in entries) >= 0.8 * len(entries)


def _mark_headerless_lists(texts: list[str]) -> list[str]:
    """The page texts with _LIST_START and _LIST_END lines around a bibliography that has no heading."""
    numbered = _numbered_runs(texts)
    if numbered:
        return numbered
    start = _find_headerless_list(texts)
    if start is None:
        return texts
    lines = texts[start[0]].splitlines()
    lines.insert(start[1], _LIST_START)
    return [*texts[:start[0]], '\n'.join(lines), *texts[start[0] + 1:]]


def _numbered_runs(texts: list[str]) -> Optional[list[str]]:
    """Mark "1. Author ... 2. Author ..." lists. Nature prints one before the methods and goes on after
    them with the next number, often in the middle of a paragraph."""
    starts = [0, *accumulate(len(text) + 2 for text in texts)]
    joined = '\n\n'.join(texts)
    # The first number of a real list starts its own line, unlike "... of topic 1. Journal".
    numbers = [match for match in _PLAIN_NUMBERED_MARKER_RE.finditer(joined)
               if match[1] != '1' or joined[:match.start(1)].rstrip(' ')[-1:] in ('', '\n')]
    runs: list[list] = []
    for match in _number_chain(numbers, latest=True):
        if runs and match.start(1) - runs[-1][-1].start(1) <= 900:
            runs[-1].append(match)
        else:
            runs.append([match])
    marks = []
    for run in runs:
        ends = [match.start() for match in run[1:]]
        end = joined.find('\n\n', run[-1].end())
        ends.append(end if end >= 0 else len(joined))
        front = run[0].start() < starts[len(texts) // 2]
        if _dated((joined[match.end():end] for match, end in zip(run, ends)), 15 if front else 3 if marks else 5):
            if not marks and int(run[0][1]) != 1:
                return None
            marks += [(run[0].start(1), _LIST_START), (ends[-1], _LIST_END)]
    for position, mark in reversed(marks):
        page = bisect_right(starts, position) - 1
        position -= starts[page]
        texts = [*texts[:page], f"{texts[page][:position]}\n{mark}\n{texts[page][position:]}", *texts[page + 1:]]
    return texts if marks else None


def _find_headerless_list(texts: list[str]) -> Optional[tuple[int, int]]:
    """(page index, line index) where a bibliography without a heading starts, or None.

    Only the back half of the document is searched, and only an unbroken run of entries that carry
    years counts.
    """
    lines = [(page, index, line) for page in range(len(texts) // 2, len(texts))
             for index, line in enumerate(texts[page].splitlines())]

    for position in range(len(lines) - 1, -1, -1):
        if re.match(r"\s*\[1\]\s*\S", lines[position][2]):
            text = _clean_bibliography('\n'.join(line for _, _, line in lines[position:]))
            numbers = re.compile(r"\[(\d{1,3})\]")
            if _dated(text for _, text in _extract_marker_entries(text, numbers, sequential=True).values()):
                return lines[position][:2]

    plain = [line.replace('**', '').strip() for _, _, line in lines]
    for boundary, surname_first in _AUTHOR_YEAR_READERS:
        # A run of prose sentences such as "However, ... in 2022." never starts with initials.
        starts = (position for position, line in enumerate(plain) if line and boundary.match(line)
                  and (not surname_first or re.match(rf"{_SURNAME_FIRST_SRC},\s[{_UPPER}]\.", line)))
        # ponytail: every try reads the rest of the document, and an author index offers thousands of
        # them. A list that comes after more than 100 false starts is not found.
        for position in islice(starts, 100):
            text = _clean_bibliography('\n'.join(line for _, _, line in lines[position:]))
            entries = [entry for _, entry in _split_at(text, boundary)]
            if _dated(entries) and all(len(entry) <= 700 and _entry_keys(entry, surname_first) for entry in entries[:5]):
                return lines[position][:2]
    return None


def load_reference_list(doc: dict, cached_only: bool = False) -> Optional[dict]:
    """{"references", "style", "start_page"} of a library document, parsed once per content revision.

    Raises FileNotFoundError without a PDF, and RuntimeError when a selected parser engine fails so
    that the failure is not stored as an empty bibliography. With `cached_only` the PDF is never
    read: None when neither the list nor the page text is stored.
    """
    from services.cache import get_cached_pages
    from services.library import get_page_insight, get_pdf_path, save_page_insight
    from services.pdf_parser import extract_pages
    from services.reparse import load_document_pages

    def stored(suffix: str) -> Optional[dict]:
        try:
            return json.loads(get_page_insight(doc["id"], 0, "reference_list", suffix=suffix) or "null")
        except ValueError:
            return None

    if current := stored("v3"):
        return current
    pdf_path = get_pdf_path(doc["id"])
    # Until v3 entries were missed, and a bibliography that the parser had dropped was stored as an empty
    # list. Such a list is read again unless that means running the parser, which can take minutes.
    older = stored("v2")
    older = older if older and older["references"] else None
    if older and not (pdf_path and get_cached_pages(doc["id"], pdf_path)):
        return older
    if not pdf_path:
        raise FileNotFoundError(doc["id"])
    try:
        pages = get_cached_pages(doc["id"], pdf_path) if cached_only else load_document_pages(doc["id"], doc, pdf_path)
        if cached_only and not pages:
            return None
        parsed = parse_references(pages)
        if not parsed.entries and not cached_only and doc.get("parser_engine") in {"marker", "mineru"}:
            # The model can miss the bibliography; the PDF's own text still has it.
            parsed = parse_references(extract_pages(pdf_path, "pymupdf", normalize_layout=False))
    except Exception as exc:
        if doc.get("parser_engine") in {"marker", "mineru"}:
            raise RuntimeError(f"{doc['parser_engine']} 파서 실행 실패: {exc}") from exc
        parsed = ReferenceList()
    if older and not parsed.entries:
        return older
    result = {"references": parsed.entries, "style": parsed.style, "start_page": parsed.start_page}
    if parsed.entries or not cached_only:
        save_page_insight(doc["id"], 0, "reference_list", json.dumps(result, ensure_ascii=False), suffix="v3")
    return result


# ── 논문 식별자(DOI / arXiv ID) 및 본문 인용 문맥 추출 ─────────────────────
_DOI_RE = re.compile(r"\b(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)", re.IGNORECASE)
_ARXIV_RE = re.compile(
    r"(?:arxiv\s*[:.]\s*|arxiv\.org/(?:abs|pdf)/)(\d{4}\.\d{4,5})(?:v\d+)?",
    re.IGNORECASE,
)
_SENTENCE_SPLIT_RE = re.compile(
    r"(?<!\bal\.)(?<!\be\.g\.)(?<!\bi\.e\.)(?<!\bfig\.)(?<!\beq\.)(?<!\bsec\.)(?<!\btab\.)(?<!\bdr\.)(?<=[.!?。])\s+",
    re.IGNORECASE,
)

_EXTENDS_CUES_RE = re.compile(
    r"\b(?:extend(?:s|ed|ing)?|build(?:s|ing)?\s+(?:on|upon)|built\s+(?:on|upon)|"
    r"based\s+on|inspired\s+by|following|adopt(?:s|ed|ing)?|adapt(?:s|ed|ing)?|"
    r"generaliz(?:e|es|ed|ing)|improv(?:e|es|ed|ing)\s+(?:on|upon)|"
    r"modify|modifies|modified)\b|(?:기반으로|확장|발전시|개선하|따라|영감을)",
    re.IGNORECASE,
)
_CONTRASTS_CUES_RE = re.compile(
    r"\b(?:however|unlike|in\s+contrast|contrary\s+to|whereas|limitation(?:s)?|"
    r"drawback(?:s)?|shortcoming(?:s)?|suffer(?:s|ed|ing)?\s+from|fail(?:s|ed)?\s+to|"
    r"outperform(?:s|ed|ing)?|overcome(?:s)?|rather\s+than|instead\s+of|bottleneck)\b|"
    r"(?:반면|달리|한계|단점|극복|능가|대조적|비해)",
    re.IGNORECASE,
)
_BASELINE_CUES_RE = re.compile(
    r"\b(?:baseline(?:s)?|compar(?:e|es|ed|ing)|comparison|benchmark(?:s|ed|ing)?|"
    r"evaluat(?:e|es|ed|ing)\s+against|state-of-the-art|sota|prior\s+methods?)\b|"
    r"(?:베이스라인|비교|벤치마크|기존\s*방법)",
    re.IGNORECASE,
)


def extract_doi(text: str) -> Optional[str]:
    """텍스트에서 정규화된 DOI(소문자)를 추출한다."""
    if not text:
        return None
    m = _DOI_RE.search(text)
    if not m:
        return None
    doi = m.group(1).rstrip(".,;)]}\"'").lower()
    return doi if len(doi) >= 8 else None


def extract_arxiv_id(text: str) -> Optional[str]:
    """텍스트에서 버전 접미사(vN)를 제거한 정규 arXiv ID를 추출한다."""
    if not text:
        return None
    m = _ARXIV_RE.search(text)
    if not m:
        return None
    return m.group(1).strip()


def extract_paper_identifiers(pages: Optional[List[dict]] = None, metadata: Optional[dict] = None) -> Dict[str, Optional[str]]:
    """문서 메타데이터와 앞 2페이지에서 DOI / arXiv ID를 추출한다."""
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None
    meta = metadata if isinstance(metadata, dict) else {}
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}

    meta_candidates = [
        meta.get("doi"),
        bib.get("doi"),
        meta.get("arxiv_id"),
        bib.get("arxiv_id"),
        meta.get("source_url"),
        meta.get("url"),
        bib.get("url"),
    ]
    for raw in meta_candidates:
        if not isinstance(raw, str) or not raw.strip():
            continue
        if not doi:
            doi = extract_doi(raw)
        if not arxiv_id:
            arxiv_id = extract_arxiv_id(raw)

    if (not doi or not arxiv_id) and pages:
        head_text = "\n".join((p.get("text") or "") for p in pages[:2])
        if not doi:
            doi = extract_doi(head_text)
        if not arxiv_id:
            arxiv_id = extract_arxiv_id(head_text)

    return {"doi": doi, "arxiv_id": arxiv_id}


def extract_citation_context(pages: List[dict], ref_num: object, max_chars: int = 260,
                             style: CitationStyle | None = None) -> Optional[str]:
    """본문(참고문헌 목록 제외)에서 ref_num이 실제로 인용된 첫 문장을 찾아 반환한다."""
    ref_key = str(ref_num or "").strip()
    if not pages or not ref_key:
        return None
    target = {ref_key: ""}
    for _page_num, _section, bibliography, text in document_regions(pages):
        if bibliography:
            continue
        compact = re.sub(r"\s+", " ", text.replace(_INDENT_SENTINEL, " ")).strip()
        for sentence in _SENTENCE_SPLIT_RE.split(compact):
            s = sentence.strip()
            if len(s) < 20:
                continue
            if any(resolve_key(key, target) for _, _, keys in citation_matches(s, style) for key in keys):
                return s[: max_chars - 1].rstrip() + "…" if len(s) > max_chars else s
    return None


def classify_citation_relation(context_sentence: Optional[str]) -> str:
    """인용 문맥 문장을 기반으로 관계 유형(extends/contrasts/baseline/background)을 분류한다."""
    if not context_sentence or not context_sentence.strip():
        return "background"
    text = context_sentence.strip()
    has_contrast = bool(_CONTRASTS_CUES_RE.search(text))
    has_extends = bool(_EXTENDS_CUES_RE.search(text))
    has_baseline = bool(_BASELINE_CUES_RE.search(text))
    # 대조/한계 지적이 함께 있으면 연구 계보상 가장 변별력 높은 신호로 우선한다.
    if has_contrast and not has_baseline:
        return "contrasts"
    if has_extends:
        return "extends"
    if has_baseline:
        return "baseline"
    if has_contrast:
        return "contrasts"
    return "background"


_REF_FP_STOPWORDS = frozenset({
    "proceedings", "conference", "international", "symposium", "workshop", "journal",
    "transactions", "advances", "annual", "meeting", "association", "computational",
    "linguistics", "computer", "vision", "pattern", "recognition", "machine", "learning",
    "neural", "information", "processing", "systems", "representations", "artificial",
    "intelligence", "arxiv", "preprint", "pages", "volume", "press", "springer", "elsevier",
    "ieee", "iclr", "icml", "neurips", "nips", "cvpr", "iccv", "eccv", "emnlp", "naacl",
    "aaai", "ijcai", "sigir", "kdd", "www", "icra", "iros", "corl", "interspeech", "icassp",
    "with", "from", "into", "over", "that", "this", "using", "based", "towards", "toward",
    "models", "model", "networks", "network", "deep", "large", "language", "study", "analysis",
    "approach", "method", "methods", "framework", "system", "data", "training", "evaluation",
    "benchmark", "paper", "online", "available", "http", "https", "abs", "org", "com",
})

_REF_FP_TOKEN_RE = re.compile(r"[a-z]{4,}|[가-힣]{2,}")
_REF_FP_YEAR_RE = re.compile(r"\b(19[5-9]\d|20[0-3]\d)\b")


def extract_reference_fingerprints(pages: List[dict], max_refs: int = 120) -> List[str]:
    """참고문헌 목록에서 서지 결합(Bibliographic Coupling) 비교용 경량 지문 목록을 추출한다.

    각 참고문헌 항목은 우선순위에 따라:
    - ``doi:<normalized_doi>``
    - ``arxiv:<normalized_arxiv_id>``
    - ``tok:<year_or_0>:<sorted_distinctive_tokens>``
    형태로 정규화되어 문서 메타데이터에 컴팩트하게 캐싱할 수 있다.
    """
    ref_map = extract_reference_list(pages)
    if not ref_map:
        return []

    fingerprints: List[str] = []
    seen: set = set()
    for _ref_key, raw_text in ref_map.items():
        if len(fingerprints) >= max_refs:
            break
        text = str(raw_text or "").strip()
        if not text:
            continue
        doi = extract_doi(text)
        if doi:
            fp = f"doi:{doi}"
            if fp not in seen:
                seen.add(fp)
                fingerprints.append(fp)
            continue
        arxiv_id = extract_arxiv_id(text)
        if arxiv_id:
            fp = f"arxiv:{arxiv_id}"
            if fp not in seen:
                seen.add(fp)
                fingerprints.append(fp)
            continue

        year_match = _REF_FP_YEAR_RE.search(text)
        year = year_match.group(1) if year_match else "0"
        raw_tokens = _REF_FP_TOKEN_RE.findall(text.lower())
        distinctive: List[str] = []
        seen_tok: set = set()
        for tok in raw_tokens:
            if tok in _REF_FP_STOPWORDS or tok in seen_tok:
                continue
            seen_tok.add(tok)
            distinctive.append(tok)
            if len(distinctive) >= 10:
                break
        if len(distinctive) < 3:
            continue
        distinctive.sort()
        fp = f"tok:{year}:{','.join(distinctive)}"
        if fp not in seen:
            seen.add(fp)
            fingerprints.append(fp)

    return fingerprints


def parse_reference_fingerprint(fp: str) -> tuple[str, str, frozenset[str]]:
    """Parse a stored reference fingerprint into (kind, key_or_year, token_set)."""
    raw = str(fp or "").strip()
    if raw.startswith("doi:"):
        return ("doi", raw[4:].lower(), frozenset())
    if raw.startswith("arxiv:"):
        return ("arxiv", raw[6:], frozenset())
    if raw.startswith("tok:"):
        parts = raw.split(":", 2)
        if len(parts) == 3 and parts[2]:
            toks = frozenset(t for t in parts[2].split(",") if t)
            return ("tok", parts[1], toks)
    return ("unknown", "", frozenset())


def count_shared_reference_fingerprints(
    fps_a: List[str],
    fps_b: List[str],
    *,
    ubiquitous_keys: Optional[set] = None,
) -> tuple[int, float]:
    """두 논문의 참고문헌 지문 집합 사이에서 공유 참고문헌 개수와 가중치 합을 계산한다."""
    if not fps_a or not fps_b:
        return 0, 0.0

    ubiq = ubiquitous_keys or set()
    exact_a: set[str] = set()
    tok_a: List[tuple[str, frozenset[str], str]] = []
    for fp in fps_a:
        kind, key, toks = parse_reference_fingerprint(fp)
        if kind in {"doi", "arxiv"} and key:
            exact_a.add(f"{kind}:{key}")
        elif kind == "tok" and len(toks) >= 3:
            tok_a.append((key, toks, fp))

    exact_b: set[str] = set()
    tok_b: List[tuple[str, frozenset[str], str]] = []
    for fp in fps_b:
        kind, key, toks = parse_reference_fingerprint(fp)
        if kind in {"doi", "arxiv"} and key:
            exact_b.add(f"{kind}:{key}")
        elif kind == "tok" and len(toks) >= 3:
            tok_b.append((key, toks, fp))

    shared_count = 0
    weighted_sum = 0.0

    for exact_key in exact_a & exact_b:
        shared_count += 1
        weighted_sum += 0.35 if exact_key in ubiq else 1.0

    used_b: set[int] = set()
    for year_a, toks_a, fp_a in tok_a:
        best_idx = -1
        best_sim = 0.0
        for idx, (year_b, toks_b, _fp_b) in enumerate(tok_b):
            if idx in used_b:
                continue
            if year_a != "0" and year_b != "0":
                try:
                    if abs(int(year_a) - int(year_b)) > 1:
                        continue
                except ValueError:
                    pass
            inter = toks_a & toks_b
            if len(inter) < 3:
                continue
            jaccard = len(inter) / max(1, len(toks_a | toks_b))
            overlap_min = len(inter) / max(1, min(len(toks_a), len(toks_b)))
            if jaccard >= 0.5 or overlap_min >= 0.67:
                if jaccard > best_sim:
                    best_sim = jaccard
                    best_idx = idx
        if best_idx >= 0:
            used_b.add(best_idx)
            shared_count += 1
            fp_b = tok_b[best_idx][2]
            weighted_sum += 0.35 if (fp_a in ubiq or fp_b in ubiq) else 1.0

    return shared_count, round(weighted_sum, 3)
