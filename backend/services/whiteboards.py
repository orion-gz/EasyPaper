"""Research Whiteboard persistence, validation, graph link suggestions, and AI synthesis."""

from __future__ import annotations

import asyncio
import json
import math
import uuid
from typing import Any, AsyncGenerator, Dict, List, Optional

from fastapi import HTTPException

from services.db import (
    db_create_whiteboard,
    db_delete_whiteboard,
    db_get_paper_edges_for_docs,
    db_get_shared_concepts_for_docs,
    db_get_whiteboard,
    db_list_whiteboards,
    db_update_whiteboard,
)
from services.ownership import require_owned_documents

MAX_WHITEBOARD_STATE_BYTES = 10 * 1024 * 1024  # 10 MiB
PREVIEW_MAX_SHAPES = 200
MAX_SYNTHESIS_DOCS = 8
SYNTHESIS_TOTAL_CONTEXT_CHARS = 32_000

DEFAULT_VIEWPORT: Dict[str, float] = {"x": 0.0, "y": 0.0, "zoom": 1.0}


def default_whiteboard_state() -> Dict[str, Any]:
    return {
        "schemaVersion": 1,
        "gridStyle": "dots",
        "groups": {},
        "items": {},
        "frames": {},
        "connectors": {},
        "strokes": [],
        "savedViews": [],
    }


def normalize_viewport(raw: Any) -> Dict[str, float]:
    if not isinstance(raw, dict):
        return dict(DEFAULT_VIEWPORT)
    try:
        x = float(raw.get("x", 0.0))
        y = float(raw.get("y", 0.0))
        zoom = float(raw.get("zoom", 1.0))
    except (TypeError, ValueError):
        return dict(DEFAULT_VIEWPORT)
    if zoom <= 0:
        zoom = 1.0
    zoom = max(0.08, min(4.0, zoom))
    return {"x": x, "y": y, "zoom": zoom}


def normalize_whiteboard_state(raw: Any) -> Dict[str, Any]:
    base = default_whiteboard_state()
    if not isinstance(raw, dict):
        return base
    base["schemaVersion"] = int(raw.get("schemaVersion") or 1)
    grid_style = raw.get("gridStyle")
    base["gridStyle"] = grid_style if grid_style in ("dots", "grid", "none") else "dots"
    for dict_field in ("groups", "items", "frames", "connectors"):
        val = raw.get(dict_field)
        base[dict_field] = val if isinstance(val, dict) else {}
    for list_field in ("strokes", "savedViews"):
        val = raw.get(list_field)
        base[list_field] = val if isinstance(val, list) else []
    return base


