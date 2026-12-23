"""Unit & API tests for Research Whiteboard persistence, ownership, links, AI synthesis, and backup."""

import json
from datetime import datetime, timezone
from pathlib import Path


def _ensure_user(db, username: str):
    with db.get_db() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
            (username, "hash", datetime.now(timezone.utc).isoformat()),
        )
        conn.commit()


def test_whiteboard_crud_versioning_and_duplicate(test_client, isolated_dirs):
    # Initially empty
    res = test_client.get("/api/whiteboards")
    assert res.status_code == 200
    assert res.json()["whiteboards"] == []

    # Create
    created = test_client.post(
        "/api/whiteboards",
        json={
            "title": "Transformer Survey",
            "viewport": {"x": -120, "y": 40, "zoom": 0.8},
            "state": {
                "schemaVersion": 1,
                "groups": {"g1": {"id": "g1", "docId": "doc1", "title": "Paper A"}},
                "items": {
                    "i1": {"id": "i1", "type": "page", "docId": "doc1", "pageNum": 1, "x": 10, "y": 20},
                    "i2": {"id": "i2", "type": "markdown", "title": "My Note", "content": "# Hello $x^2$", "x": 320, "y": 20},
                },
                "frames": {},
                "connectors": {},
                "strokes": [],
                "savedViews": [],
            },
        },
    )
    assert created.status_code == 200
    board = created.json()
    board_id = board["id"]
    assert board["title"] == "Transformer Survey"
    assert board["version"] == 1
    assert board["paper_count"] == 1
    assert board["item_count"] == 2
    assert board["viewport"] == {"x": -120.0, "y": 40.0, "zoom": 0.8}

    # List reflects summary, with a thumbnail outline (unsized items get a default box)
    listed = test_client.get("/api/whiteboards")
    assert listed.status_code == 200
    assert len(listed.json()["whiteboards"]) == 1
    assert listed.json()["whiteboards"][0]["id"] == board_id
    assert listed.json()["whiteboards"][0]["preview"] == [["page", 10, 20, 160, 120], ["markdown", 320, 20, 160, 120]]

    # Update with matching expected_version succeeds and increments version
    updated = test_client.patch(
        f"/api/whiteboards/{board_id}",
        json={"title": "Transformer Survey v2", "expected_version": 1},
    )
    assert updated.status_code == 200
    assert updated.json()["version"] == 2
    assert updated.json()["title"] == "Transformer Survey v2"

    # Stale expected_version returns 409 Conflict
    conflict = test_client.patch(
        f"/api/whiteboards/{board_id}",
        json={"title": "Stale Overwrite", "expected_version": 1},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["server_version"] == 2

    # Duplicate creates independent copy
    dup = test_client.post(f"/api/whiteboards/{board_id}/duplicate", json={"title": "Copy Board"})
    assert dup.status_code == 200
    assert dup.json()["id"] != board_id
    assert dup.json()["title"] == "Copy Board"
    assert dup.json()["item_count"] == 2

    # Delete removes board
    deleted = test_client.delete(f"/api/whiteboards/{board_id}")
    assert deleted.status_code == 200
    assert test_client.get(f"/api/whiteboards/{board_id}").status_code == 404


def test_moving_the_view_is_not_an_edit(test_client):
    board = test_client.post("/api/whiteboards", json={"title": "Board"}).json()

    moved = test_client.patch(f"/api/whiteboards/{board['id']}", json={"viewport": {"x": 5, "y": 6, "zoom": 2}}).json()
    assert moved["viewport"] == {"x": 5.0, "y": 6.0, "zoom": 2.0}
    assert (moved["version"], moved["updated_at"]) == (board["version"], board["updated_at"])

    # Another window that loaded the board earlier can still save its edit.
    edited = test_client.patch(f"/api/whiteboards/{board['id']}", json={"title": "Edited", "expected_version": 1})
    assert edited.status_code == 200
    assert edited.json()["viewport"]["zoom"] == 2.0


def test_whiteboard_with_an_unreadable_schema_version_still_saves(test_client):
    created = test_client.post("/api/whiteboards", json={"title": "Board", "state": {"schemaVersion": "v2"}})
    assert created.status_code == 200
    assert created.json()["state"]["schemaVersion"] == 1


def test_whiteboard_ownership_isolation(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    _ensure_user(db, "otheruser")
    db.db_create_whiteboard("wb_other_1", "otheruser", "Secret Board", '{"x":0,"y":0,"zoom":1}', "{}")

    assert test_client.get("/api/whiteboards/wb_other_1").status_code == 404
    assert test_client.patch("/api/whiteboards/wb_other_1", json={"title": "Hacked"}).status_code == 404
    assert test_client.post("/api/whiteboards/wb_other_1/duplicate", json={}).status_code == 404
    assert test_client.delete("/api/whiteboards/wb_other_1").status_code == 404
    assert db.db_get_whiteboard("wb_other_1", "otheruser") is not None


def test_whiteboard_suggested_links_citations_and_concepts(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")
    db.db_save_document(
        "doc_a",
        "testuser",
        "a.pdf",
        "/x/a.pdf",
        4,
        {
            "title": "Paper A",
            "categories": ["LLM"],
            "paper_tags": {
                "version": 3,
                "source": "ai",
                "primary_topics": [{"name": "Language Modeling", "confidence": 0.9}],
                "domains": [{"name": "Systems & Hardware ML", "confidence": 0.9}],
                "subdomains": [{"name": "GPU Attention Kernels", "confidence": 0.9}],
                "methods": [{"name": "Attention & Sequence Architecture", "confidence": 0.9}],
                "specific_methods": [],
            },
        },
    )
    db.db_save_document(
        "doc_b",
        "testuser",
        "b.pdf",
        "/x/b.pdf",
        5,
        {
            "title": "Paper B",
            "categories": ["LLM"],
            "paper_tags": {
                "version": 3,
                "source": "ai",
                "primary_topics": [{"name": "Language Modeling", "confidence": 0.9}],
                "domains": [{"name": "Systems & Hardware ML", "confidence": 0.9}],
                "subdomains": [{"name": "GPU Attention Kernels", "confidence": 0.9}],
                "methods": [{"name": "Quantization & Compression", "confidence": 0.9}],
                "specific_methods": [],
            },
        },
    )
    # doc_c only shares a broad legacy "LLM" category -> MUST NOT be spuriously linked
    db.db_save_document("doc_c", "testuser", "c.pdf", "/x/c.pdf", 6, {"title": "Paper C", "categories": ["LLM"]})

    with db.get_db() as conn:
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO paper_edges (doc_id_a, doc_id_b, edge_type, detail, created_at) VALUES (?, ?, ?, ?, ?)",
            ("doc_a", "doc_b", "citation", json.dumps({"label": "Direct citation", "score": 0.95}), now),
        )
        cur = conn.execute(
            "INSERT INTO concepts (name, normalized_name, kind, created_at) VALUES (?, ?, ?, ?)",
            ("FlashAttention", "flashattention", "method", now),
        )
        cid = cur.lastrowid
        conn.execute("INSERT INTO paper_concepts (doc_id, concept_id, created_at) VALUES (?, ?, ?)", ("doc_a", cid, now))
        conn.execute("INSERT INTO paper_concepts (doc_id, concept_id, created_at) VALUES (?, ?, ?)", ("doc_b", cid, now))
        conn.commit()

    res = test_client.post(
        "/api/whiteboards/suggested-links",
        json={"doc_ids": ["doc_a", "doc_b", "doc_c"]},
    )
    assert res.status_code == 200
    links = res.json()["links"]
    sources = {link["source"] for link in links}
    assert "citation" in sources
    assert "domain_and_method" in sources
    assert "shared_category" not in sources
    assert not any(link["from_doc_id"] == "doc_c" or link["to_doc_id"] == "doc_c" for link in links)


def test_whiteboard_ai_synthesize_streams_markdown(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")
    db.db_save_document("doc_s1", "testuser", "s1.pdf", "/x/s1.pdf", 2, {"title": "Sparse Attention"})

    from routers import upload as upload_router
    upload_router.sessions["doc_s1"] = {
        "pages": [
            {"page_num": 1, "text": "Sparse attention reduces quadratic complexity."},
            {"page_num": 2, "text": "Experiments show 3x speedup on 16k tokens."},
        ]
    }
    monkeypatch.setattr(upload_router, "ensure_session", lambda doc_id: doc_id in upload_router.sessions)

    captured = {}

    async def fake_stream_chat(system_prompt, history_messages, session_id=None, page_image_b64=None, config_group="chat"):
        captured["config_group"] = config_group
        assert "Sparse attention reduces quadratic complexity" in system_prompt
        assert "My sticky note insight" in system_prompt
        yield "## Synthesis\n"
        yield "- 3x speedup confirmed."

    import services.llm_client as llm_client
    monkeypatch.setattr(llm_client, "stream_chat", fake_stream_chat)

    res = test_client.post(
        "/api/whiteboards/ai-synthesize",
        json={
            "prompt": "Summarize key findings",
            "docs": [{"doc_id": "doc_s1", "pages": [1, 2]}],
            "notes": [{"title": "Sticky", "content": "My sticky note insight"}],
            "language": "en",
        },
    )
    assert res.status_code == 200
    assert captured["config_group"] == "whiteboard"
    assert "text/event-stream" in res.headers["content-type"]
    body = res.text
    assert "## Synthesis" in body
    assert "3x speedup confirmed." in body
    assert '"done": true' in body


def test_data_transfer_exports_and_remaps_whiteboard_doc_ids(isolated_dirs, tmp_path):
    db = isolated_dirs["db"]
    from services import data_transfer, library as library_service

    _ensure_user(db, "alice")
    _ensure_user(db, "bob")

    doc_dir = Path(library_service.LIBRARY_DIR) / "old_doc_1"
    doc_dir.mkdir(parents=True, exist_ok=True)
    (doc_dir / "document.pdf").write_bytes(b"%PDF-1.4\n%EOF\n")
    db.db_save_document("old_doc_1", "alice", "orig.pdf", str(doc_dir / "document.pdf"), 2, {"title": "Orig"})

    wb_state = {
        "schemaVersion": 1,
        "groups": {"g1": {"id": "g1", "docId": "old_doc_1", "title": "Orig"}},
        "items": {
            "p1": {"id": "p1", "type": "page", "docId": "old_doc_1", "pageNum": 1},
            "md1": {"id": "md1", "type": "markdown", "title": "Notes", "content": "See [[old_doc_1#p2|Orig p.2]]"},
        },
        "frames": {},
        "connectors": {},
        "strokes": [],
        "savedViews": [],
    }
    db.db_create_whiteboard("wb_export_1", "alice", "Alice Board", '{"x":0,"y":0,"zoom":1}', json.dumps(wb_state))

    archive_path = tmp_path / "alice-backup.zip"
    data_transfer.export_archive("alice", {}, archive_path)
    result = data_transfer.import_archive("bob", archive_path)

    new_doc_id = result["id_map"]["old_doc_1"]
    assert new_doc_id != "old_doc_1"
    bob_boards = db.db_list_whiteboards("bob")
    assert len(bob_boards) == 1
    imported_state = json.loads(bob_boards[0]["state_json"])
    assert imported_state["groups"]["g1"]["docId"] == new_doc_id
    assert imported_state["items"]["p1"]["docId"] == new_doc_id
    assert f"[[{new_doc_id}#p2|Orig p.2]]" in imported_state["items"]["md1"]["content"]


def _parse_sse_events(body: str):
    events = []
    for raw_line in body.splitlines():
        line = raw_line.strip()
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if not payload:
            continue
        events.append(json.loads(payload))
    return events


def test_whiteboard_ai_auto_build_candidates_clusters_and_isolates_users(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")
    _ensure_user(db, "otheruser")

    db.db_save_document("doc_t1", "testuser", "t1.pdf", "/x/t1.pdf", 12, {"title": "Attention Is All You Need", "categories": ["NLP"]})
    db.db_save_document("doc_t2", "testuser", "t2.pdf", "/x/t2.pdf", 15, {"title": "FlashAttention", "categories": ["NLP"]})
    db.db_save_document("doc_t3", "testuser", "t3.pdf", "/x/t3.pdf", 10, {"title": "Mamba SSM", "categories": ["NLP"]})
    db.db_save_document("doc_other", "otheruser", "secret.pdf", "/x/secret.pdf", 8, {"title": "Other User Paper"})

    with db.get_db() as conn:
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO paper_edges (doc_id_a, doc_id_b, edge_type, detail, created_at) VALUES (?, ?, ?, ?, ?)",
            ("doc_t2", "doc_t1", "citation", json.dumps({"label": "Cites Transformer", "score": 0.96}), now),
        )
        cur = conn.execute(
            "INSERT INTO concepts (name, normalized_name, kind, created_at) VALUES (?, ?, ?, ?)",
            ("Long Context", "long context", "task", now),
        )
        cid = cur.lastrowid
        conn.execute("INSERT INTO paper_concepts (doc_id, concept_id, created_at) VALUES (?, ?, ?)", ("doc_t2", cid, now))
        conn.execute("INSERT INTO paper_concepts (doc_id, concept_id, created_at) VALUES (?, ?, ?)", ("doc_t3", cid, now))
        conn.commit()

    res = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"existing_doc_ids": ["doc_t1"], "max_papers": 8, "language": "ko"},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["max_papers_limit"] == 10
    returned_ids = {p["doc_id"] for p in data["papers"]}
    assert returned_ids == {"doc_t1", "doc_t2", "doc_t3"}
    assert "doc_other" not in returned_ids
    assert len(data["recommended_groups"]) >= 1
    assert set(data["recommended_groups"][0]["doc_ids"]) == {"doc_t1", "doc_t2", "doc_t3"}
    assert "doc_t1" in data["board_related_doc_ids"]
    assert "doc_t2" in data["board_related_doc_ids"]


def test_whiteboard_ai_auto_build_streams_ndjson_and_blocks_hallucinated_ids(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")
    _ensure_user(db, "otheruser")

    db.db_save_document("doc_1", "testuser", "p1.pdf", "/x/p1.pdf", 12, {"title": "Transformer", "summary": "Self-attention architecture."})
    db.db_save_document("doc_2", "testuser", "p2.pdf", "/x/p2.pdf", 14, {"title": "FlashAttention", "summary": "IO-aware exact attention."})
    db.db_save_document("doc_3", "testuser", "p3.pdf", "/x/p3.pdf", 10, {"title": "Mamba", "summary": "Selective SSM."})
    db.db_save_document("doc_secret", "otheruser", "s.pdf", "/x/s.pdf", 5, {"title": "Secret"})

    ndjson_lines = [
        json.dumps({"op": "set_title", "title": "시퀀스 모델링 계보"}) + "\n",
        json.dumps({"op": "create_zone", "zone_id": "z1", "title": "1. 기준 모델", "color": "blue", "description": "표준 어텐션"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z1", "doc_id": "doc_1"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z1", "doc_id": "doc_secret"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z1", "doc_id": "doc_fake"}) + "\n",
        json.dumps({"op": "add_paper_note", "doc_id": "doc_1", "title": "Transformer 요약", "content": "### 핵심\nSelf-Attention 기반.", "tags": ["Baseline"]}) + "\n",
        json.dumps({"op": "create_zone", "zone_id": "z2", "title": "2. 효율화 기법", "color": "violet"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z2", "doc_id": "doc_2"}) + "\n",
        json.dumps({"op": "add_paper_note", "doc_id": "doc_2", "title": "FlashAttention 요약", "content": "### 핵심\nSRAM Tiling.", "tags": ["IO-Aware"]}) + "\n",
        json.dumps({
            "op": "connect_papers",
            "from_doc_id": "doc_1",
            "to_doc_id": "doc_2",
            "relation_type": "extends",
            "label": "HBM 병목 해결",
            "explanation": "표준 어텐션의 O(N^2) HBM 저장을 SRAM 블록 타일링으로 해결합니다.",
        }) + "\n",
        json.dumps({"op": "connect_papers", "from_doc_id": "doc_1", "to_doc_id": "doc_secret", "relation_type": "cites", "label": "Leaked"}) + "\n",
        json.dumps({"op": "add_matrix", "title": "비교표", "columns": ["논문", "기법"], "rows": [["Transformer", "Self-Attention"], ["FlashAttention", "Tiling"]]}) + "\n",
        json.dumps({"op": "add_synthesis", "title": "종합 인사이트", "content": "### 종합\n- 메모리와 연산 효율화 비교"}) + "\n",
    ]

    async def fake_stream_chat(system_prompt, history_messages, session_id=None, page_image_b64=None, config_group="chat"):
        assert config_group == "whiteboard"
        assert "doc_1" in system_prompt and "doc_2" in system_prompt and "doc_3" in system_prompt
        assert "doc_secret" not in system_prompt
        for line in ndjson_lines:
            yield line

    import services.llm_client as llm_client
    monkeypatch.setattr(llm_client, "stream_chat", fake_stream_chat)

    res = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "auto", "max_papers": 8, "language": "ko"},
    )
    assert res.status_code == 200
    events = _parse_sse_events(res.text)

    cmds = [e["command"] for e in events if e.get("type") == "command"]
    done = [e for e in events if e.get("type") == "done"]
    assert len(done) == 1
    assert done[0]["summary"]["used_fallback"] is False

    placed_ids = [c["doc_id"] for c in cmds if c["op"] == "add_paper"]
    # doc_secret and doc_fake blocked; omitted doc_3 auto-completed by safety net
    assert set(placed_ids) == {"doc_1", "doc_2", "doc_3"}
    assert "doc_secret" not in placed_ids
    assert "doc_fake" not in placed_ids

    notes = {c["doc_id"]: c for c in cmds if c["op"] == "add_paper_note"}
    assert "[[doc_1#p1|" in notes["doc_1"]["content"]
    assert "doc_3" in notes

    conns = [c for c in cmds if c["op"] == "connect_papers"]
    assert len(conns) == 1
    assert conns[0]["from_doc_id"] == "doc_1"
    assert conns[0]["to_doc_id"] == "doc_2"
    assert "SRAM 블록 타일링" in conns[0]["explanation"]

    assert any(c["op"] == "add_matrix" for c in cmds)
    assert any(c["op"] == "add_synthesis" for c in cmds)


def test_whiteboard_ai_auto_build_recovers_composite_json_and_graph_fallback(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")
    db.db_save_document("doc_r1", "testuser", "r1.pdf", "/x/r1.pdf", 8, {"title": "RAG Foundations", "categories": ["RAG"], "summary": "Retrieval augmented generation."})
    db.db_save_document("doc_r2", "testuser", "r2.pdf", "/x/r2.pdf", 9, {"title": "Self-RAG", "categories": ["RAG"], "summary": "Self-reflective retrieval."})

    import services.llm_client as llm_client

    # Case 1: Model ignores NDJSON and outputs a fenced composite JSON object
    composite = {
        "board_title": "RAG Study Map",
        "clusters": [
            {"zone_id": "z1", "title": "1. RAG Core", "color": "emerald", "doc_ids": ["doc_r1", "doc_r2"]},
        ],
        "paper_notes": [
            {"doc_id": "doc_r1", "title": "RAG", "content": "Dense retrieval + seq2seq."},
            {"doc_id": "doc_r2", "title": "Self-RAG", "content": "Reflection tokens for adaptive retrieval."},
        ],
        "relationships": [
            {"from_doc_id": "doc_r1", "to_doc_id": "doc_r2", "relation_type": "extends", "label": "Adds self-reflection", "explanation": "Self-RAG improves standard RAG with on-demand retrieval."},
        ],
    }

    async def fake_composite_stream(*args, **kwargs):
        yield "```json\n"
        yield json.dumps(composite)
        yield "\n```"

    monkeypatch.setattr(llm_client, "stream_chat", fake_composite_stream)
    res1 = test_client.post("/api/whiteboards/ai-auto-build", json={"doc_ids": ["doc_r1", "doc_r2"], "language": "en"})
    assert res1.status_code == 200
    events1 = _parse_sse_events(res1.text)
    cmds1 = [e["command"] for e in events1 if e.get("type") == "command"]
    assert any(c["op"] == "set_title" and c["title"] == "RAG Study Map" for c in cmds1)
    assert {c["doc_id"] for c in cmds1 if c["op"] == "add_paper"} == {"doc_r1", "doc_r2"}
    assert any(c["op"] == "connect_papers" and c["relation_type"] == "extends" for c in cmds1)

    # Case 2: LLM fails completely -> deterministic Research Graph fallback keeps board functional
    async def fake_failing_stream(*args, **kwargs):
        raise RuntimeError("LLM provider offline")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "stream_chat", fake_failing_stream)
    res2 = test_client.post("/api/whiteboards/ai-auto-build", json={"doc_ids": ["doc_r1", "doc_r2"], "language": "ko"})
    assert res2.status_code == 200
    events2 = _parse_sse_events(res2.text)
    assert any(e.get("type") == "warning" and e.get("code") == "llm_fallback_graph" for e in events2)
    cmds2 = [e["command"] for e in events2 if e.get("type") == "command"]
    assert {c["doc_id"] for c in cmds2 if c["op"] == "add_paper"} == {"doc_r1", "doc_r2"}
    assert any(c["op"] == "add_paper_note" for c in cmds2)
    assert any(c["op"] == "add_matrix" for c in cmds2)
    done2 = [e for e in events2 if e.get("type") == "done"]
    assert done2[0]["summary"]["used_fallback"] is True


def test_whiteboard_ai_auto_build_enforces_5_to_10_cap_and_board_scope(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")
    for idx in range(1, 13):
        db.db_save_document(
            f"doc_cap_{idx}",
            "testuser",
            f"p{idx}.pdf",
            f"/x/p{idx}.pdf",
            6,
            {"title": f"Paper {idx}", "categories": ["AI"]},
        )

    # Reject max_papers > 10 via Pydantic validation
    bad = test_client.post("/api/whiteboards/ai-auto-build", json={"max_papers": 15})
    assert bad.status_code == 422

    async def fake_empty_stream(*args, **kwargs):
        yield ""

    import services.llm_client as llm_client
    monkeypatch.setattr(llm_client, "stream_chat", fake_empty_stream)

    res = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "board", "existing_doc_ids": ["doc_cap_1", "doc_cap_2"], "expand_board_related": True, "max_papers": 6},
    )
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    placed = [e["command"]["doc_id"] for e in events if e.get("type") == "command" and e["command"]["op"] == "add_paper"]
    assert len(placed) <= 6
    assert "doc_cap_1" in placed
    assert "doc_cap_2" in placed


def test_whiteboard_ai_auto_build_filters_html_articles_validates_manual_and_clusters_by_category(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")

    db.db_save_document("doc_pdf_1", "testuser", "a.pdf", "/x/a.pdf", 8, {"title": "Vision A", "categories": ["CV"]}, content_kind="pdf")
    db.db_save_document("doc_pdf_2", "testuser", "b.pdf", "/x/b.pdf", 8, {"title": "Vision B", "categories": ["CV"]}, content_kind="pdf")
    db.db_save_document("doc_pdf_3", "testuser", "c.pdf", "/x/c.pdf", 8, {"title": "NLP A", "categories": ["NLP"]}, content_kind="pdf")
    db.db_save_document("doc_pdf_4", "testuser", "d.pdf", "/x/d.pdf", 8, {"title": "NLP B", "categories": ["NLP"]}, content_kind="pdf")
    db.db_save_document("doc_web_1", "testuser", "blog.json", "/x/blog.json", 1, {"title": "Blog Post"}, content_kind="html_article")

    # 1. Candidates exclude html_article
    cand = test_client.post("/api/whiteboards/ai-auto-build/candidates", json={"language": "en"})
    assert cand.status_code == 200
    cand_ids = {p["doc_id"] for p in cand.json()["papers"]}
    assert "doc_web_1" not in cand_ids
    assert cand_ids == {"doc_pdf_1", "doc_pdf_2", "doc_pdf_3", "doc_pdf_4"}

    # 2. Manual scope with empty doc_ids returns localized English 400
    bad_manual = test_client.post("/api/whiteboards/ai-auto-build", json={"scope": "manual", "doc_ids": [], "language": "en"})
    assert bad_manual.status_code == 400
    assert "Select at least one" in bad_manual.json()["detail"]

    # 3. Fallback with zero graph edges still groups by category into distinct zones
    async def fake_empty_stream(*args, **kwargs):
        yield ""

    import services.llm_client as llm_client
    monkeypatch.setattr(llm_client, "stream_chat", fake_empty_stream)

    res = test_client.post("/api/whiteboards/ai-auto-build", json={"scope": "auto", "max_papers": 8, "language": "en"})
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    cmds = [e["command"] for e in events if e.get("type") == "command"]
    zones = [c for c in cmds if c["op"] == "create_zone"]
    placed = {c["doc_id"] for c in cmds if c["op"] == "add_paper"}
    assert "doc_web_1" not in placed
    assert placed == {"doc_pdf_1", "doc_pdf_2", "doc_pdf_3", "doc_pdf_4"}
    assert len(zones) >= 2


def test_whiteboard_ai_auto_build_seed_paper_discovery_and_hub_connections(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")

    db.db_save_document(
        "doc_seed", "testuser", "seed.pdf", "/x/seed.pdf", 12,
        {"title": "Attention Is All You Need", "categories": ["NLP"], "summary": "Transformer self-attention architecture for sequence transduction."},
    )
    db.db_save_document(
        "doc_cite", "testuser", "cite.pdf", "/x/cite.pdf", 14,
        {"title": "FlashAttention", "categories": ["NLP"], "summary": "IO-aware exact attention with SRAM tiling."},
    )
    db.db_save_document(
        "doc_concept", "testuser", "concept.pdf", "/x/concept.pdf", 11,
        {"title": "Linear Transformer", "categories": ["NLP"], "summary": "Kernel-based linear attention approximation."},
    )
    db.db_save_document(
        "doc_tfidf", "testuser", "tfidf.pdf", "/x/tfidf.pdf", 10,
        {"title": "Sparse Self-Attention Transduction", "categories": ["Systems"], "summary": "Sparse transformer architecture reducing self-attention memory."},
    )
    db.db_save_document(
        "doc_unrelated", "testuser", "bio.pdf", "/x/bio.pdf", 9,
        {"title": "CRISPR Genome Editing in Maize", "categories": ["Biology"], "summary": "Agricultural gene modification protocol."},
    )

    with db.get_db() as conn:
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO paper_edges (doc_id_a, doc_id_b, edge_type, detail, created_at) VALUES (?, ?, ?, ?, ?)",
            ("doc_cite", "doc_seed", "citation", json.dumps({"label": "Extends attention"}), now),
        )
        cur = conn.execute(
            "INSERT INTO concepts (name, normalized_name, kind, created_at) VALUES (?, ?, ?, ?)",
            ("Self-Attention", "self-attention", "method", now),
        )
        cid = cur.lastrowid
        conn.execute("INSERT INTO paper_concepts (doc_id, concept_id, created_at) VALUES (?, ?, ?)", ("doc_seed", cid, now))
        conn.execute("INSERT INTO paper_concepts (doc_id, concept_id, created_at) VALUES (?, ?, ?)", ("doc_concept", cid, now))
        conn.commit()

    # 1. Candidates endpoint returns ranked seed_related papers excluding unrelated biology paper
    cand = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "doc_seed", "max_papers": 8, "language": "ko"},
    )
    assert cand.status_code == 200
    seed_related = cand.json()["seed_related"]
    assert seed_related["seed_doc_id"] == "doc_seed"
    rel_ids = [r["doc_id"] for r in seed_related["related_papers"]]
    assert rel_ids[0] == "doc_cite"
    assert "doc_concept" in rel_ids
    assert "doc_tfidf" in rel_ids
    assert "doc_unrelated" not in rel_ids

    # 2. Missing / unknown seed_doc_id returns 400 / 404
    assert test_client.post("/api/whiteboards/ai-auto-build", json={"scope": "seed", "language": "en"}).status_code == 400
    assert test_client.post("/api/whiteboards/ai-auto-build", json={"scope": "seed", "seed_doc_id": "no_such", "language": "en"}).status_code == 404

    # 3. Seed streaming guarantees every related paper gets linked to doc_seed even if LLM omits one link
    ndjson = [
        json.dumps({"op": "set_title", "title": "Transformer 중심 연관 맵"}) + "\n",
        json.dumps({"op": "create_zone", "zone_id": "z1", "title": "1. 기준 논문", "color": "blue"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z1", "doc_id": "doc_seed"}) + "\n",
        json.dumps({"op": "create_zone", "zone_id": "z2", "title": "2. 효율화 후속 연구", "color": "violet"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z2", "doc_id": "doc_cite"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z2", "doc_id": "doc_concept"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z2", "doc_id": "doc_tfidf"}) + "\n",
        # LLM only connects doc_cite -> doc_seed; safety net must connect doc_concept and doc_tfidf too
        json.dumps({"op": "connect_papers", "from_doc_id": "doc_cite", "to_doc_id": "doc_seed", "relation_type": "extends", "label": "IO-Aware", "explanation": "Solves HBM bottleneck."}) + "\n",
    ]

    async def fake_seed_stream(system_prompt, history_messages, session_id=None, page_image_b64=None):
        assert "[ANCHOR / SEED PAPER]" in system_prompt
        for line in ndjson:
            yield line

    import services.llm_client as llm_client
    monkeypatch.setattr(llm_client, "stream_chat", fake_seed_stream)

    res = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "seed", "seed_doc_id": "doc_seed", "max_papers": 5, "language": "ko"},
    )
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    cmds = [e["command"] for e in events if e.get("type") == "command"]
    conns = [c for c in cmds if c["op"] == "connect_papers"]
    connected_to_seed = {
        (c["to_doc_id"] if c["from_doc_id"] == "doc_seed" else c["from_doc_id"])
        for c in conns
        if "doc_seed" in (c["from_doc_id"], c["to_doc_id"])
    }
    assert {"doc_cite", "doc_concept", "doc_tfidf"}.issubset(connected_to_seed)

    # 4. Seed fallback when LLM fails still builds anchor zone + related zones + hub connectors
    async def fake_fail(*args, **kwargs):
        raise RuntimeError("offline")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "stream_chat", fake_fail)
    res_fb = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "seed", "seed_doc_id": "doc_seed", "max_papers": 5, "language": "ko"},
    )
    assert res_fb.status_code == 200
    fb_cmds = [e["command"] for e in _parse_sse_events(res_fb.text) if e.get("type") == "command"]
    fb_zones = [c for c in fb_cmds if c["op"] == "create_zone"]
    fb_conns = [c for c in fb_cmds if c["op"] == "connect_papers"]
    assert fb_zones[0]["title"].startswith("1. 기준 논문")
    assert len(fb_conns) == 3

    # 5. Skeleton mode never calls the LLM: zones + papers + connectors only
    monkeypatch.setattr(llm_client, "stream_chat", fake_fail)  # would warn if called
    res_sk = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "seed", "seed_doc_id": "doc_seed", "max_papers": 5, "language": "ko", "skeleton": True},
    )
    assert res_sk.status_code == 200
    sk_events = _parse_sse_events(res_sk.text)
    assert not any(e.get("type") == "warning" for e in sk_events)
    sk_ops = {e["command"]["op"] for e in sk_events if e.get("type") == "command"}
    assert sk_ops <= {"set_title", "create_zone", "add_paper", "connect_papers"}
    assert "connect_papers" in sk_ops
    assert [e for e in sk_events if e.get("type") == "done"][0]["summary"]["skeleton"] is True

    # 6. Fill mode: connectors already on the board are handed to the LLM
    seen_prompts = []

    async def fake_fill_stream(system_prompt, history_messages, session_id=None, page_image_b64=None, config_group="chat"):
        seen_prompts.append(system_prompt)
        yield json.dumps({"op": "connect_papers", "from_doc_id": "doc_seed", "to_doc_id": "doc_tfidf", "relation_type": "compares", "label": "Sparse", "explanation": "x"}) + "\n"

    monkeypatch.setattr(llm_client, "stream_chat", fake_fill_stream)
    res_fill = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={
            "scope": "board",
            "existing_doc_ids": ["doc_seed", "doc_tfidf"],
            "expand_board_related": False,
            "language": "ko",
            "board_links": [{"from_doc_id": "doc_seed", "to_doc_id": "doc_tfidf", "label": "관련"}],
        },
    )
    assert res_fill.status_code == 200
    assert "[Connections Already Drawn On The Board]" in seen_prompts[0]
    assert "doc_seed -> doc_tfidf (current label: 관련)" in seen_prompts[0]


