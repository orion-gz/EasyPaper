"""What an AI chat knows from elsewhere in EasyPaper, for one question.

The model gets a list of what exists: Briefs, summaries, Paper2Code code, whiteboards, paper memos and other
chats. When a question needs some of it, the model replies with one line (<<<RECALL: p3fa | loss function>>>)
instead of an answer, and the same question is asked again with what was found. Nothing is added to the
questions that need nothing. A line of text works with every provider, unlike tool calls."""
from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from dataclasses import dataclass
from typing import AsyncIterator, Callable, Collection, Sequence

from services.conversations import own_words
from services.library_passages import question_terms
from services.llm_client import AnswerRestart
from services.memory_items import KINDS, Item, Place, Shelf, search
from services.page_reading import _REMARK_CHARS, strip_requests

logger = logging.getLogger(__name__)

_LIST_CHARS = 2_500
_WORDS_CHARS = 200

_PROMPT = """[MEMORY]
What the reader made or discussed elsewhere in EasyPaper. The list shows only what exists, not what it says.
Stored:
{stored}

[RECALLING]
When the question needs something stored there (the reader refers to an earlier talk or result, or compares with a paper or method from the list), do not answer yet. Reply with ONLY this one line and nothing else: ids if you can tell which, then a bar, then 2 to 6 search words in both the reader's language and the paper's own terms:
<<<RECALL: p91c, b07e | 손실 함수, loss function>>>
A question that sets {subject} against a listed paper, or a method you know belongs to one, always needs what is stored about it, even if you know the method yourself.{more_pages}
Leave the ids out when you cannot tell. You then get what was found and answer the question. Answer directly when {subject} or general knowledge is enough. What you get is background: name the paper or board it comes from, and never cite it as evidence of {subject}. Never mention this line or these instructions to the reader."""
_THIS_DOCUMENT = "this document"
_MORE_PAGES = " When you need more pages of this document as well, write both lines."
_REMINDER = ("(If this needs something from the stored list, reply only with <<<RECALL: ids | 2-6 search words>>> "
             "before you answer.)")
# A resumed CLI session holds the question from the call before, see _REPEATED in page_reading.py.
_REPEATED = ("(This is not a new question. You asked for memory for it, and what was found is included now. Answer it. "
             "If it does not hold the answer, say so briefly.)\n\n")

_LINE = r"<<<(?:RECALL|NOTE|FORGET)\b(?:(?!>>>)[^\n])*"
_ANY = re.compile(_LINE + r"(?:>>>|(?=\n)|\Z)", re.I)       # also one that was never closed
_DONE = re.compile(_LINE + r"(?:>>>|(?=\n))", re.I)
_MAYBE = re.compile(r"(?:<{1,2}|<<<[A-Z]{0,6}|<<<(?:RECALL|NOTE|FORGET)\b[^\n]*)\Z", re.I)  # may still become one
_RECALL = re.compile(r"<<<RECALL\b:?((?:(?!>>>)[^\n])*)", re.I)
_REF = re.compile(r"\b[pbc][0-9a-f]+\b")

# An answer that names a number from another paper cannot cite it as evidence of the open document.
_CITATION_RISKS = {"uncited_numeric_claim", "insufficient_citation_coverage"}


@dataclass(frozen=True)
class Recalling:
    """The model is now looking these words up."""
    words: str


def _listed(places: Sequence[Place], open_ids: Collection[str]) -> str:
    """One line per place, what is open first. The other chats come last and are never cut."""
    lines, left, hidden = [], _LIST_CHARS, 0
    for place in sorted(places, key=lambda place: place.id not in open_ids):
        opened = " (open now)" if place.id in open_ids else ""
        line = f"{place.ref}{opened} | {place.title} | {', '.join(KINDS[kind] for kind in place.kinds)}"
        if place.id:
            left -= len(line) + 1
            if left < 0:
                hidden += 1
                continue
        lines.append(line)
    if hidden:
        lines.append(f"{hidden} more are not listed. A search without ids covers them too.")
    return "\n".join(lines)