def encode_and_validate_state(state: Any) -> str:
    normalized = normalize_whiteboard_state(state)
    encoded = json.dumps(normalized, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_WHITEBOARD_STATE_BYTES:
        raise HTTPException(
            status_code=413,
            detail="화이트보드 상태 데이터는 10MiB 이하여야 합니다.",
        )
    return encoded


def _parse_json(raw: Optional[str], fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, type(fallback)) else fallback
    except (TypeError, json.JSONDecodeError):
        return fallback


def board_doc_ids(state: Dict[str, Any]) -> List[str]:
    """The papers on a board: every group and item that carries a docId, in board order."""
    doc_ids: Dict[str, None] = {}
    for bucket in ("groups", "items"):
        entries = state.get(bucket) or {}
        if isinstance(entries, dict):
            for entry in entries.values():
                if isinstance(entry, dict) and isinstance(entry.get("docId"), str) and entry["docId"]:
                    doc_ids[entry["docId"]] = None
    return list(doc_ids)


def summarize_state(state: Dict[str, Any]) -> Dict[str, int]:
    items = state.get("items") or {}
    return {
        "paper_count": len(board_doc_ids(state)),
        "item_count": len(items) if isinstance(items, dict) else 0,
        "connector_count": len(state.get("connectors") or {}) if isinstance(state.get("connectors"), dict) else 0,
    }


def preview_shapes(state: Dict[str, Any]) -> List[List[Any]]:
    """Board outline for list thumbnails: ``[kind, x, y, w, h]`` per frame, then per item.

    ``kind`` is ``"frame"`` or the item type; items without a size get a card-sized box.
    """
    shapes: List[List[Any]] = []
    for field in ("frames", "items"):
        for entry in (state.get(field) or {}).values():
            if not isinstance(entry, dict):
                continue
            try:
                box = [float(entry["x"]), float(entry["y"]), float(entry.get("w") or 160), float(entry.get("h") or 120)]
            except (KeyError, TypeError, ValueError):
                continue
            # JSON responses refuse NaN/inf.
            if not all(math.isfinite(v) for v in box) or box[2] <= 0 or box[3] <= 0:
                continue
            kind = "frame" if field == "frames" else str(entry.get("type") or "")[:20]
            shapes.append([kind, *(round(v) for v in box)])
            if len(shapes) >= PREVIEW_MAX_SHAPES:
                return shapes
    return shapes


def serialize_whiteboard_summary(row: Dict[str, Any]) -> Dict[str, Any]:
    state = normalize_whiteboard_state(_parse_json(row.get("state_json"), {}))
    counts = summarize_state(state)
    return {
        "id": row["id"],
        "title": row["title"],
        "version": int(row.get("version") or 1),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "preview": preview_shapes(state),
        **counts,
    }


def serialize_whiteboard_detail(row: Dict[str, Any]) -> Dict[str, Any]:
    viewport = normalize_viewport(_parse_json(row.get("viewport_json"), {}))
    state = normalize_whiteboard_state(_parse_json(row.get("state_json"), {}))
    counts = summarize_state(state)
    return {
        "id": row["id"],
        "title": row["title"],
        "viewport": viewport,
        "state": state,
        "version": int(row.get("version") or 1),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        **counts,
    }


def list_whiteboards(username: str) -> List[Dict[str, Any]]:
    rows = db_list_whiteboards(username)
    return [serialize_whiteboard_summary(row) for row in rows]


def get_whiteboard(board_id: str, username: str) -> Dict[str, Any]:
    row = db_get_whiteboard(board_id, username)
    if not row:
        raise HTTPException(status_code=404, detail="화이트보드를 찾을 수 없습니다.")
    return serialize_whiteboard_detail(row)


def create_whiteboard(
    username: str,
    title: str,
    viewport: Optional[Dict[str, Any]] = None,
    state: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    clean_title = (title or "").strip()[:120] or "Untitled Whiteboard"
    board_id = f"wb_{uuid.uuid4().hex[:16]}"
    viewport_json = json.dumps(normalize_viewport(viewport), ensure_ascii=False, separators=(",", ":"))
    state_json = encode_and_validate_state(state or default_whiteboard_state())
    row = db_create_whiteboard(board_id, username, clean_title, viewport_json, state_json)
    return serialize_whiteboard_detail(row)


def update_whiteboard(
    board_id: str,
    username: str,
    *,
    title: Optional[str] = None,
    viewport: Optional[Dict[str, Any]] = None,
    state: Optional[Dict[str, Any]] = None,
    expected_version: Optional[int] = None,
) -> Dict[str, Any]:
    clean_title = None
    if title is not None:
        clean_title = title.strip()[:120] or "Untitled Whiteboard"
    viewport_json = (
        json.dumps(normalize_viewport(viewport), ensure_ascii=False, separators=(",", ":"))
        if viewport is not None
        else None
    )
    state_json = encode_and_validate_state(state) if state is not None else None
    row, conflict = db_update_whiteboard(
        board_id,
        username,
        title=clean_title,
        viewport_json=viewport_json,
        state_json=state_json,
        expected_version=expected_version,
    )
    if not row:
        raise HTTPException(status_code=404, detail="화이트보드를 찾을 수 없습니다.")
    if conflict:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "화이트보드가 다른 탭이나 기기에서 수정되었습니다.",
                "server_version": row["version"],
                "updated_at": row["updated_at"],
            },
        )
    return serialize_whiteboard_detail(row)


def duplicate_whiteboard(board_id: str, username: str, new_title: Optional[str] = None) -> Dict[str, Any]:
    source = db_get_whiteboard(board_id, username)
    if not source:
        raise HTTPException(status_code=404, detail="화이트보드를 찾을 수 없습니다.")
    title = (new_title or "").strip()[:120] or f"{source['title']} (Copy)"[:120]
    new_id = f"wb_{uuid.uuid4().hex[:16]}"
    row = db_create_whiteboard(new_id, username, title, source["viewport_json"], source["state_json"])
    return serialize_whiteboard_detail(row)


def delete_whiteboard(board_id: str, username: str) -> bool:
    deleted = db_delete_whiteboard(board_id, username)
    if not deleted:
        raise HTTPException(status_code=404, detail="화이트보드를 찾을 수 없습니다.")
    from services.conversations import delete_conversations_for
    delete_conversations_for(username, "whiteboard", board_id)
    return True


