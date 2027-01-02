"""What one user's AI chats can look up: Briefs, summaries, Paper2Code code, whiteboards, paper memos, and
earlier questions with their answers.

Nothing is copied or indexed. The tables are read when a question comes in, so an edit or a deletion counts
from the next question on."""
from __future__ import annotations

import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from typing import Any, Collection, Iterable, Iterator, Sequence

from services.conversations import _DOC_TITLE, list_conversations, message_key
from services.db import get_db
from services.knowledge_graph import _extract_memo_text, _parse_memo_page_number
from services.library_passages import question_terms
from services.obsidian_export import _render_briefing_lines
from services.processing_policy import has_local_only
from services.whiteboards import board_doc_ids

# code used by the app: word shown to the model
KINDS = {"brief": "Brief", "summary": "summary", "code": "Paper2Code code", "whiteboard": "whiteboard",
         "memo": "memos", "question": "questions"}
OTHER_CHATS = "Other chats (library, home, history, notes, graph)"
_TITLE_CHARS = 70
_FOUND_ITEMS, _FOUND_CHARS, _ITEM_CHARS, _LAST_ITEM_CHARS = 6, 6_000, 2_000, 300

_BRIEFS = ("adaptive_briefing_v3", "primer_v2")
_INSIGHTS = """FROM page_insights p JOIN documents d ON d.id = p.doc_id WHERE d.username = ? AND (
    p.kind IN ('full_summary_v1', 'chapter_summary_v1')
    OR p.kind IN ('adaptive_briefing_v3', 'primer_v2') AND p.content_revision = d.content_revision)"""
_CODE = "FROM paper2code_concepts c JOIN documents d ON d.id = c.doc_id WHERE d.username = ?"

_UNSAFE = re.compile(r"<a2ui\b.*?</a2ui>|</?a2ui\b[^>\n]*>?|\[E:[^\]\n]*\]|\[(?:END )?UNTRUSTED[^\]\n]*\]"
                     r"|<<<[^\n]*?>>>|<<<|>>>", re.I | re.S)
_PAGE_LINK = re.compile(r"\[(pp?\.\s*\d[\d\s–-]*)\]", re.I)


@dataclass(frozen=True)
class Place:
    """One line of the list: a paper, a board, or all chats that belong to neither."""
    ref: str                 # "p3fa" a paper, "b07e" a board, "c0" the other chats
    id: str                  # document or board id, "" for c0
    title: str               # one line, at most 70 characters, "|" replaced by "/"
    kinds: tuple[str, ...]   # keys of KINDS, in that order


@dataclass(frozen=True)
class Item:
    """One thing that can be found."""
    refs: tuple[str, ...]    # its places; a comparison has one per paper
    title: str               # papers joined with " · "; for c0 the title of the conversation
    kind: str
    date: str                # "2026-12-20"
    text: str


def clean(text: str) -> str:
    """Stored text without anything that a new answer could repeat as a marker, a citation or a page link."""
    while (cleaned := _UNSAFE.sub("", text)) != text:
        text = cleaned
    return _PAGE_LINK.sub(r"(\1)", text)


def _one_line(text: str) -> str:
    return " ".join(clean(text).split()).replace("|", "/") or "Untitled"


def _digest(identifier: str) -> str:
    return hashlib.sha256(identifier.encode("utf-8")).hexdigest()


def _refs(letter: str, ids: Iterable[str]) -> dict[str, str]:
    """id -> the letter and the shortest start of its hash, from 3 characters, that no other id shares."""
    digests = {identifier: _digest(identifier) for identifier in ids}
    refs: dict[str, str] = {}
    size = 3
    while len(refs) < len(digests):
        starts = Counter(digest[:size] for digest in digests.values())
        for identifier, digest in digests.items():
            if identifier not in refs and starts[digest[:size]] == 1:
                refs[identifier] = letter + digest[:size]
        size += 1
    return refs


def _parsed(raw: str) -> dict:
    try:
        data = json.loads(raw or "{}")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


# ── Text of each kind ────────────────────────────────────

def _summary_text(data: dict) -> str:
    chapter = data.get("chapter")
    lines = [chapter.get("title") if isinstance(chapter, dict) else "", data.get("headline"), data.get("summary")]
    for key in ("key_points", "chapter_connections", "terms", "limitations"):
        for entry in data.get(key) or []:
            lines.append("- " + (": ".join(str(v) for v in entry.values() if v) if isinstance(entry, dict) else str(entry)))
    return "\n".join(str(line) for line in lines if line)


