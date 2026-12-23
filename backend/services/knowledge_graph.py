"""
개인 지식 그래프(Knowledge Graph) 오케스트레이션.

논문(Paper)/개념(Concept)/메모(Note) 노드와, 인용(citation)/카테고리(category)/
개념 보유(has_concept)/유사 개념(similar_to)/메모 소속(notes_on) 엣지로
구성된 그래프를 만든다. 질문(Question)은 그래프 캔버스에는 그리지 않는다 -
채팅이 많은 사용자는 수백 개가 쌓일 수 있어 노드로 표시하면 그래프가
지저분해지므로, Concept/Paper 노드 클릭 시 상세 패널에 "관련 질문" 목록으로만
노출한다(get_related_questions).

- 개념 노드: 번역 완료 시(translation_job.py) 한 번 LLM으로 추출해
  concepts/paper_concepts 테이블에 영구 저장한다(sync_document_for_graph).
  새로 만들어진 개념은 그 자리에서 기존 개념 전체와 LLM으로 비교해, 의미가
  사실상 같은 것이 있으면 concept_edges에 비파괴적으로 연결한다(AI Graph
  Linking - 병합이 아니라 엣지 추가라 오판이 나도 데이터 손실이 없다).
- 인용 엣지: 참고문헌 파싱 + 라이브러리 내 텍스트 매칭(primer.py의
  _match_library_references 재사용)으로 계산해 paper_edges에 영구 저장한다.
  라이브러리 전체를 스캔하는 매칭이라 요청마다 다시 돌리기엔 비용이 있고,
  결과가 자주 바뀌지 않아 캐싱 가치가 크다.
- 연구 태그: 역할별 태그를 Tag 노드로 노출하고, 논문 간 직접 엣지는 같은
  primary topic을 공유할 때만 요청 시 계산한다. broad domain만 겹치는 논문은
  Tag 노드를 통해 간접적으로만 보이므로 직접 관련성이 있다고 과장하지 않는다.
- 질문-개념 연결: 채팅 응답이 저장된 직후(chat.py) 해당 질문이 그 논문(들)의
  기존 개념 중 무엇과 관련 있는지 폐쇄형으로 분류한다(새 개념을 만들지 않음).
- Note 노드: 이미 서버 DB에 미러링된 memos 테이블을 그대로 노출한다(LLM
  호출 불필요 - 순수 데이터 노출).
"""
import asyncio
import hashlib
import json
import logging
import math
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

# 추천 논문 목록 캐시 TTL - LLM+OpenAlex 검증이 여러 번 들어가는 무거운 작업이라
# 매번 다시 계산하지 않고, 일주일에 한 번만 새로 생성해 app_meta에 저장해둔다.
READING_RECOMMENDATIONS_CACHE_DAYS = 7

# AI 인사이트 캐시 TTL - 대시보드를 열 때마다 LLM을 호출하지 않으면서도 하루에
# 한 번은 그날의 최신 활동(질문/메모/읽은 논문)을 반영해 새로 생성되게 한다.
AI_INSIGHTS_CACHE_HOURS = 24

# OpenAlex에 짧은 시간 동안 과도한 요청을 보내지 않으면서 직렬 네트워크
# 왕복은 피하기 위한 추천 논문 검증 동시성 상한.
OPENALEX_RECOMMENDATION_CONCURRENCY = 4

# 그래프 조회 시점에 아직 개념/인용 동기화가 안 된(graph_synced_at 없는) 문서를
# 백그라운드로 백필한다. 같은 문서에 대해 중복으로 백필 태스크가 여러 개
# 뜨는 것을 막기 위한 in-flight 집합.
_syncing: set = set()

# 질문(chats.role='user') 배치 백필용 in-flight 집합(chat_id 단위).
_syncing_questions: set = set()

# 구버전 태그 재분류용 in-flight 집합.
_syncing_tags: set = set()

# 논문 쌍 도메인/방법론 LLM 검증용 in-flight 집합(doc_id 단위).
_syncing_relations: set = set()

# 그래프 조회 시점에 한 번에 처리할 미동기화 질문 상한 - 오래된 질문이 아주
# 많이 쌓여도 그래프 조회 한 번에 LLM 호출이 무한정 늘어나지 않도록 방지.
_QUESTION_BACKFILL_BATCH_SIZE = 20
_TAG_BACKFILL_CONCURRENCY = 3
_RELATION_VERIFY_CONCURRENCY = 2
_RELATION_VERIFY_MAX_CANDIDATES = 12
_RELATION_VERIFY_MIN_CONFIDENCE = 0.55
_VERIFIED_RELATION_VERSION = 1


def _list_research_documents(username: str) -> list:
    """Research Graph에 표시할 연구 문서만 반환한다.

    일반 문서 모드의 파일은 같은 사용자가 소유하더라도 Research Graph의
    노드·집계·검색 결과에 포함되지 않아야 한다.
    """
    from services.library import list_documents
    return list_documents(username=username, document_mode="research")


def _build_category_edges(docs: list) -> list:
    """Connect papers only when a versioned primary topic overlaps."""
    from services.paper_tags import iter_tag_records
    docs_by_topic = {}
    for doc in docs:
        names = {
            item["name"] for item in iter_tag_records(doc.get("metadata") or {})
            if item["role"] == "primary_topic" and item["name"] != "Other"
        }
        for name in names:
            docs_by_topic.setdefault(name, []).append(doc["id"])
    edges = []
    total_docs = max(1, len(docs))
    for topic, doc_ids in docs_by_topic.items():
        weight = math.log((total_docs + 1) / (len(doc_ids) + 1)) + 1.0
        for index, source_id in enumerate(doc_ids):
            for target_id in doc_ids[index + 1:]:
                edges.append({
                    "source": f"paper:{source_id}", "target": f"paper:{target_id}",
                    "type": "category", "category": topic,
                    "relation": "shared_primary_topic", "weight": round(weight, 4),
                })
    return edges


def _tag_node_id(role: str, name: str) -> str:
    return "tag:" + hashlib.sha1(f"{role}:{name}".encode()).hexdigest()[:16]


def _queue_tag_nodes(docs: list, nodes: list, edges: list) -> None:
    """Expose every tag role as a node without making domain-only paper edges."""
    from services.paper_tags import iter_tag_records
    seen = set()
    for doc in docs:
        for item in iter_tag_records(doc.get("metadata") or {}):
            role, name = item["role"], item["name"]
            tag_id = _tag_node_id(role, name)
            if tag_id not in seen:
                seen.add(tag_id)
                nodes.append({"id": tag_id, "type": "tag", "label": name, "role": role})
            edges.append({
                "source": f"paper:{doc['id']}", "target": tag_id,
                "type": "tagged_with", "role": role,
                "confidence": item.get("confidence", 0.0),
            })


_SECTION_HEADER_RE = re.compile(
    r"^\s*(?:\d{1,2}(?:\.\d{1,2})?\.?\s+)?(?:#{1,4}\s*)?"
    r"(?:abstract|introduction|method(?:ology|s)?|approach|architecture|model|algorithm|"
    r"experiments?|evaluation|datasets?|results?|discussion|conclusions?|summary|"
    r"초록|서론|방법론|제안\s*방법|실험|결과|결론)\b",
    re.IGNORECASE,
)

_SUGGESTION_STOPWORDS = frozenset({
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have",
    "has", "had", "not", "but", "can", "all", "our", "their", "its", "into", "over",
    "than", "more", "most", "such", "also", "when", "where", "which", "while", "using",
    "used", "use", "via", "based", "between", "through", "under", "about", "after",
    "before", "during", "within", "without", "across", "among", "both", "each", "other",
    "these", "those", "only", "very", "well", "many", "much", "some", "however", "show",
    "shows", "shown", "study", "paper", "work", "method", "methods", "approach", "model",
    "models", "system", "systems", "framework", "result", "results", "analysis", "task",
    "tasks", "data", "dataset", "datasets", "performance", "learning", "deep", "neural",
    "network", "networks", "training", "large", "language", "proposed", "propose",
    "introduce", "present", "evaluate", "evaluation", "experiments", "experimental",
    "existing", "previous", "prior", "state", "art", "novel", "new", "effective",
    "efficient", "better", "improve", "improved", "improvement", "problem", "problems",
    "achieve", "achieves", "demonstrate", "demonstrates", "different", "various",
    "research", "toward", "towards", "application", "applications", "pdf", "title",
    # 도메인 간 우연 충돌을 유발하는 광역 ML 일반어 (예: VAE의 variational inference vs Judge의 efficient inference)
    "inference", "optimization", "optimize", "benchmark", "benchmarking", "benchmarks",
    "distribution", "distributions", "sampling", "sample", "samples", "score", "scores",
    "scoring", "metric", "metrics", "objective", "accuracy", "latency", "throughput",
    "speedup", "scalable", "scalability", "general", "generic", "empirical", "theoretical",
    "quality", "output", "outputs", "input", "inputs", "response", "responses",
    "논문", "연구", "제안", "방법", "방법론", "모델", "기반", "분석", "성능", "실험", "결과", "시스템",
    "추론", "효율적", "최적화", "평가",
})

_SUGGESTION_TOKEN_RE = re.compile(r"[a-z0-9][a-z0-9\-]{2,}|[가-힣]{2,}")


def _build_concept_extraction_input(pages: list, max_chars: int = 4200) -> str:
    """초록·서론(앞 2페이지)뿐 아니라 본문의 Method/Experiments/Conclusion
    핵심 섹션 발췌까지 결합해 개념 추출 품질을 높인다."""
    if not pages:
        return ""
    from services.reference_parser import find_reference_start_page_index

    ref_start = find_reference_start_page_index(pages)
    body_pages = pages[:ref_start] if ref_start is not None else pages
    if not body_pages:
        body_pages = pages

    head_budget = min(1900, max_chars)
    head_text = "\n".join((p.get("text") or "").strip() for p in body_pages[:2]).strip()[:head_budget]
    sections: List[str] = [head_text] if head_text else []
    remaining = max_chars - len(head_text)

    if remaining > 300 and len(body_pages) > 2:
        picked_excerpts: List[str] = []
        for page in body_pages[2:]:
            raw = (page.get("text") or "").strip()
            if not raw:
                continue
            lines = raw.splitlines()
            for idx, line in enumerate(lines):
                stripped = line.strip()
                if not stripped or len(stripped) > 95:
                    continue
                if _SECTION_HEADER_RE.match(stripped):
                    snippet_lines = [stripped]
                    chars = len(stripped)
                    for next_line in lines[idx + 1 : idx + 14]:
                        nl = next_line.strip()
                        if not nl:
                            continue
                        if _SECTION_HEADER_RE.match(nl) and chars > 120:
                            break
                        snippet_lines.append(nl)
                        chars += len(nl) + 1
                        if chars >= 460:
                            break
                    excerpt = " ".join(snippet_lines)[:480]
                    picked_excerpts.append(excerpt)
                    if len(picked_excerpts) >= 5:
                        break
            if len(picked_excerpts) >= 5:
                break

        if picked_excerpts:
            extra = "\n\n[Key Body Sections]\n" + "\n".join(f"- {e}" for e in picked_excerpts)
            sections.append(extra[:remaining])

    return "\n".join(sections)[:max_chars]


def _select_similar_concept_candidates(new_name: str, existing_names: List[str], limit: int = 60) -> List[str]:
    """기존 개념 수가 많을 때 약어·토큰·문자 3-gram 유사도로 후보를 사전 선별해
    LLM 프롬프트 비용과 노이즈를 제한한다."""
    if len(existing_names) <= limit:
        return list(existing_names)

    def _tokens(s: str) -> set:
        return set(re.findall(r"[a-z0-9]+|[가-힣]+", (s or "").lower()))

    def _acronym(s: str) -> str:
        words = re.findall(r"[A-Za-z][A-Za-z0-9]*", s or "")
        return "".join(w[0].lower() for w in words if w)

    def _trigrams(s: str) -> set:
        clean = re.sub(r"\s+", " ", (s or "").lower().strip())
        if len(clean) < 3:
            return {clean} if clean else set()
        return {clean[i : i + 3] for i in range(len(clean) - 2)}

    new_low = new_name.lower().strip()
    new_toks = _tokens(new_name)
    new_acro = _acronym(new_name)
    new_tri = _trigrams(new_name)

    scored: List[Tuple[float, str]] = []
    for cand in existing_names:
        c_low = cand.lower().strip()
        c_toks = _tokens(cand)
        c_acro = _acronym(cand)
        c_tri = _trigrams(cand)
        score = 0.0
        if (new_low and new_low == c_acro) or (c_low and c_low == new_acro):
            score += 2.0
        if new_toks and c_toks:
            score += len(new_toks & c_toks) / max(1, len(new_toks | c_toks))
        if new_tri and c_tri:
            score += 0.6 * (len(new_tri & c_tri) / max(1, len(new_tri | c_tri)))
        scored.append((score, cand))

    scored.sort(key=lambda item: (-item[0], item[1]))
    return [cand for _, cand in scored[:limit]]


def sync_forward_citations(doc_id: str, pages: list, username: str) -> None:
    """doc_id의 참고문헌 중 라이브러리에 있는 논문을 인용 엣지로 저장하고, 더는 근거가 없는 엣지는 지운다.
    LLM 호출 없음."""
    from services.db import db_delete_paper_edge, db_get_paper_edges_for_docs, db_list_documents, db_upsert_paper_edge
    from services.primer import _match_library_references
    from services.reference_parser import classify_citation_relation, extract_citation_context, parse_references

    parsed = parse_references(pages)
    if not parsed.entries:
        return
    matches = _match_library_references(parsed.entries, doc_id, username)
    cited = {m["doc_id"] for m in matches}
    for edge in db_get_paper_edges_for_docs([d["id"] for d in db_list_documents(username)]):
        if edge["doc_id_a"] == doc_id and edge["edge_type"] == "citation" and edge["doc_id_b"] not in cited:
            db_delete_paper_edge(doc_id, edge["doc_id_b"], "citation")
    for m in matches:
        context = extract_citation_context(pages, m["ref_num"], style=parsed.style)
        detail: Dict[str, Any] = {
            "ref_num": m["ref_num"],
            "match_method": m.get("match_method", "title"),
            "relation": classify_citation_relation(context),
        }
        if context:
            detail["context"] = context
        db_upsert_paper_edge(doc_id, m["doc_id"], "citation", detail)


