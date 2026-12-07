"""AI Auto-Whiteboard Builder: hybrid Research Graph + LLM command streaming service.

Architecture (Declarative Whiteboard Command Protocol):
1. Collects owned research papers, Research Graph signals (citations, user links,
   shared concepts, tags, TF-IDF semantic similarity), cached summaries, user memos,
   and cached page excerpts without triggering slow full-PDF reparsing.
2. Prompts EasyPaper's provider-agnostic `stream_chat` (supporting OpenAI/vLLM,
   Gemini, Claude, Ollama, Antigravity, Claude Code, Codex) to stream typed,
   coordinate-free NDJSON whiteboard commands.
3. Validates every command against ownership allowlists (`allowed_doc_ids`) and
   normalizes schemas in real time, with two fallback layers:
   - Composite JSON blueprint recovery (if a model emits a single JSON object/array)
   - Deterministic Research Graph clustering fallback (if LLM fails completely)
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import uuid
from typing import Any, AsyncGenerator, Dict, Iterable, List, Optional, Set, Tuple
from urllib.parse import quote_plus

from fastapi import HTTPException

logger = logging.getLogger(__name__)

MIN_AUTO_BUILD_PAPERS = 1
DEFAULT_AUTO_BUILD_PAPERS = 8
MAX_AUTO_BUILD_PAPERS = 10
MAX_EXTERNAL_RECOMMENDATIONS = 3
EXTERNAL_RESOLVE_TIMEOUT_SECONDS = 4.5
TOTAL_CONTEXT_CHARS = 36_000

ALLOWED_OPS = frozenset({
    "set_title",
    "create_zone",
    "add_paper",
    "add_paper_note",
    "add_external_paper",
    "connect_papers",
    "add_matrix",
    "add_synthesis",
})

ALLOWED_RELATION_TYPES = frozenset({
    "related",
    "cites",
    "extends",
    "compares",
    "contradicts",
    "supports",
})

ALLOWED_ZONE_COLORS = ("blue", "violet", "emerald", "amber", "rose", "neutral")

_RELATION_ALIASES = {
    "citation": "cites",
    "cite": "cites",
    "cited_by": "cites",
    "extend": "extends",
    "improves": "extends",
    "builds_on": "extends",
    "compare": "compares",
    "comparison": "compares",
    "contrast": "compares",
    "contradict": "contradicts",
    "refutes": "contradicts",
    "challenges": "contradicts",
    "support": "supports",
    "validates": "supports",
    "confirms": "supports",
    "similar": "related",
    "same_topic": "related",
}


def clamp_max_papers(value: Optional[int], default: int = DEFAULT_AUTO_BUILD_PAPERS) -> int:
    try:
        num = int(value) if value is not None else default
    except (TypeError, ValueError):
        num = default
    return max(MIN_AUTO_BUILD_PAPERS, min(MAX_AUTO_BUILD_PAPERS, num))


def _clean_text(value: Any, max_len: int = 200) -> str:
    text = str(value or "").strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def _normalize_relation_type(raw: Any) -> str:
    key = str(raw or "").strip().lower().replace("-", "_").replace(" ", "_")
    if key in ALLOWED_RELATION_TYPES:
        return key
    return _RELATION_ALIASES.get(key, "related")


def _normalize_zone_color(raw: Any, index: int = 0) -> str:
    val = str(raw or "").strip().lower()
    if val in ALLOWED_ZONE_COLORS:
        return val
    return ALLOWED_ZONE_COLORS[index % len(ALLOWED_ZONE_COLORS)]


def _doc_title(doc: Dict[str, Any]) -> str:
    meta = doc.get("metadata") or {}
    return str(meta.get("title") or doc.get("filename") or doc.get("id") or "Untitled").strip()


def _extract_bib_fields(meta: Dict[str, Any]) -> Tuple[str, str]:
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    year = str(bib.get("year") or meta.get("year") or "").strip()
    raw_authors = bib.get("authors") or meta.get("authors")
    if isinstance(raw_authors, list):
        authors = ", ".join(str(a).strip() for a in raw_authors[:4] if isinstance(a, str) and a.strip())
    elif isinstance(raw_authors, str):
        authors = raw_authors.strip()[:140]
    else:
        authors = ""
    return year, authors


def _build_graph_signals(username: str, docs: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Gather fast, local Research Graph signals (citations, user links, concepts, tags, TF-IDF)."""
    from services.db import (
        db_get_concepts_for_docs,
        db_get_graph_paper_enrichment,
        db_get_paper_edges_for_docs,
    )
    from services.knowledge_graph import _build_category_edges, compute_semantic_paper_suggestions

    doc_ids = [d["id"] for d in docs]
    if not doc_ids:
        return {
            "enrichment": {},
            "concepts_by_doc": {},
            "edges": [],
            "adjacency": {},
        }

    enrichment = db_get_graph_paper_enrichment(username, doc_ids)
    paper_edges = db_get_paper_edges_for_docs(doc_ids)
    concept_links = db_get_concepts_for_docs(doc_ids)

    concepts_by_doc: Dict[str, List[str]] = {did: [] for did in doc_ids}
    docs_by_concept: Dict[str, List[str]] = {}
    for link in concept_links or []:
        did = link.get("doc_id")
        name = (link.get("name") or "").strip()
        if did in concepts_by_doc and name:
            if name not in concepts_by_doc[did]:
                concepts_by_doc[did].append(name)
            docs_by_concept.setdefault(name, [])
            if did not in docs_by_concept[name]:
                docs_by_concept[name].append(did)

    # Deduplicated weighted pair signals for clustering & LLM grounding
    pair_best: Dict[Tuple[str, str], Dict[str, Any]] = {}
    adjacency: Dict[str, List[Tuple[str, float, str]]] = {did: [] for did in doc_ids}

    def _record_edge(a: str, b: str, *, relation_type: str, weight: float, label: str, reason: str, source: str) -> None:
        if not a or not b or a == b or a not in concepts_by_doc or b not in concepts_by_doc:
            return
        key = (a, b) if relation_type == "cites" else (min(a, b), max(a, b))
        prev = pair_best.get(key)
        if prev is None or weight > prev["weight"]:
            pair_best[key] = {
                "from_doc_id": a,
                "to_doc_id": b,
                "relation_type": relation_type,
                "weight": round(weight, 3),
                "label": _clean_text(label, 60),
                "reason": _clean_text(reason, 220),
                "source": source,
            }

    # 1. Persisted citations and user links
    for edge in paper_edges or []:
        etype = edge.get("edge_type") or "citation"
        if etype == "dismissed_link":
            continue
        a = str(edge.get("doc_id_a") or "")
        b = str(edge.get("doc_id_b") or "")
        detail = edge.get("detail") if isinstance(edge.get("detail"), dict) else {}
        if etype == "user_link":
            rel = _normalize_relation_type(detail.get("relation") or "related")
            note = str(detail.get("note") or "").strip()
            _record_edge(
                a, b,
                relation_type=rel,
                weight=1.0,
                label=note[:42] if note else rel,
                reason=note or f"User-linked relationship ({rel})",
                source="user_link",
            )
        else:
            ctx = str(detail.get("context") or "").strip()
            ref_num = detail.get("ref_num")
            label = str(detail.get("label") or (f"Cites [#{ref_num}]" if ref_num is not None else "Cites"))
            _record_edge(
                a, b,
                relation_type="cites",
                weight=0.98,
                label=label,
                reason=ctx or str(detail.get("matched_title") or "Direct citation in references"),
                source="citation",
            )

    # 2. Shared concepts
    pair_concepts: Dict[Tuple[str, str], List[str]] = {}
    for cname, linked in docs_by_concept.items():
        if len(linked) < 2:
            continue
        for i in range(len(linked)):
            for j in range(i + 1, len(linked)):
                pair = (min(linked[i], linked[j]), max(linked[i], linked[j]))
                pair_concepts.setdefault(pair, [])
                if cname not in pair_concepts[pair]:
                    pair_concepts[pair].append(cname)
    for (a, b), shared in pair_concepts.items():
        top = shared[:3]
        weight = min(0.92, 0.42 + 0.16 * len(shared))
        _record_edge(
            a, b,
            relation_type="compares",
            weight=weight,
            label=", ".join(top),
            reason=f"Shared concepts ({len(shared)}): {', '.join(shared[:5])}",
            source="shared_concepts",
        )

    # 3. Local TF-IDF semantic similarity suggestions
    try:
        semantic = compute_semantic_paper_suggestions(
            docs,
            paper_edges or [],
            concept_links or [],
            enrichment,
            max_per_paper=3,
            max_total=48,
            min_score=0.22,
        )
    except Exception as exc:
        logger.debug("Semantic paper suggestion failed during auto-build signal gathering: %s", exc)
        semantic = []
    for item in semantic:
        a = str(item.get("source") or "").removeprefix("paper:")
        b = str(item.get("target") or "").removeprefix("paper:")
        score = float(item.get("score") or 0.3)
        reason = str(item.get("reason") or "Semantic similarity")
        _record_edge(
            a, b,
            relation_type="related",
            weight=min(0.85, score),
            label=reason[:44] or "Related",
            reason=f"Semantic similarity ({score:.2f}): {reason}",
            source="semantic_tfidf",
        )

    # 4. Shared primary topic edges
    for edge in _build_category_edges(docs):
        a = str(edge.get("source") or "").removeprefix("paper:")
        b = str(edge.get("target") or "").removeprefix("paper:")
        topic = str(edge.get("category") or "Related topic")
        _record_edge(
            a, b,
            relation_type="related",
            weight=0.45,
            label=topic,
            reason=f"Shared primary topic: {topic}",
            source="primary_topic",
        )

    edges = sorted(pair_best.values(), key=lambda e: e["weight"], reverse=True)
    for edge in edges:
        a, b, w, lbl = edge["from_doc_id"], edge["to_doc_id"], edge["weight"], edge["label"]
        adjacency.setdefault(a, []).append((b, w, lbl))
        adjacency.setdefault(b, []).append((a, w, lbl))
    for did in adjacency:
        adjacency[did].sort(key=lambda item: item[1], reverse=True)

    return {
        "enrichment": enrichment,
        "concepts_by_doc": concepts_by_doc,
        "edges": edges,
        "adjacency": adjacency,
    }