def get_suggested_links(username: str, doc_ids: List[str]) -> List[Dict[str, Any]]:
    """Suggest connections between papers on the board separated by Lineage, Domain, and Methodology."""
    from services.knowledge_graph import (
        _build_axis_relation_edges,
        compute_bibliographic_coupling_edges,
    )
    from services.db import db_get_concepts_for_docs

    deduped = list(dict.fromkeys(d for d in doc_ids if isinstance(d, str) and d))
    if len(deduped) < 2:
        return []
    docs = require_owned_documents(deduped, username)
    suggestions: List[Dict[str, Any]] = []
    seen_pairs: set[tuple[str, str, str]] = set()
    paper_edges = db_get_paper_edges_for_docs(deduped)
    concept_links = db_get_concepts_for_docs(deduped)

    # 1. Persisted citation / user_link edges (skip internal dismissed_link / verified_relation)
    for edge in paper_edges:
        a = edge.get("doc_id_a")
        b = edge.get("doc_id_b")
        if not a or not b or a == b:
            continue
        edge_type = edge.get("edge_type") or "citation"
        if edge_type in {"dismissed_link", "verified_relation"}:
            continue
        relation_type = "cites" if "cit" in edge_type.lower() else "related"
        pair_key = (a, b, relation_type)
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)
        detail = edge.get("detail") if isinstance(edge.get("detail"), dict) else {}
        label = detail.get("label") or ("Cites" if relation_type == "cites" else "Related")
        suggestions.append({
            "id": f"sug_{a}_{b}_{relation_type}",
            "from_doc_id": a,
            "to_doc_id": b,
            "relation_type": relation_type,
            "match_axis": "lineage",
            "label": label,
            "reason": detail.get("reason") or detail.get("context") or detail.get("matched_title") or edge_type,
            "strength": float(detail.get("score") or 0.95),
            "source": "citation" if relation_type == "cites" else "user_link",
        })

    # 2. Bibliographic coupling (shared references >= 2)
    for edge in compute_bibliographic_coupling_edges(docs, paper_edges, min_shared=2):
        a = str(edge.get("source") or "").removeprefix("paper:")
        b = str(edge.get("target") or "").removeprefix("paper:")
        ref_cnt = int(edge.get("shared_ref_count") or 0)
        pair_key = (min(a, b), max(a, b), "bib_coupling")
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)
        suggestions.append({
            "id": f"sug_{a}_{b}_bib",
            "from_doc_id": a,
            "to_doc_id": b,
            "relation_type": "related",
            "match_axis": "lineage",
            "label": f"Shared {ref_cnt} refs",
            "reason": f"Shares {ref_cnt} references",
            "strength": float(edge.get("score") or 0.78),
            "source": "bib_coupling",
        })

    # 3. Structured 2-axis relations (Domain & Methodology — LLM-verified + strict axis profile)
    axis_edges, _covered_pairs, rejected_pairs = _build_axis_relation_edges(docs, paper_edges, concept_links)
    axis_by_pair: Dict[tuple[str, str], Dict[str, Any]] = {}
    for edge in axis_edges:
        a = str(edge.get("source") or "").removeprefix("paper:")
        b = str(edge.get("target") or "").removeprefix("paper:")
        pair = (min(a, b), max(a, b))
        entry = axis_by_pair.setdefault(pair, {
            "domains": [], "methods": [], "verified": False, "score": 0.0, "reason": "",
        })
        if edge["type"] == "same_domain":
            for d in edge.get("shared_domains") or ([edge["shared_domain"]] if edge.get("shared_domain") else []):
                if d and d not in entry["domains"]:
                    entry["domains"].append(d)
        elif edge["type"] == "same_method":
            for m in edge.get("shared_methods") or ([edge["shared_method"]] if edge.get("shared_method") else []):
                if m and m not in entry["methods"]:
                    entry["methods"].append(m)
        entry["verified"] = entry["verified"] or bool(edge.get("verified"))
        entry["score"] = max(entry["score"], float(edge.get("score") or 0.65))
        if edge.get("reason") and (edge.get("verified") or not entry["reason"]):
            entry["reason"] = str(edge["reason"])

    for (a, b), info in axis_by_pair.items():
        if info["domains"] and info["methods"]:
            m_axis = "both"
            rel_type = "compares"
            label = ", ".join((info["domains"][:1] + info["methods"][:1]))
            src = "verified_both" if info["verified"] else "domain_and_method"
            strength = min(0.96, max(0.84, info["score"]))
            reason = info["reason"] or f"Domain ({', '.join(info['domains'][:2])}) & Method ({', '.join(info['methods'][:2])})"
        elif info["domains"]:
            m_axis = "domain"
            rel_type = "compares"
            label = ", ".join(info["domains"][:2])
            src = "verified_domain" if info["verified"] else "same_domain"
            strength = min(0.90, max(0.68, info["score"]))
            reason = info["reason"] or f"Same domain: {', '.join(info['domains'][:2])}"
        else:
            m_axis = "method"
            rel_type = "related"
            label = ", ".join(info["methods"][:2])
            src = "verified_method" if info["verified"] else "same_method"
            strength = min(0.86, max(0.64, info["score"]))
            reason = info["reason"] or f"Same methodology: {', '.join(info['methods'][:2])}"
        pair_key = (a, b, m_axis)
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)
        suggestions.append({
            "id": f"sug_{a}_{b}_{m_axis}",
            "from_doc_id": a,
            "to_doc_id": b,
            "relation_type": rel_type,
            "match_axis": m_axis,
            "shared_domains": info["domains"],
            "shared_methods": info["methods"],
            "verified": info["verified"],
            "label": label or m_axis,
            "reason": reason,
            "strength": round(strength, 3),
            "source": src,
        })

    # 4. Shared concepts extracted into paper_concepts (respecting rejected_pairs)
    shared_concepts = db_get_shared_concepts_for_docs(deduped)
    for (a, b), concepts in shared_concepts.items():
        if not concepts:
            continue
        pair_canon = (min(a, b), max(a, b))
        if pair_canon in rejected_pairs or pair_canon in axis_by_pair:
            continue
        pair_key = (a, b, "compares")
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)
        top_concepts = sorted(set(concepts))[:3]
        suggestions.append({
            "id": f"sug_{a}_{b}_concepts",
            "from_doc_id": a,
            "to_doc_id": b,
            "relation_type": "compares",
            "match_axis": "lexical",
            "label": ", ".join(top_concepts),
            "reason": f"Shared concepts ({len(concepts)}): {', '.join(top_concepts)}",
            "strength": min(1.0, 0.4 + 0.15 * len(concepts)),
            "source": "shared_concepts",
            "concepts": top_concepts,
        })

    suggestions.sort(key=lambda item: item["strength"], reverse=True)
    return suggestions[:40]


