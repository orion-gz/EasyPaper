"""Papers an answer mentions that are not in the user's library, checked on OpenAlex."""

import asyncio
import re
from typing import AsyncIterator

from services.knowledge_graph import OPENALEX_RECOMMENDATION_CONCURRENCY
from services.primer import _is_plausible_match, _normalize_words
from services.reference_linker import resolve_reference

PAPERS_MARKER = "<<<PAPERS>>>"
PAPER_LIST_RULE = (
    '4. 사용자의 라이브러리에 없는 논문을 추천하거나 언급했다면, 답변을 다 쓴 뒤 <<<PAPERS>>> 한 줄을 쓰고 '
    '그 아래에 그 논문들을 한 줄에 하나씩 "제목 (연도)"로 적으세요. 라이브러리 밖 논문이 없으면 이 줄을 쓰지 마세요.'
)
MAX_PAPERS = 8
_YEAR_SUFFIX = re.compile(r"\s*\(\s*\d{4}\s*\)\s*$")
_BULLET = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s*")


async def until_marker(tokens: AsyncIterator[str], tail: list) -> AsyncIterator[str]:
    """Yield the answer before PAPERS_MARKER; everything after it goes to `tail`."""
    held, found = "", False
    async for token in tokens:
        if found:
            tail.append(token)
            continue
        held += token
        if PAPERS_MARKER in held:
            before, _, after = held.partition(PAPERS_MARKER)
            found, held = True, ""
            tail.append(after)
            if before:
                yield before
            continue
        keep = len(PAPERS_MARKER) - 1
        if len(held) > keep:
            yield held[:-keep]
            held = held[-keep:]
    if held:
        yield held


def parse_paper_lines(text: str) -> list:
    lines = (_BULLET.sub("", line).replace("**", "").strip() for line in text.splitlines())
    return [line for line in lines if line][:MAX_PAPERS]


async def outside_papers_note(titles: list, library_titles: list, korean: bool) -> str:
    library_words = [w for w in (_normalize_words(t) for t in library_titles) if w]

    def outside(title: str) -> bool:
        words = _normalize_words(_YEAR_SUFFIX.sub("", title))
        return not words or not any(len(words & seen) / len(words) >= 0.6 for seen in library_words)

    titles = [t for t in titles if outside(t)]
    if not titles:
        return ""
    semaphore = asyncio.Semaphore(OPENALEX_RECOMMENDATION_CONCURRENCY)

    async def check(title: str):
        query = _YEAR_SUFFIX.sub("", title)
        try:
            async with semaphore:
                resolved = await resolve_reference(query)
            return resolved if resolved and _is_plausible_match(query, resolved) else None
        except Exception:
            return None

    resolved = await asyncio.gather(*(check(t) for t in titles))
    missing = "OpenAlex에서 찾지 못함" if korean else "not found on OpenAlex"
    lines = []
    for title, hit in zip(titles, resolved):
        if hit:
            year = f" ({hit['year']})" if hit.get("year") else ""
            lines.append(f"- [{hit.get('title') or title}]({hit['url']}){year}")
        else:
            lines.append(f"- {title} — {missing}")
    head = "라이브러리 밖 논문 (OpenAlex 확인)" if korean else "Papers outside your library (checked on OpenAlex)"
    return f"\n\n**{head}**\n" + "\n".join(lines)