def _sync_bidirectional_citations(doc_id: str, pages: list, doc: dict, username: str) -> None:
    """새 논문(doc_id)의 정방향 인용(doc_id -> 기존 논문)뿐 아니라,
    기존 라이브러리 논문들의 캐시된 참고문헌에서 doc_id를 인용한 역방향
    관계(기존 논문 -> doc_id)까지 DOI/arXiv/제목으로 매칭하고, 본문 인용
    문맥과 관계 유형(extends/contrasts/baseline/background)을 함께 저장한다."""
    from services.reference_parser import (
        classify_citation_relation,
        extract_citation_context,
        extract_paper_identifiers,
        extract_reference_fingerprints,
        load_reference_list,
    )
    from services.primer import _normalize_words, match_reference
    from services.db import db_list_documents, db_upsert_paper_edge
    from services.library import get_pdf_path, patch_document_metadata
    from services.cache import get_cached_pages

    meta = doc.get("metadata") or {}
    identifiers = extract_paper_identifiers(pages, meta)
    clean_ids = {k: v for k, v in identifiers.items() if v}
    fingerprints = extract_reference_fingerprints(pages)
    meta_patch: Dict[str, Any] = {}
    if clean_ids:
        meta_patch["graph_identifiers"] = clean_ids
    if fingerprints:
        meta_patch["ref_fingerprints"] = fingerprints
    if meta_patch:
        patch_document_metadata(doc_id, meta_patch)

    # 1. Forward citations: doc_id -> existing library papers
    sync_forward_citations(doc_id, pages, username)

    # 2. Reverse citations: existing library papers -> doc_id (stored lists, or cached pages the first time)
    target_title = meta.get("title") or doc.get("filename", "")
    target_words = _normalize_words(target_title)
    target_doi = (clean_ids.get("doi") or "").lower() or None
    target_arxiv = clean_ids.get("arxiv_id") or None
    if len(target_words) < 2 and not target_doi and not target_arxiv:
        return

    for other in db_list_documents(username, document_mode="research"):
        other_id = other["id"]
        if other_id == doc_id:
            continue
        other_pdf = get_pdf_path(other_id)
        if not other_pdf:
            continue
        other_refs = load_reference_list(other, cached_only=True)
        if not other_refs:
            continue
        found = [(match, ref_num) for ref_num, ref_text in other_refs["references"].items()
                 if (match := match_reference(ref_text, target_words, target_doi, target_arxiv))]
        if found:
            (_, match_method), ref_num = max(found, key=lambda item: item[0][0])
            context = extract_citation_context(
                get_cached_pages(other_id, other_pdf) or [], ref_num, style=other_refs["style"])
            detail = {
                "ref_num": ref_num,
                "match_method": match_method,
                "relation": classify_citation_relation(context),
            }
            if context:
                detail["context"] = context
            db_upsert_paper_edge(other_id, doc_id, "citation", detail)


def _tokenize_for_similarity(text: str) -> List[str]:
    if not text:
        return []
    tokens = []
    for raw in _SUGGESTION_TOKEN_RE.findall(text.lower()):
        tok = raw.strip("-")
        if len(tok) < 2 or tok in _SUGGESTION_STOPWORDS or tok.isdigit():
            continue
        tokens.append(tok)
    return tokens


def compute_bibliographic_coupling_map(
    docs: list,
    *,
    min_shared: int = 2,
) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """문서 메타데이터의 `ref_fingerprints`를 비교해 공통 참고문헌(Bibliographic Coupling) 쌍을 계산한다.

    직접 인용이 없더라도 동일한 선행 연구(DOI/arXiv/정규화 서지)를 2편 이상 공유하면
    같은 연구 계보일 가능성이 매우 높으며, 라이브러리 전체에 과도하게 흔한 고전 논문
    (60% 이상 공통 등장)은 자동으로 가중치를 낮춰 오탐을 방지한다.
    """
    from services.reference_parser import count_shared_reference_fingerprints, parse_reference_fingerprint

    fps_by_doc: Dict[str, List[str]] = {}
    fp_doc_freq: Dict[str, int] = {}
    for doc in docs or []:
        did = doc.get("id")
        meta = doc.get("metadata") or {}
        raw_fps = meta.get("ref_fingerprints")
        if not did or not isinstance(raw_fps, list) or not raw_fps:
            continue
        clean_fps = [str(x).strip() for x in raw_fps if isinstance(x, str) and x.strip()]
        if not clean_fps:
            continue
        fps_by_doc[did] = clean_fps
        seen_keys = set()
        for fp in clean_fps:
            kind, key, _toks = parse_reference_fingerprint(fp)
            norm_k = f"{kind}:{key}" if kind in {"doi", "arxiv"} and key else fp
            if norm_k not in seen_keys:
                seen_keys.add(norm_k)
                fp_doc_freq[norm_k] = fp_doc_freq.get(norm_k, 0) + 1

    if len(fps_by_doc) < 2:
        return {}

    total_with_refs = len(fps_by_doc)
    ubiquitous_keys: set = set()
    if total_with_refs >= 6:
        threshold = max(4, int(math.ceil(total_with_refs * 0.6)))
        ubiquitous_keys = {k for k, cnt in fp_doc_freq.items() if cnt >= threshold}

    doc_ids = list(fps_by_doc.keys())
    coupling: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for i, a in enumerate(doc_ids):
        fps_a = fps_by_doc[a]
        for b in doc_ids[i + 1 :]:
            fps_b = fps_by_doc[b]
            shared_count, weighted_sum = count_shared_reference_fingerprints(
                fps_a, fps_b, ubiquitous_keys=ubiquitous_keys,
            )
            if shared_count < min_shared:
                continue
            if total_with_refs >= 6 and weighted_sum < 1.5:
                continue
            denom = math.sqrt(max(1, len(fps_a)) * max(1, len(fps_b)))
            cosine_ref = weighted_sum / denom
            score = min(0.94, 0.56 + 0.08 * min(4, shared_count) + min(0.18, cosine_ref * 0.6))
            pair = (min(a, b), max(a, b))
            coupling[pair] = {
                "shared_ref_count": shared_count,
                "weighted_shared": weighted_sum,
                "score": round(score, 3),
            }

    return coupling


def compute_bibliographic_coupling_edges(
    docs: list,
    paper_edges: list,
    *,
    min_shared: int = 2,
    max_per_paper: int = 4,
) -> List[dict]:
    """서지 결합(공통 참고문헌) 엣지를 생성한다. 이미 직접 인용이나 숨김 처리된 쌍은 제외한다."""
    blocked_pairs = set()
    for e in paper_edges or []:
        etype = e.get("edge_type") or "citation"
        if etype in {"citation", "dismissed_link"}:
            a, b = str(e.get("doc_id_a") or ""), str(e.get("doc_id_b") or "")
            if a and b and a != b:
                blocked_pairs.add((min(a, b), max(a, b)))

    coupling_map = compute_bibliographic_coupling_map(docs, min_shared=min_shared)
    ranked = sorted(
        (
            (info["score"], info["shared_ref_count"], pair[0], pair[1])
            for pair, info in coupling_map.items()
            if pair not in blocked_pairs
        ),
        key=lambda item: (-item[0], -item[1], item[2], item[3]),
    )
    per_paper: Dict[str, int] = {}
    edges: List[dict] = []
    for score, shared_count, a, b in ranked:
        if per_paper.get(a, 0) >= max_per_paper or per_paper.get(b, 0) >= max_per_paper:
            continue
        per_paper[a] = per_paper.get(a, 0) + 1
        per_paper[b] = per_paper.get(b, 0) + 1
        edges.append({
            "source": f"paper:{a}",
            "target": f"paper:{b}",
            "type": "bib_coupling",
            "shared_ref_count": shared_count,
            "score": score,
            "reason": f"Shared {shared_count} references",
        })
    return edges


def _parse_verified_relation_map(paper_edges: list) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """paper_edges에서 캐시된 LLM 도메인/방법론 검증 결과(verified_relation)를 쌍별로 파싱한다."""
    verified: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for e in paper_edges or []:
        if (e.get("edge_type") or "") != "verified_relation":
            continue
        a, b = str(e.get("doc_id_a") or ""), str(e.get("doc_id_b") or "")
        if not a or not b or a == b:
            continue
        detail = e.get("detail") if isinstance(e.get("detail"), dict) else {}
        axis = str(detail.get("axis") or "none").strip().lower()
        if axis not in {"both", "domain", "method", "none"}:
            same_d = bool(detail.get("same_domain"))
            same_m = bool(detail.get("same_method"))
            axis = "both" if (same_d and same_m) else ("domain" if same_d else ("method" if same_m else "none"))
        try:
            confidence = max(0.0, min(1.0, float(detail.get("confidence", 0.0))))
        except (TypeError, ValueError):
            confidence = 0.0
        verified[(min(a, b), max(a, b))] = {
            "axis": axis,
            "same_domain": bool(detail.get("same_domain")) or axis in {"both", "domain"},
            "same_method": bool(detail.get("same_method")) or axis in {"both", "method"},
            "relation": str(detail.get("relation") or "related").strip().lower(),
            "shared_domain": str(detail.get("shared_domain") or "").strip(),
            "shared_method": str(detail.get("shared_method") or "").strip(),
            "confidence": round(confidence, 3),
            "reason": str(detail.get("reason") or "").strip()[:260],
        }
    return verified


def _build_axis_relation_edges(
    docs: list,
    paper_edges: list,
    concept_links: list,
    *,
    max_per_axis_per_paper: int = 4,
) -> Tuple[List[dict], set, set]:
    """도메인(same_domain) 및 방법론(same_method) 2축 기준의 논문 간 연관 엣지를 생성한다.

    1. LLM 검증 캐시(``verified_relation``)가 존재하면 그 결과를 최우선 신뢰한다.
       - ``axis == "none"`` 또는 신뢰도 미달 쌍은 ``rejected_pairs``에 등록해 모든
         휴리스틱/TF-IDF 폴백에서 원천 차단한다.
       - ``axis in {"both", "domain", "method"}``이면 ``same_domain`` / ``same_method``
         엣지를 ``verified=True``와 검증 근거 문장과 함께 생성한다.
    2. 아직 LLM 검증이 없는 쌍은 ``extract_paper_axes`` + ``match_axis_profiles`` 기반의
       엄격한 2축 구조 매칭으로 계산한다(광역 도메인 단독·'Efficient Inference' 같은
       모호 주제는 절대 연결하지 않음).

    Returns: ``(edges, covered_pairs, rejected_pairs)``
    """
    from services.paper_tags import extract_paper_axes, match_axis_profiles

    if len(docs) < 2:
        return [], set(), set()

    dismissed_pairs: set = set()
    for e in paper_edges or []:
        if (e.get("edge_type") or "") == "dismissed_link":
            a, b = str(e.get("doc_id_a") or ""), str(e.get("doc_id_b") or "")
            if a and b and a != b:
                dismissed_pairs.add((min(a, b), max(a, b)))

    verified_map = _parse_verified_relation_map(paper_edges)

    concepts_by_doc: Dict[str, List[dict]] = {}
    for link in concept_links or []:
        did = link.get("doc_id")
        if did:
            concepts_by_doc.setdefault(did, []).append(link)

    axes_by_doc: Dict[str, Dict[str, Any]] = {
        doc["id"]: extract_paper_axes(doc.get("metadata") or {}, concepts_by_doc.get(doc["id"]))
        for doc in docs
    }

    domain_candidates: List[Tuple[float, bool, str, str, dict]] = []
    method_candidates: List[Tuple[float, bool, str, str, dict]] = []
    rejected_pairs: set = set()
    covered_pairs: set = set()

    doc_ids = [d["id"] for d in docs]
    for i, a in enumerate(doc_ids):
        for b in doc_ids[i + 1 :]:
            pair = (min(a, b), max(a, b))
            if pair in dismissed_pairs:
                rejected_pairs.add(pair)
                continue

            ver = verified_map.get(pair)
            if ver is not None:
                if ver["axis"] == "none" or ver["confidence"] < _RELATION_VERIFY_MIN_CONFIDENCE:
                    rejected_pairs.add(pair)
                    continue
                covered_pairs.add(pair)
                shared_d = ver["shared_domain"]
                shared_m = ver["shared_method"]
                # Enrich empty label from local profile if LLM left it blank
                if not shared_d or not shared_m:
                    local_m = match_axis_profiles(axes_by_doc[a], axes_by_doc[b])
                    if not shared_d and local_m["shared_domains"]:
                        shared_d = ", ".join(local_m["shared_domains"][:2])
                    if not shared_m and local_m["shared_methods"]:
                        shared_m = ", ".join(local_m["shared_methods"][:2])
                if ver["same_domain"]:
                    domain_candidates.append((
                        ver["confidence"] + (0.08 if ver["axis"] == "both" else 0.0),
                        True,
                        pair[0],
                        pair[1],
                        {
                            "source": f"paper:{pair[0]}",
                            "target": f"paper:{pair[1]}",
                            "type": "same_domain",
                            "axis": ver["axis"],
                            "verified": True,
                            "score": ver["confidence"],
                            "relation": ver["relation"],
                            "shared_domain": shared_d or "Same Domain",
                            "shared_domains": [shared_d] if shared_d else [],
                            "shared_methods": [shared_m] if (ver["same_method"] and shared_m) else [],
                            "reason": ver["reason"] or (f"Same domain: {shared_d}" if shared_d else "Verified same domain"),
                        },
                    ))
                if ver["same_method"]:
                    method_candidates.append((
                        ver["confidence"] + (0.08 if ver["axis"] == "both" else 0.0),
                        True,
                        pair[0],
                        pair[1],
                        {
                            "source": f"paper:{pair[0]}",
                            "target": f"paper:{pair[1]}",
                            "type": "same_method",
                            "axis": ver["axis"],
                            "verified": True,
                            "score": ver["confidence"],
                            "relation": ver["relation"],
                            "shared_method": shared_m or "Same Methodology",
                            "shared_methods": [shared_m] if shared_m else [],
                            "shared_domains": [shared_d] if (ver["same_domain"] and shared_d) else [],
                            "reason": ver["reason"] or (f"Same methodology: {shared_m}" if shared_m else "Verified same methodology"),
                        },
                    ))
                continue

            # Unverified pair: strict 2-axis structured matching
            matched = match_axis_profiles(axes_by_doc[a], axes_by_doc[b])
            if matched["axis"] == "none":
                continue
            covered_pairs.add(pair)
            if matched["shared_domains"]:
                dom_label = ", ".join(matched["shared_domains"][:2])
                domain_candidates.append((
                    matched["domain_score"] + (0.06 if matched["axis"] == "both" else 0.0),
                    False,
                    pair[0],
                    pair[1],
                    {
                        "source": f"paper:{pair[0]}",
                        "target": f"paper:{pair[1]}",
                        "type": "same_domain",
                        "axis": matched["axis"],
                        "verified": False,
                        "score": matched["domain_score"],
                        "relation": "compares" if matched["axis"] == "domain" else "related",
                        "shared_domain": dom_label,
                        "shared_domains": matched["shared_domains"],
                        "shared_methods": matched["shared_methods"],
                        "reason": f"Domain: {dom_label}",
                    },
                ))
            if matched["shared_methods"]:
                meth_label = ", ".join(matched["shared_methods"][:2])
                method_candidates.append((
                    matched["method_score"] + (0.06 if matched["axis"] == "both" else 0.0),
                    False,
                    pair[0],
                    pair[1],
                    {
                        "source": f"paper:{pair[0]}",
                        "target": f"paper:{pair[1]}",
                        "type": "same_method",
                        "axis": matched["axis"],
                        "verified": False,
                        "score": matched["method_score"],
                        "relation": "related",
                        "shared_method": meth_label,
                        "shared_methods": matched["shared_methods"],
                        "shared_domains": matched["shared_domains"],
                        "reason": f"Method: {meth_label}",
                    },
                ))

    def _cap_candidates(cands: List[Tuple[float, bool, str, str, dict]]) -> List[dict]:
        # Verified edges always sort ahead of unverified heuristics
        cands.sort(key=lambda item: (1 if item[1] else 0, item[0]), reverse=True)
        counts: Dict[str, int] = {}
        selected: List[dict] = []
        for _score, is_ver, a, b, payload in cands:
            # Always keep verified edges up to a generous cap; keep heuristics tighter for readability
            cap = max_per_axis_per_paper + 2 if is_ver else max_per_axis_per_paper
            if counts.get(a, 0) >= cap or counts.get(b, 0) >= cap:
                continue
            counts[a] = counts.get(a, 0) + 1
            counts[b] = counts.get(b, 0) + 1
            selected.append(payload)
        return selected

    edges = _cap_candidates(domain_candidates) + _cap_candidates(method_candidates)
    return edges, covered_pairs, rejected_pairs


