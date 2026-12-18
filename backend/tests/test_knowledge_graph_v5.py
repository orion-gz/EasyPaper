"""Research Graph v5 고도화 기능 회귀 테스트.

- DOI / arXiv ID 우선 인용 매칭 + 양방향(역방향 포함) 인용 재매칭
- 본문 인용 문맥 추출 및 관계 자동 분류(extends / contrasts / baseline / background)
- 본문 핵심 섹션(Method/Experiments/Conclusion) 포함 개념 추출 입력 구성
- 대규모 개념 후보 사전 선별(_select_similar_concept_candidates)
- 도메인 무관 로컬 TF-IDF + 개념 유사도 기반 AI 연결 제안(suggested_link) 및 수락/숨김 API
- 동기화 상태(sync_status) 및 명시적 재분석(POST /api/library/graph/resync)
"""

from unittest.mock import patch
import pytest

from services.reference_parser import (
    classify_citation_relation,
    extract_arxiv_id,
    extract_citation_context,
    extract_doi,
    extract_paper_identifiers,
)
from services.knowledge_graph import (
    _build_concept_extraction_input,
    _select_similar_concept_candidates,
    compute_semantic_paper_suggestions,
    sync_document_for_graph,
)


def test_identifier_extraction_normalizes_doi_and_arxiv():
    assert extract_doi("Published at DOI: 10.48550/arXiv.1706.03762.") == "10.48550/arxiv.1706.03762"
    assert extract_arxiv_id("Preprint arXiv:2305.14314v2 [cs.LG]") == "2305.14314"
    assert extract_arxiv_id("https://arxiv.org/abs/1706.03762v7") == "1706.03762"

    ids = extract_paper_identifiers(
        [{"page_num": 1, "text": "Header arXiv:2401.01234v1\nDOI 10.1145/3600001.3600002"}],
        {},
    )
    assert ids == {"doi": "10.1145/3600001.3600002", "arxiv_id": "2401.01234"}


def test_citation_context_and_relation_classification():
    pages = [
        {
            "page_num": 1,
            "text": (
                "We build upon the sparse attention architecture [3] to scale to 128k tokens. "
                "Unlike prior recurrent decoders [1-2], our method avoids sequential bottlenecks. "
                "We compare against strong baselines including [7] on LongBench. "
                "Vaswani et al. (2017) introduced scaled dot-product attention."
            ),
        },
        {
            "page_num": 2,
            "text": "References\n[1] Recurrent Paper.\n[2] Another RNN.\n[3] Sparse Paper.\n[7] Baseline Paper.",
        },
    ]

    ctx_extends = extract_citation_context(pages, "3")
    assert ctx_extends and "build upon" in ctx_extends
    assert classify_citation_relation(ctx_extends) == "extends"

    ctx_contrasts = extract_citation_context(pages, "2")
    assert ctx_contrasts and "Unlike" in ctx_contrasts
    assert classify_citation_relation(ctx_contrasts) == "contrasts"

    ctx_baseline = extract_citation_context(pages, "7")
    assert ctx_baseline and "baselines" in ctx_baseline
    assert classify_citation_relation(ctx_baseline) == "baseline"

    ctx_author_year = extract_citation_context(pages, "vaswani2017")
    assert ctx_author_year and "Vaswani" in ctx_author_year
    assert classify_citation_relation(ctx_author_year) == "background"


def test_citation_edge_keeps_the_sentence_of_a_superscript_citation(isolated_dirs):
    from services.knowledge_graph import _sync_bidirectional_citations
    db = isolated_dirs["db"]
    db.db_save_document("cited", "testuser", "cited.pdf", "/x/cited.pdf", 1, {"title": "External noise distinguishes attention mechanisms"})
    db.db_save_document("citing", "testuser", "citing.pdf", "/x/citing.pdf", 2, {"title": "Perceptual learning in noise"})
    pages = [{"page_num": 1, "text": "We build upon external noise paradigms1 to measure attention."},
             {"page_num": 2, "text": "References 1. Lu, Z. L. External noise distinguishes attention mechanisms. Vis. Res. (1998)."}]
    _sync_bidirectional_citations("citing", pages, db.db_get_document("citing"), "testuser")
    edge = next(edge for edge in db.db_get_paper_edges_for_docs(["citing", "cited"]) if edge["doc_id_a"] == "citing")
    assert "build upon" in edge["detail"]["context"] and edge["detail"]["relation"] == "extends"


def test_concept_extraction_input_includes_later_method_and_experiment_sections():
    pages = [
        {"page_num": 1, "text": "Abstract\nWe study protein folding stability."},
        {"page_num": 2, "text": "1. Introduction\nBackground details."},
        {"page_num": 3, "text": "3. Method\nWe propose Equivariant Graph Diffusion with SE(3) kernels."},
        {"page_num": 4, "text": "4. Experiments\nEvaluated on CASP15 and AlphaFoldDB benchmarks."},
        {"page_num": 5, "text": "References\n[1] Some cited work."},
    ]
    combined = _build_concept_extraction_input(pages)
    assert "protein folding stability" in combined
    assert "Equivariant Graph Diffusion" in combined
    assert "CASP15" in combined
    assert "Some cited work" not in combined