def _discover_candidate_clusters(
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
    *,
    max_papers: int,
    language: str = "ko",
) -> List[Dict[str, Any]]:
    """Group papers into candidate clusters using graph connected components + topic fallback."""
    from services.paper_tags import iter_tag_records

    doc_map = {d["id"]: d for d in docs}
    adjacency: Dict[str, List[Tuple[str, float, str]]] = signals["adjacency"]
    concepts_by_doc: Dict[str, List[str]] = signals["concepts_by_doc"]
    edges: List[Dict[str, Any]] = signals["edges"]

    # Connected components over edges
    visited: Set[str] = set()
    raw_components: List[List[str]] = []
    for doc in docs:
        did = doc["id"]
        if did in visited:
            continue
        if not adjacency.get(did):
            continue
        comp: List[str] = []
        queue = [did]
        visited.add(did)
        while queue:
            cur = queue.pop(0)
            comp.append(cur)
            for nb, _w, _lbl in adjacency.get(cur, []):
                if nb not in visited:
                    visited.add(nb)
                    queue.append(nb)
        if len(comp) >= 2:
            raw_components.append(comp)

    groups: List[Dict[str, Any]] = []

    def _summarize_cluster(member_ids: List[str]) -> Tuple[str, int, str]:
        member_set = set(member_ids)
        internal_edges = [
            e for e in edges if e["from_doc_id"] in member_set and e["to_doc_id"] in member_set
        ]
        # Rank concepts & topics appearing across members
        concept_freq: Dict[str, int] = {}
        topic_freq: Dict[str, int] = {}
        for mid in member_ids:
            for c in concepts_by_doc.get(mid, []):
                concept_freq[c] = concept_freq.get(c, 0) + 1
            meta = (doc_map.get(mid) or {}).get("metadata") or {}
            for tag in iter_tag_records(meta):
                if tag.get("role") in {"primary_topic", "method"} and tag.get("name"):
                    tname = tag["name"]
                    topic_freq[tname] = topic_freq.get(tname, 0) + 1
            for cat in (meta.get("categories") or [])[:2]:
                if isinstance(cat, str) and cat.strip():
                    topic_freq[cat.strip()] = topic_freq.get(cat.strip(), 0) + 1

        top_concepts = [k for k, v in sorted(concept_freq.items(), key=lambda kv: (-kv[1], kv[0])) if v >= 2][:2]
        top_topics = [k for k, _v in sorted(topic_freq.items(), key=lambda kv: (-kv[1], kv[0]))][:2]
        label = ", ".join(top_concepts or top_topics)
        if not label:
            first_title = _doc_title(doc_map[member_ids[0]])
            label = _clean_text(first_title, 34)

        cit_count = sum(1 for e in internal_edges if e["source"] == "citation")
        shared_c_count = sum(1 for e in internal_edges if e["source"] == "shared_concepts")
        sem_count = sum(1 for e in internal_edges if e["source"] == "semantic_tfidf")
        parts: List[str] = []
        if language == "en":
            if cit_count:
                parts.append(f"{cit_count} citation(s)")
            if shared_c_count:
                parts.append(f"{shared_c_count} shared-concept link(s)")
            if sem_count:
                parts.append(f"{sem_count} semantic link(s)")
            reason = " · ".join(parts) or f"{len(internal_edges)} graph link(s)"
        else:
            if cit_count:
                parts.append(f"인용 {cit_count}건")
            if shared_c_count:
                parts.append(f"공유 개념 {shared_c_count}건")
            if sem_count:
                parts.append(f"유사도 {sem_count}건")
            reason = " · ".join(parts) or f"관련 연결 {len(internal_edges)}건"
        return label, len(internal_edges), reason

    for comp in raw_components:
        # Sort members by internal degree descending so capping keeps the densest core
        comp_set = set(comp)
        comp_sorted = sorted(
            comp,
            key=lambda did: (
                -sum(w for nb, w, _ in adjacency.get(did, []) if nb in comp_set),
                doc_map[did].get("created_at") or "",
            ),
        )
        trimmed = comp_sorted[:max_papers]
        label, rel_count, reason = _summarize_cluster(trimmed)
        groups.append({
            "id": f"rec_{len(groups) + 1}",
            "label": label,
            "doc_ids": trimmed,
            "relation_count": rel_count,
            "reason": reason,
        })

    # Sort recommended groups by relation density then paper count
    groups.sort(key=lambda g: (g["relation_count"], len(g["doc_ids"])), reverse=True)
    return groups[:6]


def _list_pdf_research_documents(username: str) -> List[Dict[str, Any]]:
    """Return owned research-mode PDF documents compatible with Whiteboard PDF rendering."""
    from services.knowledge_graph import _list_research_documents

    return [
        doc for doc in _list_research_documents(username)
        if (doc.get("content_kind") or "pdf") == "pdf"
    ]


def _compute_seed_tfidf_scores(
    seed_doc_id: str,
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
) -> Dict[str, Tuple[float, List[str]]]:
    """Compute uncapped pairwise TF-IDF cosine similarity specifically against `seed_doc_id`.

    Unlike `compute_semantic_paper_suggestions` (which caps `max_per_paper=3` for graph clarity),
    seed-paper expansion needs up to 9 ranked related papers for one anchor paper.
    """
    from services.knowledge_graph import _tokenize_for_similarity
    from services.paper_tags import iter_tag_records

    if len(docs) < 2:
        return {}

    enrichment = signals.get("enrichment") or {}
    concepts_by_doc = signals.get("concepts_by_doc") or {}
    doc_tf: Dict[str, Dict[str, float]] = {}
    df: Dict[str, int] = {}

    for doc in docs:
        did = doc["id"]
        meta = doc.get("metadata") or {}
        enrich = enrichment.get(did) or {}
        title = meta.get("title") or ""
        summary = enrich.get("summary") or meta.get("summary") or meta.get("abstract") or ""
        weights: Dict[str, float] = {}

        def _add_terms(tokens: List[str], w: float) -> None:
            for tok in tokens:
                weights[tok] = weights.get(tok, 0.0) + w

        _add_terms(_tokenize_for_similarity(title), 2.5)
        _add_terms(_tokenize_for_similarity(summary), 1.0)
        for cname in concepts_by_doc.get(did, []):
            clow = cname.lower()
            weights[f"__concept__:{clow}"] = weights.get(f"__concept__:{clow}", 0.0) + 3.2
            _add_terms(_tokenize_for_similarity(cname), 1.6)
        for tag in iter_tag_records(meta):
            if tag.get("role") in {"primary_topic", "method"} and tag.get("name") and tag["name"] != "Other":
                _add_terms(_tokenize_for_similarity(tag["name"]), 1.5)

        if weights:
            doc_tf[did] = weights
            for term in weights:
                df[term] = df.get(term, 0) + 1

    if seed_doc_id not in doc_tf:
        return {}

    total_docs = max(2, len(docs))
    tfidf_vecs: Dict[str, Dict[str, float]] = {}
    norms: Dict[str, float] = {}
    for did, tf_map in doc_tf.items():
        vec: Dict[str, float] = {}
        sq_sum = 0.0
        for term, tf_val in tf_map.items():
            idf = math.log((total_docs + 1.0) / (df.get(term, 1) + 1.0)) + 1.0
            val = (1.0 + math.log(tf_val)) * idf
            vec[term] = val
            sq_sum += val * val
        if sq_sum > 0:
            tfidf_vecs[did] = vec
            norms[did] = math.sqrt(sq_sum)

    if seed_doc_id not in tfidf_vecs:
        return {}

    seed_vec = tfidf_vecs[seed_doc_id]
    seed_norm = norms[seed_doc_id]
    scores: Dict[str, Tuple[float, List[str]]] = {}

    for did, vec in tfidf_vecs.items():
        if did == seed_doc_id:
            continue
        dot = 0.0
        shared_terms: List[Tuple[float, str]] = []
        for term, ws in seed_vec.items():
            wo = vec.get(term)
            if wo is None:
                continue
            contrib = ws * wo
            dot += contrib
            if not term.startswith("__concept__:"):
                shared_terms.append((contrib, term))
        if dot <= 0:
            continue
        cosine = dot / (seed_norm * norms[did])
        if cosine < 0.08:
            continue
        shared_terms.sort(key=lambda item: -item[0])
        top_terms = [t for _, t in shared_terms[:4]]
        scores[did] = (round(min(0.95, cosine), 3), top_terms)

    return scores


def rank_related_papers_for_seed(
    seed_doc_id: str,
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
    *,
    limit: int = MAX_AUTO_BUILD_PAPERS - 1,
    language: str = "ko",
) -> List[Dict[str, Any]]:
    """Rank owned PDF papers by multi-signal relatedness to `seed_doc_id`."""
    is_ko = language != "en"
    doc_map = {d["id"]: d for d in docs}
    if seed_doc_id not in doc_map:
        return []

    seed_doc = doc_map[seed_doc_id]
    seed_meta = seed_doc.get("metadata") or {}
    seed_cats = {str(c).strip() for c in (seed_meta.get("categories") or []) if str(c).strip()}
    concepts_by_doc = signals.get("concepts_by_doc") or {}
    seed_concepts = {c.lower(): c for c in concepts_by_doc.get(seed_doc_id, [])}

    # Index direct signals touching seed_doc_id
    direct_by_other: Dict[str, Dict[str, Any]] = {}
    for edge in signals.get("edges") or []:
        a, b = edge["from_doc_id"], edge["to_doc_id"]
        if a == seed_doc_id and b != seed_doc_id:
            other = b
            direction = "from_seed"
        elif b == seed_doc_id and a != seed_doc_id:
            other = a
            direction = "to_seed"
        else:
            continue
        prev = direct_by_other.get(other)
        if prev is None or edge["weight"] > prev["weight"]:
            direct_by_other[other] = {**edge, "direction": direction}

    tfidf_scores = _compute_seed_tfidf_scores(seed_doc_id, docs, signals)

    ranked: List[Dict[str, Any]] = []
    for doc in docs:
        did = doc["id"]
        if did == seed_doc_id:
            continue

        direct = direct_by_other.get(did)
        tfidf_entry = tfidf_scores.get(did)
        other_concepts = {c.lower(): c for c in concepts_by_doc.get(did, [])}
        shared_concepts = [seed_concepts[k] for k in seed_concepts if k in other_concepts]
        other_cats = {str(c).strip() for c in ((doc.get("metadata") or {}).get("categories") or []) if str(c).strip()}
        shared_cats = sorted(seed_cats & other_cats)

        score = 0.0
        relation_type = "related"
        direction = "undirected"
        source = "related"
        label = ""
        reasons: List[str] = []

        if direct:
            score = max(score, float(direct["weight"]))
            relation_type = direct["relation_type"]
            direction = direct["direction"]
            source = direct["source"]
            label = direct.get("label") or ""
            if source == "citation":
                if direction == "from_seed":
                    source = "citation"
                    reasons.append("기준 논문이 직접 인용" if is_ko else "Cited by anchor paper")
                    label = label or ("직접 인용" if is_ko else "Cites")
                else:
                    source = "cited_by"
                    reasons.append("기준 논문을 인용" if is_ko else "Cites anchor paper")
                    label = label or ("기준 논문 인용" if is_ko else "Cites anchor")
            elif source == "user_link":
                reasons.append(direct.get("reason") or ("사용자 연결 관계" if is_ko else "User-linked paper"))
            elif source == "shared_concepts":
                reasons.append(
                    f"공유 개념: {', '.join(shared_concepts[:3])}"
                    if is_ko and shared_concepts
                    else direct.get("reason") or "Shared concepts"
                )
            elif direct.get("reason"):
                reasons.append(direct["reason"])

        if shared_concepts and source != "shared_concepts":
            c_weight = min(0.92, 0.42 + 0.16 * len(shared_concepts))
            score = max(score, c_weight) + 0.04
            if not direct:
                relation_type = "compares"
                source = "shared_concepts"
                label = ", ".join(shared_concepts[:2])
            reasons.append(
                f"공유 개념: {', '.join(shared_concepts[:3])}"
                if is_ko
                else f"Shared concepts: {', '.join(shared_concepts[:3])}"
            )

        if tfidf_entry:
            cos_val, top_terms = tfidf_entry
            if cos_val > score:
                score = cos_val
                if not direct and not shared_concepts:
                    source = "semantic_tfidf"
                    relation_type = "related"
                    label = ", ".join(top_terms[:3]) or ("내용 유사" if is_ko else "Similar topic")
            else:
                score = min(0.99, score + cos_val * 0.08)
            if top_terms and (not reasons or source == "semantic_tfidf"):
                pct = int(round(cos_val * 100))
                reasons.append(
                    f"유사도 {pct}% ({', '.join(top_terms[:3])})"
                    if is_ko
                    else f"{pct}% similarity ({', '.join(top_terms[:3])})"
                )

        if shared_cats:
            cat_w = 0.36
            if score < cat_w:
                score = cat_w
                source = "shared_category"
                relation_type = "related"
                label = shared_cats[0]
            if not reasons:
                reasons.append(
                    f"공유 주제: {', '.join(shared_cats[:2])}"
                    if is_ko
                    else f"Shared topic: {', '.join(shared_cats[:2])}"
                )

        if score <= 0:
            continue

        year, _authors = _extract_bib_fields(doc.get("metadata") or {})
        ranked.append({
            "doc_id": did,
            "title": _doc_title(doc),
            "year": year or None,
            "score": round(min(0.99, score), 3),
            "relation_type": relation_type,
            "direction": direction,
            "source": source,
            "label": _clean_text(label or ("관련 연구" if is_ko else "Related"), 44),
            "reason": _clean_text(" · ".join(dict.fromkeys(reasons)), 220),
        })

    ranked.sort(key=lambda item: (-item["score"], item["title"]))
    return ranked[: max(0, limit)]


