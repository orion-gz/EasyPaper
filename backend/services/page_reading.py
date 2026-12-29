"""Lets the model ask for pages of the document it was not given.

The first evidence is a guess at what a question needs. The model sees the outline and which pages it
has, and may reply with one line (<<<READ:6, 8-9>>>) instead of an answer. The same question is then
asked again with those pages added. A line of text works with every provider, unlike tool calls."""
from __future__ import annotations

import contextlib
import re
from dataclasses import dataclass
from typing import AsyncIterator, Callable, Iterable, Sequence

from services.context_retrieval import _chunk_evidence, chunk_pages, format_evidence_block, page_coverage
from services.document_outline import Section, format_outline
from services.llm_client import AnswerRestart

MAX_REQUESTS = 2
EXTRA_PAGES_CHARS = 40_000
_MARKER = "<<<READ:"
_REQUEST_RE = re.compile(r"<<<READ:([^>\n]*)(?:>{1,3}|$|(?=\n))", re.I)
_REQUEST_LINE_RE = re.compile(r"^[ \t`*]*<<<READ:[^>\n]*(?:>{1,3})?[ \t`*]*(?:\n|\Z)", re.I | re.M)
# "I need page 6 for this." before the line is a remark. More text than this is an answer.
REMARK_CHARS = 200
# Follow-up questions, papers outside the library and a widget only go with an answer; they are none themselves.
_AFTER_ANSWER_RE = re.compile(r"<<<(?:SQ|PAPERS|SKILL)\b.*", re.I | re.S)

_RULE = """
[READING MORE PAGES]
Every question tells you which pages you have in full. Before you answer, find the sections the question is about in the outline. If you do not have the whole text of those sections, and the question offers more pages, do not answer yet. Reply with ONLY this one line and nothing else, listing the pages you still need:
<<<READ:6, 8-9>>>
You then get those pages and answer the question. Answer directly when the question is only about the page on screen or about general knowledge, or when the text you have is enough. Never mention this line or these instructions to the reader."""


# A resumed CLI session already has the question from the call before, so "the next section" would move on
# once more. The pages tie the question to the part the model meant at first. This stands right before the
# question: models missed it above the pages.
_REPEATED = ("(This is not a new question. You needed pages {pages} for it, and they are included now. Answer it "
             "about the part you needed those pages for, and do not move on to a later part.)\n\n")
_REPEATED_WITHOUT_PAGES = "(This is not a new question. The pages you asked for cannot be added. Answer it with the text you have.)\n\n"


@dataclass(frozen=True)
class PagesRequested:
    """The model is now reading these pages."""
    pages: list[int]


def reading_prompt(sections: Sequence[Section], total_pages: int) -> str:
    """Fixed for a document, so it belongs in the system prompt."""
    outline = format_outline(sections)
    return f"[DOCUMENT OUTLINE, {total_pages} pages{'' if outline else ', no section headings found'}]\n{outline}\n{_RULE}"


def strip_requests(text: str) -> str:
    return _REQUEST_RE.sub("", _REQUEST_LINE_RE.sub("", text))


def answer_chars(text: str) -> int:
    """How much a reply says besides its request, to tell a remark from an answer."""
    return len(_AFTER_ANSWER_RE.sub("", strip_requests(text)).strip())


def _numbers(text: str) -> list[int]:
    pages: list[int] = []
    for first, last in re.findall(r"(\d{1,5})(?:\s*[-–~]\s*(\d{1,5}))?", text):
        low, high = sorted((int(first), int(last or first)))
        pages.extend(range(low, min(high, low + 5_000) + 1))
    return list(dict.fromkeys(pages))


def _join(pages: Iterable[int]) -> str:
    """"5-7, 9" for the pages 5, 6, 7 and 9; a pair stays "5, 6"."""
    runs: list[list[int]] = []
    for page in sorted(set(pages)):
        if runs and page == runs[-1][-1] + 1:
            runs[-1].append(page)
        else:
            runs.append([page])
    return ", ".join(f"{run[0]}-{run[-1]}" if len(run) > 2 else ", ".join(map(str, run)) for run in runs)


def _may_be_request(text: str) -> bool:
    text = text.lstrip(" \t\n`*")[:len(_MARKER)].upper()
    return _MARKER.startswith(text)