def compute_semantic_paper_suggestions(
    docs: list,
    paper_edges: list,
    concept_links: list,
    enrichment_by_doc: Dict[str, Dict[str, Any]],
    *,
    max_per_paper: int = 2,
    max_total: int = 18,
    min_score: float = 0.26,
    extra_blocked_pairs: Optional[set] = None,
) -> List[dict]:
    """고정 태그에 속하지 않는 분야(바이오·물리·HCI 등)나 아직 도메인/방법론 검증이
    완료되지 않은 논문 쌍을 위해 제목·추출 개념·구체 도메인/방법론·요약을 결합한
    로컬 TF-IDF 코사인 유사도 기반 AI 연결 제안을 계산한다.

    이미 user_link/citation/dismissed_link이거나 LLM이 ``verified_relation``으로
    이미 판정한(연관 확정 또는 ``axis="none"`` 비연관 확정) 쌍은 제외한다."""
    if len(docs) < 2:
        return []

    from services.paper_tags import extract_paper_axes, match_axis_profiles

    blocked_pairs = set(extra_blocked_pairs or ())
    for e in paper_edges or []:
        etype = e.get("edge_type") or "citation"
        if etype in {"citation", "user_link", "dismissed_link", "verified_relation"}:
            a, b = str(e.get("doc_id_a") or ""), str(e.get("doc_id_b") or "")
            if a and b and a != b:
                blocked_pairs.add((min(a, b), max(a, b)))

    concepts_by_doc: Dict[str, List[dict]] = {}
    for link in concept_links or []:
        did = link.get("doc_id")
        name = (link.get("name") or "").strip()
        if did and name:
            concepts_by_doc.setdefault(did, [])
            if not any(c["name"] == name for c in concepts_by_doc[did]):
                concepts_by_doc[did].append({"name": name, "kind": link.get("kind")})

    doc_tf: Dict[str, Dict[str, float]] = {}
    doc_concepts_norm: Dict[str, Dict[str, str]] = {}
    axes_by_doc: Dict[str, Dict[str, Any]] = {}
    df: Dict[str, int] = {}

    for doc in docs:
        did = doc["id"]
        meta = doc.get("metadata") or {}
        enrich = enrichment_by_doc.get(did) or {}
        title = meta.get("title") or ""
        summary = enrich.get("summary") or meta.get("summary") or meta.get("abstract") or ""
        weights: Dict[str, float] = {}

        def _add_terms(tokens: List[str], w: float) -> None:
            for tok in tokens:
                weights[tok] = weights.get(tok, 0.0) + w

        _add_terms(_tokenize_for_similarity(title), 2.5)
        _add_terms(_tokenize_for_similarity(summary), 1.0)

        c_map: Dict[str, str] = {}
        for cobj in concepts_by_doc.get(did, []):
            cname = cobj["name"]
            clow = cname.lower()
            c_map[clow] = cname
            weights[f"__concept__:{clow}"] = weights.get(f"__concept__:{clow}", 0.0) + 3.4
            _add_terms(_tokenize_for_similarity(cname), 1.8)
        doc_concepts_norm[did] = c_map

        axes = extract_paper_axes(meta, concepts_by_doc.get(did))
        axes_by_doc[did] = axes
        # 넓은 domain과 모호한 primary_topic('Efficient Inference' 등)을 제외하고
        # 구체 도메인/하위 도메인 + 구체 방법론만 반영한다.
        for dom_term in axes["specific_domains"]:
            _add_terms(_tokenize_for_similarity(dom_term), 1.4)
        for meth_term in axes["specific_methods"]:
            _add_terms(_tokenize_for_similarity(meth_term), 1.4)

        if weights:
            doc_tf[did] = weights
            for term in weights:
                df[term] = df.get(term, 0) + 1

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

    doc_ids = [d["id"] for d in docs if d["id"] in tfidf_vecs]
    candidates: List[Tuple[float, str, str, List[str], List[str], Dict[str, Any]]] = []

    for i, a in enumerate(doc_ids):
        vec_a = tfidf_vecs[a]
        norm_a = norms[a]
        for b in doc_ids[i + 1 :]:
            pair = (min(a, b), max(a, b))
            if pair in blocked_pairs:
                continue
            vec_b = tfidf_vecs[b]
            dot = 0.0
            shared_lexical: List[Tuple[float, str]] = []
            for term, wa in vec_a.items():
                wb = vec_b.get(term)
                if wb is None:
                    continue
                contrib = wa * wb
                dot += contrib
                if not term.startswith("__concept__:"):
                    shared_lexical.append((contrib, term))
            if dot <= 0:
                continue
            cosine = dot / (norm_a * norms[b])
            shared_concepts = [
                doc_concepts_norm[a][k]
                for k in doc_concepts_norm[a]
                if k in doc_concepts_norm[b]
            ]
            shared_lexical.sort(key=lambda item: -item[0])
            top_terms = [t for _, t in shared_lexical[:5]]
            # 단일 일반 단어 우연 일치를 방지: 공유 개념 >= 1 또는 변별 키워드 >= 2 필수
            if not shared_concepts and len(top_terms) < 2:
                continue
            if cosine < min_score:
                continue
            axis_match = match_axis_profiles(axes_by_doc[a], axes_by_doc[b])
            candidates.append((cosine, pair[0], pair[1], shared_concepts[:4], top_terms, axis_match))

    candidates.sort(key=lambda item: -item[0])
    per_paper_count: Dict[str, int] = {}
    suggestions: List[dict] = []
    for score, a, b, shared_concepts, top_terms, axis_match in candidates:
        if len(suggestions) >= max_total:
            break
        if per_paper_count.get(a, 0) >= max_per_paper or per_paper_count.get(b, 0) >= max_per_paper:
            continue
        per_paper_count[a] = per_paper_count.get(a, 0) + 1
        per_paper_count[b] = per_paper_count.get(b, 0) + 1
        reason_parts = []
        if axis_match["shared_domains"]:
            reason_parts.append(f"Domain: {', '.join(axis_match['shared_domains'][:2])}")
        if axis_match["shared_methods"]:
            reason_parts.append(f"Method: {', '.join(axis_match['shared_methods'][:2])}")
        if not reason_parts:
            if shared_concepts:
                reason_parts.append(", ".join(shared_concepts[:3]))
            elif top_terms:
                reason_parts.append(", ".join(top_terms[:4]))
        axis_val = axis_match["axis"] if axis_match["axis"] != "none" else "lexical"
        suggestions.append({
            "source": f"paper:{a}",
            "target": f"paper:{b}",
            "type": "suggested_link",
            "axis": axis_val,
            "score": round(min(0.99, score), 3),
            "shared_domains": axis_match["shared_domains"],
            "shared_methods": axis_match["shared_methods"],
            "shared_concepts": shared_concepts,
            "shared_terms": top_terms,
            "reason": " · ".join(reason_parts),
        })

    return suggestions


async def verify_relations_for_document(
    doc_id: str,
    username: str,
    *,
    force: bool = False,
    max_candidates: int = _RELATION_VERIFY_MAX_CANDIDATES,
) -> List[dict]:
    """단일 논문(doc_id)과 라이브러리 내 상위 후보 논문 쌍의 실제 도메인/방법론
    연관성을 배치 LLM 호출 1회로 검증하고 ``paper_edges(edge_type='verified_relation')``에
    영구 캐싱한다."""
    from services.db import (
        db_get_concepts_for_docs,
        db_get_graph_paper_enrichment,
        db_get_paper_edges_for_docs,
        db_upsert_paper_edge,
    )
    from services.llm_client import verify_paper_relations, ephemeral_session_id
    from services.paper_tags import extract_paper_axes, match_axis_profiles
    from services.processing_policy import ensure_processing_allowed

    docs = _list_research_documents(username)
    if len(docs) < 2:
        return []
    doc_map = {d["id"]: d for d in docs}
    anchor_doc = doc_map.get(doc_id)
    if not anchor_doc:
        return []

    ensure_processing_allowed(anchor_doc, "recommendation")

    doc_ids = [d["id"] for d in docs]
    paper_edges = db_get_paper_edges_for_docs(doc_ids)
    concept_links = db_get_concepts_for_docs(doc_ids)
    enrichment = db_get_graph_paper_enrichment(username, doc_ids)

    already_verified: set = set()
    dismissed: set = set()
    for e in paper_edges:
        etype = e.get("edge_type") or ""
        a, b = str(e.get("doc_id_a") or ""), str(e.get("doc_id_b") or "")
        if not a or not b or a == b:
            continue
        pair = (min(a, b), max(a, b))
        if etype == "dismissed_link":
            dismissed.add(pair)
        elif etype == "verified_relation" and not force:
            already_verified.add(pair)

    concepts_by_doc: Dict[str, List[dict]] = {}
    for link in concept_links or []:
        did = link.get("doc_id")
        if did:
            concepts_by_doc.setdefault(did, []).append(link)

    axes_by_doc = {
        d["id"]: extract_paper_axes(d.get("metadata") or {}, concepts_by_doc.get(d["id"]))
        for d in docs
    }
    coupling_map = compute_bibliographic_coupling_map(docs, min_shared=1)

    # Pre-rank plausible candidate papers to send in ONE single batch LLM call.
    # Include both strong axis/coupling overlaps AND moderate lexical/legacy-topic
    # overlaps so suspicious collisions (e.g. 'Efficient Inference') get explicitly
    # audited and cached as axis='none' if unrelated!
    anchor_meta = anchor_doc.get("metadata") or {}
    anchor_tokens = set(_tokenize_for_similarity(
        f"{anchor_meta.get('title') or ''} {(enrichment.get(doc_id) or {}).get('summary') or anchor_meta.get('summary') or ''}"
    ))
    anchor_cats = {str(c).casefold() for c in (anchor_meta.get("categories") or []) if str(c).strip()}
    anchor_concepts = {str(c.get("name") or "").casefold() for c in concepts_by_doc.get(doc_id, [])}

    scored_candidates: List[Tuple[float, str, int]] = []
    for other in docs:
        oid = other["id"]
        if oid == doc_id:
            continue
        pair = (min(doc_id, oid), max(doc_id, oid))
        if pair in dismissed or pair in already_verified:
            continue
        score = 0.0
        matched = match_axis_profiles(axes_by_doc[doc_id], axes_by_doc[oid])
        if matched["axis"] == "both":
            score += 3.0
        elif matched["axis"] in {"domain", "method"}:
            score += 2.0

        coup = coupling_map.get(pair)
        shared_refs = int(coup["shared_ref_count"]) if coup else 0
        if shared_refs >= 2:
            score += 2.4 + min(1.0, shared_refs * 0.2)
        elif shared_refs == 1:
            score += 0.6

        other_concepts = {str(c.get("name") or "").casefold() for c in concepts_by_doc.get(oid, [])}
        shared_c = len(anchor_concepts & other_concepts)
        if shared_c:
            score += 1.2 * min(3, shared_c)

        other_meta = other.get("metadata") or {}
        other_cats = {str(c).casefold() for c in (other_meta.get("categories") or []) if str(c).strip()}
        if anchor_cats & other_cats:
            score += 0.7

        other_tokens = set(_tokenize_for_similarity(
            f"{other_meta.get('title') or ''} {(enrichment.get(oid) or {}).get('summary') or other_meta.get('summary') or ''}"
        ))
        if anchor_tokens and other_tokens:
            overlap = len(anchor_tokens & other_tokens) / max(1, min(len(anchor_tokens), len(other_tokens)))
            if overlap >= 0.12:
                score += overlap * 1.5

        # For small libraries (<= max_candidates + 1), verify all unverified peers directly
        # so cross-vocabulary relations aren't missed either.
        if score > 0.0 or len(docs) <= max_candidates + 1:
            scored_candidates.append((score, oid, shared_refs))

    if not scored_candidates:
        return []

    scored_candidates.sort(key=lambda item: (-item[0], item[1]))
    picked = scored_candidates[:max_candidates]

    def _build_llm_profile(did: str, shared_refs: int = 0) -> dict:
        d = doc_map[did]
        meta = d.get("metadata") or {}
        enrich = enrichment.get(did) or {}
        ax = axes_by_doc[did]
        return {
            "doc_id": did,
            "title": meta.get("title") or d.get("filename") or did,
            "domains": ax["all_domains"],
            "subdomains": ax["subdomains"],
            "methods": ax["all_methods"],
            "specific_methods": ax["open_methods"],
            "concepts": [c["name"] for c in concepts_by_doc.get(did, [])[:6]],
            "summary": (enrich.get("summary") or meta.get("summary") or meta.get("abstract") or "")[:320],
            "shared_ref_count": shared_refs,
        }

    anchor_profile = _build_llm_profile(doc_id)
    candidate_profiles = [_build_llm_profile(oid, srefs) for _, oid, srefs in picked]
    valid_candidate_ids = {oid for _, oid, _ in picked}

    raw_results = await verify_paper_relations(anchor_profile, candidate_profiles, session_id=ephemeral_session_id(doc_id))
    saved: List[dict] = []
    allowed_relations = {"extends", "compares", "contrasts", "supports", "related", "none"}
    for item in raw_results or []:
        if not isinstance(item, dict):
            continue
        oid = str(item.get("doc_id") or "").strip()
        if oid not in valid_candidate_ids or oid == doc_id:
            continue
        same_d = bool(item.get("same_domain"))
        same_m = bool(item.get("same_method"))
        raw_axis = str(item.get("axis") or "").strip().lower()
        if raw_axis in {"both", "domain", "method", "none"}:
            axis = raw_axis
            if axis == "both":
                same_d, same_m = True, True
            elif axis == "domain":
                same_d, same_m = True, False
            elif axis == "method":
                same_d, same_m = False, True
            else:
                same_d, same_m = False, False
        else:
            axis = "both" if (same_d and same_m) else ("domain" if same_d else ("method" if same_m else "none"))

        try:
            confidence = max(0.0, min(1.0, float(item.get("confidence", 0.0))))
        except (TypeError, ValueError):
            confidence = 0.0
        rel = str(item.get("relation") or ("none" if axis == "none" else "related")).strip().lower()
        if rel not in allowed_relations:
            rel = "none" if axis == "none" else "related"

        detail = {
            "version": _VERIFIED_RELATION_VERSION,
            "axis": axis,
            "same_domain": same_d,
            "same_method": same_m,
            "relation": rel,
            "shared_domain": str(item.get("shared_domain") or "").strip()[:120] if same_d else "",
            "shared_method": str(item.get("shared_method") or "").strip()[:120] if same_m else "",
            "confidence": round(confidence, 3),
            "reason": str(item.get("reason") or "").strip()[:260],
        }
        lo, hi = (doc_id, oid) if doc_id < oid else (oid, doc_id)
        db_upsert_paper_edge(lo, hi, "verified_relation", detail)
        saved.append({"doc_id_a": lo, "doc_id_b": hi, **detail})

    return saved


