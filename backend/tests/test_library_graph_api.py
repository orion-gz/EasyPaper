"""/api/library/graph 엔드포인트 회귀 테스트.

test_library_ownership_api.py와 동일한 fixture 패턴(test_client/isolated_dirs)을
사용한다: get_current_user를 "testuser"로 고정한 TestClient 위에서, 다른
사용자("otheruser") 소유 문서가 그래프 응답에 절대 섞여 나오지 않는지, 그리고
개념/인용 데이터가 DB에 저장된 뒤 그래프 응답에 정상적으로 반영되는지 확인한다.
"""
import sqlite3

import pytest

from services.llm_client import _parse_json_array_response


def _create_doc_owned_by(isolated_dirs, doc_id: str, username: str, metadata: dict = None):
    db = isolated_dirs["db"]
    meta = metadata if metadata is not None else {"title": f"{doc_id} title"}
    db.db_save_document(doc_id, username, f"{doc_id}.pdf", "/x/nonexistent.pdf", 3, meta)


def test_graph_endpoint_returns_expected_keys(test_client, isolated_dirs):
    _create_doc_owned_by(
        isolated_dirs, "doc-mine-graph-1", "testuser",
        {"title": "My Paper", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    res = test_client.get("/api/library/graph")
    assert res.status_code == 200
    data = res.json()
    assert "nodes" in data
    assert "edges" in data
    assert "pending_docs" in data
    assert isinstance(data["nodes"], list)
    assert isinstance(data["edges"], list)
    assert isinstance(data["pending_docs"], list)

    # 동기화 완료 표시가 있는 문서는 pending_docs에 들어가지 않아야 한다
    assert "doc-mine-graph-1" not in data["pending_docs"]
    paper_ids = {n["id"] for n in data["nodes"] if n["type"] == "paper"}
    assert "paper:doc-mine-graph-1" in paper_ids


def test_graph_endpoint_excludes_other_users_documents(test_client, isolated_dirs):
    _create_doc_owned_by(
        isolated_dirs, "doc-mine-graph-2", "testuser",
        {"title": "Mine", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-other-graph-1", "otheruser",
        {"title": "Not Mine", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )

    res = test_client.get("/api/library/graph")
    assert res.status_code == 200
    data = res.json()

    paper_doc_ids = {n["doc_id"] for n in data["nodes"] if n["type"] == "paper"}
    assert "doc-mine-graph-2" in paper_doc_ids
    assert "doc-other-graph-1" not in paper_doc_ids

    all_node_ids = {n["id"] for n in data["nodes"]}
    assert "paper:doc-other-graph-1" not in all_node_ids

    for edge in data["edges"]:
        assert "doc-other-graph-1" not in edge["source"]
        assert "doc-other-graph-1" not in edge["target"]


def test_graph_endpoint_excludes_general_mode_documents(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    db.db_save_document(
        "doc-general-graph", "testuser", "manual.pdf", "/x/nonexistent.pdf", 3,
        {"title": "General Manual", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
        "general", "manual",
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-research-graph", "testuser",
        {"title": "Research Paper", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )

    data = test_client.get("/api/library/graph").json()
    paper_doc_ids = {node["doc_id"] for node in data["nodes"] if node["type"] == "paper"}

    assert "doc-research-graph" in paper_doc_ids
    assert "doc-general-graph" not in paper_doc_ids


def test_graph_endpoint_reflects_concepts_and_citation_edges(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    _create_doc_owned_by(
        isolated_dirs, "doc-mine-graph-3", "testuser",
        {"title": "Paper A", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-mine-graph-4", "testuser",
        {"title": "Paper B", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )

    concept_id = db.db_upsert_concept("Attention Mechanism", "attention mechanism", "method")
    db.db_link_paper_concept("doc-mine-graph-3", concept_id)
    db.db_upsert_paper_edge("doc-mine-graph-3", "doc-mine-graph-4", "citation", {"ref_num": "1"})

    res = test_client.get("/api/library/graph")
    assert res.status_code == 200
    data = res.json()

    concept_nodes = [n for n in data["nodes"] if n["type"] == "concept"]
    assert any(n["id"] == f"concept:{concept_id}" and n["label"] == "Attention Mechanism" for n in concept_nodes)

    has_concept_edges = [e for e in data["edges"] if e["type"] == "has_concept"]
    assert any(
        e["source"] == "paper:doc-mine-graph-3" and e["target"] == f"concept:{concept_id}"
        for e in has_concept_edges
    )

    citation_edges = [e for e in data["edges"] if e["type"] == "citation"]
    assert any(
        e["source"] == "paper:doc-mine-graph-3" and e["target"] == "paper:doc-mine-graph-4"
        for e in citation_edges
    )


def test_graph_endpoint_marks_unsynced_docs_as_pending(test_client, isolated_dirs):
    _create_doc_owned_by(isolated_dirs, "doc-mine-graph-5", "testuser", {"title": "Unsynced"})

    res = test_client.get("/api/library/graph")
    assert res.status_code == 200
    data = res.json()
    assert "doc-mine-graph-5" in data["pending_docs"]


def test_tag_ontology_and_manual_edit_are_closed_and_versioned(test_client, isolated_dirs):
    _create_doc_owned_by(isolated_dirs, "doc-tags-edit", "testuser", {"title": "Meta-Harness"})

    ontology = test_client.get("/api/library/tags/ontology")
    assert ontology.status_code == 200
    assert "Harness Engineering" in ontology.json()["roles"]["primary_topic"]
    assert "Optimizer" not in ontology.json()["roles"]["primary_topic"]

    response = test_client.put("/api/library/doc-tags-edit/tags", json={
        "primary_topics": ["Harness Engineering"],
        "domains": ["LLM Applications"],
        "methods": ["Agentic Code Search"],
    })
    assert response.status_code == 200
    metadata = response.json()["metadata"]
    assert metadata["categories"] == ["Harness Engineering", "LLM Applications", "Agentic Code Search"]
    assert metadata["paper_tags"]["source"] == "user"
    assert metadata["paper_tags"]["user_edited"] is True


def test_manual_tag_edit_rejects_free_form_ambiguous_optimizer(test_client, isolated_dirs):
    _create_doc_owned_by(isolated_dirs, "doc-tags-invalid", "testuser", {"title": "Meta-Harness"})
    response = test_client.put("/api/library/doc-tags-invalid/tags", json={
        "primary_topics": ["Optimizer"], "domains": ["LLM"], "methods": [],
    })
    assert response.status_code == 400


def test_graph_exposes_tag_nodes_but_domain_only_does_not_link_papers(test_client, isolated_dirs):
    meta_a = {
        "title": "Harness A", "graph_synced_at": "done",
        "categories": ["Harness Engineering", "LLM Applications"],
        "paper_tags": {"version": 2, "source": "user", "user_edited": True,
            "primary_topics": [{"name": "Harness Engineering"}],
            "domains": [{"name": "LLM Applications"}], "methods": []},
    }
    meta_b = {
        "title": "Agent B", "graph_synced_at": "done",
        "categories": ["Agent Systems", "LLM Applications"],
        "paper_tags": {"version": 2, "source": "user", "user_edited": True,
            "primary_topics": [{"name": "Agent Systems"}],
            "domains": [{"name": "LLM Applications"}], "methods": []},
    }
    _create_doc_owned_by(isolated_dirs, "doc-tags-a", "testuser", meta_a)
    _create_doc_owned_by(isolated_dirs, "doc-tags-b", "testuser", meta_b)
    data = test_client.get("/api/library/graph").json()
    assert any(node["type"] == "tag" and node["label"] == "LLM Applications" for node in data["nodes"])
    assert not any(edge["type"] == "category" for edge in data["edges"])


def test_graph_stage3_note_content_page_and_citation_detail_and_read_flag(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    _create_doc_owned_by(
        isolated_dirs, "doc-s3-1", "testuser",
        {"title": "Source Paper", "read": True, "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-s3-2", "testuser",
        {"title": "Cited Paper", "read": False, "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    db.db_upsert_paper_edge("doc-s3-1", "doc-s3-2", "citation", {"ref_num": 12})
    db.db_put_memos("doc-s3-1", {
        "page_4": [
            {"id": "memo_1", "content": "Scaled dot-product insight on page 4", "sentenceText": "Equation 1"},
            {"id": "memo_2", "sentenceText": "Anchor-only memo fallback"},
        ],
    })

    res = test_client.get("/api/library/graph")
    assert res.status_code == 200
    data = res.json()

    papers = {n["doc_id"]: n for n in data["nodes"] if n["type"] == "paper"}
    assert papers["doc-s3-1"]["read"] is True
    assert papers["doc-s3-2"]["read"] is False

    cit = next(e for e in data["edges"] if e["type"] == "citation" and e["source"] == "paper:doc-s3-1")
    assert cit["ref_num"] == 12
    assert cit["detail"] == {"ref_num": 12}

    notes = {n["id"]: n for n in data["nodes"] if n["type"] == "note"}
    assert notes["note:doc-s3-1:memo_1"]["label"] == "Scaled dot-product insight on page 4"
    assert notes["note:doc-s3-1:memo_1"]["content"] == "Scaled dot-product insight on page 4"
    assert notes["note:doc-s3-1:memo_1"]["page"] == 4
    assert notes["note:doc-s3-1:memo_2"]["label"] == "Anchor-only memo fallback"
    assert notes["note:doc-s3-1:memo_2"]["page"] == 4


def test_graph_search_finds_viewer_content_notes_tags_and_figures_scoped_to_user(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _create_doc_owned_by(
        isolated_dirs, "doc-search-1", "testuser",
        {
            "title": "Optimizer Study",
            "graph_synced_at": "2026-01-01T00:00:00+00:00",
            "paper_tags": {
                "version": 2,
                "primary_topics": [{"name": "Training Optimizer", "confidence": 0.9}],
                "domains": [{"name": "LLM Training", "confidence": 0.8}],
                "methods": [],
            },
        },
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-search-legacy", "testuser",
        {
            "title": "Legacy Tagged Paper",
            "graph_synced_at": "2026-01-01T00:00:00+00:00",
            "categories": ["Legacy Robotics"],
        },
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-search-other", "otheruser",
        {
            "title": "Other Paper",
            "graph_synced_at": "2026-01-01T00:00:00+00:00",
            "paper_tags": {
                "version": 2,
                "primary_topics": [{"name": "Secret Other Optimizer", "confidence": 0.9}],
                "domains": [],
                "methods": [],
            },
        },
    )
    db.db_put_memos("doc-search-1", {
        "page_2": [
            {"id": "memo_c1", "content": "Muon orthogonalization step", "sentenceText": "Newton-Schulz iteration"},
            {"id": "memo_legacy", "text": "Legacy text field memo"},
        ],
    })
    db.db_put_memos("doc-search-other", {
        "page_1": [{"id": "memo_other", "content": "Muon secret memo"}],
    })

    monkeypatch.setattr("services.library.get_pdf_path", lambda doc_id: f"/fake/{doc_id}.pdf")
    monkeypatch.setattr(
        "services.cache.get_cached_images",
        lambda doc_id, _p: (
            [{"label": "Figure 3", "caption": "Convergence ablation curve", "page": 5}]
            if doc_id == "doc-search-1"
            else (
                [{"label": "Figure 9", "caption": "Convergence secret curve", "page": 1}]
                if doc_id == "doc-search-other"
                else []
            )
        ),
    )

    graph_data = test_client.get("/api/library/graph").json()
    graph_tag_ids = {n["label"]: n["id"] for n in graph_data["nodes"] if n["type"] == "tag"}

    res_note = test_client.get("/api/library/graph/search?q=orthogonalization")
    assert res_note.status_code == 200
    assert "note:doc-search-1:memo_c1" in res_note.json()["note"]
    assert not any("doc-search-other" in nid for nid in res_note.json()["note"])

    # sentenceText, legacy text, and whitespace-padded queries all resolve cleanly
    res_sentence = test_client.get("/api/library/graph/search?q=Newton-Schulz")
    assert res_sentence.status_code == 200
    assert "note:doc-search-1:memo_c1" in res_sentence.json()["note"]

    res_legacy_text = test_client.get("/api/library/graph/search?q=Legacy+text+field")
    assert res_legacy_text.status_code == 200
    assert "note:doc-search-1:memo_legacy" in res_legacy_text.json()["note"]

    res_padded = test_client.get("/api/library/graph/search?q=%20Muon%20")
    assert res_padded.status_code == 200
    assert "note:doc-search-1:memo_c1" in res_padded.json()["note"]
    assert not any("doc-search-other" in nid for nid in res_padded.json()["note"])

    # Exact tag:{sha1} parity between /graph and /graph/search, excluding otheruser-only tags
    res_tag = test_client.get("/api/library/graph/search?q=%20Optimizer%20")
    assert res_tag.status_code == 200
    assert res_tag.json()["tag"] == [graph_tag_ids["Training Optimizer"]]
    assert test_client.get("/api/library/graph/search?q=Secret+Other").json()["tag"] == []

    # Legacy categories tag search also produces exact graph tag ID
    res_legacy_tag = test_client.get("/api/library/graph/search?q=Legacy+Robotics")
    assert res_legacy_tag.status_code == 200
    assert res_legacy_tag.json()["tag"] == [graph_tag_ids["Legacy Robotics"]]

    # Figure search finds testuser figure only (excludes otheruser figure with same keyword)
    res_fig = test_client.get("/api/library/graph/search?q=Convergence")
    assert res_fig.status_code == 200
    assert res_fig.json()["figure"] == ["figure:doc-search-1:0"]


def test_graph_and_search_handle_malformed_memos_and_edge_page_values(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    _create_doc_owned_by(
        isolated_dirs, "doc-edge-1", "testuser",
        {"title": "Edge Case Paper", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-corrupt-list", "testuser",
        {"title": "Corrupt Memo Root", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    db.db_put_memos("doc-edge-1", {
        "page_0": [{"id": "m_zero", "content": "Zero page memo", "page": 0}],
        "page_-3": [{"id": "m_neg", "content": "Negative page memo", "page": -2}],
        "page_²": [
            {"id": "m_bool", "content": "Bool page memo", "page": True},
            {"id": "m_non_str", "content": 12345, "sentenceText": "Fallback string anchor"},
            {"id": "m_pagenum", "content": "Explicit pageNum memo", "pageNum": 7},
        ],
        "not_a_list": "unexpected string payload",
    })
    # Write a non-dict JSON root directly into the memos table to ensure neither endpoint crashes.
    with sqlite3.connect(isolated_dirs["db_path"]) as conn:
        conn.execute(
            "INSERT OR REPLACE INTO memos (doc_id, data, updated_at) VALUES (?, ?, ?)",
            ("doc-corrupt-list", '["not-a-dict"]', "2026-01-01T00:00:00+00:00"),
        )
        conn.commit()

    graph_res = test_client.get("/api/library/graph")
    assert graph_res.status_code == 200
    notes = {n["id"]: n for n in graph_res.json()["nodes"] if n["type"] == "note"}

    assert "page" not in notes["note:doc-edge-1:m_zero"]
    assert "page" not in notes["note:doc-edge-1:m_neg"]
    assert "page" not in notes["note:doc-edge-1:m_bool"]
    assert notes["note:doc-edge-1:m_non_str"]["content"] == "Fallback string anchor"
    assert notes["note:doc-edge-1:m_pagenum"]["page"] == 7

    search_res = test_client.get("/api/library/graph/search?q=Fallback+string")
    assert search_res.status_code == 200
    assert "note:doc-edge-1:m_non_str" in search_res.json()["note"]


def test_graph_enriches_folders_summary_reading_stats_and_user_links_crud(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    folder = db.db_create_folder("fld-agents", "testuser", "Agent Papers", None, "#22c55e")
    _create_doc_owned_by(
        isolated_dirs, "doc-u1", "testuser",
        {
            "title": "ReAct Paper",
            "read": False,
            "graph_synced_at": "2026-01-01T00:00:00+00:00",
            "bibliography": {"year": 2023, "authors": ["Shunyu Yao", "Jeffrey Zhao"]},
        },
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-u2", "testuser",
        {"title": "Reflexion Paper", "read": True, "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    _create_doc_owned_by(
        isolated_dirs, "doc-other", "otheruser",
        {"title": "Other User Paper", "graph_synced_at": "2026-01-01T00:00:00+00:00"},
    )
    db.db_move_documents_to_folder(["doc-u1", "doc-u2"], "testuser", folder["id"])
    db.db_save_page_insight(
        "doc-u1", 0, "primer_v2",
        '{"hook": "Interleaves reasoning traces and actions for LLM agents."}',
        suffix="default",
    )
    db.db_add_reading_time("doc-u1", "testuser", "reading", 420)
    db.db_put_memos("doc-u1", {
        "page_2": [{"id": "m1", "content": "Thought-Action-Observation loop"}],
    })
    db.db_put_annotations("doc-u1", {
        "page_2": [{"id": "h1", "type": "highlight", "text": "ReAct"}],
    })
    db.db_save_chat_message("doc-u1", "user", "How does ReAct compare to CoT?")
    db.db_upsert_paper_edge("doc-u2", "doc-u1", "citation", {"ref_num": 5})

    # 1. Create a user_link and verify validation & ownership boundaries
    assert test_client.post("/api/library/graph/links", json={
        "source_doc_id": "doc-u2", "target_doc_id": "doc-u2", "relation": "related",
    }).status_code == 400
    assert test_client.post("/api/library/graph/links", json={
        "source_doc_id": "doc-u2", "target_doc_id": "doc-u1", "relation": "invalid_rel",
    }).status_code == 400
    assert test_client.post("/api/library/graph/links", json={
        "source_doc_id": "doc-u2", "target_doc_id": "doc-other", "relation": "extends",
    }).status_code == 404

    create_res = test_client.post("/api/library/graph/links", json={
        "source_doc_id": "doc-u2",
        "target_doc_id": "doc-u1",
        "relation": "extends",
        "note": "Adds verbal self-reflection on top of ReAct",
    })
    assert create_res.status_code == 200
    created_edge = create_res.json()["edge"]
    assert created_edge["type"] == "user_link"
    assert created_edge["relation"] == "extends"
    assert created_edge["note"] == "Adds verbal self-reflection on top of ReAct"

    # 2. Verify /api/library/graph returns enriched paper fields, folders, citation AND user_link
    graph = test_client.get("/api/library/graph").json()
    assert any(f["id"] == "fld-agents" and f["name"] == "Agent Papers" for f in graph["folders"])

    p1 = next(n for n in graph["nodes"] if n["id"] == "paper:doc-u1")
    assert p1["folder_id"] == "fld-agents"
    assert p1["folder_name"] == "Agent Papers"
    assert p1["folder_color"] == "#22c55e"
    assert p1["year"] == "2023"
    assert "Shunyu Yao" in p1["authors"]
    assert "Interleaves reasoning traces" in p1["summary"]
    assert p1["reading_seconds"] >= 420
    assert p1["memo_count"] == 1
    assert p1["recent_memos"][0]["page"] == 2
    assert p1["highlight_count"] == 1
    assert p1["question_count"] == 1

    user_edges = [e for e in graph["edges"] if e["type"] == "user_link"]
    cit_edges = [e for e in graph["edges"] if e["type"] == "citation"]
    assert len(user_edges) == 1
    assert user_edges[0]["relation"] == "extends"
    assert user_edges[0]["note"] == "Adds verbal self-reflection on top of ReAct"
    assert len(cit_edges) == 1
    assert cit_edges[0]["ref_num"] == 5

    # 3. Update existing user_link on conflict and then delete it without affecting citation edge
    upd_res = test_client.post("/api/library/graph/links", json={
        "source_doc_id": "doc-u2",
        "target_doc_id": "doc-u1",
        "relation": "baseline",
        "note": "Updated note",
    })
    assert upd_res.status_code == 200
    assert upd_res.json()["edge"]["relation"] == "baseline"

    del_other = test_client.delete("/api/library/graph/links?source_doc_id=doc-u2&target_doc_id=doc-other")
    assert del_other.status_code == 404

    del_res = test_client.delete("/api/library/graph/links?source_doc_id=doc-u2&target_doc_id=doc-u1")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is True

    graph_after = test_client.get("/api/library/graph").json()
    assert not any(e["type"] == "user_link" for e in graph_after["edges"])
    assert any(e["type"] == "citation" for e in graph_after["edges"])


class TestParseJsonArrayResponse:
    def test_clean_json(self):
        result = _parse_json_array_response(
            '[{"concept": "Attention Mechanism", "kind": "method"}, {"concept": "Machine Translation", "kind": "task"}]'
        )
        assert result == [
            {"concept": "Attention Mechanism", "kind": "method"},
            {"concept": "Machine Translation", "kind": "task"},
        ]

    def test_fenced_json(self):
        raw = '```json\n[{"concept": "Transformer", "kind": "method"}]\n```'
        result = _parse_json_array_response(raw)
        assert result == [{"concept": "Transformer", "kind": "method"}]

    def test_fenced_json_without_language_tag(self):
        raw = '```\n[{"concept": "GAN", "kind": null}]\n```'
        result = _parse_json_array_response(raw)
        assert result == [{"concept": "GAN", "kind": None}]

    def test_garbage_raises(self):
        with pytest.raises(Exception):
            _parse_json_array_response("this is not json at all")

    def test_non_list_json_raises(self):
        with pytest.raises(ValueError):
            _parse_json_array_response('{"concept": "not a list"}')

    def test_missing_concept_key_raises(self):
        with pytest.raises(ValueError):
            _parse_json_array_response('[{"name": "missing concept key"}]')
