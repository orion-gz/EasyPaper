"""Text the global AI panel sees for page targets (library, notes, ...).

Privacy boundary: client-sent ids are untrusted. Only the user's own,
non-deleted documents of the given mode are ever read, and `local_only`
documents are dropped when the provider is external."""
import asyncio
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from services.db import db_get_annotations, db_get_memos, db_get_reading_time_stats, get_db
from services.knowledge_graph import get_activity_timeline, get_cached_reading_recommendations
from services.library import list_documents, list_folders
from services.paper_tags import iter_tag_records
from services.processing_policy import normalize_processing_policy

PAGE_CONTEXT_CHARS = 12_000
_OVERFLOW_RESERVE = 120  # room for the count line


@dataclass(frozen=True)
class PageState:
    selected_doc_ids: tuple[str, ...] = ()
    visible_doc_ids: tuple[str, ...] = ()
    period_days: int | None = None  # history only; None = all time


@dataclass(frozen=True)
class PageContext:
    text: str
    local_only_hidden: int


def _label(mode: str) -> str:
    return "논문" if mode == "research" else "문서"


def _title(doc: dict) -> str:
    return (doc.get("metadata") or {}).get("title") or doc.get("filename") or ""


def _documents(username: str, mode: str, external: bool) -> tuple[list[dict], int]:
    docs = list_documents(username, document_mode=mode)
    docs = [d for d in docs if d.get("username") == username and not d.get("is_deleted")]
    if not external:
        return docs, 0
    kept = [d for d in docs if normalize_processing_policy(d.get("processing_policy")) != "local_only"]
    return kept, len(docs) - len(kept)


def _ordered(docs: list[dict], selected, visible) -> list[dict]:
    by_id = {d["id"]: d for d in docs}
    out, seen = [], set()
    for doc_id in (*selected, *visible):
        if doc_id in by_id and doc_id not in seen:
            seen.add(doc_id)
            out.append(by_id[doc_id])
    return out + [d for d in docs if d["id"] not in seen]  # list_documents is created_at desc


def _status(doc: dict) -> str:
    meta = doc.get("metadata") or {}
    if meta.get("read") is True:
        return "완독"
    if isinstance(meta.get("last_page"), int) and not isinstance(meta.get("last_page"), bool):
        return f"읽는 중 p.{meta['last_page']}/{doc.get('total_pages')}"
    return "안 읽음"


def _fit(header_lines: list[str], blocks: list[tuple[str, dict]], overflow: str) -> str:
    """blocks are (text, doc). Blocks past the budget become one count line."""
    text = "\n".join(header_lines)
    used = len(text)
    left_out: list[dict] = []
    for block, doc in blocks:
        budget = PAGE_CONTEXT_CHARS - _OVERFLOW_RESERVE
        if left_out or used + 1 + len(block) > budget:
            if not left_out and "\n" in block:
                # multi-line block (notes): keep its title and as many items as fit
                kept = []
                size = used
                for line in block.split("\n"):
                    if size + 1 + len(line) > budget:
                        break
                    kept.append(line)
                    size += 1 + len(line)
                if len(kept) > 1:
                    text += "\n" + "\n".join(kept)
                    used = size
                    left_out.append(None)  # stop here; later papers are counted, not listed
                    continue
            left_out.append(doc)
            continue
        text += "\n" + block
        used += 1 + len(block)
    if any(d is not None for d in left_out):
        counts = {"완독": 0, "읽는 중": 0, "안 읽음": 0}
        left_out = [d for d in left_out if d is not None]
        for doc in left_out:
            counts[_status(doc).split(" p.")[0]] += 1
        text += (f"\n- 생략한 {overflow} {len(left_out)}편 "
                 f"(완독 {counts['완독']} · 읽는 중 {counts['읽는 중']} · 안 읽음 {counts['안 읽음']})")
    return text


def _header_extra(header: str, hidden: int, label: str) -> list[str]:
    lines = [header]
    if hidden:
        lines.append(f"- 로컬 전용 {label} {hidden}편은 외부 AI로 보내지 않아 뺐습니다.")
    return lines