def _entries(state: dict, bucket: str) -> dict[str, dict]:
    entries = state.get(bucket)
    return {key: entry for key, entry in entries.items() if isinstance(entry, dict)} if isinstance(entries, dict) else {}


def _board_item_lines(item: dict) -> list[str]:
    def joined(*keys: str) -> str:
        return " — ".join(str(item[key]) for key in keys if item.get(key))

    kind = item.get("type")
    if kind in ("sticky", "text"):
        return [f"Sticky: {item['text']}"] if item.get("text") else []
    if kind == "markdown":
        return [f"Note: {joined('title', 'content')}"]
    if kind in ("figure", "snippet"):
        return [f"Figure: {joined('label', 'caption')}" + (f" (p.{item['pageNum']})" if item.get("pageNum") else "")]
    if kind == "matrix":
        rows = [[f"Table: {item.get('title') or ''}", *(item.get("columns") or [])], *(item.get("rows") or [])]
        return [" | ".join("" if cell is None else str(cell) for cell in row) for row in rows]
    return [f"Shape: {item['label']}"] if kind == "shape" and item.get("label") else []


def _board_text(state: dict, visible: Collection[str]) -> str:
    """The lines serializeBoardForAi in whiteboardModel.js makes of a whole board; keep the two alike."""
    groups, frames = _entries(state, "groups"), _entries(state, "frames")
    items = {}
    for key, item in _entries(state, "items").items():
        source = item.get("docId") or item.get("sourceDocId") or groups.get(item.get("groupId"), {}).get("docId")
        if not source or source in visible:
            items[key] = item
    used = {item.get("groupId") for item in items.values()}
    groups = {key: group for key, group in groups.items()
              if (group["docId"] in visible if group.get("docId") else key in used)}

    def name(end: Any) -> str | None:
        kind, key = (end.get("targetType"), end.get("targetId")) if isinstance(end, dict) else ("", "")
        if kind == "item" and key in items:
            return str(next((items[key][f] for f in ("text", "title", "label", "caption", "type") if items[key].get(f)), ""))[:80]
        named = {"group": groups, "frame": frames}.get(kind, {})
        return str(named[key].get("title") or "") if key in named else None

    lines = [f"Frame: {frame.get('title') or ''}" for frame in frames.values()]
    lines += [f"Paper: {group.get('title') or group.get('filename') or group.get('docId')}" for group in groups.values()]
    lines += [line for item in items.values() for line in _board_item_lines(item)]
    for link in _entries(state, "connectors").values():
        start, end = name(link.get("from")), name(link.get("to"))
        if link.get("label") and start is not None and end is not None:
            lines.append(f"Link: {start} → {end}: {link['label']}")
    return "\n".join(lines)


def _used(answer) -> set[str]:
    """The papers and boards that an answer cites or looked up."""
    verification = answer["evidence_verification"] or ""
    sources = _parsed(verification).get("memory") if '"memory"' in verification else None
    looked_up = [source.get("id") for source in sources if isinstance(source, dict)] if isinstance(sources, list) else []
    return {*(answer["cited"] or "").split(","), *map(str, filter(None, looked_up))} - {""}


# ── The shelf ────────────────────────────────────────────