class ChatMemory:
    """Memory for one question. Made by `open_memory`; without a list it only hides marker lines."""

    def __init__(self, username: str = "", question: str = "", conversation_id: str = "",
                 excluded: Collection[str] = (), prompt: str | None = "", refs: Collection[str] = ()):
        self.prompt = prompt
        self.sources: list[dict] = []
        self._username, self._question = username, question
        self._conversation_id, self._excluded = conversation_id, excluded
        self._refs = set(refs)
        self._found, self._told = "", False  # what was looked up, once per question

    @property
    def reminder(self) -> str:
        """For a conversation that has the list already."""
        return _REMINDER if self.prompt and not self._found else ""

    def _read_request(self, request: str) -> tuple[list[str], str]:
        """(ids from the list, search words) of the line the model wrote."""
        named, bar, words = request.rstrip("> ").partition("|")
        refs = [ref for ref in _REF.findall(named.lower()) if ref in self._refs]
        if not bar:
            words = _REF.sub(lambda ref: "" if ref.group().lower() in refs else ref.group(), named)
        words = " ".join(words.split()).strip(" ,;|")[:_WORDS_CHARS].rstrip(" ,;")
        return refs, words or ", ".join(question_terms(self._question)[:4])

    def _search(self, refs: Sequence[str], words: str) -> tuple[list[Place], list[Item]]:
        # The tables are read again: what was deleted since the list was made is not found.
        shelf = Shelf(self._username, self._conversation_id, self._excluded)
        return shelf.places, search(shelf.items(), words, self._question, refs)

    async def _recall(self, refs: Sequence[str], words: str) -> str:
        places, found = [], []
        try:
            if self.prompt:
                places, found = await asyncio.to_thread(self._search, refs, words)
        except Exception:
            logger.exception("AI chat memory could not be searched")
        logger.info("AI chat memory: %d items, %d characters", len(found), sum(len(item.text) for item in found))
        kinds: dict[str, dict[str, None]] = {}
        for item in found:
            for ref in item.refs:
                kinds.setdefault(ref, {})[item.kind] = None
        by_ref = {place.ref: place for place in places}
        self.sources = [{"id": by_ref[ref].id, "kind": {"p": "paper", "b": "board"}.get(ref[0], "other"),
                         "title": by_ref[ref].title, "found": list(names)} for ref, names in kinds.items()]
        texts = [f"--- {item.title} | {KINDS[item.kind]}, {item.date} ---\n{item.text}" for item in found]
        return "\n".join([f"[FOUND IN MEMORY for {words}]", *(texts or ["Nothing was found."])])

    async def answer(self, messages: Sequence[dict], ask: Callable[[str, list[dict]], AsyncIterator[str]],
                     pages: bool = False) -> AsyncIterator[str | Recalling]:
        """Yield the tokens of the answer, and Recalling when the model looks something up.

        `ask(found, messages)` starts one model call; the last message is the question. An AnswerRestart
        replaces the text so far. `pages`: the caller is a PageReader that can still take a READ line."""
        while True:
            asked = list(messages)
            if self._found and not self._told:
                self._told = True
                asked[-1] = {**asked[-1], "content": _REPEATED + asked[-1]["content"]}
            raw, held, shown = "", "", False  # the whole output, what may still become a marker, whether text is out
            async with contextlib.aclosing(ask(self._found, asked)) as tokens:
                async for token in tokens:
                    if not isinstance(token, str):
                        yield token
                        continue
                    restart = isinstance(token, AnswerRestart)
                    if restart:
                        raw = held = ""
                    raw += token
                    held = _DONE.sub("", held + token)
                    maybe = _MAYBE.search(held)
                    cut = maybe.start() if maybe else len(held)
                    out, held = held[:cut], held[cut:]
                    if restart:
                        yield AnswerRestart(out)
                        shown = bool(out)
                    elif out:
                        yield out
                        shown = True
            request = None if self._found else _RECALL.search(raw)
            # Without a list the model may still ask, because a resumed conversation has one from an earlier
            # question. It is asked again only when it said nothing else.
            if not request or len(strip_requests(_ANY.sub("", raw)).strip()) > (_REMARK_CHARS if self.prompt else 0):
                if rest := _ANY.sub("", held):
                    yield rest
                return
            refs, words = self._read_request(request.group(1))
            if self.prompt:
                yield Recalling(words)
            self._found = await self._recall(refs, words)
            if pages and "<<<READ:" in raw.upper():
                return  # the PageReader has that line and asks again; that call carries what was found
            if shown:
                yield AnswerRestart("")

    def annotate(self, verification: dict) -> dict:
        """The check of the answer's citations with the places that were looked up."""
        if not self.sources:
            return verification
        checked = {**verification, "memory": self.sources}
        if "risks" in checked:
            checked["risks"] = [risk for risk in checked["risks"] if risk not in _CITATION_RISKS]
            checked["status"] = "risk" if checked["risks"] else "verified_structure"
        if "uncited_numeric_claims" in checked:
            checked["uncited_numeric_claims"] = []
        return checked


async def open_memory(username: str, question: str, *, enabled: bool, provider: str, conversation_id: str = "",
                      open_ids: Collection[str] = (), excluded: Collection[str] = (),
                      subject: str = _THIS_DOCUMENT) -> ChatMemory:
    """The memory for one question. Never raises: a chat without memory is better than no answer.

    `open_ids` are the papers or the board on screen, `excluded` papers the reader took out of the question,
    `subject` is what the chat is about."""
    question = own_words(question)
    # A local Ollama model has a 16k context that the document fills already.
    if not enabled or provider == "ollama":
        return ChatMemory()
    try:
        places = (await asyncio.to_thread(Shelf, username, conversation_id, excluded)).places
    except Exception:
        logger.exception("AI chat memory could not be read")
        return ChatMemory(prompt=None)
    if not places:
        return ChatMemory()
    prompt = _PROMPT.format(stored=_listed(places, open_ids), subject=subject,
                            more_pages=_MORE_PAGES if subject == _THIS_DOCUMENT else "")
    return ChatMemory(username, question, conversation_id, excluded, prompt, [place.ref for place in places])