def _library(username: str, mode: str, state: PageState, external: bool) -> PageContext:
    label = _label(mode)
    docs, hidden = _documents(username, mode, external)
    ids = {d["id"] for d in docs}
    selected = [i for i in dict.fromkeys(state.selected_doc_ids) if i in ids]
    visible = [i for i in dict.fromkeys(state.visible_doc_ids) if i in ids]
    folders = {f["id"]: f.get("name") or "" for f in list_folders(username)}
    blocks = []
    for doc in _ordered(docs, selected, visible):
        meta = doc.get("metadata") or {}
        bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
        year = str(bib.get("year") or meta.get("year") or "").strip()
        raw = bib.get("authors") or meta.get("authors")
        authors = (", ".join(str(a).strip() for a in raw[:3] if isinstance(a, str) and a.strip())
                   if isinstance(raw, list) else (str(raw).strip()[:160] if isinstance(raw, str) else ""))
        tags = ", ".join(r["name"] for r in iter_tag_records(meta)[:6])
        summary = str(meta.get("summary") or meta.get("abstract") or "").strip()[:200]
        head = f"- [{label}: {_title(doc)}]" + (f" ({year})" if year else "") + (f" {authors}" if authors else "")
        parts = [head]
        if tags:
            parts.append(f"태그: {tags}")
        folder = folders.get(doc.get("folder_id"))
        if folder:
            parts.append(f"폴더: {folder}")
        parts.append(_status(doc))
        if summary:
            parts.append(f"요약: {summary}")
        blocks.append((" | ".join(parts), doc))
    header = f"[라이브러리] {label} {len(docs)}편 · 선택 {len(selected)}편 · 화면 {len(visible)}편"
    return PageContext(_fit(_header_extra(header, hidden, label), blocks, label), hidden)


def _page_no(key) -> int:
    m = re.search(r"\d+", str(key))
    return int(m.group()) if m else 0


def _note_items(doc_id: str) -> list[tuple[int, str]]:
    memos = ((db_get_memos(doc_id) or {}).get("data")) or {}
    notes = ((db_get_annotations(doc_id) or {}).get("data")) or {}
    items: list[tuple[int, int, str]] = []  # (page, order, line)
    for key, entries in (memos.items() if isinstance(memos, dict) else []):
        for it in entries if isinstance(entries, list) else []:
            text = str((it.get("content") or "").strip() or it.get("sentenceText") or "").strip() if isinstance(it, dict) else ""
            if text:
                items.append((_page_no(key), 0, f"  - 메모 p.{_page_no(key)}: {text[:240]}"))
    kinds = {"highlight": "하이라이트", "underline": "밑줄"}
    for key, entries in (notes.items() if isinstance(notes, dict) else []):
        for it in entries if isinstance(entries, list) else []:
            if isinstance(it, dict) and it.get("type") in kinds and str(it.get("text") or "").strip():
                items.append((_page_no(key), 1, f"  - {kinds[it['type']]} p.{_page_no(key)}: {str(it['text']).strip()[:240]}"))
    items.sort(key=lambda x: x[:2])
    return [(p, line) for p, _, line in items]


def _notes(username: str, mode: str, state: PageState, external: bool) -> PageContext:
    label = _label(mode)
    docs, hidden = _documents(username, mode, external)
    ids = {d["id"] for d in docs}
    selected = [i for i in state.selected_doc_ids if i in ids]
    visible = [i for i in state.visible_doc_ids if i in ids]
    blocks = []
    for doc in _ordered(docs, selected, visible):
        lines = [line for _, line in _note_items(doc["id"])]
        if lines:
            blocks.append((f"[{label}: {_title(doc)}]\n" + "\n".join(lines), doc))
    header = f"[노트] {label} {len(blocks)}편의 메모·하이라이트·밑줄"
    return PageContext(_fit(_header_extra(header, hidden, label), blocks, label), hidden)


def _parse_ts(value) -> datetime | None:
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _allowed_ids(username: str, mode: str, external: bool) -> tuple[set[str], int]:
    """Doc ids (trashed included) of this mode whose activity may be shown, and
    how many local_only ones were dropped for an external provider."""
    docs = [d for d in list_documents(username, include_deleted=True, document_mode=mode) if d.get("username") == username]
    if not external:
        return {d["id"] for d in docs}, 0
    kept = {d["id"] for d in docs if normalize_processing_policy(d.get("processing_policy")) != "local_only"}
    return kept, len(docs) - len(kept)


def _hidden_chats(allowed: set[str], external: bool) -> set:
    """Question chats linked to any paper outside `allowed` (a compare question
    that mentions a local_only paper), dropped for an external provider."""
    if not external:
        return set()
    with get_db() as conn:
        rows = conn.execute("SELECT chat_id, doc_id FROM question_papers").fetchall()
    return {r["chat_id"] for r in rows if r["doc_id"] not in allowed}


def _minutes(seconds) -> int:
    return round((seconds or 0) / 60)