def get_auto_build_candidates(
    username: str,
    *,
    folder_id: Optional[str] = None,
    existing_doc_ids: Optional[List[str]] = None,
    seed_doc_id: Optional[str] = None,
    max_papers: int = DEFAULT_AUTO_BUILD_PAPERS,
    language: str = "ko",
) -> Dict[str, Any]:
    """Return owned research PDF papers + instant Research Graph cluster & seed-paper recommendations."""
    from services.db import db_get_document_folder_map

    cap = clamp_max_papers(max_papers)
    all_docs = _list_pdf_research_documents(username)
    doc_folder_map = db_get_document_folder_map(username) or {}
    if folder_id:
        docs = [d for d in all_docs if doc_folder_map.get(d["id"]) == folder_id]
    else:
        docs = list(all_docs)

    signals = _build_graph_signals(username, docs)
    existing_set = set(existing_doc_ids or [])

    papers_payload: List[Dict[str, Any]] = []
    for doc in docs:
        did = doc["id"]
        meta = doc.get("metadata") or {}
        year, authors = _extract_bib_fields(meta)
        enrich = signals["enrichment"].get(did) or {}
        papers_payload.append({
            "doc_id": did,
            "title": _doc_title(doc),
            "filename": doc.get("filename") or "",
            "year": year or None,
            "authors": authors or None,
            "total_pages": int(doc.get("total_pages") or 1),
            "folder_id": doc_folder_map.get(did),
            "categories": list(meta.get("categories") or [])[:4],
            "concepts": signals["concepts_by_doc"].get(did, [])[:5],
            "has_summary": bool(enrich.get("summary") or meta.get("summary") or meta.get("abstract")),
            "relation_degree": len(signals["adjacency"].get(did, [])),
            "on_board": did in existing_set,
        })

    recommended_groups = _discover_candidate_clusters(docs, signals, max_papers=cap, language=language)

    # If the user already has papers on the board, compute board papers + closest library neighbors
    owned_id_set = {d["id"] for d in docs}
    board_owned = [did for did in (existing_doc_ids or []) if did in owned_id_set]
    board_related_doc_ids = list(dict.fromkeys(board_owned))[:cap]
    if board_related_doc_ids and len(board_related_doc_ids) < cap:
        neighbor_scores: Dict[str, float] = {}
        board_set = set(board_related_doc_ids)
        for did in board_related_doc_ids:
            for nb, weight, _lbl in signals["adjacency"].get(did, []):
                if nb not in board_set:
                    neighbor_scores[nb] = neighbor_scores.get(nb, 0.0) + weight
        ranked_neighbors = [
            did for did, _score in sorted(neighbor_scores.items(), key=lambda kv: -kv[1])
        ]
        for nb in ranked_neighbors:
            if len(board_related_doc_ids) >= cap:
                break
            board_related_doc_ids.append(nb)

    seed_related = None
    clean_seed = (seed_doc_id or "").strip()
    if clean_seed and clean_seed in owned_id_set:
        seed_related = {
            "seed_doc_id": clean_seed,
            "related_papers": rank_related_papers_for_seed(
                clean_seed,
                docs,
                signals,
                limit=MAX_AUTO_BUILD_PAPERS - 1,
                language=language,
            ),
        }

    return {
        "total_papers": len(docs),
        "max_papers_limit": MAX_AUTO_BUILD_PAPERS,
        "default_max_papers": DEFAULT_AUTO_BUILD_PAPERS,
        "papers": papers_payload,
        "recommended_groups": recommended_groups,
        "board_related_doc_ids": board_related_doc_ids,
        "seed_related": seed_related,
    }


def _select_target_documents(
    username: str,
    *,
    scope: str = "auto",
    doc_ids: Optional[List[str]] = None,
    folder_id: Optional[str] = None,
    seed_doc_id: Optional[str] = None,
    existing_doc_ids: Optional[List[str]] = None,
    expand_board_related: bool = True,
    max_papers: int = DEFAULT_AUTO_BUILD_PAPERS,
    language: str = "ko",
) -> Tuple[List[Dict[str, Any]], Dict[str, Any], List[Dict[str, Any]]]:
    """Resolve and validate the exact owned PDF research documents for an auto-build run."""
    from services.db import db_get_document_folder_map
    from services.ownership import require_owned_documents

    is_ko = language != "en"
    cap = clamp_max_papers(max_papers)
    explicit_ids = list(dict.fromkeys(str(d).strip() for d in (doc_ids or []) if isinstance(d, str) and d.strip()))
    clean_seed = (seed_doc_id or "").strip()

    if scope == "seed":
        if not clean_seed:
            raise HTTPException(
                status_code=400,
                detail=(
                    "연관 논문을 찾을 기준 논문을 선택해 주세요."
                    if is_ko
                    else "Select an anchor paper to find related papers."
                ),
            )
        all_docs = _list_pdf_research_documents(username)
        pool_map = {d["id"]: d for d in all_docs}
        if clean_seed not in pool_map:
            raise HTTPException(
                status_code=404,
                detail=(
                    "선택한 기준 논문을 찾을 수 없습니다."
                    if is_ko
                    else "The selected anchor paper could not be found."
                ),
            )
        all_signals = _build_graph_signals(username, all_docs)
        ranked_related = rank_related_papers_for_seed(
            clean_seed,
            all_docs,
            all_signals,
            limit=max(MAX_AUTO_BUILD_PAPERS - 1, len(all_docs)),
            language=language,
        )
        if explicit_ids:
            ordered = [clean_seed] + [did for did in explicit_ids if did != clean_seed and did in pool_map]
            chosen_ids = ordered[:cap]
            chosen_set = set(chosen_ids)
            seed_related_list = [r for r in ranked_related if r["doc_id"] in chosen_set]
        else:
            picked_related = ranked_related[: max(0, cap - 1)]
            chosen_ids = [clean_seed] + [r["doc_id"] for r in picked_related]
            seed_related_list = picked_related
        selected = [pool_map[did] for did in chosen_ids if did in pool_map]
        return selected, _build_graph_signals(username, selected), seed_related_list

    if scope == "manual" and not explicit_ids:
        raise HTTPException(
            status_code=400,
            detail=(
                "화이트보드에 추가할 논문을 하나 이상 선택해 주세요."
                if is_ko
                else "Select at least one research paper to build the whiteboard."
            ),
        )

    if explicit_ids:
        owned = require_owned_documents(explicit_ids[:cap], username)
        selected = [d for d in owned if (d.get("content_kind") or "pdf") == "pdf"]
        if not selected:
            raise HTTPException(
                status_code=400,
                detail=(
                    "선택한 항목 중 화이트보드에 배치할 수 있는 PDF 연구 논문이 없습니다."
                    if is_ko
                    else "None of the selected items are PDF research papers compatible with the whiteboard."
                ),
            )
        signals = _build_graph_signals(username, selected)
        return selected, signals, []

    all_docs = _list_pdf_research_documents(username)
    if not all_docs:
        raise HTTPException(
            status_code=400,
            detail=(
                "자동 화이트보드를 작성할 PDF 연구 논문이 없습니다. 먼저 라이브러리에서 논문을 업로드해 주세요."
                if is_ko
                else "No PDF research papers found. Upload papers in your Library first."
            ),
        )

    doc_folder_map = db_get_document_folder_map(username) or {}
    if scope == "folder" and folder_id:
        pool = [d for d in all_docs if doc_folder_map.get(d["id"]) == folder_id]
        if not pool:
            raise HTTPException(
                status_code=400,
                detail=(
                    "선택한 폴더에 PDF 연구 논문이 없습니다."
                    if is_ko
                    else "No PDF research papers found in the selected folder."
                ),
            )
    else:
        pool = all_docs

    all_signals = _build_graph_signals(username, pool)
    pool_map = {d["id"]: d for d in pool}

    if scope == "board":
        board_owned = list(dict.fromkeys(
            did for did in (existing_doc_ids or []) if isinstance(did, str) and did in pool_map
        ))
        if not board_owned:
            raise HTTPException(
                status_code=400,
                detail=(
                    "현재 보드에 배치된 논문이 없습니다."
                    if is_ko
                    else "There are no papers placed on the current board."
                ),
            )
        chosen_ids = board_owned[:cap]
        if expand_board_related and len(chosen_ids) < cap:
            chosen_set = set(chosen_ids)
            nb_scores: Dict[str, float] = {}
            for did in chosen_ids:
                for nb, w, _lbl in all_signals["adjacency"].get(did, []):
                    if nb not in chosen_set:
                        nb_scores[nb] = nb_scores.get(nb, 0.0) + w
            for nb, _ in sorted(nb_scores.items(), key=lambda kv: -kv[1]):
                if len(chosen_ids) >= cap:
                    break
                chosen_ids.append(nb)
        selected = [pool_map[did] for did in chosen_ids if did in pool_map]
        return selected, _build_graph_signals(username, selected), []

    # scope == "auto" or "folder"
    if len(pool) <= cap:
        return pool, all_signals, []

    # Rank papers: prefer members of the strongest related clusters, then highest graph connectivity
    clusters = _discover_candidate_clusters(pool, all_signals, max_papers=cap)
    chosen_ids = []
    chosen_set: Set[str] = set()
    for grp in clusters:
        for did in grp["doc_ids"]:
            if did not in chosen_set and len(chosen_ids) < cap:
                chosen_set.add(did)
                chosen_ids.append(did)
        if len(chosen_ids) >= cap:
            break

    if len(chosen_ids) < cap:
        remaining = sorted(
            (d["id"] for d in pool if d["id"] not in chosen_set),
            key=lambda did: (-len(all_signals["adjacency"].get(did, [])), -(pool_map[did].get("total_pages") or 0)),
        )
        for did in remaining:
            if len(chosen_ids) >= cap:
                break
            chosen_ids.append(did)

    selected = [pool_map[did] for did in chosen_ids if did in pool_map]
    return selected, _build_graph_signals(username, selected), []