async def sync_document_for_graph(doc_id: str, pages: list, doc_title: str) -> None:
    """업로드 파싱 완료 또는 번역 완료 직후 호출되어, 해당 문서의 핵심 개념을
    추출하고 라이브러리 내 다른 논문과의 양방향 인용 관계·인용 문맥을 매칭해
    DB에 저장한다. 실패해도 상위 파이프라인은 영향받지 않도록 호출부에서 감싼다."""
    from services.library import get_document, patch_document_metadata
    doc = get_document(doc_id)
    if not doc:
        return
    username = doc["username"]

    # Graph sync starts with the analysis provider. Similarity linking below uses
    # the library provider and is checked only when that secondary call is needed.
    from services.processing_policy import ensure_processing_allowed
    ensure_processing_allowed(doc, "insight")

    from services.llm_client import extract_paper_concepts, find_similar_concepts, ephemeral_session_id
    from services.db import db_upsert_concept, db_link_paper_concept, db_get_all_concepts, db_upsert_concept_edge
    extraction_text = _build_concept_extraction_input(pages)
    concepts = await extract_paper_concepts(
        doc_title, extraction_text, session_id=ephemeral_session_id(doc_id)
    )

    existing_by_normalized = {c["normalized_name"]: c for c in db_get_all_concepts()}
    new_concept_ids = {}
    for c in concepts:
        name = (c.get("concept") or "").strip()
        if not name:
            continue
        concept_id = db_upsert_concept(name, name.lower(), c.get("kind"))
        db_link_paper_concept(doc_id, concept_id)
        if name.lower() not in existing_by_normalized:
            new_concept_ids[name] = concept_id

    # AI Graph Linking: 새로 만들어진 개념 전부를 한 번의 호출로 기존 개념 후보군(개념별
    # 사전 선별 최대 60개의 합집합)과 비교해, 동의어/약어 관계이면 비파괴적으로
    # similar_to 엣지를 추가한다. 개념마다 따로 부르던 호출(논문당 최대 7회)을 합쳤다.
    if new_concept_ids and existing_by_normalized:
        try:
            ensure_processing_allowed(doc, "recommendation")
            all_names = [c2["name"] for c2 in existing_by_normalized.values()]
            candidate_names = list(dict.fromkeys(
                candidate for name in new_concept_ids
                for candidate in _select_similar_concept_candidates(name, all_names, limit=60)
            ))
            new_by_lower = {name.lower(): concept_id for name, concept_id in new_concept_ids.items()}
            matches = await find_similar_concepts(
                list(new_concept_ids), candidate_names, session_id=ephemeral_session_id(doc_id),
            )
            for m in matches:
                concept_id = new_by_lower.get((m.get("concept") or "").strip().lower())
                matched = existing_by_normalized.get((m.get("same_as") or "").strip().lower())
                if concept_id and matched:
                    db_upsert_concept_edge(concept_id, matched["id"])
        except Exception:
            pass  # 유사 개념 탐색 실패는 조용히 무시한다 - 부가 정보일 뿐

    try:
        await asyncio.to_thread(_sync_bidirectional_citations, doc_id, pages, doc, username)
    except Exception:
        pass  # 참고문헌 파싱/매칭 실패는 조용히 무시한다 (primer.py와 동일한 철학)

    patch_document_metadata(doc_id, {"graph_synced_at": datetime.now(timezone.utc).isoformat()})


def schedule_initial_graph_sync(doc_id: str, pages: list, doc_title: str) -> None:
    """업로드 파싱이 끝난 연구 논문에 대해 번역 완료를 기다리지 않고
    개념·태그·양방향 인용 분석을 백그라운드 태스크로 즉시 시작한다."""
    async def _run() -> None:
        try:
            from services.library import get_document
            doc = get_document(doc_id)
            if not doc or doc.get("document_mode", "research") != "research":
                return
            meta = doc.get("metadata") or {}
            if not meta.get("graph_synced_at") and doc_id not in _syncing:
                _syncing.add(doc_id)
                try:
                    await sync_document_for_graph(doc_id, pages, doc_title)
                finally:
                    _syncing.discard(doc_id)
            from services.paper_tags import classify_and_store_paper_tags, needs_ai_reclassification
            fresh_doc = get_document(doc_id) or doc
            if needs_ai_reclassification(fresh_doc.get("metadata") or {}) and doc_id not in _syncing_tags:
                _syncing_tags.add(doc_id)
                try:
                    await classify_and_store_paper_tags(doc_id, pages, doc_title, force=False)
                finally:
                    _syncing_tags.discard(doc_id)
            fresh_doc = get_document(doc_id) or fresh_doc
            if fresh_doc and doc_id not in _syncing_relations:
                _syncing_relations.add(doc_id)
                try:
                    await verify_relations_for_document(doc_id, fresh_doc["username"], force=False)
                except Exception:
                    pass
                finally:
                    _syncing_relations.discard(doc_id)
        except Exception as exc:
            logger.debug("초기 지식 그래프 동기화 건너뜀/실패 (doc_id=%s): %s", doc_id, exc)

    try:
        loop = asyncio.get_running_loop()
        loop.create_task(_run())
    except RuntimeError:
        pass


async def sync_question_for_graph(chat_id: int, doc_id_or_compare_id: str, question_text: str) -> None:
    """채팅 응답 저장 직후 호출되어, 이 질문이 어떤 논문(들)에 대한 것인지
    연결하고(question_papers), 그 논문(들)에 이미 추출된 개념 중 무엇과
    관련 있는지 폐쇄형으로 분류해 연결한다(question_concepts). 새 개념을
    만들지 않는다 - 개념 추출은 sync_document_for_graph의 몫이다.
    실패해도 채팅 응답 자체에는 영향 없도록 호출부(routers/chat.py)에서
    fire-and-forget(asyncio.create_task)으로 호출하고 예외를 삼킨다."""
    from services.db import (
        db_get_compare_doc_ids, db_link_question_paper, db_get_concepts_for_docs,
        db_link_question_concept, db_mark_question_synced,
    )

    if doc_id_or_compare_id.startswith("cmp_"):
        doc_ids = db_get_compare_doc_ids(doc_id_or_compare_id)
    else:
        doc_ids = [doc_id_or_compare_id]

    if not doc_ids:
        db_mark_question_synced(chat_id)
        return

    for doc_id in doc_ids:
        db_link_question_paper(chat_id, doc_id)

    concept_links = db_get_concepts_for_docs(doc_ids)
    if concept_links:
        from fastapi import HTTPException
        from services.library import get_document
        from services.processing_policy import ensure_documents_processing_allowed
        documents = [doc for doc_id in doc_ids if (doc := get_document(doc_id))]
        try:
            ensure_documents_processing_allowed(documents, "chat")
        except HTTPException as exc:
            if isinstance(exc.detail, dict) and exc.detail.get("code") == "external_processing_blocked":
                return
            raise
        from services.llm_client import match_question_to_concepts, ephemeral_session_id
        seen_concept_ids = set()
        concept_by_name = {}
        for link in concept_links:
            if link["concept_id"] not in seen_concept_ids:
                seen_concept_ids.add(link["concept_id"])
                concept_by_name[link["name"].lower()] = link["concept_id"]

        try:
            matches = await match_question_to_concepts(
                question_text, list({link["name"] for link in concept_links}),
                # chat_id(int)를 넘기면 CLI cwd 계산에서 TypeError로 항상 실패했다.
                session_id=ephemeral_session_id(doc_ids[0]),
            )
            for m in matches:
                matched_name = (m.get("concept") or "").strip().lower()
                concept_id = concept_by_name.get(matched_name)
                if concept_id:
                    db_link_question_concept(chat_id, concept_id)
        except Exception:
            pass  # 질문-개념 매칭 실패는 조용히 무시한다 - 부가 정보일 뿐

    db_mark_question_synced(chat_id)


async def _backfill_one(doc_id: str) -> None:
    """graph_synced_at이 없는 구 문서를 그래프 조회 시점에 뒤늦게 동기화한다.
    /library/{doc_id}/references 라우트(routers/library.py)가 페이지 텍스트를
    얻는 방식과 동일한 패턴(캐시 우선, 없으면 추출 후 캐싱)을 그대로 따른다."""
    try:
        from services.library import get_document, get_pdf_path
        doc = get_document(doc_id)
        if not doc:
            return

        pdf_path = get_pdf_path(doc_id)
        if not pdf_path:
            return  # PDF가 없으면 이번엔 스킵 - 다음 조회 때 다시 시도된다

        from services.reparse import load_document_pages
        pages = await asyncio.to_thread(load_document_pages, doc_id, doc, pdf_path)

        doc_title = doc.get("metadata", {}).get("title") or doc.get("filename")
        await sync_document_for_graph(doc_id, pages, doc_title)
    except Exception as e:
        logger.warning(f"지식 그래프 백필 실패 (doc_id={doc_id}): {e}")
    finally:
        _syncing.discard(doc_id)


async def _backfill_paper_tags(
    doc_id: str,
    force: bool = False,
    *,
    verify_relations: bool = True,
) -> None:
    try:
        from services.library import get_document, get_pdf_path
        from services.paper_tags import classify_and_store_paper_tags
        doc = get_document(doc_id)
        pdf_path = get_pdf_path(doc_id)
        if not doc or not pdf_path:
            return
        from services.reparse import load_document_pages
        pages = await asyncio.to_thread(load_document_pages, doc_id, doc, pdf_path)
        title = (doc.get("metadata") or {}).get("title") or doc.get("filename") or ""
        paper_tags = await classify_and_store_paper_tags(doc_id, pages, title, force=force)
        if verify_relations and paper_tags and doc_id not in _syncing_relations:
            _syncing_relations.add(doc_id)
            try:
                await verify_relations_for_document(doc_id, doc["username"], force=force)
            except Exception:
                pass
            finally:
                _syncing_relations.discard(doc_id)
    except Exception as e:
        logger.warning(f"논문 태그 백필 실패 (doc_id={doc_id}): {e}")
    finally:
        _syncing_tags.discard(doc_id)


async def _backfill_question(chat_id: int, doc_id: str, content: str) -> None:
    try:
        await sync_question_for_graph(chat_id, doc_id, content)
    except Exception as e:
        logger.warning(f"질문 지식 그래프 백필 실패 (chat_id={chat_id}): {e}")
    finally:
        _syncing_questions.discard(chat_id)


def _parse_memo_page_number(page_key: object, item: dict) -> Optional[int]:
    """Parse a 1-based page number from memo storage keys like 'page_3' or item['page']."""
    for field in ("page", "pageNum"):
        raw = item.get(field)
        if not isinstance(raw, bool) and isinstance(raw, int) and raw > 0:
            return raw
    if not isinstance(page_key, bool) and isinstance(page_key, int) and page_key > 0:
        return page_key
    key_str = str(page_key or "").strip()
    if key_str.startswith("page_"):
        key_str = key_str[len("page_"):]
    if key_str.isascii() and key_str.isdigit():
        try:
            num = int(key_str)
            return num if num > 0 else None
        except ValueError:
            return None
    return None


def _extract_memo_text(item: dict) -> str:
    """Return memo body across viewer (`content` / `sentenceText`) and legacy (`text`) schemas."""
    for field in ("content", "text", "sentenceText"):
        raw = item.get(field)
        if isinstance(raw, str):
            val = raw.strip()
            if val:
                return val
    return ""


ALLOWED_USER_LINK_RELATIONS = ("related", "extends", "contrasts", "baseline")


def _queue_note_nodes(doc_ids: List[str], nodes: list, edges: list) -> Dict[str, Dict[str, Any]]:
    """이 사용자 소유 문서들의 메모(memos)를 Note 노드로 노출한다. LLM 호출이
    필요 없는 순수 데이터 노출이라 백필/pending 개념이 없다 - annotations/memos
    서버 미러(1차)가 이미 최신 상태를 best-effort로 유지하고 있으므로 그걸
    그대로 읽기만 한다. 논문 호버/클릭 미리보기용 메모 요약도 함께 집계한다."""
    from services.db import db_get_memos
    memo_summary_by_doc: Dict[str, Dict[str, Any]] = {}
    for doc_id in doc_ids:
        try:
            mirrored = db_get_memos(doc_id)
        except Exception as e:
            logger.warning("Failed to read mirrored memos for %s: %s", doc_id, e)
            continue
        data_blob = mirrored.get("data") if isinstance(mirrored, dict) else None
        if not isinstance(data_blob, dict):
            continue
        doc_count = 0
        recent: List[Dict[str, Any]] = []
        for page_key, items in data_blob.items():
            if not isinstance(items, list):
                continue
            for item in items:
                if not isinstance(item, dict) or not item.get("id"):
                    continue
                note_id = f"note:{doc_id}:{item['id']}"
                full_text = _extract_memo_text(item)
                page_num = _parse_memo_page_number(page_key, item)
                node_payload = {
                    "id": note_id,
                    "type": "note",
                    "label": full_text[:80],
                    "content": full_text,
                    "doc_id": doc_id,
                }
                if page_num is not None:
                    node_payload["page"] = page_num
                raw_sentence = item.get("sentenceText")
                if isinstance(raw_sentence, str) and raw_sentence.strip():
                    node_payload["sentence_text"] = raw_sentence.strip()
                nodes.append(node_payload)
                edges.append({
                    "source": note_id,
                    "target": f"paper:{doc_id}",
                    "type": "notes_on",
                })
                doc_count += 1
                if full_text and len(recent) < 3:
                    snippet = {"id": note_id, "content": full_text[:180]}
                    if page_num is not None:
                        snippet["page"] = page_num
                    recent.append(snippet)
        if doc_count > 0:
            memo_summary_by_doc[doc_id] = {"count": doc_count, "recent": recent}
    return memo_summary_by_doc


def _queue_figure_nodes(doc_ids: List[str], nodes: list, edges: list) -> None:
    """이미 캐시된 Figure/Table 데이터(extract_pdf_images, 뷰어에서 문서를
    한 번이라도 열면 생성됨)를 그래프에 노출한다. 캐시가 없는 문서를 위해
    PDF 파싱(비용 큼)을 여기서 강제로 트리거하지 않는다 - Note 노드와 동일한
    "이미 있는 데이터만 노출" 철학. extract_pdf_images 응답에는 안정적인 id가
    없어 캐시가 살아있는 동안의 리스트 인덱스를 합성 id로 쓴다(캐시가
    재생성되면 바뀔 수 있음 - 인용 매칭처럼 완벽하지 않아도 되는 수준으로
    받아들인다). 라벨이 없는(캡션 매칭 실패) 사각형은 사용자에게 의미가
    없으므로 노드로 만들지 않는다."""
    from services.library import get_pdf_path
    from services.cache import get_cached_images
    for doc_id in doc_ids:
        pdf_path = get_pdf_path(doc_id)
        if not pdf_path:
            continue
        images = get_cached_images(doc_id, pdf_path)
        if not images:
            continue
        for idx, img in enumerate(images):
            if not img.get("label"):
                continue
            figure_id = f"figure:{doc_id}:{idx}"
            nodes.append({
                "id": figure_id,
                "type": "figure",
                "label": img["label"],
                "doc_id": doc_id,
                "index": idx,
                "page": img.get("page"),
                "caption": img.get("caption"),
            })
            edges.append({
                "source": figure_id,
                "target": f"paper:{doc_id}",
                "type": "shows_figure",
            })


def _extract_doc_bib_fields(meta: dict) -> tuple[str, str]:
    bib = meta.get("bibliography") if isinstance(meta.get("bibliography"), dict) else {}
    raw_year = bib.get("year") or meta.get("year") or ""
    year = str(raw_year).strip()[:8] if raw_year else ""
    raw_authors = bib.get("authors") or meta.get("authors")
    authors = ""
    if isinstance(raw_authors, list):
        clean_list = [str(a).strip() for a in raw_authors if isinstance(a, str) and a.strip()]
        if len(clean_list) > 3:
            authors = ", ".join(clean_list[:3]) + " et al."
        else:
            authors = ", ".join(clean_list)
    elif isinstance(raw_authors, str):
        authors = raw_authors.strip()[:120]
    return year, authors