_SYNTHESIS_UI_COPY = {
    "ko": {
        "empty_selection": "종합 노트를 생성할 논문, 페이지 또는 메모를 하나 이상 선택해 주세요.",
        "default_prompt": "선택된 논문·페이지·메모의 핵심 내용, 공통점과 차이점, 그리고 후속 연구 질문을 구조화된 연구 노트로 정리해 주세요.",
    },
    "en": {
        "empty_selection": "Select at least one paper, page, or note to synthesize.",
        "default_prompt": "Synthesize the selected papers, pages, and notes into key takeaways, comparisons, and open research questions.",
    },
    "ja": {
        "empty_selection": "統合ノートを作成するには、論文・ページ・メモを1つ以上選択してください。",
        "default_prompt": "選択された論文・ページ・メモの要点、共通点と相違点、今後の研究課題を構造化された研究ノートにまとめてください。",
    },
    "zh-Hans": {
        "empty_selection": "请至少选择一篇论文、一个页面或一条笔记以生成综合笔记。",
        "default_prompt": "请将所选论文、页面和笔记的核心要点、异同点以及后续研究问题整理为结构化的研究笔记。",
    },
}


def _synthesis_ui_copy(locale: Optional[str]) -> Dict[str, str]:
    from services.languages import normalize_ui_locale

    if isinstance(locale, str) and locale.strip():
        try:
            return _SYNTHESIS_UI_COPY[normalize_ui_locale(locale)]
        except ValueError:
            pass
    return _SYNTHESIS_UI_COPY["en"]