def _load_fast_page_excerpt(doc: Dict[str, Any], max_chars: int) -> str:
    """Read already-cached parsed pages (or in-memory session) without triggering slow OCR re-parsing."""
    from routers.upload import sessions
    from services.cache import get_cached_pages
    from services.library import get_pdf_path

    doc_id = doc["id"]
    pages = None
    if doc_id in sessions and isinstance(sessions[doc_id].get("pages"), list):
        pages = sessions[doc_id]["pages"]
    else:
        pdf_path = doc.get("pdf_path") or get_pdf_path(doc_id) or ""
        if pdf_path:
            try:
                pages = get_cached_pages(
                    doc_id,
                    pdf_path,
                    doc.get("parser_engine") or "pymupdf",
                    doc.get("parser_version"),
                )
            except Exception:
                pages = None

    if not pages:
        return ""

    # Pick first 2 pages (title/abstract/intro) and last page (conclusion) for dense research context
    picked = list(pages[:2])
    if len(pages) > 3:
        picked.append(pages[-1])

    parts: List[str] = []
    used = 0
    for p in picked:
        text = " ".join(str(p.get("text") or "").split())
        if not text:
            continue
        remain = max_chars - used
        if remain <= 120:
            break
        snippet = text[:remain]
        parts.append(f"[p.{p.get('page_num', '?')}] {snippet}")
        used += len(snippet)
    return "\n".join(parts)


def _collect_paper_digests(
    docs: List[Dict[str, Any]],
    signals: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Build compact grounded digests per paper for the LLM prompt and deterministic fallback."""
    from services.db import db_get_memos
    from services.knowledge_graph import _extract_memo_text, _parse_memo_page_number
    from services.paper_tags import iter_tag_records

    per_doc_excerpt_budget = max(800, min(3200, (TOTAL_CONTEXT_CHARS - 6000) // max(1, len(docs))))
    digests: List[Dict[str, Any]] = []

    for doc in docs:
        did = doc["id"]
        meta = doc.get("metadata") or {}
        year, authors = _extract_bib_fields(meta)
        enrich = signals["enrichment"].get(did) or {}
        tags = [f"{t['name']}({t['role']})" for t in iter_tag_records(meta)][:8]
        concepts = signals["concepts_by_doc"].get(did, [])[:10]
        summary = str(enrich.get("summary") or meta.get("summary") or meta.get("abstract") or "").strip()[:600]

        memo_lines: List[str] = []
        try:
            mirrored = db_get_memos(did)
            data_blob = mirrored.get("data") if isinstance(mirrored, dict) else None
            if isinstance(data_blob, dict):
                for page_key, items in data_blob.items():
                    if not isinstance(items, list):
                        continue
                    for item in items:
                        if not isinstance(item, dict):
                            continue
                        mtext = _extract_memo_text(item)
                        if not mtext:
                            continue
                        pnum = _parse_memo_page_number(page_key, item)
                        prefix = f"(p.{pnum}) " if pnum else ""
                        memo_lines.append(f"{prefix}{mtext[:180]}")
                        if len(memo_lines) >= 4:
                            break
                    if len(memo_lines) >= 4:
                        break
        except Exception:
            pass

        excerpt = _load_fast_page_excerpt(doc, per_doc_excerpt_budget)

        digests.append({
            "doc_id": did,
            "title": _doc_title(doc),
            "year": year,
            "authors": authors,
            "total_pages": int(doc.get("total_pages") or 1),
            "categories": list(meta.get("categories") or [])[:4],
            "tags": tags,
            "concepts": concepts,
            "summary": summary,
            "memos": memo_lines,
            "excerpt": excerpt,
        })

    return digests


def _build_auto_build_prompts(
    digests: List[Dict[str, Any]],
    edges: List[Dict[str, Any]],
    *,
    user_prompt: str,
    include_notes: bool,
    include_relations: bool,
    include_matrix: bool,
    include_synthesis: bool,
    include_external_recommendations: bool = False,
    language: str,
    seed_doc_id: Optional[str] = None,
    seed_related: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[str, str]:
    """Construct the provider-agnostic NDJSON command protocol prompt."""
    is_ko = language != "en"
    lang_rule = (
        "Write all titles, zone names, Markdown notes, relationship labels, relationship explanations, "
        "matrix cells, and synthesis insights in clear, academic Korean (preserve standard English technical terms)."
        if is_ko
        else "Write all titles, zone names, Markdown notes, relationship labels, relationship explanations, "
        "matrix cells, and synthesis insights in concise, academic English."
    )

    seed_rel_by_id = {r["doc_id"]: r for r in (seed_related or [])}
    paper_blocks: List[str] = []
    for idx, d in enumerate(digests, start=1):
        role_badge = " [ANCHOR / SEED PAPER]" if seed_doc_id and d["doc_id"] == seed_doc_id else ""
        lines = [f"### Paper {idx} [doc_id={d['doc_id']}]{role_badge}"]
        lines.append(f"- Title: {d['title']}")
        if seed_doc_id and d["doc_id"] in seed_rel_by_id:
            rel_info = seed_rel_by_id[d["doc_id"]]
            lines.append(
                f"- Detected Anchor Relation: [{rel_info['relation_type']}] {rel_info['reason']} (score={rel_info['score']})"
            )
        if d["year"] or d["authors"]:
            lines.append(f"- Bib: {d['authors']} ({d['year']})" if d["year"] else f"- Authors: {d['authors']}")
        lines.append(f"- Pages: {d['total_pages']}")
        if d["categories"]:
            lines.append(f"- Categories: {', '.join(d['categories'])}")
        if d["tags"]:
            lines.append(f"- Tags: {', '.join(d['tags'])}")
        if d["concepts"]:
            lines.append(f"- Concepts: {', '.join(d['concepts'])}")
        if d["summary"]:
            lines.append(f"- Cached Summary: {d['summary']}")
        if d["memos"]:
            lines.append("- Researcher Memos:\n  " + "\n  ".join(f"* {m}" for m in d["memos"]))
        if d["excerpt"]:
            lines.append(f"- Excerpt:\n{d['excerpt']}")
        paper_blocks.append("\n".join(lines))

    signal_lines: List[str] = []
    for edge in edges[:24]:
        signal_lines.append(
            f"- {edge['from_doc_id']} -> {edge['to_doc_id']} "
            f"[{edge['relation_type']}] ({edge['source']}): {edge['reason']}"
        )
    signals_block = "\n".join(signal_lines) if signal_lines else "(No pre-recorded citations; infer relationships strictly from paper content.)"

    allowed_ids_csv = ", ".join(d["doc_id"] for d in digests)

    optional_ops = []
    if include_notes:
        optional_ops.append(
            '4. {"op":"add_paper_note","doc_id":"<exact_doc_id>","title":"<short note title>","content":"<concise structured Markdown with ### headings, bullets, optional $LaTeX$, and [[doc_id#p1|Short Title]]>","tags":["tag1","tag2"]}'
        )
    if include_external_recommendations:
        optional_ops.append(
            '4b. {"op":"add_external_paper","ext_id":"ext_1","zone_id":"<zone_id>","title":"<real, well-known published paper title NOT in the user library>","authors":"<Lead Author et al.>","year":"<YYYY>","summary":"<concise Markdown note summarizing core idea and WHY this external paper complements the user papers>","tags":["tag1","tag2"]}'
        )
    if include_relations:
        rel_id_hint = "<exact_doc_id or ext_id>" if include_external_recommendations else "<exact_doc_id>"
        optional_ops.append(
            f'5. {{"op":"connect_papers","from_doc_id":"{rel_id_hint}","to_doc_id":"{rel_id_hint}","relation_type":"cites|extends|compares|contradicts|supports|related","label":"<concise 2-6 word edge label>","explanation":"<1-2 sentence detailed explanation of HOW and WHY these two papers relate>"}}'
        )
    if include_matrix:
        optional_ops.append(
            '6. {"op":"add_matrix","title":"<matrix title>","columns":["<col1>","<col2>","<col3>","<col4>","<col5>"],"rows":[["...","...","...","...","..."]]}'
        )
    if include_synthesis:
        optional_ops.append(
            '7. {"op":"add_synthesis","title":"<synthesis title>","content":"<structured Markdown summarizing key patterns, tensions, and 2-4 follow-up research questions as checklist items>"}'
        )

    seed_rules = ""
    if seed_doc_id:
        seed_rules = (
            f"- ANCHOR PAPER MODE: The paper `{seed_doc_id}` is the researcher's chosen ANCHOR (seed) paper.\n"
            f"- Put `{seed_doc_id}` in Zone 1 (color `blue`, titled e.g. '1. 기준 논문' / '1. Anchor Paper').\n"
            "- Organize the remaining related papers into Zones 2..K according to HOW they relate to the anchor paper "
            "(e.g., direct extensions/improvements, alternative/competing methods, foundational prerequisites, or supporting evaluations).\n"
            f"- You MUST emit a `connect_papers` command linking EVERY related paper directly with `{seed_doc_id}` "
            "(choosing the right direction and `relation_type`), plus notable secondary links among related papers.\n"
            "- In each related paper's `add_paper_note`, explicitly highlight how it extends, compares with, supports, or differs from the anchor paper.\n"
        )

    external_rules = ""
    if include_external_recommendations:
        external_rules = (
            f"- EXTERNAL RECOMMENDATIONS ENABLED: Also recommend 2 to {MAX_EXTERNAL_RECOMMENDATIONS} REAL, well-known academic papers "
            "that are NOT already in the user's library above and directly complement, extend, or fill gaps in this research map.\n"
            "- Emit each external recommendation via `add_external_paper` with unique `ext_id` values (`ext_1`, `ext_2`, `ext_3`) "
            "(either inside a dedicated zone such as '추천 외부 논문 (미보유)' / 'Recommended External Papers' or inside the most relevant thematic zone).\n"
            "- NEVER guess or fabricate an arXiv ID/URL — omit URLs and provide the exact real paper title, authors, year, and concise Markdown summary (EasyPaper verifies arXiv/OpenAlex links automatically).\n"
            "- Connect each `ext_id` to relevant library `doc_id`(s) via `connect_papers` with a clear explanation of why the researcher should read it next.\n"
        )

    system_prompt = (
        "You are EasyPaper's Research Whiteboard Architect.\n"
        "Your job is to classify the provided research papers into coherent research clusters (zones), "
        "place every paper into a zone, explain relationships between papers, and write crisp paper notes.\n"
        "You manipulate EasyPaper's whiteboard by outputting a stream of **NDJSON commands** — "
        "ONE valid compact JSON object per line, with NO markdown code fences, NO commentary, and NO extra text.\n\n"
        "Strict Rules:\n"
        f"- {lang_rule}\n"
        f"- ONLY use exact `doc_id` values from this allowlist: [{allowed_ids_csv}] for `add_paper` and `add_paper_note`. NEVER invent or alter a library doc_id.\n"
        "- Place EVERY provided doc_id in exactly ONE `add_paper` command inside an appropriate zone.\n"
        "- Create 2 to 4 meaningful zones when there are 4+ papers (or 1 to 2 zones for 1-3 papers), ordered logically (e.g., baseline/foundations -> core methods -> applications/evaluation).\n"
        + seed_rules
        + external_rules
        + "- Do NOT emit any x/y/width/height pixel coordinates — EasyPaper's deterministic layout engine computes exact geometry automatically.\n"
        "- Emit commands in this exact order:\n"
        '  1. {"op":"set_title","title":"<concise whiteboard title>"}\n'
        '  2. For each cluster: {"op":"create_zone","zone_id":"z1","title":"<numbered zone title>","color":"blue|violet|emerald|amber|rose|neutral","description":"<1 sentence cluster focus>"}\n'
        '  3. Immediately after each zone, for each paper in that zone: {"op":"add_paper","zone_id":"z1","doc_id":"<exact_doc_id>"}\n'
        + ("  " + "\n  ".join(optional_ops) + "\n" if optional_ops else "")
        + "- Keep each `add_paper_note` concise and high-signal (80-160 words: core idea, method, key result/limitation, reflecting researcher memos if present).\n"
        "- Keep each `connect_papers` `label` short (<= 36 chars) so it fits cleanly on an arrow pill, and put the detailed reasoning in `explanation`.\n"
        "- Output valid JSON strings (properly escape newlines as \\n and quotes as \\\").\n\n"
        "[Research Papers Catalog]\n"
        + "\n\n".join(paper_blocks)
        + "\n\n[Pre-Detected Research Graph Signals]\n"
        + signals_block
    )

    if seed_doc_id:
        seed_title = next((d["title"] for d in digests if d["doc_id"] == seed_doc_id), seed_doc_id)
        default_user_msg = (
            f"선택된 기준 논문('{seed_title}')을 중심으로 연관 논문들을 관계 유형별로 분류하고, "
            "모든 연관 논문을 기준 논문과 연결하는 화이트보드 자동 작성 NDJSON 커맨드를 순서대로 출력해 주세요."
            if is_ko
            else f"Organize these related papers around the anchor paper ('{seed_title}'), connecting every related paper to the anchor paper with clear explanations, and stream the NDJSON commands in order."
        )
    else:
        default_user_msg = (
            "위 논문들을 유사한 연구 주제·방법론·관계 중심으로 분류하고, 화이트보드 자동 작성 NDJSON 커맨드를 순서대로 출력해 주세요."
            if is_ko
            else "Classify these papers by research theme and relationship, and stream the NDJSON whiteboard commands in order."
        )
    final_user_msg = (user_prompt or "").strip()
    if final_user_msg:
        final_user_msg = f"{default_user_msg}\n\n[User Goal / Focus]\n{final_user_msg}"
    else:
        final_user_msg = default_user_msg

    return system_prompt, final_user_msg


class _IncrementalJsonExtractor:
    """Incrementally extracts top-level JSON objects `{...}` from a streaming LLM text buffer.

    Resilient to code fences, blank lines, multi-line pretty-printed objects,
    or multiple objects on the same line.
    """

    def __init__(self) -> None:
        self._buf: str = ""

    def feed(self, chunk: str) -> List[Dict[str, Any]]:
        if not chunk:
            return []
        self._buf += chunk
        extracted: List[Dict[str, Any]] = []

        while True:
            start = self._buf.find("{")
            if start == -1:
                # Keep tail tiny in case of stray prefix text
                if len(self._buf) > 512:
                    self._buf = self._buf[-64:]
                break

            depth = 0
            in_string = False
            escape_next = False
            end = -1
            for i in range(start, len(self._buf)):
                ch = self._buf[i]
                if escape_next:
                    escape_next = False
                    continue
                if ch == "\\" and in_string:
                    escape_next = True
                    continue
                if ch == '"':
                    in_string = not in_string
                elif not in_string:
                    if ch == "{":
                        depth += 1
                    elif ch == "}":
                        depth -= 1
                        if depth == 0:
                            end = i
                            break

            if end == -1:
                # Incomplete object; discard any non-JSON preamble before `start`
                if start > 0:
                    self._buf = self._buf[start:]
                break

            candidate = self._buf[start : end + 1]
            self._buf = self._buf[end + 1 :]
            try:
                parsed = json.loads(candidate)
                if isinstance(parsed, dict):
                    extracted.append(parsed)
            except json.JSONDecodeError:
                continue

        return extracted


def _expand_composite_blueprint(obj: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Recover commands when an LLM ignores NDJSON and emits a single composite JSON object."""
    commands: List[Dict[str, Any]] = []
    if isinstance(obj.get("commands"), list):
        return [c for c in obj["commands"] if isinstance(c, dict)]

    if obj.get("board_title") or obj.get("title"):
        commands.append({"op": "set_title", "title": obj.get("board_title") or obj.get("title")})

    zones = obj.get("zones") or obj.get("clusters") or []
    if isinstance(zones, list):
        for idx, z in enumerate(zones, start=1):
            if not isinstance(z, dict):
                continue
            zid = str(z.get("zone_id") or z.get("id") or f"z{idx}")
            commands.append({
                "op": "create_zone",
                "zone_id": zid,
                "title": z.get("title") or f"Zone {idx}",
                "color": z.get("color") or _normalize_zone_color(None, idx - 1),
                "description": z.get("description") or "",
            })
            for did in z.get("doc_ids") or z.get("papers") or []:
                if isinstance(did, str):
                    commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
                elif isinstance(did, dict) and did.get("doc_id"):
                    commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did["doc_id"]})

    notes = obj.get("paper_notes") or obj.get("notes") or []
    if isinstance(notes, list):
        for n in notes:
            if isinstance(n, dict) and n.get("doc_id"):
                commands.append({
                    "op": "add_paper_note",
                    "doc_id": n["doc_id"],
                    "title": n.get("title") or "",
                    "content": n.get("content") or n.get("summary_markdown") or n.get("summary") or "",
                    "tags": n.get("tags") or [],
                })

    ext_papers = obj.get("external_papers") or obj.get("recommended_papers") or obj.get("recommendations") or []
    if isinstance(ext_papers, list):
        for idx, ep in enumerate(ext_papers, start=1):
            if isinstance(ep, dict) and ep.get("title"):
                commands.append({
                    "op": "add_external_paper",
                    "ext_id": str(ep.get("ext_id") or ep.get("id") or f"ext_{idx}"),
                    "zone_id": str(ep.get("zone_id") or ""),
                    "title": ep.get("title") or "",
                    "authors": ep.get("authors") or "",
                    "year": str(ep.get("year") or ""),
                    "summary": ep.get("summary") or ep.get("content") or ep.get("reason") or "",
                    "tags": ep.get("tags") or [],
                })

    rels = obj.get("relationships") or obj.get("connectors") or obj.get("relations") or []
    if isinstance(rels, list):
        for r in rels:
            if isinstance(r, dict):
                commands.append({
                    "op": "connect_papers",
                    "from_doc_id": r.get("from_doc_id") or r.get("from") or r.get("source"),
                    "to_doc_id": r.get("to_doc_id") or r.get("to") or r.get("target"),
                    "relation_type": r.get("relation_type") or r.get("type") or "related",
                    "label": r.get("label") or "",
                    "explanation": r.get("explanation") or r.get("description") or r.get("reason") or "",
                })

    mtx = obj.get("comparison_matrix") or obj.get("matrix")
    if isinstance(mtx, dict) and mtx.get("columns"):
        commands.append({
            "op": "add_matrix",
            "title": mtx.get("title") or "Comparison Matrix",
            "columns": mtx.get("columns") or [],
            "rows": mtx.get("rows") or [],
        })

    synth = obj.get("synthesis_note") or obj.get("synthesis")
    if isinstance(synth, dict) and (synth.get("content") or synth.get("content_markdown")):
        commands.append({
            "op": "add_synthesis",
            "title": synth.get("title") or "Synthesis",
            "content": synth.get("content") or synth.get("content_markdown") or "",
        })

    return commands