async def get_graph_data(username: str) -> dict:
    """현재 로그인한 사용자가 소유한 문서만으로 그래프를 구성한다.
    list_documents(username=username)로 소유 문서만 가져오는 것 자체가
    보안 경계다(routers/library.py의 _require_owned_document 패턴과 동일한
    "존재 자체를 노출하지 않는다" 원칙 - 여기서는 다른 사용자 문서는 애초에
    쿼리 결과에 들어오지도 않는다)."""
    from services.db import (
        db_get_document_folder_map,
        db_get_graph_paper_enrichment,
        db_get_paper_edges_for_docs,
        db_list_folders,
    )

    from services.reference_ranking import merge_rankings_into_edges, stored_rankings

    docs = _list_research_documents(username)
    doc_ids = [d["id"] for d in docs]
    rankings = stored_rankings(docs, username)

    raw_folders = db_list_folders(username) or []
    folders_by_id = {
        f["id"]: {"id": f["id"], "name": f["name"], "color": f.get("color") or "#6b7280"}
        for f in raw_folders
        if isinstance(f, dict) and f.get("id")
    }
    doc_folder_map = db_get_document_folder_map(username) or {}
    paper_enrichment = db_get_graph_paper_enrichment(username, doc_ids)

    nodes = []
    paper_node_by_doc: Dict[str, Dict[str, Any]] = {}
    for doc in docs:
        meta = doc.get("metadata", {}) or {}
        doc_id = doc["id"]
        fid = doc_folder_map.get(doc_id)
        folder = folders_by_id.get(fid) if fid else None
        enrich = paper_enrichment.get(doc_id, {})
        year, authors = _extract_doc_bib_fields(meta)
        fallback_summary = ""
        for key in ("summary", "tldr", "abstract"):
            val = meta.get(key)
            if isinstance(val, str) and val.strip():
                fallback_summary = " ".join(val.strip().split())[:260]
                break
        paper_node = {
            "id": f"paper:{doc_id}",
            "type": "paper",
            "label": meta.get("title") or doc["filename"],
            "doc_id": doc_id,
            "categories": meta.get("categories", []),
            "paper_tags": meta.get("paper_tags"),
            "read": bool(meta.get("read")),
            "total_pages": int(doc.get("total_pages") or 0),
            "folder_id": folder["id"] if folder else None,
            "folder_name": folder["name"] if folder else None,
            "folder_color": folder["color"] if folder else None,
            "year": year or None,
            "authors": authors or None,
            "summary": enrich.get("summary") or fallback_summary,
            "reading_seconds": int(enrich.get("reading_seconds") or 0),
            "reading_depth": enrich.get("reading_depth"),
            "reading_score": float(enrich.get("reading_score") or 0.0),
            "pages_read": int(enrich.get("pages_read") or 0),
            "question_count": int(enrich.get("question_count") or 0),
            "highlight_count": int(enrich.get("highlight_count") or 0),
            "memo_count": 0,
            "recent_memos": [],
            "graph_synced_at": meta.get("graph_synced_at"),
            "is_synced": bool(meta.get("graph_synced_at")),
            "has_reference_ranking": doc_id in rankings,
            "target_lang": doc.get("preferred_target_language"),
        }
        nodes.append(paper_node)
        paper_node_by_doc[doc_id] = paper_node

    edges = []

    # 모든 역할의 태그는 별도 Tag 노드로 노출한다.
    # 모호한 단일 primary_topic 직접 엣지(_build_category_edges)는 폐지하고,
    # 아래에서 도메인(same_domain) · 방법론(same_method) · 공통 참고문헌(bib_coupling) 축으로 분리한다.
    _queue_tag_nodes(docs, nodes, edges)

    # 인용 및 사용자 직접 연결 엣지(paper_edges).
    # dismissed_link와 verified_relation은 내부 판정/캐시 레코드로 직접 노출하지 않는다.
    paper_edges = db_get_paper_edges_for_docs(doc_ids)
    citation_edge_count = 0
    for e in paper_edges:
        detail = e.get("detail") if isinstance(e.get("detail"), dict) else None
        raw_edge_type = e.get("edge_type") or "citation"
        if raw_edge_type in {"dismissed_link", "verified_relation"}:
            continue
        edge_payload = {
            "source": f"paper:{e['doc_id_a']}",
            "target": f"paper:{e['doc_id_b']}",
            "type": raw_edge_type,
        }
        if detail:
            edge_payload["detail"] = detail
            if raw_edge_type == "citation":
                if detail.get("ref_num") is not None:
                    edge_payload["ref_num"] = detail["ref_num"]
                if detail.get("relation"):
                    edge_payload["relation"] = detail["relation"]
                if detail.get("context"):
                    edge_payload["context"] = detail["context"]
                if detail.get("match_method"):
                    edge_payload["match_method"] = detail["match_method"]
        if raw_edge_type == "citation":
            citation_edge_count += 1
        if raw_edge_type == "user_link":
            rel = (detail or {}).get("relation")
            edge_payload["relation"] = rel if rel in ALLOWED_USER_LINK_RELATIONS else "related"
            note_val = (detail or {}).get("note")
            edge_payload["note"] = note_val.strip() if isinstance(note_val, str) else ""
            if e.get("created_at"):
                edge_payload["created_at"] = e["created_at"]
        edges.append(edge_payload)
    merge_rankings_into_edges(edges, rankings)

    # 개념 노드/엣지 (+ 질문 연결 수)
    from services.db import db_get_concepts_for_docs, db_get_question_count_for_concepts, db_get_concept_edges_for_concepts
    concept_links = db_get_concepts_for_docs(doc_ids)
    seen_concept_ids = set()
    for link in concept_links:
        cid = link["concept_id"]
        if cid not in seen_concept_ids:
            seen_concept_ids.add(cid)
            nodes.append({
                "id": f"concept:{cid}",
                "type": "concept",
                "label": link["name"],
                "kind": link.get("kind"),
            })
        edges.append({
            "source": f"paper:{link['doc_id']}",
            "target": f"concept:{cid}",
            "type": "has_concept",
        })

    concept_id_list = list(seen_concept_ids)
    question_counts = db_get_question_count_for_concepts(concept_id_list)
    for node in nodes:
        if node["type"] == "concept":
            node["question_count"] = question_counts.get(int(node["id"].split(":", 1)[1]), 0)

    # AI Graph Linking: 유사 개념 엣지(비파괴적, 병합 아님)
    for e in db_get_concept_edges_for_concepts(concept_id_list):
        edges.append({
            "source": f"concept:{e['concept_id_a']}",
            "target": f"concept:{e['concept_id_b']}",
            "type": "similar_to",
        })

    # 공통 참고문헌(Bibliographic Coupling) 엣지: 직접 인용이 없어도 같은 선행 문헌을 2편 이상 공유
    bib_coupling_edges = compute_bibliographic_coupling_edges(docs, paper_edges)
    edges.extend(bib_coupling_edges)

    # 도메인(same_domain) / 방법론(same_method) 2축 연관 엣지 (LLM 검증 캐시 우선 + 엄격한 2축 구조 매칭)
    axis_edges, covered_axis_pairs, rejected_axis_pairs = _build_axis_relation_edges(
        docs, paper_edges, concept_links,
    )
    edges.extend(axis_edges)
    domain_edge_count = sum(1 for e in axis_edges if e["type"] == "same_domain")
    method_edge_count = sum(1 for e in axis_edges if e["type"] == "same_method")
    verified_edge_count = sum(1 for e in axis_edges if e.get("verified"))

    # 미분류·비ML 분야를 위한 로컬 의미 유사도(TF-IDF) 기반 AI 연결 제안 엣지.
    # 이미 도메인/방법론 엣지가 있거나 LLM이 비연관(axis='none')으로 확정한 쌍은 제외한다.
    extra_blocked = covered_axis_pairs | rejected_axis_pairs
    for be in bib_coupling_edges:
        a = str(be.get("source") or "").removeprefix("paper:")
        b = str(be.get("target") or "").removeprefix("paper:")
        if a and b:
            extra_blocked.add((min(a, b), max(a, b)))
    suggested_edges = compute_semantic_paper_suggestions(
        docs,
        paper_edges,
        concept_links,
        paper_enrichment,
        extra_blocked_pairs=extra_blocked,
    )
    edges.extend(suggested_edges)

    # Note 노드: LLM 호출 불필요, memos 서버 미러를 그대로 노출 + 논문별 요약 통계 병합.
    memo_summary_by_doc = _queue_note_nodes(doc_ids, nodes, edges)
    for doc_id, summary_info in memo_summary_by_doc.items():
        pnode = paper_node_by_doc.get(doc_id)
        if pnode is not None:
            pnode["memo_count"] = summary_info["count"]
            pnode["recent_memos"] = summary_info["recent"]

    # Figure 노드: LLM 호출 불필요, 이미 캐시된 것만 노출(강제 파싱 트리거 안 함).
    _queue_figure_nodes(doc_ids, nodes, edges)

    # 구버전 자동 태그는 요청을 막지 않고 백그라운드 재분류한다.
    from services.paper_tags import needs_ai_reclassification
    pending_tag_docs = []
    available_tag_slots = max(0, _TAG_BACKFILL_CONCURRENCY - len(_syncing_tags))
    for doc in docs:
        if not needs_ai_reclassification(doc.get("metadata") or {}):
            continue
        pending_tag_docs.append(doc["id"])
        if doc["id"] not in _syncing_tags and available_tag_slots > 0:
            _syncing_tags.add(doc["id"])
            available_tag_slots -= 1
            asyncio.create_task(_backfill_paper_tags(doc["id"]))

    # 아직 개념/인용 동기화가 안 된(graph_synced_at 없는) 문서는 pending으로
    # 표시하고, 백그라운드로 백필을 걸어둔다(fire-and-forget - 이번 응답에는
    # 반영되지 않고, 클라이언트가 잠시 뒤 다시 조회하면 반영된다).
    pending_docs = []
    for doc in docs:
        if (doc.get("metadata", {}) or {}).get("graph_synced_at"):
            continue
        pending_docs.append(doc["id"])
        if doc["id"] in _syncing:
            continue
        _syncing.add(doc["id"])
        asyncio.create_task(_backfill_one(doc["id"]))

    # 아직 개념 매칭이 안 된 질문 배치 백필(오래된 것부터, 상한 있음).
    from services.db import db_get_unsynced_questions
    for q in db_get_unsynced_questions(doc_ids, limit=_QUESTION_BACKFILL_BATCH_SIZE):
        if q["id"] in _syncing_questions:
            continue
        _syncing_questions.add(q["id"])
        asyncio.create_task(_backfill_question(q["id"], q["doc_id"], q["content"]))

    used_folder_ids = {n.get("folder_id") for n in paper_node_by_doc.values() if n.get("folder_id")}
    folders_payload = [
        f for f in folders_by_id.values()
        if f["id"] in used_folder_ids
    ]

    synced_count = sum(1 for d in docs if (d.get("metadata") or {}).get("graph_synced_at"))
    pending_relation_docs = [d["id"] for d in docs if d["id"] in _syncing_relations]
    sync_status = {
        "total_papers": len(docs),
        "synced_papers": synced_count,
        "pending_papers": len(pending_docs),
        "pending_tags": len(pending_tag_docs),
        "pending_relations": len(pending_relation_docs),
        "citation_edges": citation_edge_count,
        "bib_coupling_edges": len(bib_coupling_edges),
        "domain_edges": domain_edge_count,
        "method_edges": method_edge_count,
        "verified_edges": verified_edge_count,
        "suggested_edges": len(suggested_edges),
        "is_syncing": bool(pending_docs or pending_tag_docs or pending_relation_docs),
    }

    return {
        "nodes": nodes,
        "edges": edges,
        "folders": folders_payload,
        "pending_docs": pending_docs,
        "pending_tag_docs": pending_tag_docs,
        "pending_relation_docs": pending_relation_docs,
        "sync_status": sync_status,
    }


def upsert_user_paper_link(
    username: str,
    source_doc_id: str,
    target_doc_id: str,
    relation: str = "related",
    note: str = "",
) -> dict:
    """사용자가 그래프에서 두 논문을 직접 연결(또는 관계/메모 수정)한다."""
    from services.db import db_upsert_paper_edge

    src = str(source_doc_id or "").strip()
    tgt = str(target_doc_id or "").strip()
    if not src or not tgt:
        raise ValueError("source_doc_id and target_doc_id are required")
    if src == tgt:
        raise ValueError("Cannot link a paper to itself")

    owned_ids = {d["id"] for d in _list_research_documents(username)}
    if src not in owned_ids or tgt not in owned_ids:
        raise PermissionError("Document not found")

    clean_relation = str(relation or "related").strip().lower()
    if clean_relation not in ALLOWED_USER_LINK_RELATIONS:
        raise ValueError(f"Unsupported relation type: {clean_relation}")
    clean_note = str(note or "").strip()[:500]
    detail = {"relation": clean_relation, "note": clean_note}
    db_upsert_paper_edge(src, tgt, "user_link", detail)
    return {
        "source": f"paper:{src}",
        "target": f"paper:{tgt}",
        "type": "user_link",
        "relation": clean_relation,
        "note": clean_note,
        "detail": detail,
    }


def delete_user_paper_link(username: str, source_doc_id: str, target_doc_id: str) -> bool:
    """사용자가 직접 만든 논문 연결 엣지를 삭제한다."""
    from services.db import db_delete_paper_edge

    src = str(source_doc_id or "").strip()
    tgt = str(target_doc_id or "").strip()
    if not src or not tgt:
        raise ValueError("source_doc_id and target_doc_id are required")

    owned_ids = {d["id"] for d in _list_research_documents(username)}
    if src not in owned_ids or tgt not in owned_ids:
        raise PermissionError("Document not found")

    return db_delete_paper_edge(src, tgt, "user_link")


def respond_to_suggested_link(
    username: str,
    source_doc_id: str,
    target_doc_id: str,
    action: str,
    relation: str = "related",
    note: str = "",
) -> dict:
    """AI 연결 제안(`suggested_link`)을 수락(user_link로 승격)하거나 숨김(dismissed_link 기록) 처리한다."""
    from services.db import db_delete_paper_edge, db_upsert_paper_edge

    src = str(source_doc_id or "").strip()
    tgt = str(target_doc_id or "").strip()
    act = str(action or "").strip().lower()
    if not src or not tgt or src == tgt:
        raise ValueError("Two distinct document IDs are required")
    if act not in {"accept", "dismiss"}:
        raise ValueError("action must be 'accept' or 'dismiss'")

    owned_ids = {d["id"] for d in _list_research_documents(username)}
    if src not in owned_ids or tgt not in owned_ids:
        raise PermissionError("Document not found")

    lo, hi = (src, tgt) if src < tgt else (tgt, src)
    if act == "dismiss":
        db_upsert_paper_edge(lo, hi, "dismissed_link", {"dismissed": True})
        return {"action": "dismissed", "source": f"paper:{src}", "target": f"paper:{tgt}"}

    db_delete_paper_edge(lo, hi, "dismissed_link")
    edge = upsert_user_paper_link(username, src, tgt, relation=relation, note=note)
    return {"action": "accepted", "edge": edge}