def test_similar_concept_prefilter_retains_acronyms_and_bounds_count():
    existing = [f"Unrelated Topic Number {i}" for i in range(90)] + [
        "Large Language Model",
        "Low-Rank Adaptation",
    ]
    selected = _select_similar_concept_candidates("LLM", existing, limit=20)
    assert len(selected) == 20
    assert "Large Language Model" in selected


@pytest.mark.asyncio
async def test_bidirectional_citation_matching_via_arxiv_and_reverse_cached_pages(
    isolated_dirs, monkeypatch
):
    from services import cache, llm_client

    db = isolated_dirs["db"]
    upload_dir = isolated_dirs["upload_dir"]

    # Paper B is already in library and cites Paper A by arXiv ID (even with abbreviated title!)
    lib_dir = isolated_dirs["library_dir"]
    (lib_dir / "doc-v5-b").mkdir(parents=True, exist_ok=True)
    pdf_b = lib_dir / "doc-v5-b" / "document.pdf"
    pdf_b.write_bytes(b"%PDF-1.4 fake b")
    db.db_save_document(
        "doc-v5-b", "testuser", "paper_b.pdf", str(pdf_b), 2,
        {"title": "Follow-Up Block Sparse Study", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    pages_b = [
        {
            "page_num": 1,
            "text": "Our approach extends the foundational flash kernel [1] for longer sequences.",
        },
        {
            "page_num": 2,
            "text": "References\n[1] Dao et al. IO-Aware Exact Attention. arXiv:2205.14135v2, 2022.",
        },
    ]
    cache.save_pages_cache("doc-v5-b", str(pdf_b), pages_b)

    # Now foundational Paper A is uploaded LATER with arXiv ID 2205.14135
    (lib_dir / "doc-v5-a").mkdir(parents=True, exist_ok=True)
    pdf_a = lib_dir / "doc-v5-a" / "document.pdf"
    pdf_a.write_bytes(b"%PDF-1.4 fake a")
    db.db_save_document(
        "doc-v5-a", "testuser", "paper_a.pdf", str(pdf_a), 1,
        {"title": "FlashAttention"},
    )
    pages_a = [
        {"page_num": 1, "text": "FlashAttention\narXiv:2205.14135v1\nIO-aware exact attention."},
    ]

    async def fake_extract(*_args, **_kwargs):
        return [{"concept": "IO-Aware Attention", "kind": "method"}]

    async def fake_similar(*_args, **_kwargs):
        return []

    monkeypatch.setattr(llm_client, "extract_paper_concepts", fake_extract)
    monkeypatch.setattr(llm_client, "find_similar_concepts", fake_similar)

    await sync_document_for_graph("doc-v5-a", pages_a, "FlashAttention")

    edges = db.db_get_paper_edges_for_docs(["doc-v5-a", "doc-v5-b"])
    reverse_cit = next(
        (e for e in edges if e["doc_id_a"] == "doc-v5-b" and e["doc_id_b"] == "doc-v5-a" and e["edge_type"] == "citation"),
        None,
    )
    assert reverse_cit is not None
    assert reverse_cit["detail"]["match_method"] == "arxiv"
    assert reverse_cit["detail"]["relation"] == "extends"
    assert "extends the foundational flash kernel" in reverse_cit["detail"]["context"]


def test_semantic_suggestions_connect_non_ai_papers_and_skip_domain_only_noise():
    docs = [
        {
            "id": "bio-1",
            "metadata": {
                "title": "CRISPR-Cas9 Prime Editing for Sickle Cell Hemoglobin",
                "summary": "High-precision prime editing corrects beta-globin point mutations in hematopoietic stem cells.",
                "paper_tags": {"version": 2, "primary_topics": [{"name": "Other"}], "domains": [{"name": "Other"}], "methods": []},
            },
        },
        {
            "id": "bio-2",
            "metadata": {
                "title": "Prime Editing Efficiency in Hematopoietic Beta-Globin Correction",
                "summary": "Engineered pegRNA improves prime editing efficiency for sickle cell hemoglobin repair.",
                "paper_tags": {"version": 2, "primary_topics": [{"name": "Other"}], "domains": [{"name": "Other"}], "methods": []},
            },
        },
        {
            "id": "unrel-1",
            "metadata": {
                "title": "Urban Traffic Signal Scheduling",
                "summary": "Adaptive intersection control for metropolitan commuter corridors.",
                "paper_tags": {"version": 2, "primary_topics": [{"name": "Other"}], "domains": [{"name": "LLM Applications"}], "methods": []},
            },
        },
        {
            "id": "unrel-2",
            "metadata": {
                "title": "Oceanic Salinity Sensor Calibration",
                "summary": "Acoustic drifting buoys measuring deep thermocline salinity.",
                "paper_tags": {"version": 2, "primary_topics": [{"name": "Other"}], "domains": [{"name": "LLM Applications"}], "methods": []},
            },
        },
    ]
    suggestions = compute_semantic_paper_suggestions(docs, [], [], {})
    pairs = {(e["source"], e["target"]) for e in suggestions}
    assert ("paper:bio-1", "paper:bio-2") in pairs
    assert ("paper:unrel-1", "paper:unrel-2") not in pairs


def test_suggestion_respond_accept_dismiss_and_graph_sync_status_api(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    db.db_save_document(
        "sug-a", "testuser", "a.pdf", "/x/a.pdf", 2,
        {
            "title": "CRISPR Prime Editing Hemoglobin Repair",
            "summary": "Prime editing corrects beta-globin mutations in stem cells.",
            "graph_synced_at": "2026-01-01T00:00:00+00:00",
        },
    )
    db.db_save_document(
        "sug-b", "testuser", "b.pdf", "/x/b.pdf", 2,
        {
            "title": "Beta-Globin Prime Editing Efficiency Study",
            "summary": "Optimized pegRNA boosts prime editing hemoglobin repair.",
            "graph_synced_at": "2026-01-01T00:00:00+00:00",
        },
    )
    db.db_save_document(
        "sug-c", "testuser", "c.pdf", "/x/c.pdf", 2,
        {
            "title": "Prime Editing Off-Target Assay in Hemoglobin",
            "summary": "Genome-wide off-target sequencing of beta-globin prime editing.",
            "graph_synced_at": "2026-01-01T00:00:00+00:00",
        },
    )

    graph = test_client.get("/api/library/graph").json()
    assert graph["sync_status"]["total_papers"] == 3
    assert graph["sync_status"]["synced_papers"] == 3
    assert graph["sync_status"]["suggested_edges"] >= 1
    assert any(e["type"] == "suggested_link" for e in graph["edges"])

    # Accept sug-a <-> sug-b -> becomes user_link
    acc = test_client.post(
        "/api/library/graph/suggestions/respond",
        json={
            "source_doc_id": "sug-a",
            "target_doc_id": "sug-b",
            "action": "accept",
            "relation": "extends",
            "note": "Shared prime editing mechanism",
        },
    )
    assert acc.status_code == 200
    assert acc.json()["action"] == "accepted"
    assert acc.json()["edge"]["type"] == "user_link"
    assert acc.json()["edge"]["relation"] == "extends"

    # Dismiss sug-a <-> sug-c -> suppressed in subsequent graph responses
    dis = test_client.post(
        "/api/library/graph/suggestions/respond",
        json={"source_doc_id": "sug-a", "target_doc_id": "sug-c", "action": "dismiss"},
    )
    assert dis.status_code == 200
    assert dis.json()["action"] == "dismissed"

    graph_after = test_client.get("/api/library/graph").json()
    assert any(
        e["type"] == "user_link" and e["source"] == "paper:sug-a" and e["target"] == "paper:sug-b"
        for e in graph_after["edges"]
    )
    assert not any(
        e["type"] == "suggested_link" and {e["source"], e["target"]} == {"paper:sug-a", "paper:sug-c"}
        for e in graph_after["edges"]
    )
    assert not any(e["type"] == "dismissed_link" for e in graph_after["edges"])


def test_graph_resync_endpoint_rejects_unowned_doc_and_syncs_single_doc(test_client, isolated_dirs, monkeypatch):
    from services import cache, llm_client, paper_tags

    db = isolated_dirs["db"]
    lib_dir = isolated_dirs["library_dir"]
    (lib_dir / "resync-1").mkdir(parents=True, exist_ok=True)
    pdf_path = lib_dir / "resync-1" / "document.pdf"
    pdf_path.write_bytes(b"%PDF-1.4 fake")
    db.db_save_document("resync-1", "testuser", "resync.pdf", str(pdf_path), 1, {"title": "Resync Paper"})
    db.db_save_document("resync-other", "otheruser", "other.pdf", "/x/o.pdf", 1, {"title": "Other"})
    cache.save_pages_cache(
        "resync-1", str(pdf_path), [{"page_num": 1, "text": "Abstract\nWe introduce Speculative Decoding."}],
    )

    unowned = test_client.post("/api/library/graph/resync", json={"doc_id": "resync-other"})
    assert unowned.status_code == 404

    async def fake_extract(*_args, **_kwargs):
        return [{"concept": "Speculative Decoding", "kind": "method"}]

    async def fake_tags(*_args, **_kwargs):
        return {}

    monkeypatch.setattr(llm_client, "extract_paper_concepts", fake_extract)
    monkeypatch.setattr(paper_tags, "classify_and_store_paper_tags", fake_tags)

    ok = test_client.post("/api/library/graph/resync", json={"doc_id": "resync-1"})
    assert ok.status_code == 200
    assert ok.json()["synced"] == ["resync-1"]

    doc = db.db_get_document("resync-1")
    assert doc["metadata"].get("graph_synced_at")