async def stream_whiteboard_synthesis(
    username: str,
    *,
    prompt: str,
    doc_selections: List[Dict[str, Any]],
    notes: List[Dict[str, Any]],
    language: Optional[str] = None,
    ui_locale: Optional[str] = None,
) -> AsyncGenerator[str, None]:
    """Build grounded context from selected board items and stream a Markdown research note."""
    from routers.upload import ensure_session, sessions
    from services.languages import UI_LOCALES, language_name, normalize_ui_locale, resolve_output_language
    from services.llm_client import stream_chat
    from services.processing_policy import ensure_documents_processing_allowed
    from services.rate_limiter import enforce_rate_limit

    resolved_lang = resolve_output_language(scope="workspace", requested=language, username=username)
    if ui_locale is not None and ui_locale.strip():
        label_locale = ui_locale
    elif language is not None and language.strip():
        try:
            label_locale = normalize_ui_locale(resolved_lang)
        except ValueError:
            label_locale = "en"
    elif resolved_lang in UI_LOCALES:
        label_locale = resolved_lang
    else:
        label_locale = resolve_output_language(scope="ui", username=username)
    ui_copy = _synthesis_ui_copy(label_locale)

    doc_ids: List[str] = []
    pages_by_doc: Dict[str, List[int]] = {}
    for entry in doc_selections:
        doc_id = entry.get("doc_id")
        if not isinstance(doc_id, str) or not doc_id:
            continue
        if doc_id not in pages_by_doc:
            doc_ids.append(doc_id)
            pages_by_doc[doc_id] = []
        for p in entry.get("pages") or []:
            if isinstance(p, int) and p >= 1 and p not in pages_by_doc[doc_id]:
                pages_by_doc[doc_id].append(p)

    doc_ids = doc_ids[:MAX_SYNTHESIS_DOCS]
    if not doc_ids and not notes:
        raise HTTPException(
            status_code=400,
            detail=ui_copy["empty_selection"],
        )

    docs = require_owned_documents(doc_ids, username) if doc_ids else []
    if docs:
        ensure_documents_processing_allowed(docs, "whiteboard")
    enforce_rate_limit("chat", username)

    paper_blocks: List[str] = []
    per_doc_budget = (SYNTHESIS_TOTAL_CONTEXT_CHARS // max(1, len(docs))) if docs else 0
    for idx, (doc_id, doc) in enumerate(zip(doc_ids, docs), start=1):
        title = (doc.get("metadata") or {}).get("title") or doc.get("filename") or doc_id
        loaded = await asyncio.to_thread(ensure_session, doc_id)
        selected_pages = sorted(pages_by_doc.get(doc_id) or [])
        chunks: List[str] = []
        if loaded and doc_id in sessions:
            all_pages = sessions[doc_id].get("pages") or []
            if selected_pages:
                wanted = set(selected_pages)
                target_pages = [p for p in all_pages if p.get("page_num") in wanted]
            else:
                target_pages = all_pages[:5]
            for page in target_pages:
                text = (page.get("text") or "").strip()
                if text:
                    chunks.append(f"--- Page {page.get('page_num', 0)} ---\n{text}")
        body = "\n\n".join(chunks)
        if len(body) > per_doc_budget > 0:
            body = body[:per_doc_budget] + "\n\n[remaining text omitted]"
        page_hint = f" (Selected pages: {', '.join(map(str, selected_pages))})" if selected_pages else ""
        paper_blocks.append(f"===== Paper {idx}: {title} [doc_id={doc_id}]{page_hint} =====\n{body}")

    note_blocks: List[str] = []
    for idx, note in enumerate(notes[:20], start=1):
        note_title = str(note.get("title") or "").strip()
        note_text = str(note.get("content") or "").strip()
        if not note_text:
            continue
        header = f"Note {idx}: {note_title}" if note_title else f"Note {idx}"
        note_blocks.append(f"--- {header} ---\n{note_text[:3000]}")

    target_name = language_name(resolved_lang)
    preserve_terms = "" if resolved_lang == "en" else " (preserve standard English technical terms)"
    lang_instruction = (
        f"Write the response as a concise, structured Markdown research note in {target_name} ({resolved_lang}){preserve_terms}."
    )
    system_prompt = (
        "You are a research synthesis assistant integrated into EasyPaper's Research Whiteboard.\n"
        "Synthesize the selected papers, pages, and researcher notes into a crisp, well-structured "
        "Markdown research note (use headings, bullet points, comparison tables when appropriate, "
        "and LaTeX math $...$ / $$...$$ when referencing equations). Stay strictly grounded in the provided context.\n"
        f"{lang_instruction}\n\n"
    )
    if paper_blocks:
        system_prompt += "[Selected Papers & Pages]\n" + "\n\n".join(paper_blocks) + "\n\n"
    if note_blocks:
        system_prompt += "[Selected Researcher Notes]\n" + "\n\n".join(note_blocks) + "\n\n"

    user_message = (prompt or "").strip() or _synthesis_ui_copy(resolved_lang)["default_prompt"]

    async for token in stream_chat(
        system_prompt=system_prompt,
        history_messages=[{"role": "user", "content": user_message}],
        config_group="whiteboard",
    ):
        yield token