def test_whiteboard_ai_auto_build_external_recommendations_verify_links_and_dedup(test_client, isolated_dirs, monkeypatch):
    """Opt-in external recommendations verify arXiv URLs via OpenAlex, dedupe library titles, and enforce opt-in."""
    db = isolated_dirs["db"]
    _ensure_user(db, "testuser")
    db.db_save_document(
        "doc_1", "testuser", "doc_1.pdf", "/x/doc_1.pdf", 12,
        {"title": "Attention Is All You Need", "categories": ["NLP"], "summary": "Transformer self-attention architecture."},
    )
    db.db_save_document(
        "doc_2", "testuser", "doc_2.pdf", "/x/doc_2.pdf", 14,
        {"title": "FlashAttention: Fast and Memory-Efficient Exact Attention", "categories": ["Systems"], "summary": "IO-aware exact attention with SRAM tiling."},
    )

    ndjson = [
        json.dumps({"op": "set_title", "title": "어텐션 & 외부 추천 보드"}) + "\n",
        json.dumps({"op": "create_zone", "zone_id": "z1", "title": "1. 보유 논문", "color": "blue"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z1", "doc_id": "doc_1"}) + "\n",
        json.dumps({"op": "add_paper", "zone_id": "z1", "doc_id": "doc_2"}) + "\n",
        # Valid external recommendation #1 (verified arXiv hit)
        json.dumps({
            "op": "add_external_paper",
            "ext_id": "ext_1",
            "title": "FlashAttention-2: Faster Attention with Better Parallelism and Work Partitioning",
            "authors": "Tri Dao",
            "year": "2023",
            "summary": "### 추천 이유\nFlashAttention의 시퀀스 병렬화와 GPU 점유율을 개선한 후속 논문입니다.",
            "tags": ["attention", "gpu"],
        }) + "\n",
        # Duplicate of library paper doc_2 -> MUST be filtered out
        json.dumps({
            "op": "add_external_paper",
            "ext_id": "ext_dup",
            "title": "FlashAttention: Fast and Memory-Efficient Exact Attention",
            "authors": "Tri Dao et al.",
            "year": "2022",
            "summary": "Duplicate of an already-owned paper.",
        }) + "\n",
        # Valid external recommendation #2 (no OpenAlex hit -> safe search link fallback)
        json.dumps({
            "op": "add_external_paper",
            "ext_id": "ext_2",
            "title": "Ring Attention with Blockwise Transformers for Near-Infinite Context",
            "authors": "Hao Liu et al.",
            "year": "2023",
            "summary": "### 추천 이유\n다중 디바이스로 초장문 컨텍스트를 분산 처리하는 확장 연구입니다.",
        }) + "\n",
        json.dumps({
            "op": "connect_papers",
            "from_doc_id": "doc_2",
            "to_doc_id": "ext_1",
            "relation_type": "extends",
            "label": "병렬화 확장",
            "explanation": "시퀀스 차원 병렬화를 개선한 직접 후속 논문입니다.",
        }) + "\n",
        json.dumps({
            "op": "connect_papers",
            "from_doc_id": "doc_1",
            "to_doc_id": "ext_2",
            "relation_type": "extends",
            "label": "초장문 확장",
            "explanation": "분산 블록 단위 어텐션으로 확장합니다.",
        }) + "\n",
    ]

    async def fake_stream(system_prompt, history_messages, session_id=None, page_image_b64=None, config_group="chat"):
        assert config_group == "whiteboard"
        for line in ndjson:
            yield line

    async def fake_resolve_reference(query_text: str):
        if "FlashAttention-2" in query_text:
            return {
                "title": "FlashAttention-2: Faster Attention with Better Parallelism and Work Partitioning",
                "url": "https://arxiv.org/abs/2307.08691",
                "year": 2023,
            }
        return None

    import services.llm_client as llm_client
    import services.reference_linker as reference_linker

    monkeypatch.setattr(llm_client, "stream_chat", fake_stream)
    monkeypatch.setattr(reference_linker, "resolve_reference", fake_resolve_reference)

    # 1. Default (opt-out): external paper commands & connectors to ext_* must be strictly blocked
    res_off = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "auto", "max_papers": 5, "language": "ko"},
    )
    assert res_off.status_code == 200
    events_off = _parse_sse_events(res_off.text)
    cmds_off = [e["command"] for e in events_off if e.get("type") == "command"]
    assert [c for c in cmds_off if c["op"] == "add_external_paper"] == []
    assert [c for c in cmds_off if c["op"] == "connect_papers"] == []

    # 2. Opt-in enabled: verified arXiv URL, fallback search link, library dedup, and external connectors
    res_on = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={
            "scope": "auto",
            "max_papers": 5,
            "include_external_recommendations": True,
            "language": "ko",
        },
    )
    assert res_on.status_code == 200
    events_on = _parse_sse_events(res_on.text)
    cmds_on = [e["command"] for e in events_on if e.get("type") == "command"]
    ext_cmds = [c for c in cmds_on if c["op"] == "add_external_paper"]
    assert len(ext_cmds) == 2

    ext1 = next(c for c in ext_cmds if c["ext_id"] == "ext_1")
    assert ext1["url_verified"] is True
    assert ext1["url"] == "https://arxiv.org/abs/2307.08691"
    assert "https://arxiv.org/abs/2307.08691" in ext1["content"]
    assert "arXiv" in ext1["tags"]
    assert ext1["zone_id"] == "z_external_rec"

    ext2 = next(c for c in ext_cmds if c["ext_id"] == "ext_2")
    assert ext2["url_verified"] is False
    assert "arxiv.org/search/" in ext2["url"]
    assert "scholar.google.com/scholar" in ext2["content"]

    conn_cmds = [c for c in cmds_on if c["op"] == "connect_papers"]
    assert len(conn_cmds) == 2
    assert {(c["from_doc_id"], c["to_doc_id"]) for c in conn_cmds} == {("doc_2", "ext_1"), ("doc_1", "ext_2")}

    done_evt = next(e for e in events_on if e.get("type") == "done")
    assert done_evt["summary"]["external_papers"] == 2

    # 3. Seed mode completeness safety net connects unlinked external recommendations to anchor paper
    async def fake_seed_ext_stream(system_prompt, history_messages, session_id=None, page_image_b64=None, config_group="chat"):
        assert config_group == "whiteboard"
        assert "add_external_paper" in system_prompt
        for obj in [
            {"op": "create_zone", "zone_id": "z1", "title": "1. 기준 논문", "color": "blue"},
            {"op": "add_paper", "zone_id": "z1", "doc_id": "doc_1"},
            {"op": "add_external_paper", "ext_id": "ext_1", "title": "FlashAttention-2: Faster Attention", "summary": "Extends attention."},
        ]:
            yield json.dumps(obj) + "\n"

    monkeypatch.setattr(llm_client, "stream_chat", fake_seed_ext_stream)
    res_seed = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={
            "scope": "seed",
            "seed_doc_id": "doc_1",
            "max_papers": 5,
            "include_external_recommendations": True,
            "language": "ko",
        },
    )
    assert res_seed.status_code == 200
    seed_cmds = [e["command"] for e in _parse_sse_events(res_seed.text) if e.get("type") == "command"]
    seed_conns = [c for c in seed_cmds if c["op"] == "connect_papers"]
    assert any(
        {c["from_doc_id"], c["to_doc_id"]} == {"doc_1", "ext_1"}
        for c in seed_conns
    )


def test_whiteboard_preview_skips_unplaceable_shapes_and_caps_count():
    from services.whiteboards import PREVIEW_MAX_SHAPES, preview_shapes

    state = {
        "frames": {"f": {"x": 0, "y": 0, "w": 400, "h": 300}},
        "items": {
            "nan": {"type": "sticky", "x": float("nan"), "y": 0},
            "flat": {"type": "text", "x": 0, "y": 0, "w": -5, "h": 10},
            "nox": {"type": "sticky", "y": 0},
            "ok": {"type": "sticky", "x": 1.4, "y": 2.6, "w": 50, "h": 40},
        },
    }
    assert preview_shapes(state) == [["frame", 0, 0, 400, 300], ["sticky", 1, 3, 50, 40]]

    many = {"items": {str(i): {"type": "sticky", "x": i, "y": 0} for i in range(PREVIEW_MAX_SHAPES + 50)}}
    assert len(preview_shapes(many)) == PREVIEW_MAX_SHAPES