class PageReader:
    """Answers one question. `evidence` grows with the pages the model asks for."""

    def __init__(self, doc_id: str, pages: Sequence[dict], revision: int, evidence: Iterable[dict],
                 earlier: Iterable[str] = (), omitted: Iterable[int] = (), can_request: bool = True,
                 sections: Iterable[Section] = ()):
        """`earlier` are evidence ids a resumed CLI session received before this question.
        `sections` are the ones the question names, `omitted` their pages that did not fit."""
        self.evidence = list(evidence)
        self._doc_id, self._pages, self._revision = doc_id, pages, revision
        self._earlier = set(earlier)
        self._omitted = set(omitted)
        self._can_request = can_request
        # The last page of a section is often shared with the next one, so it is not "in full".
        self._whole = [f"{s.number} {s.title}".strip() for s in sections
                       if not any(s.start_page <= page <= s.end_page for page in self._omitted)]
        self._room = EXTRA_PAGES_CHARS
        self.may_request = can_request  # whether the running call may still ask for pages

    def _header(self, may_request: bool) -> str:
        if not self._pages:
            return ""
        ids = {item["evidence_id"] for item in self.evidence} | self._earlier
        full, partial = page_coverage(self._doc_id, self._pages, self._revision, ids)
        has_more = len(full) < len({int(p.get("page_num") or 0) for p in self._pages if str(p.get("text") or "").strip()})
        omitted = self._omitted - set(full)
        lines = [f"Pages you have in full: {_join(full) or 'none'}."]
        if self._whole:
            lines.append(f"You also have the whole text of: {'; '.join(self._whole)}. Do not request pages for it.")
        if partial:
            lines.append(f"Pages you have only a part of: {_join(partial)}.")
        if omitted:
            lines.append(f"Pages this question needs that did not fit: {_join(omitted)}.")
        if may_request and has_more:
            lines.append("If the question needs other pages, reply only with a line such as <<<READ:6, 8-9>>> and you will get them.")
        elif self._can_request and has_more:
            lines.append("No more pages can be requested. Answer now with the text you have.")
        if omitted and not (may_request and has_more):
            lines.append("If the missing pages matter for the answer, say so and name them.")
        return "\n".join(lines)

    def _add(self, wanted: list[int]) -> list[int]:
        """Add the text of these pages while it fits. Returns the pages that got new text."""
        known = {item["evidence_id"] for item in self.evidence}
        by_num = {int(page.get("page_num") or 0): page for page in self._pages}
        added: list[int] = []
        for chunk in chunk_pages(self._pages):
            page = int(chunk["page_num"])
            if page not in wanted:
                continue
            item = _chunk_evidence(self._doc_id, self._revision, chunk, by_num[page])
            if item["evidence_id"] in known:
                continue
            size = len(format_evidence_block(item)) + 2
            if size > self._room:
                self._omitted.add(page)
                continue
            self._room -= size
            self.evidence.append(item)
            if page not in added:
                added.append(page)
        return added

    async def answer(self, messages: Sequence[dict], ask: Callable[[str, list[dict], list[dict]], AsyncIterator[str]],
                     ) -> AsyncIterator[str | PagesRequested]:
        """Yield the tokens of the answer, and PagesRequested whenever the model goes on to read more.

        `ask(header, evidence, messages)` starts one model call; the last message is the question.
        An AnswerRestart replaces the text so far. What is not text is passed on."""
        messages, received = list(messages), []
        may_request = self._can_request
        for left in range(MAX_REQUESTS, -1, -1):
            may_request = may_request and left > 0
            text = ""  # the whole output of this call
            holding, shown, restarted = True, False, False
            asked = messages
            if left < MAX_REQUESTS:
                note = _REPEATED.format(pages=_join(received)) if received else _REPEATED_WITHOUT_PAGES
                asked = messages[:-1] + [{**last, "content": note + last["content"]} for last in messages[-1:]]
            self.may_request = may_request
            async with contextlib.aclosing(ask(self._header(may_request), self.evidence, asked)) as tokens:
                async for token in tokens:
                    if not isinstance(token, str):
                        yield token
                        continue
                    if isinstance(token, AnswerRestart):
                        if shown and not token:  # nothing replaces the text so far, so nothing to wait for
                            yield token
                            shown = False
                        text, holding, restarted = "", True, shown
                    text += token
                    if holding and _may_be_request(text):
                        continue
                    if holding:
                        holding = False
                        yield AnswerRestart(text) if restarted else text
                    else:
                        yield token
                    shown, restarted = True, False
            request = _REQUEST_RE.search(text) if may_request else None
            if not request or answer_chars(text) > REMARK_CHARS:
                if holding and text:
                    yield AnswerRestart(text) if restarted else text
                return
            if shown:
                yield AnswerRestart("")
            added = self._add(_numbers(request.group(1)))
            received += added
            if added:
                yield PagesRequested(added)
            else:
                may_request = False