def _normalize_title_words(title: str) -> Set[str]:
    return {w for w in re.findall(r"[a-z0-9가-힣]{2,}", (title or "").lower())}


def _build_arxiv_search_url(title: str) -> str:
    return f"https://arxiv.org/search/?query={quote_plus(title[:160])}&searchtype=title"


def _build_scholar_search_url(title: str) -> str:
    return f"https://scholar.google.com/scholar?q={quote_plus(title[:160])}"


async def _enrich_external_paper_command(cmd: Dict[str, Any], language: str) -> Dict[str, Any]:
    """Verify an external recommended paper via OpenAlex (arXiv preferred) and format its Markdown card."""
    from services.reference_linker import resolve_reference

    is_ko = language != "en"
    title = cmd["title"]
    year = cmd.get("year") or ""
    authors = cmd.get("authors") or ""
    raw_summary = cmd.get("summary") or ""

    verified_url = ""
    verified_year = year
    verified_title = title
    url_verified = False

    query = f"{title} {year}".strip()
    try:
        resolved = await asyncio.wait_for(resolve_reference(query), timeout=EXTERNAL_RESOLVE_TIMEOUT_SECONDS)
        if isinstance(resolved, dict) and resolved.get("url"):
            verified_url = str(resolved["url"]).strip()
            if resolved.get("title"):
                verified_title = _clean_text(resolved["title"], 140)
            if resolved.get("year"):
                verified_year = str(resolved["year"])
            url_verified = True
    except Exception as exc:
        logger.debug("External paper OpenAlex lookup skipped/failed for '%s': %s", title, exc)

    arxiv_search_url = _build_arxiv_search_url(verified_title)
    scholar_url = _build_scholar_search_url(verified_title)
    primary_url = verified_url or arxiv_search_url

    # Build crisp Markdown card header with verified arXiv/paper link or safe search links
    meta_parts = []
    if authors:
        meta_parts.append(authors)
    if verified_year:
        meta_parts.append(verified_year)
    meta_line = f"**{' · '.join(meta_parts)}**\n\n" if meta_parts else ""

    if url_verified:
        link_label = "arXiv 원문 보기" if ("arxiv.org" in primary_url and is_ko) else (
            "Open on arXiv" if "arxiv.org" in primary_url else ("논문 링크 열기" if is_ko else "Open Paper")
        )
        links_md = f"🔗 [{link_label}]({primary_url}) · [Google Scholar]({scholar_url})"
    else:
        links_md = (
            f"🔎 [arXiv 검색]({arxiv_search_url}) · [Google Scholar]({scholar_url})"
            if is_ko
            else f"🔎 [Search arXiv]({arxiv_search_url}) · [Google Scholar]({scholar_url})"
        )

    badge_line = (
        f"> 🌐 **라이브러리 외 추천 논문** · {links_md}"
        if is_ko
        else f"> 🌐 **Recommended External Paper** · {links_md}"
    )

    body_md = f"{badge_line}\n\n{meta_line}{raw_summary}".strip()
    tags = list(cmd.get("tags") or [])
    if url_verified and "arxiv.org" in primary_url and "arXiv" not in tags:
        tags.insert(0, "arXiv")
    if "external-rec" not in tags:
        tags.append("external-rec")

    return {
        **cmd,
        "title": verified_title,
        "year": verified_year,
        "url": primary_url,
        "scholar_url": scholar_url,
        "url_verified": url_verified,
        "content": body_md[:4500],
        "tags": tags[:6],
    }


