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

    # List reflects summary
    listed = test_client.get("/api/whiteboards")
    assert listed.status_code == 200
    assert len(listed.json()["whiteboards"]) == 1
    assert listed.json()["whiteboards"][0]["id"] == board_id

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
    db.db_save_document("doc_a", "testuser", "a.pdf", "/x/a.pdf", 4, {"title": "Paper A", "categories": ["LLM"]})
    db.db_save_document("doc_b", "testuser", "b.pdf", "/x/b.pdf", 5, {"title": "Paper B", "categories": ["LLM"]})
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
    assert "shared_concepts" in sources
    assert "shared_category" in sources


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

    async def fake_stream_chat(system_prompt, history_messages, session_id=None, page_image_b64=None):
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
