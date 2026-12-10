"""Text the global AI panel sees for page targets (library, notes, ...).

Privacy boundary: client-sent ids are untrusted. Only the user's own,
non-deleted documents of the given mode are ever read, and `local_only`
documents are dropped when the provider is external."""
import asyncio
import re
from dataclasses import dataclass

from services.db import db_get_annotations, db_get_memos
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


async def build_page_context(username: str, kind: str, mode: str, state: PageState, *, external: bool) -> PageContext:
    # history and dashboard builders arrive in a later task
    builder = {"library": _library, "notes": _notes}.get(kind)
    if builder is None:
        raise ValueError(f"unsupported page kind: {kind}")
    return await asyncio.to_thread(builder, username, mode, state, external)
