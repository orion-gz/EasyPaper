"""Passage search across one user's whole library.

The command palette wants pages holding every typed word (`search_passages`); a question about the
library wants the few excerpts that best ground an answer (`retrieve_library_passages`).

Privacy boundary: every query is limited to the user's own, non-deleted documents of one mode, and
`local_only` documents are left out when the provider is external.
"""
import hashlib
import json
import math
import re
import sqlite3
import threading
from collections import Counter
from itertools import zip_longest
from typing import Iterable, Optional, Sequence

from services import context_retrieval as retrieval
from services.db import _escape_like, get_db
from services.llm_client import AnswerRestart

PASSAGE_RULE = """[Excerpts found in the text of the user's items]
Each excerpt below starts with [E:id], its page and its item's title.
- When the question is about what the items say, answer from the excerpts: name the item and put the exact [E:id] label right after each claim it supports.
- They are search hits, not the whole library. Ignore the ones that do not fit. If none answers the question, say the search did not find it instead of claiming no item covers it.
- When the question is about managing the library (what to read next, progress, grouping), ignore the excerpts."""

# Words that ask for something instead of naming a topic. Hangul entries are matched against stems.
_ASKING = frozenset("""
    paper papers document documents article articles library read reading next first suggest recommend
    list show tell find about should would could does have how why where when who are was were can
    group topic topics use uses used using compare summarize unread
    논문 문서 어떤 어느 무엇 뭐가 어디 어떻게 어떻 알려 알려줘 설명 설명해 정리 정리해 요약 요약해 비교 비교해 추천 추천해
    찾아 찾아줘 보여 다음 먼저 이번 주에 읽을 읽은 읽지 않은 읽어 읽어야 개야 묶어 묶어줘 나왔 나온
    있는 있어 해줘 대해 주제 주제별 내가 내용 라이브러리
    論文 论文 文書 文档 推薦 推荐 教え
""".split())
_MAX_TERMS = 16


def _scope(username: str, mode: str, doc_ids: Optional[Iterable[str]] = None, external: bool = False) -> tuple[str, list]:
    sql = "SELECT id FROM documents WHERE username = ? AND is_deleted = 0 AND document_mode = ?"
    params: list = [username, mode]
    if external:
        sql += " AND processing_policy != 'local_only'"
    if doc_ids:
        sql += " AND id IN (SELECT value FROM json_each(?))"
        params.append(json.dumps(list(doc_ids)))
    return sql, params


def _like(term: str) -> str:
    return f"%{_escape_like(term)}%"


def _titles(conn, doc_ids: Iterable[str]) -> dict[str, tuple[str, int]]:
    """doc_id -> (title, content revision)."""
    rows = conn.execute(
        "SELECT id, filename, metadata, content_revision FROM documents WHERE id IN (SELECT value FROM json_each(?))",
        (json.dumps(list(doc_ids)),)).fetchall()
    return {row["id"]: (json.loads(row["metadata"] or "{}").get("title") or row["filename"], int(row["content_revision"] or 1))
            for row in rows}


# ── Index upkeep ─────────────────────────────────────────

_index_lock = threading.Lock()
_unindexable: set[tuple[str, int]] = set()


def index_missing_documents(username: str) -> int:
    """Index documents that have no search rows yet, from their cached pages.

    The index is derived data: sync and backup import drop it, and a document gets it back only when
    opened. Documents without cached pages are left for that moment, since parsing a PDF is slow."""
    if not _index_lock.acquire(blocking=False):
        return 0
    indexed = 0
    try:
        with get_db() as conn:
            missing = [dict(row) for row in conn.execute(
                """SELECT id, pdf_path, parser_engine, parser_version, content_kind, content_revision FROM documents
                   WHERE username = ? AND is_deleted = 0 AND id NOT IN (SELECT doc_id FROM document_chunks_fts)""",
                (username,))]
        from services.cache import get_cached_pages
        from services.web_import import pages_from_manifest
        for doc in missing:
            key = (doc["id"], int(doc["content_revision"] or 1))
            if key in _unindexable:
                continue
            try:
                pages = (pages_from_manifest(doc["pdf_path"]) if doc["content_kind"] == "html_article"
                         else get_cached_pages(doc["id"], doc["pdf_path"], doc["parser_engine"], doc["parser_version"]))
            except Exception:
                pages = None
            if pages and retrieval.index_document_chunks(doc["id"], pages):
                indexed += 1
            else:
                _unindexable.add(key)
    except sqlite3.OperationalError:  # SQLite built without FTS5
        pass
    finally:
        _index_lock.release()
    return indexed


# ── Command palette ──────────────────────────────────────