async def resync_graph_documents(username: str, doc_id: Optional[str] = None) -> dict:
    """단일 논문 또는 사용자의 전체 연구 논문에 대해 그래프(개념·태그·양방향 인용)를
    명시적으로 재분석한다."""
    from services.library import get_document, get_pdf_path
    from services.reparse import load_document_pages
    from services.paper_tags import classify_and_store_paper_tags

    docs = _list_research_documents(username)
    owned_by_id = {d["id"]: d for d in docs}

    if doc_id:
        clean_id = str(doc_id).strip()
        target = owned_by_id.get(clean_id)
        if not target:
            raise PermissionError("Document not found")
        pdf_path = get_pdf_path(clean_id)
        if not pdf_path:
            raise ValueError("PDF file not found for document")
        pages = await asyncio.to_thread(load_document_pages, clean_id, target, pdf_path)
        title = (target.get("metadata") or {}).get("title") or target.get("filename") or ""
        await sync_document_for_graph(clean_id, pages, title)
        try:
            paper_tags = await classify_and_store_paper_tags(clean_id, pages, title, force=True)
            if paper_tags:
                await verify_relations_for_document(clean_id, username, force=True)
        except Exception as exc:
            logger.warning("태그/연관성 재분류 건너뜀 (doc_id=%s): %s", clean_id, exc)
        return {"synced": [clean_id], "queued": []}

    # 전체 재분석: 2단계(Stage 1: 개념·참고문헌 지문·v3 태그 갱신 → Stage 2: 쌍별 LLM 관계 검증 1회씩)
    # 로 실행해 미분류 상태의 낡은 태그로 검증되거나 (A,B)/(B,A) 중복 검증이 발생하는 경합을 원천 차단한다.
    from services.cache import get_cached_pages
    from services.db import db_delete_paper_edges_by_type_for_docs

    queued: List[str] = [d["id"] for d in docs]
    for d in docs:
        did = d["id"]
        pdf_path = get_pdf_path(did)
        if pdf_path:
            cached = await asyncio.to_thread(get_cached_pages, did, pdf_path)
            if cached:
                try:
                    await asyncio.to_thread(_sync_bidirectional_citations, did, cached, d, username)
                except Exception:
                    pass

    async def _run_staged_full_resync() -> None:
        sem = asyncio.Semaphore(_TAG_BACKFILL_CONCURRENCY)

        async def _stage1_one(did: str) -> None:
            async with sem:
                if did not in _syncing:
                    _syncing.add(did)
                    await _backfill_one(did)
                if did not in _syncing_tags:
                    _syncing_tags.add(did)
                    await _backfill_paper_tags(did, force=True, verify_relations=False)

        await asyncio.gather(*(_stage1_one(did) for did in queued), return_exceptions=True)

        # Stage 2: 기존 verified_relation 캐시를 초기화하고 순차 검증(force=False)해
        # 각 미정렬 쌍 (A, B)을 정확히 1회만 최신 v3 태그·참고문헌 지문으로 검증한다.
        try:
            db_delete_paper_edges_by_type_for_docs(queued, "verified_relation")
        except Exception as exc:
            logger.warning("기존 관계 검증 캐시 초기화 건너뜀: %s", exc)

        for did in queued:
            if did in _syncing_relations:
                continue
            _syncing_relations.add(did)
            try:
                await verify_relations_for_document(did, username, force=False)
            except Exception as exc:
                logger.debug("관계 검증 건너뜀 (doc_id=%s): %s", did, exc)
            finally:
                _syncing_relations.discard(did)

    if queued:
        asyncio.create_task(_run_staged_full_resync())

    return {"synced": [], "queued": queued}


async def get_related_questions(username: str, node_id: str) -> List[dict]:
    """상세 패널에서 Concept/Paper 노드를 클릭했을 때 보여줄 관련 질문 목록을
    반환한다. node_id는 "concept:{id}" 또는 "paper:{doc_id}" 형태. 다른
    사용자 데이터가 섞이지 않도록, concept 조회는 이 사용자가 소유한 문서
    범위로 한 번 더 필터링한다."""
    owned_doc_ids = {d["id"] for d in _list_research_documents(username)}

    if node_id.startswith("paper:"):
        doc_id = node_id.split(":", 1)[1]
        if doc_id not in owned_doc_ids:
            return []
        from services.db import db_get_related_questions_for_doc
        return db_get_related_questions_for_doc(doc_id)

    if node_id.startswith("concept:"):
        concept_id = int(node_id.split(":", 1)[1])
        from services.db import db_get_related_questions_for_concept
        questions = db_get_related_questions_for_concept(concept_id)
        return [q for q in questions if q.get("doc_id") in owned_doc_ids]

    return []


async def search_graph_nodes(username: str, query: str) -> dict:
    """이 사용자가 소유한 범위 안에서 논문/개념/메모/질문/태그/Figure를
    검색해 매칭된 그래프 노드 id를 타입별로 반환한다."""
    from services.db import db_search_graph_nodes
    from services.paper_tags import iter_tag_records
    from services.library import get_pdf_path
    from services.cache import get_cached_images

    docs = _list_research_documents(username)
    doc_ids = [d["id"] for d in docs]
    result = db_search_graph_nodes(doc_ids, query)

    needle = (query or "").strip().lower()
    tag_ids = []
    figure_ids = []
    if needle and docs:
        seen_tags = set()
        for doc in docs:
            for item in iter_tag_records(doc.get("metadata") or {}):
                role, name = item["role"], item["name"]
                if needle in name.lower():
                    tag_id = _tag_node_id(role, name)
                    if tag_id not in seen_tags:
                        seen_tags.add(tag_id)
                        tag_ids.append(tag_id)

            pdf_path = get_pdf_path(doc["id"])
            if not pdf_path:
                continue
            images = get_cached_images(doc["id"], pdf_path) or []
            for idx, img in enumerate(images):
                if not isinstance(img, dict):
                    continue
                raw_label = img.get("label")
                label = raw_label.strip() if isinstance(raw_label, str) else ""
                if not label:
                    continue
                raw_caption = img.get("caption")
                caption = raw_caption.strip() if isinstance(raw_caption, str) else ""
                if needle in label.lower() or needle in caption.lower():
                    figure_ids.append(f"figure:{doc['id']}:{idx}")

    return {
        "paper": result.get("paper", []),
        "concept": result.get("concept", []),
        "note": result.get("note", []),
        "tag": tag_ids,
        "figure": figure_ids,
    }


async def get_activity_timeline(username: str, document_mode: Optional[str] = None) -> List[dict]:
    """업로드/읽음/질문/메모를 시간순(최신순)으로 병합한 활동 타임라인을
    반환한다. 삭제된 논문의 활동도 타임라인에 유지되며 holds is_deleted=True."""
    from services.library import list_documents
    from services.db import (
        db_get_memos, db_get_reading_sessions_for_user, db_get_user_reading_profile,
        db_get_related_questions_for_doc, get_db,
    )

    docs = list_documents(
        username=username,
        include_deleted=True,
        document_mode=document_mode,
    )
    titles_by_doc = {d["id"]: (d.get("metadata") or {}).get("title") or d["filename"] for d in docs}
    deleted_by_doc = {d["id"]: bool(d.get("is_deleted")) for d in docs}
    manually_read_by_doc = {d["id"]: bool((d.get("metadata") or {}).get("read")) for d in docs}

    doc_ids_seen = set(titles_by_doc.keys())
    events = []

    from services.reading_analytics import (
        PageSession, analyze_page_sessions, classify_reading_activity,
        is_meaningful_page_session,
    )

    analytics_rows = db_get_reading_sessions_for_user(username)
    user_ema = db_get_user_reading_profile(username).get("ema_seconds_per_page", 600.0)
    analytics_doc_ids = {row["paper_id"] for row in analytics_rows}
    latest_session_by_doc = {}
    for row in analytics_rows:
        latest_session_by_doc.setdefault(row["paper_id"], row["id"])
    for row in analytics_rows:
        try:
            page_sessions = json.loads(row.get("page_sessions_json") or "[]")
        except (TypeError, json.JSONDecodeError):
            page_sessions = []
        page_models = []
        for page in page_sessions:
            if not isinstance(page, dict):
                continue
            try:
                page_models.append(PageSession(**page))
            except (TypeError, ValueError):
                continue
        pages = sorted({
            page.page for page in page_models if is_meaningful_page_session(page)
        })
        active_time = max(0, row.get("active_reading_time") or 0)
        verified_pages = max(0, row.get("verified_pages_count") or 0)
        verified_page_numbers = None
        if row.get("verified_pages_json") is not None:
            try:
                stored_verified_pages = json.loads(row["verified_pages_json"])
                if isinstance(stored_verified_pages, list):
                    verified_page_numbers = sorted({
                        int(page) for page in stored_verified_pages
                        if isinstance(page, int) and page > 0
                    })
            except (TypeError, ValueError, json.JSONDecodeError):
                pass
        if verified_page_numbers is None:
            # verified_pages_json 도입 전 세션은 당시 검증 개수를 유지하면서
            # 저장된 페이지별 근거 점수가 높은 순서로 정확한 페이지 번호를 복원한다.
            page_scores, _, _ = analyze_page_sessions(
                page_models, user_ema, max(0, row.get("total_pages") or 0),
            )
            ranked_pages = sorted(page_scores, key=lambda page: (-page_scores[page], page))
            verified_page_numbers = sorted(ranked_pages[:verified_pages])
        stored_activity = row.get("reading_activity")
        if stored_activity in {"read", "browsed"}:
            activity_type = stored_activity
            minimum_evidence_time = max(
                0.0, row.get("minimum_evidence_time") or 0.0,
            )
        else:
            activity_type, minimum_evidence_time = classify_reading_activity(
                active_time,
                verified_pages,
                max(0.0, row.get("reading_confidence") or 0.0),
                user_ema,
                page_models,
            )
        doc_id = row["paper_id"]
        if manually_read_by_doc.get(doc_id) and latest_session_by_doc.get(doc_id) == row["id"]:
            activity_type = "read"
        if activity_type == "ignored":
            continue
        start_ts = row.get("started_at") or row.get("updated_at")
        end_ts = row.get("ended_at")
        if end_ts == start_ts:
            end_ts = None
        events.append({
            "type": activity_type,
            "reading_activity": activity_type,
            "minimum_evidence_time": minimum_evidence_time,
            "doc_id": doc_id,
            "doc_title": titles_by_doc.get(doc_id) or row.get("doc_title") or "삭제된 논문",
            "timestamp": start_ts,
            "end_timestamp": end_ts,
            "duration_seconds": active_time,
            "start_page": min(pages) if pages else None,
            "end_page": max(pages) if pages else None,
            "verified_pages": verified_pages,
            "verified_page_numbers": verified_page_numbers,
            "reading_score": row.get("reading_score") or 0.0,
            "reading_confidence": row.get("reading_confidence") or 0.0,
            "reading_depth": row.get("reading_depth") or "Opened",
            "reading_session_id": row["id"],
            "is_deleted": doc_id not in doc_ids_seen or deleted_by_doc.get(doc_id, False),
        })
    for doc in docs:
        doc_id = doc["id"]
        title = titles_by_doc[doc_id]
        is_deleted = deleted_by_doc[doc_id]

        events.append({
            "type": "uploaded", "doc_id": doc_id, "doc_title": title,
            "timestamp": doc["created_at"],
            "is_deleted": is_deleted,
        })

        meta = doc.get("metadata") or {}
        read_sessions = meta.get("read_sessions") or []
        if read_sessions and doc_id not in analytics_doc_ids:
            for s in read_sessions:
                ts = s.get("timestamp") or s.get("read_at") or meta.get("last_read_at") or doc["created_at"]
                end_ts = s.get("end_timestamp")
                duration = s.get("duration_seconds")
                if not end_ts and ts and duration:
                    try:
                        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                        end_ts = (dt + timedelta(seconds=duration)).isoformat()
                    except Exception:
                        pass
                if end_ts and ts and end_ts == ts:
                    end_ts = None
                events.append({
                    "type": "read",
                    "doc_id": doc_id,
                    "doc_title": title,
                    "timestamp": ts,
                    "end_timestamp": end_ts,
                    "duration_seconds": duration,
                    "start_page": s.get("start_page", 1),
                    "end_page": s.get("end_page", 1),
                    "verified_pages": s.get("verified_pages", 1),
                    "is_deleted": is_deleted,
                })
        elif doc_id not in analytics_doc_ids and meta.get("read") and meta.get("read_at"):
            events.append({
                "type": "read", "doc_id": doc_id, "doc_title": title,
                "timestamp": meta["read_at"],
                "start_page": 1,
                "end_page": meta.get("last_page") or 1,
                "verified_pages": meta.get("last_page") or 1,
                "is_deleted": is_deleted,
            })
        elif doc_id not in analytics_doc_ids and meta.get("last_read_at"):
            events.append({
                "type": "read", "doc_id": doc_id, "doc_title": title,
                "timestamp": meta["last_read_at"],
                "start_page": 1,
                "end_page": meta.get("last_page") or 1,
                "verified_pages": meta.get("last_page") or 1,
                "is_deleted": is_deleted,
            })

        mirrored = db_get_memos(doc_id)
        for items in (mirrored or {}).get("data", {}).values():
            for item in items or []:
                item_id = (item or {}).get("id", "") if isinstance(item, dict) else ""
                if not item_id.startswith("memo_"):
                    continue
                try:
                    ts_ms = int(item_id[len("memo_"):])
                except ValueError:
                    continue
                events.append({
                    "type": "note", "doc_id": doc_id, "doc_title": title,
                    "timestamp": datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc).isoformat(),
                    "summary": (item.get("content") or "")[:80],
                    "is_deleted": is_deleted,
                })

        for q in db_get_related_questions_for_doc(doc_id, limit=200):
            events.append({
                "type": "question", "doc_id": doc_id, "chat_id": q["id"], "doc_title": title,
                "timestamp": q["created_at"], "summary": (q["content"] or "")[:80],
                "is_deleted": is_deleted,
            })

    # also handle reading_time entries for permanently deleted documents
    try:
        with get_db() as conn:
            cursor = conn.cursor()
            # doc_title 스냅샷이 있으면 함께 조회 (doc별 최신 제목)
            cursor.execute(
                """
                SELECT doc_id, day, SUM(seconds) as total_sec,
                       MAX(updated_at) as last_ts,
                       MAX(doc_title) as stored_title
                FROM reading_time WHERE username = ?
                GROUP BY doc_id, day
                """,
                (username,)
            )
            rows = cursor.fetchall()
            for r in rows:
                r_dict = dict(r)
                d_id = r_dict["doc_id"]
                if d_id not in doc_ids_seen and d_id not in analytics_doc_ids:
                    # reading_time에 저장된 제목을 우선 사용, 없으면 "삭제된 논문"
                    stored_title = r_dict.get("stored_title") or "삭제된 논문"
                    events.append({
                        "type": "read",
                        "doc_id": d_id,
                        "doc_title": stored_title,
                        "timestamp": r_dict["last_ts"] or f"{r_dict['day']}T00:00:00Z",
                        "duration_seconds": r_dict["total_sec"],
                        "start_page": 1,
                        "end_page": 1,
                        "verified_pages": 1,
                        "is_deleted": True,
                    })
    except Exception as err:
        pass

    events.sort(key=lambda e: e["timestamp"], reverse=True)
    return events


def _reading_recommendations_cache_key(username: str, target_lang: str = "en") -> str:
    return f"reading_recommendations:{username}:{target_lang}"


def _read_reading_recommendations_cache(username: str, target_lang: Optional[str] = None) -> Optional[List[dict]]:
    """캐시에 유효한(READING_RECOMMENDATIONS_CACHE_DAYS 이내) 추천 결과가 있으면
    그대로 반환하고, 없거나 만료/손상됐으면 None을 반환한다 - 새로 생성하지는
    않는다(get_reading_recommendations와 get_cached_reading_recommendations가
    공유하는 순수 조회 로직)."""
    from services.db import db_get_meta
    from services.languages import resolve_output_language

    resolved_lang = resolve_output_language(scope="workspace", requested=target_lang, username=username)
    cached_raw = db_get_meta(_reading_recommendations_cache_key(username, resolved_lang))
    if not cached_raw:
        return None
    try:
        cached = json.loads(cached_raw)
        generated_at = datetime.fromisoformat(cached["generated_at"])
        age = datetime.now(timezone.utc) - generated_at
        if age < timedelta(days=READING_RECOMMENDATIONS_CACHE_DAYS):
            return cached["recommendations"]
    except Exception:
        pass  # 캐시가 손상됐으면 무시하고 새로 생성
    return None