async def _history(username: str, mode: str, state: PageState, external: bool) -> PageContext:
    label = _label(mode)
    days = state.period_days
    events = await get_activity_timeline(username, mode)
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=days) if days else None

    def work():
        allowed, hidden = _allowed_ids(username, mode, external)
        by_id = {d["id"]: d for d in list_documents(username, include_deleted=True, document_mode=mode)}
        secs = db_get_reading_time_stats(username, days, document_mode=mode)["total_seconds_by_doc"]
        return hidden, allowed, by_id, secs, _hidden_chats(allowed, external)

    hidden, allowed, by_id, secs, hidden_chats = await asyncio.to_thread(work)
    groups: dict[str, dict] = {}
    for ev in sorted(events, key=lambda e: str(e.get("timestamp"))):
        doc_id = ev.get("doc_id")
        ts = _parse_ts(ev.get("timestamp"))
        if ts is None or doc_id not in allowed or (cutoff and ts < cutoff):
            continue
        g = groups.setdefault(doc_id, {"first": ts, "last": ts, "title": ev.get("doc_title") or "", "deleted": False, "q": []})
        g["first"], g["last"] = min(g["first"], ts), max(g["last"], ts)
        g["deleted"] = g["deleted"] or bool(ev.get("is_deleted"))
        if ev.get("type") == "question" and ev.get("summary") and ev.get("chat_id") not in hidden_chats:
            g["q"].append(str(ev["summary"]).strip())
    blocks = []
    for doc_id, g in sorted(groups.items(), key=lambda kv: kv[1]["last"], reverse=True):
        doc = by_id.get(doc_id) or {}
        title = _title(doc) if doc else g["title"]
        parts = [f"- [{label}: {title}]" + (" (삭제됨)" if g["deleted"] else "") + f" {g['first']:%Y-%m-%d}~{g['last']:%Y-%m-%d}",
                 f"읽은 시간 {_minutes(secs.get(doc_id))}분", _status(doc)]
        q = f"질문 {len(g['q'])}개" + (": " + " / ".join(g["q"][:5]) if g["q"] else "")
        blocks.append((" · ".join(parts) + " · " + q, doc))
    header = f"[읽기 기록] 최근 {days}일" if days else "[읽기 기록] 전체 기간"
    return PageContext(_fit(_header_extra(header, hidden, label), blocks, label), hidden)


async def _dashboard(username: str, mode: str, state: PageState, external: bool) -> PageContext:
    label = _label(mode)
    events, recs = await get_activity_timeline(username, mode), None
    if mode == "research":
        recs = await get_cached_reading_recommendations(username)

    def work():
        docs, hidden = _documents(username, mode, external)
        stats = db_get_reading_time_stats(username, 7, document_mode=mode)
        allowed = _allowed_ids(username, mode, external)[0]
        return docs, hidden, allowed, stats, _hidden_chats(allowed, external)

    docs, hidden, allowed, stats, hidden_chats = await asyncio.to_thread(work)
    by_doc, by_day = stats["total_seconds_by_doc"], stats["total_seconds_by_day"]
    all_by_doc = by_doc
    by_doc = {k: v for k, v in by_doc.items() if k in allowed}
    if set(all_by_doc) != set(by_doc):  # per-day rows can't be split by paper
        by_day = {}
        week = sum(by_doc.values())
    else:
        week = sum(by_day.values())

    def recent(d):
        return str((d.get("metadata") or {}).get("last_read_at") or "")

    read = sum((d.get("metadata") or {}).get("read") is True for d in docs)
    progress = sum(_status(d).startswith("읽는 중") for d in docs)
    out = _header_extra(f"[홈] {label} {len(docs)}편 · 완독 {read}편 · 읽는 중 {progress}편 · 최근 7일 읽은 시간 {_minutes(week)}분", hidden, label)
    line = lambda d: f"- [{label}: {_title(d)}] {_status(d)}"
    seen = sorted((d for d in docs if recent(d)), key=recent, reverse=True)[:10]
    if seen:
        out += [f"[최근 읽은 {label}]"] + [line(d) for d in seen]
    half = sorted((d for d in docs if isinstance((d.get("metadata") or {}).get("last_page"), int)
                   and (d.get("metadata") or {}).get("read") is not True), key=recent, reverse=True)[:10]
    if half:
        out += [f"[읽다 만 {label}]"] + [line(d) for d in half]
    if by_day:
        out += ["[최근 7일 읽은 시간]"] + [f"- {day} {_minutes(sec)}분" for day, sec in sorted(by_day.items())]
    live = {d["id"] for d in docs}
    qs = sorted((e for e in events if e.get("type") == "question" and e.get("doc_id") in live
                 and e.get("chat_id") not in hidden_chats and e.get("summary") and _parse_ts(e.get("timestamp"))),
                key=lambda e: _parse_ts(e["timestamp"]), reverse=True)[:10]
    if qs:
        out += ["[최근 질문]"] + [f"- [{label}: {e.get('doc_title') or ''}] {e['summary']}" for e in qs]
    if recs:
        out += ["[추천 후보 (OpenAlex 확인됨)]"] + [
            f"- {r.get('title')}" + (f" ({r['year']})" if r.get("year") else "") for r in recs if isinstance(r, dict) and r.get("title")]
    return PageContext("\n".join(out)[:PAGE_CONTEXT_CHARS], hidden)


async def build_page_context(username: str, kind: str, mode: str, state: PageState, *, external: bool) -> PageContext:
    if kind in ("history", "dashboard"):
        return await (_history if kind == "history" else _dashboard)(username, mode, state, external)
    builder = {"library": _library, "notes": _notes}.get(kind)
    if builder is None:
        raise ValueError(f"unsupported page kind: {kind}")
    return await asyncio.to_thread(builder, username, mode, state, external)