class _CommandValidator:
    """Validates, sanitizes, and tracks streamed whiteboard commands against ownership boundaries."""

    def __init__(
        self,
        digests: List[Dict[str, Any]],
        *,
        include_notes: bool,
        include_relations: bool,
        include_matrix: bool,
        include_synthesis: bool,
        include_external_recommendations: bool = False,
        language: str,
    ) -> None:
        self.digests_by_id: Dict[str, Dict[str, Any]] = {d["doc_id"]: d for d in digests}
        self.allowed_doc_ids: Set[str] = set(self.digests_by_id.keys())
        self.library_title_word_sets: List[Set[str]] = [
            _normalize_title_words(d["title"]) for d in digests if d.get("title")
        ]
        self.include_notes = include_notes
        self.include_relations = include_relations
        self.include_matrix = include_matrix
        self.include_synthesis = include_synthesis
        self.include_external_recommendations = include_external_recommendations
        self.language = language

        self.zone_order: List[str] = []
        self.zone_set: Set[str] = set()
        self.placed_doc_ids: Set[str] = set()
        self.noted_doc_ids: Set[str] = set()
        self.external_ids: Set[str] = set()
        self.external_title_word_sets: List[Set[str]] = []
        self.seen_edges: Set[Tuple[str, str]] = set()
        self.has_title = False
        self.has_matrix = False
        self.has_synthesis = False

        self.counts = {
            "zones": 0,
            "papers": 0,
            "notes": 0,
            "external_papers": 0,
            "connectors": 0,
            "has_matrix": False,
            "has_synthesis": False,
        }

    def _ensure_wikilink(self, doc_id: str, content: str) -> str:
        if f"[[{doc_id}" in content:
            return content
        title = _clean_text(self.digests_by_id[doc_id]["title"], 52)
        ref = f"[[{doc_id}#p1|{title}]]"
        prefix = f"> 📄 {ref}\n\n"
        return prefix + content

    def process(self, raw_cmd: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Validate one raw command; may return 0, 1, or 2 normalized commands (e.g. auto-creating a zone)."""
        if not isinstance(raw_cmd, dict):
            return []
        op = str(raw_cmd.get("op") or "").strip().lower()
        if op not in ALLOWED_OPS:
            return []

        emitted: List[Dict[str, Any]] = []

        if op == "set_title":
            if self.has_title:
                return []
            title = _clean_text(raw_cmd.get("title"), 100)
            if not title:
                return []
            self.has_title = True
            emitted.append({"op": "set_title", "title": title})
            return emitted

        if op == "create_zone":
            zone_id = _clean_text(raw_cmd.get("zone_id") or f"z{len(self.zone_order) + 1}", 40)
            if zone_id in self.zone_set:
                return []
            idx = len(self.zone_order)
            title = _clean_text(raw_cmd.get("title"), 80) or (
                f"구역 {idx + 1}" if self.language != "en" else f"Zone {idx + 1}"
            )
            color = _normalize_zone_color(raw_cmd.get("color"), idx)
            description = _clean_text(raw_cmd.get("description"), 220)
            self.zone_set.add(zone_id)
            self.zone_order.append(zone_id)
            self.counts["zones"] += 1
            emitted.append({
                "op": "create_zone",
                "zone_id": zone_id,
                "title": title,
                "color": color,
                "description": description,
            })
            return emitted

        if op == "add_paper":
            doc_id = str(raw_cmd.get("doc_id") or "").strip()
            if doc_id not in self.allowed_doc_ids or doc_id in self.placed_doc_ids:
                return []
            zone_id = _clean_text(raw_cmd.get("zone_id"), 40)
            if not zone_id or zone_id not in self.zone_set:
                if self.zone_order:
                    zone_id = self.zone_order[-1]
                else:
                    zone_id = "z1"
                    emitted.extend(self.process({
                        "op": "create_zone",
                        "zone_id": zone_id,
                        "title": "1. 주요 연구 논문" if self.language != "en" else "1. Core Research Papers",
                        "color": "blue",
                    }))
            self.placed_doc_ids.add(doc_id)
            self.counts["papers"] += 1
            emitted.append({"op": "add_paper", "zone_id": zone_id, "doc_id": doc_id})
            return emitted

        if op == "add_paper_note":
            if not self.include_notes:
                return []
            doc_id = str(raw_cmd.get("doc_id") or "").strip()
            if doc_id not in self.allowed_doc_ids or doc_id in self.noted_doc_ids:
                return []
            # If the LLM emitted a note before add_paper, ensure the paper is placed first
            if doc_id not in self.placed_doc_ids:
                emitted.extend(self.process({
                    "op": "add_paper",
                    "zone_id": self.zone_order[-1] if self.zone_order else "z1",
                    "doc_id": doc_id,
                }))
            content = str(raw_cmd.get("content") or "").strip()
            if not content:
                return emitted
            title = _clean_text(raw_cmd.get("title"), 100) or _clean_text(self.digests_by_id[doc_id]["title"], 72)
            raw_tags = raw_cmd.get("tags") if isinstance(raw_cmd.get("tags"), list) else []
            tags = [_clean_text(t, 28) for t in raw_tags if isinstance(t, str) and t.strip()][:5]
            if "ai-note" not in tags:
                tags.append("ai-note")
            self.noted_doc_ids.add(doc_id)
            self.counts["notes"] += 1
            emitted.append({
                "op": "add_paper_note",
                "doc_id": doc_id,
                "title": title,
                "content": self._ensure_wikilink(doc_id, content[:4000]),
                "tags": tags,
            })
            return emitted

        if op == "add_external_paper":
            if not self.include_external_recommendations:
                return []
            if len(self.external_ids) >= MAX_EXTERNAL_RECOMMENDATIONS:
                return []
            title = _clean_text(raw_cmd.get("title"), 140)
            if not title:
                return []
            # Skip duplicates of papers already in the user's library or already recommended
            cand_words = _normalize_title_words(title)
            if cand_words:
                for existing_words in self.library_title_word_sets + self.external_title_word_sets:
                    if existing_words and len(cand_words & existing_words) / max(1, min(len(cand_words), len(existing_words))) >= 0.75:
                        return []
            raw_ext_id = re.sub(r"[^A-Za-z0-9_-]", "", str(raw_cmd.get("ext_id") or "").strip())
            if not raw_ext_id or not raw_ext_id.startswith("ext_") or raw_ext_id in self.external_ids or raw_ext_id in self.allowed_doc_ids:
                ext_id = f"ext_{len(self.external_ids) + 1}"
            else:
                ext_id = raw_ext_id[:32]
            zone_id = _clean_text(raw_cmd.get("zone_id"), 40)
            if not zone_id or zone_id not in self.zone_set:
                ext_zone_id = "z_external_rec"
                if ext_zone_id not in self.zone_set:
                    emitted.extend(self.process({
                        "op": "create_zone",
                        "zone_id": ext_zone_id,
                        "title": "추천 외부 논문 (미보유)" if self.language != "en" else "Recommended External Papers",
                        "color": "amber",
                        "description": (
                            "라이브러리에 아직 없지만 함께 읽으면 좋은 연관 논문"
                            if self.language != "en"
                            else "Related published papers outside your library worth reading next"
                        ),
                    }))
                zone_id = ext_zone_id
            summary = str(raw_cmd.get("summary") or raw_cmd.get("content") or raw_cmd.get("reason") or "").strip()
            if not summary:
                summary = (
                    "### 추천 이유\n관련 연구 맥락을 확장하는 추천 외부 논문입니다."
                    if self.language != "en"
                    else "### Why Recommended\nComplements and extends the papers on this board."
                )
            authors = _clean_text(raw_cmd.get("authors"), 120)
            year = re.sub(r"[^0-9]", "", str(raw_cmd.get("year") or ""))[:4]
            raw_tags = raw_cmd.get("tags") if isinstance(raw_cmd.get("tags"), list) else []
            tags = [_clean_text(t, 28) for t in raw_tags if isinstance(t, str) and t.strip()][:4]
            self.external_ids.add(ext_id)
            if cand_words:
                self.external_title_word_sets.append(cand_words)
            self.counts["external_papers"] += 1
            emitted.append({
                "op": "add_external_paper",
                "ext_id": ext_id,
                "zone_id": zone_id,
                "title": title,
                "authors": authors,
                "year": year,
                "summary": summary[:3500],
                "tags": tags,
            })
            return emitted

        if op == "connect_papers":
            if not self.include_relations:
                return []
            from_id = str(raw_cmd.get("from_doc_id") or "").strip()
            to_id = str(raw_cmd.get("to_doc_id") or "").strip()
            valid_nodes = self.allowed_doc_ids | self.external_ids
            if (
                from_id not in valid_nodes
                or to_id not in valid_nodes
                or from_id == to_id
            ):
                return []
            pair_key = (from_id, to_id)
            reverse_key = (to_id, from_id)
            if pair_key in self.seen_edges or reverse_key in self.seen_edges:
                return []
            rel_type = _normalize_relation_type(raw_cmd.get("relation_type"))
            label = _clean_text(raw_cmd.get("label"), 48)
            explanation = _clean_text(raw_cmd.get("explanation") or raw_cmd.get("description"), 500)
            if not label:
                label = rel_type
            self.seen_edges.add(pair_key)
            self.counts["connectors"] += 1
            emitted.append({
                "op": "connect_papers",
                "from_doc_id": from_id,
                "to_doc_id": to_id,
                "relation_type": rel_type,
                "label": label,
                "explanation": explanation,
            })
            return emitted

        if op == "add_matrix":
            if not self.include_matrix or self.has_matrix:
                return []
            raw_cols = raw_cmd.get("columns")
            raw_rows = raw_cmd.get("rows")
            if not isinstance(raw_cols, list) or len(raw_cols) < 2 or not isinstance(raw_rows, list) or not raw_rows:
                return []
            cols = [_clean_text(c, 40) or f"Col {i + 1}" for i, c in enumerate(raw_cols[:7])]
            rows: List[List[str]] = []
            for row in raw_rows[: MAX_AUTO_BUILD_PAPERS + 2]:
                if isinstance(row, list):
                    padded = [_clean_text(row[i] if i < len(row) else "", 160) for i in range(len(cols))]
                    rows.append(padded)
            if not rows:
                return []
            title = _clean_text(raw_cmd.get("title"), 100) or (
                "논문 비교 매트릭스" if self.language != "en" else "Paper Comparison Matrix"
            )
            self.has_matrix = True
            self.counts["has_matrix"] = True
            emitted.append({
                "op": "add_matrix",
                "title": title,
                "columns": cols,
                "rows": rows,
            })
            return emitted

        if op == "add_synthesis":
            if not self.include_synthesis or self.has_synthesis:
                return []
            content = str(raw_cmd.get("content") or "").strip()
            if not content:
                return []
            title = _clean_text(raw_cmd.get("title"), 100) or (
                "종합 인사이트 & 후속 연구 질문" if self.language != "en" else "Synthesis & Follow-up Questions"
            )
            self.has_synthesis = True
            self.counts["has_synthesis"] = True
            emitted.append({
                "op": "add_synthesis",
                "title": title,
                "content": content[:5000],
            })
            return emitted

        return []


def _build_metadata_note_content(digest: Dict[str, Any], language: str) -> str:
    is_ko = language != "en"
    lines: List[str] = []
    if digest["summary"]:
        lines.append(f"### {'핵심 요약' if is_ko else 'Core Summary'}\n{digest['summary']}")
    if digest["concepts"]:
        lines.append(
            f"### {'주요 개념' if is_ko else 'Key Concepts'}\n"
            + ", ".join(f"`{c}`" for c in digest["concepts"][:6])
        )
    if digest["memos"]:
        lines.append(
            f"### {'내 기존 메모' if is_ko else 'My Notes'}\n"
            + "\n".join(f"- {m}" for m in digest["memos"][:3])
        )
    if not lines:
        lines.append(
            f"### {'논문 개요' if is_ko else 'Paper Overview'}\n"
            + (
                f"- 페이지 수: {digest['total_pages']}p"
                if is_ko
                else f"- Pages: {digest['total_pages']}p"
            )
        )
    return "\n\n".join(lines)


def _build_seed_connector_command(seed_doc_id: str, rel: Dict[str, Any]) -> Dict[str, Any]:
    other_id = rel["doc_id"]
    direction = rel.get("direction") or "undirected"
    if direction == "to_seed":
        from_id, to_id = other_id, seed_doc_id
    else:
        from_id, to_id = seed_doc_id, other_id
    return {
        "op": "connect_papers",
        "from_doc_id": from_id,
        "to_doc_id": to_id,
        "relation_type": rel.get("relation_type") or "related",
        "label": rel.get("label") or "Related",
        "explanation": rel.get("reason") or "",
    }


def _build_deterministic_fallback_commands(
    digests: List[Dict[str, Any]],
    signals: Dict[str, Any],
    *,
    include_notes: bool,
    include_relations: bool,
    include_matrix: bool,
    include_synthesis: bool,
    language: str,
    seed_doc_id: Optional[str] = None,
    seed_related: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Pure Research Graph + metadata fallback so the board is always useful even if LLM output fails."""
    is_ko = language != "en"
    digest_by_id = {d["doc_id"]: d for d in digests}

    # Seed-centered deterministic layout: Zone 1 = Anchor Paper, Zones 2+ = Related papers grouped by relation source
    if seed_doc_id and seed_doc_id in digest_by_id:
        seed_d = digest_by_id[seed_doc_id]
        seed_rel_by_id = {r["doc_id"]: r for r in (seed_related or [])}
        commands: List[Dict[str, Any]] = [
            {
                "op": "set_title",
                "title": _clean_text(
                    f"{seed_d['title']} — 연관 연구 맵" if is_ko else f"{seed_d['title']} — Related Map",
                    96,
                ),
            },
            {
                "op": "create_zone",
                "zone_id": "z1",
                "title": "1. 기준 논문" if is_ko else "1. Anchor Paper",
                "color": "blue",
                "description": _clean_text(seed_d["title"], 180),
            },
            {"op": "add_paper", "zone_id": "z1", "doc_id": seed_doc_id},
        ]
        if include_notes:
            commands.append({
                "op": "add_paper_note",
                "doc_id": seed_doc_id,
                "title": _clean_text(seed_d["title"], 72),
                "content": _build_metadata_note_content(seed_d, language),
                "tags": ["anchor"] + (seed_d["categories"][:2] or seed_d["concepts"][:2]),
            })

        related_ids = [d["doc_id"] for d in digests if d["doc_id"] != seed_doc_id]
        direct_bucket = [did for did in related_ids if (seed_rel_by_id.get(did) or {}).get("source") in {"citation", "cited_by", "user_link"}]
        semantic_bucket = [did for did in related_ids if did not in direct_bucket]

        zone_idx = 1
        seed_buckets: List[Tuple[str, str, List[str]]] = []
        if direct_bucket:
            seed_buckets.append((
                "직접 인용 · 연결 논문" if is_ko else "Direct Citations & Links",
                "violet",
                direct_bucket,
            ))
        if semantic_bucket:
            seed_buckets.append((
                "핵심 개념 · 내용 유사 논문" if is_ko else "Shared Concepts & Semantically Related",
                "emerald",
                semantic_bucket,
            ))

        for label, color, member_ids in seed_buckets:
            zone_idx += 1
            zid = f"z{zone_idx}"
            commands.append({
                "op": "create_zone",
                "zone_id": zid,
                "title": f"{zone_idx}. {label}",
                "color": color,
                "description": (
                    f"기준 논문과 연관도가 높은 논문 {len(member_ids)}편"
                    if is_ko
                    else f"{len(member_ids)} paper(s) closely related to the anchor paper"
                ),
            })
            for did in member_ids:
                commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
                if include_notes:
                    d = digest_by_id[did]
                    commands.append({
                        "op": "add_paper_note",
                        "doc_id": did,
                        "title": _clean_text(d["title"], 72),
                        "content": _build_metadata_note_content(d, language),
                        "tags": d["categories"][:2] or d["concepts"][:2],
                    })

        if include_relations:
            for did in related_ids:
                rel = seed_rel_by_id.get(did) or {
                    "doc_id": did,
                    "relation_type": "related",
                    "direction": "from_seed",
                    "label": "관련 연구" if is_ko else "Related",
                    "reason": "",
                }
                commands.append(_build_seed_connector_command(seed_doc_id, rel))

        if include_matrix and digests:
            cols = (
                ["논문", "연도", "핵심 개념", "요약"]
                if is_ko
                else ["Paper", "Year", "Key Concepts", "Summary"]
            )
            rows = [
                [
                    _clean_text(d["title"], 70),
                    d["year"] or "-",
                    ", ".join(d["concepts"][:3]) or ", ".join(d["categories"][:2]) or "-",
                    _clean_text(d["summary"] or "-", 140),
                ]
                for d in digests
            ]
            commands.append({
                "op": "add_matrix",
                "title": "기준 논문 중심 비교 매트릭스" if is_ko else "Anchor-Centered Comparison Matrix",
                "columns": cols,
                "rows": rows,
            })

        if include_synthesis and digests:
            commands.append({
                "op": "add_synthesis",
                "title": "기준 논문 연관성 요약" if is_ko else "Anchor Relationship Overview",
                "content": (
                    f"### {'연관 논문 탐색 결과' if is_ko else 'Related Paper Summary'}\n"
                    + (
                        f"- 기준 논문 **{seed_d['title']}**을(를) 중심으로 연관 논문 **{len(related_ids)}편**을 연결했습니다."
                        if is_ko
                        else f"- Connected **{len(related_ids)} related paper(s)** around anchor paper **{seed_d['title']}**."
                    )
                ),
            })
        return commands

    docs_stub = [{"id": d["doc_id"], "metadata": {"title": d["title"], "categories": d["categories"]}} for d in digests]
    clusters = _discover_candidate_clusters(docs_stub, signals, max_papers=len(digests), language=language)

    commands: List[Dict[str, Any]] = []
    commands.append({
        "op": "set_title",
        "title": (
            f"AI 연구 보드 ({len(digests)}편)" if is_ko else f"AI Research Board ({len(digests)} Papers)"
        ),
    })

    assigned: Set[str] = set()
    zone_idx = 0
    for cluster in clusters:
        members = [did for did in cluster["doc_ids"] if did in digest_by_id and did not in assigned]
        if not members:
            continue
        zone_idx += 1
        zid = f"z{zone_idx}"
        commands.append({
            "op": "create_zone",
            "zone_id": zid,
            "title": f"{zone_idx}. {cluster['label']}",
            "color": _normalize_zone_color(None, zone_idx - 1),
            "description": cluster["reason"],
        })
        for did in members:
            assigned.add(did)
            commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
            if include_notes:
                d = digest_by_id[did]
                commands.append({
                    "op": "add_paper_note",
                    "doc_id": did,
                    "title": _clean_text(d["title"], 72),
                    "content": _build_metadata_note_content(d, language),
                    "tags": d["categories"][:2] or d["concepts"][:2],
                })

    leftovers = [d["doc_id"] for d in digests if d["doc_id"] not in assigned]
    if leftovers:
        # Group leftovers by shared primary category when possible so zero-edge libraries still get clean zones
        by_category: Dict[str, List[str]] = {}
        uncategorized: List[str] = []
        for did in leftovers:
            cats = digest_by_id[did].get("categories") or []
            if cats:
                by_category.setdefault(str(cats[0]).strip(), []).append(did)
            else:
                uncategorized.append(did)

        grouped_buckets: List[Tuple[str, List[str]]] = []
        for cat_name, cat_ids in sorted(by_category.items(), key=lambda kv: (-len(kv[1]), kv[0])):
            if len(cat_ids) >= 2 or len(by_category) <= 3:
                grouped_buckets.append((cat_name, cat_ids))
            else:
                uncategorized.extend(cat_ids)
        if uncategorized:
            fallback_label = (
                ("추가 연구 논문" if is_ko else "Additional Papers")
                if (zone_idx > 0 or grouped_buckets)
                else ("주요 연구 논문" if is_ko else "Selected Research Papers")
            )
            grouped_buckets.append((fallback_label, uncategorized))

        for bucket_label, bucket_ids in grouped_buckets:
            zone_idx += 1
            zid = f"z{zone_idx}"
            commands.append({
                "op": "create_zone",
                "zone_id": zid,
                "title": f"{zone_idx}. {bucket_label}",
                "color": _normalize_zone_color(None, zone_idx - 1),
                "description": "",
            })
            for did in bucket_ids:
                commands.append({"op": "add_paper", "zone_id": zid, "doc_id": did})
                if include_notes:
                    d = digest_by_id[did]
                    commands.append({
                        "op": "add_paper_note",
                        "doc_id": did,
                        "title": _clean_text(d["title"], 72),
                        "content": _build_metadata_note_content(d, language),
                        "tags": d["categories"][:2] or d["concepts"][:2],
                    })

    if include_relations:
        for edge in signals["edges"][:14]:
            commands.append({
                "op": "connect_papers",
                "from_doc_id": edge["from_doc_id"],
                "to_doc_id": edge["to_doc_id"],
                "relation_type": edge["relation_type"],
                "label": edge["label"],
                "explanation": edge["reason"],
            })

    if include_matrix and digests:
        cols = (
            ["논문", "연도", "핵심 개념", "요약"]
            if is_ko
            else ["Paper", "Year", "Key Concepts", "Summary"]
        )
        rows = [
            [
                _clean_text(d["title"], 70),
                d["year"] or "-",
                ", ".join(d["concepts"][:3]) or ", ".join(d["categories"][:2]) or "-",
                _clean_text(d["summary"] or "-", 140),
            ]
            for d in digests
        ]
        commands.append({
            "op": "add_matrix",
            "title": "논문 비교 매트릭스" if is_ko else "Paper Comparison Matrix",
            "columns": cols,
            "rows": rows,
        })

    if include_synthesis and digests:
        synth_content = (
            f"### {'구성 요약' if is_ko else 'Board Overview'}\n"
            + (
                f"- 총 **{len(digests)}편**의 논문을 Research Graph 관계 시그널({len(signals['edges'])}건)을 바탕으로 분류했습니다.\n"
                "- 각 논문 카드와 노트를 선택한 뒤 상단 **AI 종합 노트** 기능으로 심화 비교 분석을 이어갈 수 있습니다."
                if is_ko
                else f"- Organized **{len(digests)} papers** using {len(signals['edges'])} Research Graph signal(s).\n"
                "- Select any cards and click **AI Synthesis Note** for deeper cross-paper synthesis."
            )
        )
        commands.append({
            "op": "add_synthesis",
            "title": "종합 인사이트" if is_ko else "Synthesis Overview",
            "content": synth_content,
        })

    return commands


async def stream_whiteboard_auto_build(
    username: str,
    *,
    prompt: str = "",
    scope: str = "auto",
    doc_ids: Optional[List[str]] = None,
    folder_id: Optional[str] = None,
    seed_doc_id: Optional[str] = None,
    existing_doc_ids: Optional[List[str]] = None,
    expand_board_related: bool = True,
    max_papers: int = DEFAULT_AUTO_BUILD_PAPERS,
    include_notes: bool = True,
    include_relations: bool = True,
    include_matrix: bool = True,
    include_synthesis: bool = True,
    include_external_recommendations: bool = False,
    language: str = "ko",
) -> AsyncGenerator[Dict[str, Any], None]:
    """Stream validated declarative whiteboard commands over SSE."""
    from services.llm_client import stream_chat
    from services.processing_policy import ensure_documents_processing_allowed
    from services.rate_limiter import enforce_rate_limit

    is_ko = language != "en"
    active_seed_id = (seed_doc_id or "").strip() or None
    docs, signals, seed_related = _select_target_documents(
        username,
        scope=scope,
        doc_ids=doc_ids,
        folder_id=folder_id,
        seed_doc_id=active_seed_id,
        existing_doc_ids=existing_doc_ids,
        expand_board_related=expand_board_related,
        max_papers=max_papers,
        language=language,
    )
    ensure_documents_processing_allowed(docs, "whiteboard")
    enforce_rate_limit("chat", username)

    yield {
        "type": "stage",
        "stage": "collecting",
        "paper_count": len(docs),
        "signal_count": len(signals["edges"]),
        "message": (
            f"기준 논문과 연관 논문 {max(0, len(docs) - 1)}편을 수집했습니다."
            if is_ko and scope == "seed"
            else (
                f"Collected anchor paper and {max(0, len(docs) - 1)} related paper(s)."
                if scope == "seed"
                else (
                    f"논문 {len(docs)}편과 Research Graph 관계 {len(signals['edges'])}건을 수집했습니다."
                    if is_ko
                    else f"Collected {len(docs)} paper(s) and {len(signals['edges'])} Research Graph signal(s)."
                )
            )
        ),
    }

    digests = await asyncio.to_thread(_collect_paper_digests, docs, signals)

    yield {
        "type": "stage",
        "stage": "analyzing",
        "paper_count": len(digests),
        "signal_count": len(signals["edges"]),
        "message": (
            f"AI가 기준 논문을 중심으로 연관 논문 {max(0, len(digests) - 1)}편의 관계를 분석하는 중입니다..."
            if is_ko and scope == "seed"
            else (
                f"AI is mapping {max(0, len(digests) - 1)} related paper(s) around the anchor paper..."
                if scope == "seed"
                else (
                    f"AI가 논문 {len(digests)}편의 유사 관계를 분류하고 화이트보드를 구성하는 중입니다..."
                    if is_ko
                    else f"AI is classifying {len(digests)} paper(s) and building whiteboard commands..."
                )
            )
        ),
    }

    effective_seed = active_seed_id if scope == "seed" else None
    system_prompt, user_message = _build_auto_build_prompts(
        digests,
        signals["edges"],
        user_prompt=prompt,
        include_notes=include_notes,
        include_relations=include_relations,
        include_matrix=include_matrix,
        include_synthesis=include_synthesis,
        include_external_recommendations=include_external_recommendations,
        language=language,
        seed_doc_id=effective_seed,
        seed_related=seed_related,
    )

    validator = _CommandValidator(
        digests,
        include_notes=include_notes,
        include_relations=include_relations,
        include_matrix=include_matrix,
        include_synthesis=include_synthesis,
        include_external_recommendations=include_external_recommendations,
        language=language,
    )
    extractor = _IncrementalJsonExtractor()
    raw_chunks: List[str] = []
    emitted_any = False
    used_fallback = False
    llm_error: Optional[str] = None

    async def _finalize_command(cmd: Dict[str, Any]) -> Dict[str, Any]:
        if cmd.get("op") == "add_external_paper":
            return await _enrich_external_paper_command(cmd, language)
        return cmd

    try:
        async for token in stream_chat(
            system_prompt=system_prompt,
            history_messages=[{"role": "user", "content": user_message}],
            session_id=f"wb_auto_{uuid.uuid4().hex[:12]}",
            config_group="whiteboard",
        ):
            raw_chunks.append(token)
            for obj in extractor.feed(token):
                candidate_cmds = [obj] if obj.get("op") in ALLOWED_OPS else _expand_composite_blueprint(obj)
                for raw_cmd in candidate_cmds:
                    for valid_cmd in validator.process(raw_cmd):
                        emitted_any = True
                        yield {"type": "command", "command": await _finalize_command(valid_cmd)}
    except Exception as exc:
        llm_error = str(exc)
        logger.warning("Auto-whiteboard LLM stream failed (emitted_any=%s): %s", emitted_any, exc)

    # Layer 2 fallback: try parsing the full accumulated output if incremental extraction yielded nothing
    if not emitted_any and raw_chunks:
        full_text = "".join(raw_chunks).strip()
        cleaned = re.sub(r"^```(?:json|ndjson)?\s*", "", full_text)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()
        try:
            parsed = json.loads(cleaned)
            recovered: List[Dict[str, Any]] = []
            if isinstance(parsed, list):
                recovered = [item for item in parsed if isinstance(item, dict)]
            elif isinstance(parsed, dict):
                recovered = [parsed] if parsed.get("op") in ALLOWED_OPS else _expand_composite_blueprint(parsed)
            for raw_cmd in recovered:
                for valid_cmd in validator.process(raw_cmd):
                    emitted_any = True
                    yield {"type": "command", "command": await _finalize_command(valid_cmd)}
        except Exception:
            pass

    # Layer 3 fallback: deterministic Research Graph layout if LLM produced 0 valid commands
    if not emitted_any:
        used_fallback = True
        yield {
            "type": "warning",
            "code": "llm_fallback_graph",
            "message": (
                "AI 응답을 구조화하지 못해 Research Graph 관계 및 논문 메타데이터 기반으로 보드를 자동 구성했습니다."
                if is_ko
                else "AI output could not be parsed; built the board deterministically from Research Graph signals."
            ),
            "detail": llm_error or "",
        }
        fallback_cmds = _build_deterministic_fallback_commands(
            digests,
            signals,
            include_notes=include_notes,
            include_relations=include_relations,
            include_matrix=include_matrix,
            include_synthesis=include_synthesis,
            language=language,
            seed_doc_id=effective_seed,
            seed_related=seed_related,
        )
        for raw_cmd in fallback_cmds:
            for valid_cmd in validator.process(raw_cmd):
                yield {"type": "command", "command": await _finalize_command(valid_cmd)}
        # In fallback mode, surface cached verified OpenAlex reading recommendations if requested
        if include_external_recommendations:
            try:
                from services.knowledge_graph import get_cached_reading_recommendations
                cached_recs = await get_cached_reading_recommendations(username) or []
            except Exception:
                cached_recs = []
            anchor_id = effective_seed or (digests[0]["doc_id"] if digests else None)
            for idx, rec in enumerate(cached_recs[:MAX_EXTERNAL_RECOMMENDATIONS], start=1):
                if not isinstance(rec, dict) or not rec.get("title"):
                    continue
                ext_raw = {
                    "op": "add_external_paper",
                    "ext_id": f"ext_{idx}",
                    "title": rec.get("title"),
                    "year": str(rec.get("year") or ""),
                    "summary": str(rec.get("reason") or ""),
                }
                for valid_cmd in validator.process(ext_raw):
                    final_cmd = await _finalize_command(valid_cmd)
                    yield {"type": "command", "command": final_cmd}
                    if include_relations and anchor_id and final_cmd.get("op") == "add_external_paper":
                        for conn_cmd in validator.process({
                            "op": "connect_papers",
                            "from_doc_id": anchor_id,
                            "to_doc_id": final_cmd["ext_id"],
                            "relation_type": "related",
                            "label": "추천 후속 논문" if is_ko else "Recommended next read",
                            "explanation": str(rec.get("reason") or ""),
                        }):
                            yield {"type": "command", "command": conn_cmd}
    else:
        # Completeness safety net: place any selected paper the LLM skipped
        missing_docs = [d for d in digests if d["doc_id"] not in validator.placed_doc_ids]
        if missing_docs:
            target_zone = validator.zone_order[-1] if validator.zone_order else "z_extra"
            if target_zone not in validator.zone_set:
                for valid_cmd in validator.process({
                    "op": "create_zone",
                    "zone_id": target_zone,
                    "title": "추가 연구 논문" if is_ko else "Additional Papers",
                    "color": "neutral",
                }):
                    yield {"type": "command", "command": valid_cmd}
            for d in missing_docs:
                for valid_cmd in validator.process({"op": "add_paper", "zone_id": target_zone, "doc_id": d["doc_id"]}):
                    yield {"type": "command", "command": valid_cmd}
                if include_notes and d["doc_id"] not in validator.noted_doc_ids:
                    for valid_cmd in validator.process({
                        "op": "add_paper_note",
                        "doc_id": d["doc_id"],
                        "title": _clean_text(d["title"], 72),
                        "content": _build_metadata_note_content(d, language),
                        "tags": d["categories"][:2] or d["concepts"][:2],
                    }):
                        yield {"type": "command", "command": valid_cmd}

        # In seed mode, guarantee every related paper (and external recommendation) connects to the anchor paper
        if include_relations and effective_seed:
            seed_rel_by_id = {r["doc_id"]: r for r in (seed_related or [])}
            for d in digests:
                did = d["doc_id"]
                if did == effective_seed:
                    continue
                if (effective_seed, did) in validator.seen_edges or (did, effective_seed) in validator.seen_edges:
                    continue
                rel = seed_rel_by_id.get(did) or {
                    "doc_id": did,
                    "relation_type": "related",
                    "direction": "from_seed",
                    "label": "관련 연구" if is_ko else "Related",
                    "reason": "",
                }
                for valid_cmd in validator.process(_build_seed_connector_command(effective_seed, rel)):
                    yield {"type": "command", "command": valid_cmd}
            for ext_id in sorted(validator.external_ids):
                if (effective_seed, ext_id) in validator.seen_edges or (ext_id, effective_seed) in validator.seen_edges:
                    continue
                for valid_cmd in validator.process({
                    "op": "connect_papers",
                    "from_doc_id": effective_seed,
                    "to_doc_id": ext_id,
                    "relation_type": "related",
                    "label": "추천 외부 논문" if is_ko else "Recommended paper",
                    "explanation": (
                        "기준 논문의 연구 맥락을 확장하기 위해 AI가 추천한 외부 논문입니다."
                        if is_ko
                        else "External paper recommended by AI to extend the anchor paper's research context."
                    ),
                }):
                    yield {"type": "command", "command": valid_cmd}
        # If relations requested in non-seed mode but LLM emitted none, supplement from Research Graph signals
        elif include_relations and validator.counts["connectors"] == 0 and signals["edges"]:
            for edge in signals["edges"][:10]:
                for valid_cmd in validator.process({
                    "op": "connect_papers",
                    "from_doc_id": edge["from_doc_id"],
                    "to_doc_id": edge["to_doc_id"],
                    "relation_type": edge["relation_type"],
                    "label": edge["label"],
                    "explanation": edge["reason"],
                }):
                    yield {"type": "command", "command": valid_cmd}

    yield {
        "type": "done",
        "summary": {
            **validator.counts,
            "used_fallback": used_fallback,
        },
    }