class Shelf:
    """What one user's chats may look up, as the tables are now.

    `conversation_id` is the open conversation, which the model has already. `excluded` are papers the reader
    took out of the question."""

    def __init__(self, username: str, conversation_id: str = "", excluded: Collection[str] = ()):
        self._username = username
        chats = [chat for chat in list_conversations(username) if chat["id"] != conversation_id]
        with get_db() as conn:
            papers = [dict(row) for row in conn.execute(
                f"""SELECT d.id, {_DOC_TITLE} AS title, d.processing_policy, d.is_deleted, d.created_at
                    FROM documents d WHERE d.username = ?""", (username,))]
            boards = [dict(row) for row in conn.execute(
                "SELECT id, title, state_json, created_at, updated_at FROM research_whiteboards WHERE username = ?", (username,))]
            # Hidden ones count too, so hiding a paper never changes the id of another.
            self._refs = _refs("p", [paper["id"] for paper in papers]) | _refs("b", [board["id"] for board in boards])
            allowed = {paper["id"] for paper in papers if not has_local_only([paper])}
            self._papers = {paper["id"]: paper for paper in papers
                            if not paper["is_deleted"] and paper["id"] in allowed and paper["id"] not in excluded}
            self._boards = {}
            for board in boards:
                state = _parsed(board.pop("state_json"))
                board["papers"] = {*board_doc_ids(state), *(
                    item["sourceDocId"] for item in _entries(state, "items").values() if item.get("sourceDocId"))}
                # Not with a local-only paper, nor with one deleted for good, which may have been one.
                if board["papers"] <= allowed:
                    try:
                        text = _board_text(state, self._papers)
                    except (AttributeError, TypeError):  # a table with an empty row, say; the rest is still there
                        text = ""
                    self._boards[board["id"]] = {**board, "text": text}
            self._chats = [(exchanges, *place) for chat in chats
                           if (place := self._placed(conn, chat, len(allowed) < len(papers)))
                           and (exchanges := self._exchanges(conn, chat))]

            kinds: dict[str, set[str]] = defaultdict(set)
            for doc_id, kind in conn.execute(f"SELECT DISTINCT p.doc_id, p.kind {_INSIGHTS}", (username,)):
                kinds[self._refs[doc_id]].add("brief" if kind in _BRIEFS else "summary")
            for doc_id, in conn.execute(f"SELECT DISTINCT c.doc_id {_CODE}", (username,)):
                kinds[self._refs[doc_id]].add("code")
            for doc_id, _, _ in self._memos(conn):
                kinds[self._refs[doc_id]].add("memo")
        for board in self._boards.values():
            if board["text"]:
                kinds[self._refs[board["id"]]].add("whiteboard")
        for _, refs, _ in self._chats:
            for ref in refs:
                kinds[ref].add("question")

        shown = sorted([*self._papers.values(), *self._boards.values()], key=lambda row: row["created_at"], reverse=True)
        self.places = [Place(ref, row["id"], title if len(title) <= _TITLE_CHARS else title[:_TITLE_CHARS - 1] + "…",
                             tuple(kind for kind in KINDS if kind in kinds[ref]))
                       for row in shown if kinds.get(ref := self._refs[row["id"]]) and (title := _one_line(row["title"]))]
        # What the reader left themselves comes before papers that only have a Brief or a summary.
        self.places.sort(key=lambda place: set(place.kinds) <= {"brief", "summary"})
        if "c0" in kinds:
            self.places.append(Place("c0", "", OTHER_CHATS, ("question",)))

    def _placed(self, conn, chat: dict, has_local_only_paper: bool) -> tuple[tuple[str, ...], str] | None:
        """(places, title) of the chat, or None when it may not be looked up."""
        board = self._boards.get(chat["target"]) if chat["kind"] == "whiteboard" else None
        if chat["kind"] in ("document", "paper2code", "compare"):
            papers = chat["target"].split(",")
        elif has_local_only_paper or (chat["kind"] == "whiteboard" and not board):
            return None  # which papers a page, graph or board chat was about is not fully recorded
        else:
            papers = [row["doc_id"] for row in conn.execute(
                "SELECT doc_id FROM conversation_docs WHERE conversation_id = ?", (chat["id"],))]
            papers += board["papers"] if board else ()
        if any(paper not in self._papers for paper in papers):
            return None
        if board:
            return (self._refs[board["id"]],), _one_line(board["title"])
        if papers:
            return (tuple(self._refs[paper] for paper in papers),
                    " · ".join(_one_line(self._papers[paper]["title"]) for paper in papers))
        return ("c0",), _one_line(chat["title"])

    def _exchanges(self, conn, chat: dict) -> list[tuple]:
        """Every question of the chat that got an answer, with the answer. One that used a paper or a board
        which may not be looked up is left out."""
        table, cited = ("paper2code_chats", "NULL") if chat["kind"] == "paper2code" else (
            "chats", "(SELECT group_concat(DISTINCT e.doc_id) FROM chat_evidence e WHERE e.answer_message_id = chats.id)")
        rows = conn.execute(f"SELECT role, content, created_at, evidence_verification, {cited} AS cited FROM {table} "
                            "WHERE doc_id = ? AND conversation_id IS ? ORDER BY id", message_key(chat)).fetchall()
        usable = {*self._papers, *self._boards}
        return [(asked, answer) for asked, answer in zip(rows, rows[1:])
                if (asked["role"], answer["role"]) == ("user", "assistant") and _used(answer) <= usable]

    def _memos(self, conn) -> Iterator[tuple[str, str, str]]:
        """(document, date, text) of every memo that says something."""
        for row in conn.execute("SELECT m.doc_id, m.data, m.updated_at FROM memos m JOIN documents d ON d.id = m.doc_id "
                                "WHERE d.username = ?", (self._username,)).fetchall():
            for page_key, memos in _parsed(row["data"]).items():
                for memo in memos if isinstance(memos, list) else []:
                    text = _extract_memo_text(memo) if isinstance(memo, dict) else ""
                    if not text:
                        continue
                    page = _parse_memo_page_number(page_key, memo)
                    sentence = str(memo.get("sentenceText") or "").strip()
                    created = str(memo.get("createdAt") or "")
                    yield (row["doc_id"], created if re.match(r"\d{4}-\d\d-\d\d", created) else row["updated_at"],
                           (f"p.{page}: " if page else "") + text + (f" — {sentence}" if sentence and sentence != text else ""))

    def items(self) -> list[Item]:
        """Everything that can be found: Briefs first, then questions newest first, then the rest."""
        # ponytail: reads every text, about 10 ms for 250 items. SQLite FTS5 when a library passes 10,000 items.
        briefs: dict[str, tuple] = {}
        questions, rest = [], []
        with get_db() as conn:
            for doc_id, kind, content, saved_at in conn.execute(
                    f"SELECT p.doc_id, p.kind, p.content, p.saved_at {_INSIGHTS} ORDER BY p.kind, p.saved_at DESC", (self._username,)):
                if kind not in _BRIEFS:
                    rest.append((doc_id, "summary", saved_at, _summary_text(_parsed(content))))
                elif doc_id not in briefs and (text := "\n".join(_render_briefing_lines(_parsed(content)))):
                    briefs[doc_id] = (doc_id, "brief", saved_at, text)
            for doc_id, title, summary, original, changed, updated_at in conn.execute(
                    f"SELECT c.doc_id, c.title, c.summary, c.original_code, c.user_code, c.updated_at {_CODE} ORDER BY c.doc_id, c.position",
                    (self._username,)):
                rest.append((doc_id, "code", updated_at, "\n".join(filter(None, (title, summary, changed or original)))))
            rest += [(doc_id, "memo", date, text) for doc_id, date, text in self._memos(conn)]
        for exchanges, refs, title in self._chats:
            for asked, answer in exchanges:
                questions.append((answer["created_at"], refs, title, f"Q: {asked['content']}\nA: {answer['content']}"))

        def of_papers(found: Iterable[tuple]) -> list[Item]:
            return [Item((self._refs[doc_id],), _one_line(self._papers[doc_id]["title"]), kind, date[:10], text)
                    for doc_id, kind, date, raw in found if doc_id in self._papers and (text := clean(raw).strip())]

        questions.sort(key=lambda found: found[0], reverse=True)
        return [*of_papers(briefs.values()),
                *(Item(refs, title, "question", date[:10], clean(text)) for date, refs, title, text in questions),
                *of_papers(rest),
                *(Item((self._refs[board["id"]],), _one_line(board["title"]), "whiteboard", board["updated_at"][:10], clean(board["text"]))
                  for board in self._boards.values() if board["text"])]