def _first_match(text: str, words: Sequence[str]) -> tuple[int, int]:
    phrase = r"\s+".join(map(re.escape, words))
    match = (re.search(phrase, text, re.IGNORECASE)
             or re.search("|".join(map(re.escape, words)), text, re.IGNORECASE))
    return match.span() if match else (0, 0)


def _window(text: str, words: Sequence[str], before: int = 60, size: int = 200) -> str:
    text = " ".join(text.split())
    start = max(0, _first_match(text, words)[0] - before)
    if start:  # begin at a word
        start = text.find(" ", start, start + 20) + 1 or start
    return ("…" if start else "") + text[start:start + size].rstrip() + ("…" if len(text) > start + size else "")


def _quote(text: str, words: Sequence[str]) -> str:
    """The words around the match, for the viewer to highlight on the page."""
    start, end = _first_match(text, words)
    if start == end:
        return ""
    left, right = max(0, start - 40), end + 40
    left = left if left == 0 else (text.find(" ", left, start) + 1 or start)
    cut = text.rfind(" ", end, right)
    return " ".join(text[left:cut if len(text) > right and cut > 0 else right].split())


def search_passages(username: str, query: str, mode: str, limit: int = 20, per_doc: int = 2) -> list[dict]:
    """Pages whose original text or translation holds every word of the query, best first."""
    tokens = list(dict.fromkeys(retrieval.tokenize_multilingual(query)))[:_MAX_TERMS]
    if not tokens:
        return []
    words = [word for word in (re.sub(r"^\W+|\W+$", "", part) for part in query.split()) if word][:_MAX_TERMS]
    scope, params = _scope(username, mode)
    hits: list[dict] = []
    with get_db() as conn:
        try:
            if retrieval.has_spaceless_script(query):
                # unicode61 keeps a run of CJK text as one token, so MATCH cannot find words inside it.
                holds = " AND ".join("content LIKE ? ESCAPE '\\'" for _ in words)
                rows = conn.execute(
                    f"SELECT doc_id, page_num, content FROM document_chunks_fts WHERE {holds} AND doc_id IN ({scope}) LIMIT 200",
                    [*map(_like, words), *params]).fetchall()
            else:
                match = "{content} : (" + " AND ".join(f'"{token}"*' for token in tokens) + ")"
                rows = conn.execute(
                    f"""SELECT doc_id, page_num, content FROM document_chunks_fts
                        WHERE document_chunks_fts MATCH ? AND doc_id IN ({scope}) ORDER BY rank LIMIT 200""",
                    [match, *params]).fetchall()
            hits = [{"doc_id": r["doc_id"], "page": int(r["page_num"]), "text": _window(r["content"], words),
                     "quote": _quote(r["content"], words)} for r in rows]
        except sqlite3.OperationalError:  # SQLite built without FTS5
            pass
        # The raw LIKE is a cheap filter; the second one looks at the translation alone, because the
        # stored JSON also holds its keys and the source sentences.
        body = "CASE WHEN json_valid(t.translation) THEN json_extract(t.translation, '$.translation') ELSE t.translation END"
        holds = " AND ".join("t.translation LIKE ? ESCAPE '\\'" for _ in words)
        inside = " AND ".join("body LIKE ? ESCAPE '\\'" for _ in words)
        rows = conn.execute(
            f"""SELECT * FROM (SELECT t.doc_id, t.page_num, {body} AS body FROM translations t
                    JOIN documents d ON d.id = t.doc_id AND d.content_revision = t.content_revision
                    WHERE t.doc_id IN ({scope}) AND t.page_num > 0 AND {holds} ORDER BY t.saved_at DESC)
                WHERE {inside} LIMIT 200""",
            [*params, *map(_like, words), *map(_like, words)]).fetchall()
        hits += [{"doc_id": r["doc_id"], "page": int(r["page_num"]), "text": _window(r["body"], words)} for r in rows]

        found, pages, counts = [], set(), {}
        for hit in hits:
            place = (hit["doc_id"], hit["page"])
            if place in pages or counts.get(hit["doc_id"], 0) >= per_doc:
                continue
            pages.add(place)
            counts[hit["doc_id"]] = counts.get(hit["doc_id"], 0) + 1
            found.append(hit)
            if len(found) == limit:
                break
        titles = _titles(conn, counts)
    return [{"kind": "passage", "title": titles[hit["doc_id"]][0], **hit} for hit in found]


# ── Library questions ────────────────────────────────────

def _is_hangul(token: str) -> bool:
    return "가" <= token[0] <= "힣"