async def get_cached_reading_recommendations(username: str, target_lang: Optional[str] = None) -> Optional[List[dict]]:
    """대시보드 진입 시 호출하는 가벼운 버전 - 유효한 캐시가 있으면 그대로
    반환하고, 없으면 LLM+OpenAlex를 호출해 새로 생성하지 않고 None을 반환한다
    (무거운 재계산 없이 캐시 유무만 확인). 이전에는 캐시가 있어도 사용자가
    "추천 받기" 버튼을 다시 눌러야만 보였는데, 대시보드 로드 시 이 함수로
    미리 조회해 캐시가 있으면 버튼 없이 바로 보여주기 위한 용도다."""
    return _read_reading_recommendations_cache(username, target_lang=target_lang)


async def get_reading_recommendations(username: str, force: bool = False, target_lang: Optional[str] = None) -> List[dict]:
    """읽은 논문들을 근거로 다음에 읽으면 좋을 논문을 추천한다. Primer 기능의
    기존 OpenAlex 검증 로직(_is_plausible_match, resolve_reference)을 그대로
    재사용해 LLM 환각(존재하지 않는 논문을 추천)을 걸러낸다 - 1차의
    _match_library_references 재사용과 동일한 패턴. LLM+OpenAlex 호출이
    여러 번 들어가는 무거운 작업이라 그래프 조회 시 자동 실행하지 않고,
    프론트에서 사용자가 명시적으로 요청했을 때만 호출한다.

    결과는 app_meta에 사용자별로 캐싱해 READING_RECOMMENDATIONS_CACHE_DAYS(7일)
    동안 재사용하고, 그 기간이 지나면 다음 조회 시 자동으로 새로 생성한다 -
    호출할 때마다 같은 무거운 계산을 반복하지 않으면서도, 추천 목록이 매주
    한 번씩은 새로 갱신되게 한다. force=True면 유효한 캐시가 있어도 무시하고
    새로 생성한다(대시보드의 "다시 받기" 버튼이 사용하는 경로).
    """
    from services.languages import resolve_output_language

    resolved_lang = resolve_output_language(scope="workspace", requested=target_lang, username=username)
    if not force:
        cached = _read_reading_recommendations_cache(username, target_lang=resolved_lang)
        if cached is not None:
            return cached

    from services.db import db_set_meta
    from services.processing_policy import has_local_only
    # The suggested titles are checked on OpenAlex, so local-only papers never seed them.
    docs = [d for d in _list_research_documents(username) if not has_local_only([d])]
    if len(docs) < 2:
        return []  # 근거가 너무 적으면 추천하지 않는다

    titles = [(d.get("metadata") or {}).get("title") or d["filename"] for d in docs]
    categories = sorted({c for d in docs for c in (d.get("metadata") or {}).get("categories", []) or []})

    from services.llm_client import generate_reading_recommendations
    from services.primer import _normalize_words, _is_plausible_match
    from services.reference_linker import resolve_reference

    raw = await generate_reading_recommendations(titles, categories, target_lang=resolved_lang)
    exclude_word_sets = [w for w in (_normalize_words(t) for t in titles) if w]

    semaphore = asyncio.Semaphore(OPENALEX_RECOMMENDATION_CONCURRENCY)

    async def resolve_recommendation(r: dict) -> Optional[dict]:
        title = (r.get("title") or "").strip()
        if not title:
            return None
        async with semaphore:
            resolved = await resolve_reference(title)
        if not resolved or not _is_plausible_match(title, resolved):
            return None
        result_words = _normalize_words(resolved.get("title", ""))
        if not result_words:
            return None
        if any(len(result_words & seen) / len(result_words) >= 0.6 for seen in exclude_word_sets):
            return None  # 이미 읽은 논문과 같은 논문이면 제외
        return {**resolved, "reason": r.get("reason", "")}

    resolved_results = await asyncio.gather(*(resolve_recommendation(r) for r in raw))
    results = [result for result in resolved_results if result is not None]

    db_set_meta(_reading_recommendations_cache_key(username, resolved_lang), json.dumps({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "recommendations": results,
    }, ensure_ascii=False))
    return results


def _concept_kind_to_axis(kind: str | None) -> str:
    """Map concept kind to Research Graph's Domain vs Methodology axis."""
    norm = str(kind or "").strip().lower()
    if norm in {"task", "dataset"}:
        return "domain"
    if norm in {"method", "theory"}:
        return "method"
    return "other"


def _paper_heatmap_axes(metadata: dict, doc_concepts: List[dict] | None = None) -> dict:
    """Extract concise Domain and Methodology labels for Concept Heatmap display & sorting."""
    from services.paper_tags import extract_paper_axes

    axes = extract_paper_axes(metadata or {}, doc_concepts)

    def _merge_unique(*groups: List[str], limit: int = 3) -> List[str]:
        out: List[str] = []
        seen = set()
        for group in groups:
            for item in group or ():
                val = str(item or "").strip()
                if not val:
                    continue
                key = val.casefold()
                if key not in seen:
                    seen.add(key)
                    out.append(val)
                    if len(out) >= limit:
                        return out
        return out

    domains = _merge_unique(
        axes.get("focused_domains") or [],
        axes.get("subdomains") or [],
        axes.get("broad_domains") or [],
        limit=3,
    )
    if not domains:
        domains = _merge_unique(axes.get("domain_concepts") or [], limit=2)

    methods = _merge_unique(
        axes.get("focused_methods") or [],
        axes.get("open_methods") or [],
        axes.get("all_methods") or [],
        limit=3,
    )
    if not methods:
        methods = _merge_unique(axes.get("method_concepts") or [], limit=2)

    return {
        "domain": domains[0] if domains else None,
        "method": methods[0] if methods else None,
        "domains": domains,
        "methods": methods,
    }


def _enrich_heatmap_matrix_axes(
    matrix: dict,
    username: str,
    *,
    docs: Dict[str, dict] | None = None,
    concept_links: List[dict] | None = None,
) -> dict:
    """Attach live Domain/Methodology metadata to papers and axis labels to concepts.

    Called on both cache hits and fresh builds so cached 24h matrices immediately
    reflect v3 paper_tags updates without triggering LLM re-scoring.
    """
    from services.db import db_get_concepts_for_docs

    raw_papers = matrix.get("papers") or []
    raw_concepts = matrix.get("concepts") or []
    paper_doc_ids = [p.get("doc_id") for p in raw_papers if p.get("doc_id")]

    if docs is None:
        docs = {d["id"]: d for d in _list_research_documents(username)}
    if concept_links is None and paper_doc_ids:
        concept_links = db_get_concepts_for_docs(paper_doc_ids)

    concepts_by_doc: Dict[str, List[dict]] = {}
    for link in concept_links or ():
        did = link.get("doc_id")
        if did:
            concepts_by_doc.setdefault(did, []).append(link)

    enriched_concepts = [
        {
            **c,
            "axis": _concept_kind_to_axis(c.get("kind")),
        }
        for c in raw_concepts
    ]
    enriched_papers = []
    for p in raw_papers:
        did = p.get("doc_id")
        doc = docs.get(did) if did else None
        meta = (doc.get("metadata") or {}) if doc else {}
        if doc:
            axis_info = _paper_heatmap_axes(meta, concepts_by_doc.get(did))
            category = (meta.get("categories") or [None])[0]
        else:
            axis_info = {
                "domain": p.get("domain"),
                "method": p.get("method"),
                "domains": list(p.get("domains") or []),
                "methods": list(p.get("methods") or []),
            }
            category = p.get("category")
        enriched_papers.append({
            **p,
            "category": category,
            **axis_info,
        })

    return {
        "concepts": enriched_concepts,
        "papers": enriched_papers,
        "cells": matrix.get("cells") or [],
    }


async def get_concept_heatmap(username: str) -> List[dict]:
    """개념별로 몇 편의 논문에 등장했고 몇 개의 질문과 연결됐는지 집계해
    활동량(paper_count + question_count) 순으로 정렬한다. 1차의
    db_get_concepts_for_docs와 2차의 db_get_question_count_for_concepts를
    그대로 조합할 뿐 새 SQL이 필요 없다."""
    from services.db import db_get_concepts_for_docs, db_get_question_count_for_concepts
    doc_ids = [d["id"] for d in _list_research_documents(username)]
    concept_links = db_get_concepts_for_docs(doc_ids)

    by_concept = {}
    for link in concept_links:
        cid = link["concept_id"]
        entry = by_concept.setdefault(
            cid, {"concept_id": cid, "name": link["name"], "kind": link.get("kind"), "doc_ids": set()}
        )
        entry["doc_ids"].add(link["doc_id"])

    question_counts = db_get_question_count_for_concepts(list(by_concept.keys()))
    result = []
    for cid, entry in by_concept.items():
        paper_count = len(entry["doc_ids"])
        question_count = question_counts.get(cid, 0)
        result.append({
            "concept_id": cid,
            "name": entry["name"],
            "kind": entry["kind"],
            "axis": _concept_kind_to_axis(entry["kind"]),
            "paper_count": paper_count,
            "question_count": question_count,
            "score": paper_count + question_count,
        })
    result.sort(key=lambda r: r["score"], reverse=True)
    return result


# 히트맵 매트릭스 캐시 TTL - 논문마다 LLM 채점 호출이 들어가는 무거운 작업이라
# AI 인사이트와 동일하게 하루 단위로만 다시 계산한다.
HEATMAP_MATRIX_CACHE_HOURS = 24


def _heatmap_matrix_cache_key(username: str) -> str:
    return f"heatmap_matrix:{username}:research"


async def _get_paper_text_for_scoring(doc_id: str) -> str:
    """히트맵 LLM 채점용 논문 서두 텍스트. sync_document_for_graph(개념 추출)와
    동일하게 첫 2페이지만 써서 비용을 억제하고 근거 범위를 일관되게 유지한다.
    PDF가 없거나 추출에 실패하면 빈 문자열을 반환한다 - 호출부가 제목만으로도
    채점을 시도하거나 등장 여부 기반 값으로 대체할 수 있어 파이프라인을
    막지 않는다."""
    try:
        from services.library import get_document, get_pdf_path
        doc = get_document(doc_id)
        pdf_path = get_pdf_path(doc_id)
        if not doc or not pdf_path:
            return ""
        from services.reparse import load_document_pages
        pages = await asyncio.to_thread(load_document_pages, doc_id, doc, pdf_path)
        return "\n".join(p.get("text", "") for p in pages[:2])
    except Exception:
        return ""


async def _score_one_paper(doc_id: str, title: str, concept_names: List[str]) -> Dict[str, float]:
    """한 논문에 대해 concept_names 전체를 LLM 호출 1회로 채점한다(개념별로 나눠
    호출하면 비용이 개념 수 x 논문 수로 늘어나므로, 논문당 1회로 제한). 텍스트
    추출 실패, LLM 오류, 응답 파싱 실패 등 어떤 이유로든 실패하면 조용히 빈
    dict를 반환해 호출부가 등장 여부 기반 값으로 대체하게 한다 - 이 함수 하나가
    실패해도 나머지 논문의 채점이나 매트릭스 자체가 막히면 안 된다."""
    from services.library import get_document
    from services.processing_policy import ensure_processing_allowed
    document = get_document(doc_id)
    if not document:
        return {}
    ensure_processing_allowed(document, "recommendation")
    from services.llm_client import score_paper_concept_relevance, ephemeral_session_id
    text = await _get_paper_text_for_scoring(doc_id)
    try:
        raw = await score_paper_concept_relevance(title, text, concept_names, session_id=ephemeral_session_id(doc_id))
    except Exception:
        return {}
    scores: Dict[str, float] = {}
    for item in raw:
        name = (item.get("concept") or "").strip()
        if not name:
            continue
        try:
            score = float(item.get("score", 0))
        except (TypeError, ValueError):
            continue
        scores[name.lower()] = max(0.0, min(1.0, score))
    return scores


async def get_concept_paper_matrix(username: str, concept_limit: int = 12, paper_limit: int = 10, force: bool = False) -> dict:
    """개념 히트맵을 논문(행) x 개념(열) 매트릭스로 구성한다(seaborn류 2D 히트맵 UI용).

    열/행 선정은 기존 3개 테이블(paper_concepts, question_papers, question_concepts)만
    재사용하는 규칙 기반 집계다 - get_concept_heatmap과 동일한 활동량 순위로 상위
    concept_limit개 개념을, 그 개념들과 실제로 연결된 논문 중 활동량 상위 paper_limit개
    논문만 골라 표가 스크린 안에 들어오게 한다(항목이 너무 많으면 비직관적이라는
    피드백에서 시작된 제약).

    셀 값(score)은 선정된 논문마다 제목+서두 텍스트를 근거로 LLM이 각 개념을
    0.0~1.0으로 직접 채점한 값이다. 이전 버전은 "등장 여부 + 질문 수"로 근사했지만,
    개념 중복 제거가 완벽하지 않아(concepts.normalized_name이 소문자+trim만 함) 논문이
    실제로 다루는 개념인데도 다른 concept_id로 잡혀 0으로 뜨는 문제가 있었다 - 텍스트를
    직접 읽고 판단하므로 그 문제에서 자유롭다. 논문당 LLM 호출 1회로 비용을 제한하고
    (그 논문에 대해 concept_limit개 전부를 한 번에 채점), 논문들은 asyncio.gather로
    병렬 호출해 전체 지연 시간을 줄인다. 결과는 HEATMAP_MATRIX_CACHE_HOURS 동안
    app_meta에 캐싱해 히트맵을 열 때마다 다시 채점하지 않는다(get_reading_recommendations와
    동일한 캐싱 패턴). force=True면 캐시를 무시하고 새로 채점한다("다시 계산" 버튼)."""
    from services.db import db_get_meta, db_set_meta

    cache_key = _heatmap_matrix_cache_key(username)
    if not force:
        cached_raw = db_get_meta(cache_key)
        if cached_raw:
            try:
                cached = json.loads(cached_raw)
                generated_at = datetime.fromisoformat(cached["generated_at"])
                if datetime.now(timezone.utc) - generated_at < timedelta(hours=HEATMAP_MATRIX_CACHE_HOURS):
                    return _enrich_heatmap_matrix_axes(cached["matrix"], username)
            except Exception:
                pass  # 캐시가 손상됐으면 무시하고 새로 계산

    from services.db import db_get_concepts_for_docs, db_get_question_count_for_concepts, db_get_question_doc_concept_counts

    docs = {d["id"]: d for d in _list_research_documents(username)}
    doc_ids = list(docs.keys())
    concept_links = db_get_concepts_for_docs(doc_ids)

    by_concept = {}
    for link in concept_links:
        cid = link["concept_id"]
        entry = by_concept.setdefault(
            cid, {"concept_id": cid, "name": link["name"], "kind": link.get("kind"), "doc_ids": set()}
        )
        entry["doc_ids"].add(link["doc_id"])

    question_counts = db_get_question_count_for_concepts(list(by_concept.keys()))
    ranked_concepts = sorted(
        by_concept.values(),
        key=lambda e: len(e["doc_ids"]) + question_counts.get(e["concept_id"], 0),
        reverse=True,
    )[:concept_limit]
    concept_ids = {c["concept_id"] for c in ranked_concepts}
    concept_names = [c["name"] for c in ranked_concepts]

    pair_question_counts = db_get_question_doc_concept_counts(doc_ids)

    # 이 개념들과 실제로 연결된 논문만, 연결된 개념 수 + 관련 질문 수 순으로 상위 paper_limit개.
    doc_scores: Dict[str, int] = {}
    for link in concept_links:
        if link["concept_id"] in concept_ids:
            doc_scores[link["doc_id"]] = doc_scores.get(link["doc_id"], 0) + 1
    for (doc_id, cid), cnt in pair_question_counts.items():
        if cid in concept_ids:
            doc_scores[doc_id] = doc_scores.get(doc_id, 0) + cnt
    ranked_doc_ids = sorted(doc_scores.keys(), key=lambda d: doc_scores[d], reverse=True)[:paper_limit]

    doc_concept_present = {(link["doc_id"], link["concept_id"]) for link in concept_links}

    papers = []
    for doc_id in ranked_doc_ids:
        doc = docs.get(doc_id)
        if not doc:
            continue
        meta = doc.get("metadata") or {}
        papers.append({
            "doc_id": doc_id,
            "title": meta.get("title") or doc.get("filename") or "Untitled",
            "category": (meta.get("categories") or [None])[0],
        })

    if not ranked_concepts or not papers:
        # 아직 채점할 데이터가 없는 상태를 24시간짜리 빈 캐시로 굳히지 않는다 -
        # 다음 조회 때 데이터가 쌓여 있으면 바로 반영되게 캐싱을 건너뛴다.
        return {"concepts": [], "papers": [], "cells": []}

    score_results = await asyncio.gather(
        *[_score_one_paper(p["doc_id"], p["title"], concept_names) for p in papers],
        return_exceptions=True,
    )
    scores_by_doc: Dict[str, Dict[str, float]] = {
        p["doc_id"]: (result if isinstance(result, dict) else {})
        for p, result in zip(papers, score_results)
    }

    cells = []
    for doc_id in ranked_doc_ids:
        doc_scores_by_name = scores_by_doc.get(doc_id, {})
        for c in ranked_concepts:
            cid = c["concept_id"]
            present = (doc_id, cid) in doc_concept_present
            qcount = pair_question_counts.get((doc_id, cid), 0)
            llm_score = doc_scores_by_name.get(c["name"].strip().lower())
            score = llm_score if llm_score is not None else (1.0 if present else 0.0)
            cells.append({
                "doc_id": doc_id,
                "concept_id": cid,
                "present": present,
                "question_count": qcount,
                "score": round(score, 3),
            })

    matrix = _enrich_heatmap_matrix_axes(
        {
            "concepts": [{"concept_id": c["concept_id"], "name": c["name"], "kind": c["kind"]} for c in ranked_concepts],
            "papers": papers,
            "cells": cells,
        },
        username,
        docs=docs,
        concept_links=concept_links,
    )
    db_set_meta(cache_key, json.dumps({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "matrix": matrix,
    }, ensure_ascii=False))
    return matrix