# ── Search ───────────────────────────────────────────────

def _window(text: str, terms: Sequence[str], size: int) -> str:
    """The `size` characters of the text that hold the most different terms, with "…" where it was cut."""
    if len(text) <= size:
        return text
    lower, step = text.lower(), size // 4
    start = max(range(0, len(text) - size + step, step), key=lambda at: sum(term in lower[at:at + size] for term in terms))
    start = min(start, len(text) - size)
    return ("…" if start else "") + text[start:start + size] + ("…" if start + size < len(text) else "")


def search(items: Sequence[Item], words: str, question: str, refs: Collection[str] = ()) -> list[Item]:
    """The items that fit the search words and the question best, cut to what one answer gets.

    With `refs` only items of those places; when none of them fits, the first ones, so a request that names
    a paper always finds something. BM25 over all items, so a word is as rare as it is in the whole library.
    The name of the kind counts as text: "the Paper2Code one" names something that no stored text says."""
    terms = question_terms(words) + question_terms(question)
    texts = [f"{item.title}\n{KINDS[item.kind]}\n{item.text}".lower() for item in items]
    average = sum(map(len, texts)) / max(1, len(texts))
    ranks = [0.0] * len(items)
    for term in terms:
        counts = [text.count(term) for text in texts]
        having = sum(map(bool, counts))
        rarity = math.log(1 + (len(texts) - having + 0.5) / (having + 0.5))
        for n, count in enumerate(counts):
            ranks[n] += rarity * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * len(texts[n]) / average))
    named = [n for n, item in enumerate(items) if not refs or set(item.refs) & set(refs)]
    best = sorted((n for n in named if ranks[n] > 0), key=lambda n: -ranks[n])
    found, left = [], _FOUND_CHARS
    for n in (best or (named if refs else []))[:_FOUND_ITEMS]:
        if left < _LAST_ITEM_CHARS:
            break
        size = min(_ITEM_CHARS, left)
        found.append(replace(items[n], text=_window(items[n].text, terms, size)))
        left -= min(size, len(items[n].text))
    return found