def _stem(token: str) -> str:
    # ponytail: dropping the last one or two syllables stands in for a Korean stemmer ("어텐션은" -> "어텐션").
    # Use a morphological analyser if short nouns start pulling in unrelated pages.
    return token[:-2] if len(token) > 4 else token[:-1] if len(token) > 2 else token


def question_terms(question: str) -> list[str]:
    """The topic words of a question: no request words, Hangul cut to stems, no kana-only bigrams."""
    terms = []
    for token in retrieval._tokens(question):
        token = re.sub(r"(?<=[a-z0-9])[가-힣]+$", "", token)  # the particle in "lora는"
        term = _stem(token) if _is_hangul(token) else token
        if token in _ASKING or term in _ASKING or (term.isascii() and len(term) < 3 and not re.search(r"\d", term)):
            continue
        if all("\u3040" <= ch <= "\u309f" for ch in term):
            continue
        terms.append(term)
    return list(dict.fromkeys(terms))[:_MAX_TERMS]


def language_to_search(username: str, mode: str, terms: Sequence[str], doc_ids=None, external: bool = False) -> str:
    """The library's main language when the question barely has words in its script, else ''."""
    scope, params = _scope(username, mode, doc_ids, external)
    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT source_language, detected_source_language, COUNT(*) AS n FROM documents
                WHERE id IN ({scope}) GROUP BY 1, 2 ORDER BY n DESC""", params).fetchall()
    for row in rows:
        lang = retrieval._resolve_doc_source_lang(dict(row))
        if lang:
            scripts = retrieval._scripts_for_language(lang)
            known = [term for term in terms if retrieval._char_script_group(term[0]) in scripts]
            return lang if terms and scripts and len(known) < 2 else ""
    return ""


def _ranked_scan(conn, select: str, column: str, terms: Sequence[str], params: Sequence) -> list[dict]:
    """Rows whose `column` holds any term (lower case), ordered by how many rare terms they hold.

    Python looks for the terms because SQL would read the long text again for every one of them."""
    rows, held = [], []
    for row in conn.execute(select, params):
        text = row[column].lower()
        hits = [i for i, term in enumerate(terms) if term in text]
        if hits:
            rows.append(dict(row))
            if column == "translation":
                del rows[-1][column]  # a whole page; the caller only needs its place
            held.append(hits)
    counts = Counter(i for hits in held for i in hits)
    scores = [sum(math.log(1 + len(rows) / (1 + counts[i])) for i in hits) for hits in held]
    return [rows[i] for i in sorted(range(len(rows)), key=lambda i: -scores[i])]


def _evidence(row: dict, titles: dict[str, tuple[str, int]]) -> dict:
    title, revision = titles[row["doc_id"]]
    content = str(row["content"]).strip()
    page, ordinal = int(row["page_num"]), int(row["ordinal"])
    section = "" if re.fullmatch(r"Page \d+", row["section"] or "") else row["section"]
    identity = f"{row['doc_id']}:{revision}:{page}:{ordinal}:{content}"
    return {
        "evidence_id": "lib_" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16],
        "doc_id": row["doc_id"], "content_revision": revision, "page_num": page,
        "section": f"{title} · {section}" if section else title, "quote": content, "occurrence": 1,
    }


def retrieve_library_passages(username: str, mode: str, terms: Sequence[str], *, extra_terms: Sequence[str] = (),
                              doc_ids=None, external: bool = False, budget: int = 12_000, max_chunks: int = 8) -> list[dict]:
    """Excerpts that best match the terms, spread over several documents, as evidence items."""
    # Added keywords are in the documents' language, so they lead the original-text search.
    searched = list(dict.fromkeys([*(t for term in extra_terms for t in question_terms(term)), *terms]))[:_MAX_TERMS]
    if not searched:
        return []
    doc_ids = list(doc_ids or ())
    scope, params = _scope(username, mode, doc_ids, external)
    spaceless = [term for term in searched if retrieval.has_spaceless_script(term)]
    spaced = [term for term in searched if term not in spaceless]
    chunk = "SELECT doc_id, page_num, ordinal, section, content FROM document_chunks_fts"
    groups: list[list[dict]] = []
    with get_db() as conn:
        try:
            if spaced:
                match = " OR ".join(f'"{term}"' + ("*" if _is_hangul(term) else "") for term in spaced)
                groups.append([dict(row) for row in conn.execute(
                    f"{chunk} WHERE document_chunks_fts MATCH ? AND doc_id IN ({scope}) ORDER BY rank LIMIT 60",
                    ["{content} : (" + match + ")", *params])])
            if spaceless:
                groups.append(_ranked_scan(conn, f"{chunk} WHERE doc_id IN ({scope})", "content", spaceless, params)[:60])
            # ponytail: a full scan of the translations per question. Index them in FTS5 if it gets slow.
            pages = [(row["doc_id"], int(row["page_num"])) for row in _ranked_scan(
                conn, f"""SELECT t.doc_id, t.page_num, t.translation FROM translations t
                          JOIN documents d ON d.id = t.doc_id AND d.content_revision = t.content_revision
                          WHERE t.doc_id IN ({scope}) AND t.page_num > 0""",
                "translation", list(terms), params)[:30]] if terms else []
            if pages:
                order = {place: i for i, place in reversed(list(enumerate(pages)))}
                rows = [dict(row) for row in conn.execute(
                    chunk + """ WHERE doc_id IN (SELECT value FROM json_each(?))
                                  AND page_num IN (SELECT value FROM json_each(?))""",
                    [json.dumps([doc for doc, _ in order]), json.dumps([page for _, page in order])])]
                rows = [row for row in rows if (row["doc_id"], int(row["page_num"])) in order]
                groups.append(sorted(rows, key=lambda r: (order[r["doc_id"], int(r["page_num"])], int(r["ordinal"]))))
        except sqlite3.OperationalError:  # SQLite built without FTS5
            return []

        per_doc = max(3, max_chunks // len(doc_ids)) if doc_ids else 3
        chosen, seen, counts, used = [], set(), {}, 0
        for row in (row for tier in zip_longest(*groups) for row in tier if row):
            key = (row["doc_id"], row["page_num"], row["ordinal"])
            if key in seen or counts.get(row["doc_id"], 0) >= per_doc or used + len(row["content"]) > budget:
                continue
            seen.add(key)
            counts[row["doc_id"]] = counts.get(row["doc_id"], 0) + 1
            used += len(row["content"])
            chosen.append(row)
            if len(chosen) == max_chunks:
                break
        titles = _titles(conn, counts)
    return [_evidence(row, titles) for row in chosen]


def restore_library_passages(username: str, mode: str, wanted: dict[str, int], external: bool = False) -> list[dict]:
    """Evidence a resumed CLI session saw in an earlier turn, found again by id. wanted: id -> page."""
    if not wanted:
        return []
    scope, params = _scope(username, mode, None, external)
    with get_db() as conn:
        rows = [dict(row) for row in conn.execute(
            f"""SELECT doc_id, page_num, ordinal, section, content FROM document_chunks_fts
                WHERE page_num IN (SELECT value FROM json_each(?)) AND doc_id IN ({scope})""",
            [json.dumps(sorted(set(wanted.values()))), *params])]
        titles = _titles(conn, {row["doc_id"] for row in rows})
    return [item for item in (_evidence(row, titles) for row in rows) if item["evidence_id"] in wanted]


_LABEL = re.compile(r"\[E:([A-Za-z0-9_-]+)\]")
_OPEN_LABEL = re.compile(r"\[(?:E(?::[A-Za-z0-9_-]{0,64})?)?$")


class CitedAnswer:
    """Shows [E:id] labels as [p.N] while an answer streams, and remembers what each one points to."""

    def __init__(self, evidence: Sequence[dict], restore):
        self.evidence = list(evidence)
        self._restore = restore  # async (ids) -> evidence from earlier turns
        self._raw = ""

    def _shown(self, text: str) -> str:
        return retrieval.validate_evidence_citations(text, self.evidence)[0]

    async def stream(self, tokens):
        pending = ""
        async for token in tokens:
            if not isinstance(token, str):
                yield token
                continue
            if isinstance(token, AnswerRestart):
                self._raw = pending = ""
                yield AnswerRestart()
            if not self._raw:
                token = token.lstrip()  # the saved answer is stripped, and citation offsets count from its start
            self._raw += token
            pending += token
            half = _OPEN_LABEL.search(pending)
            cut = half.start() if half else len(pending)
            ready, pending = pending[:cut], pending[cut:]
            if ready:
                yield await self._resolve(ready)
        if pending:
            yield pending

    async def _resolve(self, text: str) -> str:
        known = {item["evidence_id"] for item in self.evidence}
        unknown = [label for label in _LABEL.findall(text) if label not in known]
        if unknown:
            self.evidence += await self._restore(unknown)
        return self._shown(text)

    def result(self) -> tuple[list[dict], dict]:
        """(cited evidence, verification) for the UI. Library answers also state counts and progress
        from the list, so an uncited number is not a risk here; only an unknown label is."""
        _, cited, verification = retrieval.validate_evidence_citations(self._raw, self.evidence)
        risks = [risk for risk in verification["risks"] if risk == "invalid_evidence_id"]
        return cited, {**verification, "risks": risks, "uncited_numeric_claims": [],
                       "status": "risk" if risks else "verified_structure"}