_KNOWLEDGE_GAP_TEMPLATES = {
    "ko": {
        "low_question_concept": "'{name}' 관련 질문이 거의 없습니다.",
        "no_notes_paper": "'{title}' 논문을 읽었지만 메모가 없습니다.",
    },
    "en": {
        "low_question_concept": "Few or no questions about '{name}'.",
        "no_notes_paper": "You read '{title}', but have no notes yet.",
    },
    "ja": {
        "low_question_concept": "「{name}」に関する質問がほとんどありません。",
        "no_notes_paper": "「{title}」を読みましたが、まだメモがありません。",
    },
    "zh-Hans": {
        "low_question_concept": "关于「{name}」的提问很少。",
        "no_notes_paper": "您已阅读「{title}」，但还没有笔记。",
    },
}


async def get_knowledge_gaps(username: str, ui_locale: Optional[str] = None) -> List[dict]:
    """두 종류의 격차를 순수 규칙 기반(LLM 불필요)으로 감지한다:
    1. 논문 여러 편에 등장하는 개념인데 관련 질문이 하나도 없음
    2. 읽음 표시된 논문인데 메모가 하나도 없음
    각각 상위 5개까지만 반환해 너무 많은 항목으로 압도하지 않는다."""
    from services.db import db_get_memo_counts_for_docs
    from services.languages import resolve_output_language

    locale = resolve_output_language(scope="ui", requested=ui_locale, username=username)
    templates = _KNOWLEDGE_GAP_TEMPLATES.get(locale) or _KNOWLEDGE_GAP_TEMPLATES["en"]

    docs = _list_research_documents(username)
    doc_ids = [d["id"] for d in docs]

    heatmap = await get_concept_heatmap(username)
    concept_gaps = [
        {
            "type": "low_question_concept",
            "concept_id": c["concept_id"],
            "message_code": "low_question_concept",
            "params": {"name": c["name"]},
            "message": templates["low_question_concept"].format(name=c["name"]),
        }
        for c in heatmap if c["paper_count"] >= 2 and c["question_count"] == 0
    ][:5]

    memo_counts = db_get_memo_counts_for_docs(doc_ids)
    paper_gaps = []
    for doc in docs:
        meta = doc.get("metadata") or {}
        if not meta.get("read"):
            continue
        if memo_counts.get(doc["id"], 0) == 0:
            title = meta.get("title") or doc["filename"] or "Untitled"
            paper_gaps.append({
                "type": "no_notes_paper",
                "doc_id": doc["id"],
                "message_code": "no_notes_paper",
                "params": {"title": title},
                "message": templates["no_notes_paper"].format(title=title),
            })
    return concept_gaps + paper_gaps[:5]


def _ai_insights_cache_key(username: str, target_lang: str = "en") -> str:
    return f"ai_insights:{username}:research:{target_lang}"


def _resolve_ai_insight_title(doc: dict) -> str:
    """AI 인사이트에 전달할 논문 제목을 반환한다.

    과거 데이터에는 metadata.title이 비어 있거나 업로드 파일명 자체로 저장된
    경우가 있다. 이 값을 그대로 LLM에 넘기면 인사이트에도 파일명이 논문
    제목처럼 노출되므로, 그런 경우 PDF 본문에서 제목을 다시 추출해 저장한다.
    """
    metadata = doc.get("metadata") or {}
    title = (metadata.get("title") or "").strip()
    if title and metadata.get("title_source") == "manual":
        return title

    filename = (doc.get("filename") or "").strip()
    filename_stem = os.path.splitext(filename)[0]
    title_is_filename = bool(title and filename) and title.casefold() in {
        filename.casefold(),
        filename_stem.casefold(),
    }

    if title and not title_is_filename:
        return title

    pdf_path = doc.get("pdf_path") or ""
    if pdf_path and os.path.isfile(pdf_path):
        try:
            from services.pdf_parser import get_pdf_metadata
            extracted_title = (get_pdf_metadata(pdf_path).get("title") or "").strip()
        except Exception:
            extracted_title = ""
        if extracted_title and extracted_title.casefold() not in {
            filename.casefold(),
            filename_stem.casefold(),
        }:
            from services.library import patch_document_metadata
            updated_metadata = dict(metadata)
            updated_metadata["title"] = extracted_title
            patch_document_metadata(doc["id"], {"title": extracted_title})
            doc["metadata"] = updated_metadata
            return extracted_title

    return title or filename or "Untitled"


async def get_ai_insights(
    username: str,
    target_lang: Optional[str] = None,
    ui_locale: Optional[str] = None,
) -> List[dict]:
    """대시보드 "AI 인사이트" 카드의 내용을 생성한다. 예전에는 get_knowledge_gaps의
    규칙 기반 격차 문구를 그대로 노출했지만, 그건 매번 같은 두 패턴("질문이
    없습니다"/"메모가 없습니다")만 반복해 내용이 다양하지 않았다. 여기서는 실제
    질문/메모 내용을 LLM(지도교수 관점의 멘토 페르소나 - llm_client.
    generate_dashboard_insights 참고)에 근거로 전달해, 질문에서 드러나는 이해
    부족/개념 공백 진단, 교수자 관점의 조언, 스스로를 돌아보게 하는 관점 제시,
    근거 있는 격려처럼 실질적으로 도움이 되는 인사이트를 생성한다.

    결과는 app_meta에 하루(AI_INSIGHTS_CACHE_HOURS) 동안 캐싱해 대시보드를 열 때마다
    LLM을 호출하지 않으면서도 매일 새 활동을 반영해 갱신되게 한다(추천 논문 캐싱과
    동일한 패턴). LLM 호출이 실패하거나 빈 배열을 반환하면(프로바이더 장애, 아직
    분석할 활동이 전혀 없음 등) 기존 규칙 기반 지식 격차 감지로 조용히 대체해
    카드가 비지 않게 한다."""
    from services.db import db_get_meta, db_set_meta
    from services.languages import resolve_output_language

    resolved_lang = resolve_output_language(scope="workspace", requested=target_lang, username=username)
    resolved_ui_locale = resolve_output_language(scope="ui", requested=ui_locale, username=username)

    docs = _list_research_documents(username)
    titles_by_doc = {d["id"]: _resolve_ai_insight_title(d) for d in docs}
    title_signature = [[doc_id, title] for doc_id, title in sorted(titles_by_doc.items())]

    cache_key = _ai_insights_cache_key(username, resolved_lang)
    cached_raw = db_get_meta(cache_key)
    if cached_raw:
        try:
            cached = json.loads(cached_raw)
            generated_at = datetime.fromisoformat(cached["generated_at"])
            age = datetime.now(timezone.utc) - generated_at
            if (
                age < timedelta(hours=AI_INSIGHTS_CACHE_HOURS)
                and cached.get("title_signature") == title_signature
            ):
                return cached["insights"]
        except Exception:
            pass  # 캐시가 손상됐으면 무시하고 새로 생성

    rule_based_gaps = await get_knowledge_gaps(username, ui_locale=resolved_ui_locale)
    if not docs:
        return rule_based_gaps

    # Cached insights cause no transfer; enforce only before generating fresh data.
    from services.processing_policy import ensure_documents_processing_allowed
    ensure_documents_processing_allowed(docs, "recommendation")

    # get_activity_timeline의 summary는 UI 카드용으로 80자로 잘려있어, 질문에서
    # 이해 부족/개념 공백을 실제로 진단하기엔 근거가 너무 짧다. 여기서는 같은
    # 원본(memos/questions)을 직접 조회해 더 긴 내용(최대 200자)을 LLM에 넘긴다.
    from services.db import db_get_memos, db_get_related_questions_for_doc
    note_entries = []
    question_entries = []
    for doc in docs:
        doc_id = doc["id"]
        title = titles_by_doc[doc_id]
        mirrored = db_get_memos(doc_id)
        for items in (mirrored or {}).get("data", {}).values():
            for item in items or []:
                item_id = (item or {}).get("id", "") if isinstance(item, dict) else ""
                if not item_id.startswith("memo_"):
                    continue
                try:
                    ts_ms = int(item_id[len("memo_"):])
                except ValueError:
                    continue
                content = (item.get("content") or "").strip()
                if content:
                    note_entries.append((ts_ms, title, content))
        for q in db_get_related_questions_for_doc(doc_id, limit=50):
            content = (q["content"] or "").strip()
            if content:
                question_entries.append((q["created_at"], title, content))

    note_entries.sort(key=lambda e: e[0], reverse=True)
    question_entries.sort(key=lambda e: e[0], reverse=True)
    notes = [f"[{title}] {content[:200]}" for _, title, content in note_entries[:8]]
    questions = [f"[{title}] {content[:200]}" for _, title, content in question_entries[:8]]

    heatmap = await get_concept_heatmap(username)
    concepts = [h["name"] for h in heatmap[:8]]
    categories = sorted({c for d in docs for c in (d.get("metadata") or {}).get("categories", []) or []})

    stats = {
        "total_papers": len(docs),
        "read_papers": sum(1 for d in docs if (d.get("metadata") or {}).get("read")),
        "total_notes": len(note_entries),
        "total_questions": len(question_entries),
    }

    from services.llm_client import generate_dashboard_insights
    en_gap_templates = _KNOWLEDGE_GAP_TEMPLATES["en"]
    gap_hints = [
        en_gap_templates[g["message_code"]].format(**g["params"])
        if g.get("message_code") in en_gap_templates and isinstance(g.get("params"), dict)
        else g["message"]
        for g in rule_based_gaps
    ]
    insights = await generate_dashboard_insights(
        {
            "stats": stats,
            "notes": notes,
            "questions": questions,
            "concepts": concepts,
            "categories": categories,
            "gap_hints": gap_hints,
        },
        target_lang=resolved_lang,
    )

    if not insights:
        insights = rule_based_gaps  # LLM 실패/빈 응답 시 규칙 기반으로 폴백

    db_set_meta(cache_key, json.dumps({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "title_signature": title_signature,
        "insights": insights,
    }, ensure_ascii=False))
    return insights


_insight_tasks: Dict[str, "asyncio.Task[List[dict]]"] = {}


async def get_shared_ai_insights(username: str) -> List[dict]:
    """진행 중인 생성이 있으면 새 LLM 호출을 시작하지 않고 그 결과를 함께 기다린다.
    인사이트 카드는 대시보드가 이미 보이는 상태에서 따로 로딩되므로, 생성이 끝나기
    전에 사용자가 다른 화면에 다녀오는 일이 흔하다."""
    task = _insight_tasks.get(username)
    if task is None:
        task = asyncio.create_task(get_ai_insights(username))
        _insight_tasks[username] = task
        task.add_done_callback(lambda _: _insight_tasks.pop(username, None))
    return await asyncio.shield(task)  # 요청 하나가 끊겨도 생성은 계속되어 캐시에 남는다.


async def get_dashboard_summary(username: str) -> dict:
    """지식 그래프 탭의 "대시보드" 뷰에 필요한 데이터를 한 번에 모은다.
    새 집계 로직 없이 get_concept_heatmap/get_activity_timeline을 조합할 뿐이다.
    AI 인사이트는 LLM을 기다릴 수 있어 여기 넣지 않는다(get_shared_ai_insights)."""
    docs = _list_research_documents(username)  # 이미 created_at DESC 정렬됨

    heatmap = await get_concept_heatmap(username)
    timeline = await get_activity_timeline(username, document_mode="research")

    recent_questions = [e for e in timeline if e["type"] == "question"][:10]
    recent_notes = [e for e in timeline if e["type"] == "note"][:10]
    recent_papers = [
        {"doc_id": d["id"], "title": (d.get("metadata") or {}).get("title") or d["filename"], "created_at": d["created_at"]}
        for d in docs[:10]
    ]

    from services.library import read_page_count
    stats = {
        "total_papers": len(docs),
        "total_pages": sum(d.get("total_pages") or 0 for d in docs),
        # 완독 표시된 문서는 참고문헌을 제외한 본문 페이지 수 전체를, 읽던
        # 중인 문서는 그 진행률(참고문헌 페이지 제외 상한)을 더한다 - 대시보드
        # 상단 통계 카드가 "전체 라이브러리 페이지 수"가 아니라 실제로 읽은
        # 페이지 수를 보여주도록 함(read_page_count는 프론트의 readPageCount와
        # 동일한 공식을 공유).
        "read_pages": sum(read_page_count(d) for d in docs),
        "read_papers": sum(1 for d in docs if (d.get("metadata") or {}).get("read")),
        "total_concepts": len(heatmap),
        "total_questions": len([e for e in timeline if e["type"] == "question"]),
        "total_notes": len([e for e in timeline if e["type"] == "note"]),
    }

    return {
        "stats": stats,
        "heatmap": heatmap[:10],
        "recent_questions": recent_questions,
        "recent_notes": recent_notes,
        "recent_papers": recent_papers,
    }
