import json
import uuid
import pytest
from services import db, data_transfer, document_tasks, library_sync, processing_policy, rate_limiter


def test_paper2code_crud_and_cascade_delete(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "test.db"))
    db.init_db()
    assert db.create_user("alice", "hash") is True
    db.db_save_document("doc1", "alice", "paper.pdf", str(tmp_path / "p.pdf"), 5, {})
    db.db_save_document("doc2", "alice", "paper2.pdf", str(tmp_path / "p2.pdf"), 3, {})

    elig = db.db_upsert_paper2code_eligibility(
        "doc1",
        content_revision=1,
        status="ready",
        eligible=True,
        domain_category="cs_sw",
        reason="Has algorithm",
        suggested_language="python",
        suggested_framework="PyTorch",
        prose_language="ko",
        detected_repos=["https://github.com/org/repo"],
    )
    assert elig["eligible"] is True
    assert elig["suggested_language"] == "python"
    assert elig["detected_repos"] == ["https://github.com/org/repo"]

    proj = db.db_upsert_paper2code_project(
        "doc1",
        content_revision=1,
        status="ready",
        source_type="official_github",
        repo_url="https://github.com/org/repo",
        repo_branch="main",
        repo_verified=True,
        language="python",
        framework="PyTorch",
        prose_language="ko",
        provider="openai",
        model="gpt-6.2-astra",
        effort="high",
        overview_summary="Overview",
    )
    assert proj["effort"] == "high"
    assert proj["repo_verified"] is True

    concepts = db.db_replace_paper2code_concepts(
        "doc1",
        [{
            "id": "p2c_c1",
            "position": 0,
            "title": "Attention",
            "summary": "Core",
            "paper_section": "3.2",
            "paper_page_num": 4,
            "paper_equations": ["Eq. 1"],
            "original_code": "def attn(q, k, v):\n    return q",
            "key_lines": [1, 2],
            "verification_status": "verified",
            "verification_notes": [],
        }],
    )
    assert len(concepts) == 1
    assert concepts[0]["user_code"] is None
    assert concepts[0]["paper_equations"] == ["Eq. 1"]

    updated = db.db_update_paper2code_concept_code("doc1", "p2c_c1", "def attn(q, k, v):\n    return v")
    assert updated["user_code"].endswith("return v")
    reset = db.db_update_paper2code_concept_code("doc1", "p2c_c1", None)
    assert reset["user_code"] is None

    comment = db.db_create_paper2code_comment("doc1", "concept", "p2c_c1", 1, 2, "Why scale?")
    assert comment["p2c_concept_id"] == "p2c_c1"
    db.db_save_paper2code_chat(
        "doc1",
        "user",
        "Explain line 1",
        code_ref={"concept_id": "p2c_c1", "line_start": 1, "line_end": 1},
    )
    assert len(db.db_list_paper2code_chats("doc1")) == 1

    # Cascade delete via PRAGMA foreign_keys = ON clears every Paper2Code row cleanly
    with db.get_db() as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("DELETE FROM documents WHERE id = ?", ("doc1",))
        conn.commit()
    assert db.db_get_paper2code_eligibility("doc1") is None
    assert db.db_get_paper2code_project("doc1") is None
    assert db.db_list_paper2code_concepts("doc1") == []
    assert db.db_list_paper2code_comments("doc1") == []
    assert db.db_list_paper2code_chats("doc1") == []

    # Explicit db_delete_document without PRAGMA foreign_keys also cleans all Paper2Code rows
    db.db_upsert_paper2code_eligibility("doc2", status="ready", eligible=True)
    db.db_upsert_paper2code_project("doc2", status="ready", language="python")
    db.db_replace_paper2code_concepts("doc2", [{"id": "p2c_c2", "position": 0, "title": "B", "original_code": "pass"}])
    db.db_create_paper2code_comment("doc2", "concept", "p2c_c2", 1, 1, "Note")
    db.db_save_paper2code_chat("doc2", "assistant", "Answer", evidence_verification={"verified": True})
    assert db.db_delete_document("doc2") is True
    assert db.db_get_paper2code_eligibility("doc2") is None
    assert db.db_get_paper2code_project("doc2") is None
    assert db.db_list_paper2code_concepts("doc2") == []
    assert db.db_list_paper2code_comments("doc2") == []
    assert db.db_list_paper2code_chats("doc2") == []


def test_paper2code_partial_upsert_and_crud_helpers(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "partial.db"))
    db.init_db()
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "paper.pdf", str(tmp_path / "p.pdf"), 5, {})

    # New eligibility row gets sensible defaults + partial updates keep untouched columns intact
    elig1 = db.db_upsert_paper2code_eligibility(
        "doc1",
        status="ready",
        eligible=True,
        domain_category="cs_sw",
        reason="Algorithm 1",
        suggested_language="rust",
        detected_repos=["https://github.com/a/b"],
    )
    assert elig1["suggested_language"] == "rust"
    assert elig1["prose_language"] == "ko"
    assert elig1["detected_repos"] == ["https://github.com/a/b"]

    elig2 = db.db_upsert_paper2code_eligibility("doc1", prose_language="en", error=None)
    assert elig2["status"] == "ready"
    assert elig2["eligible"] is True
    assert elig2["domain_category"] == "cs_sw"
    assert elig2["suggested_language"] == "rust"
    assert elig2["detected_repos"] == ["https://github.com/a/b"]
    assert elig2["prose_language"] == "en"

    # New project row gets sensible defaults + partial updates preserve untouched fields
    proj1 = db.db_upsert_paper2code_project(
        "doc1",
        status="generating",
        active_task_id="task-1",
        language="python",
        framework="JAX",
        overview_summary="Original summary",
        full_example_code="print('hi')",
        verification_summary={"verified": 1},
    )
    assert proj1["source_type"] == "ai_generated"
    assert proj1["repo_files"] == []
    assert proj1["verification_summary"] == {"verified": 1}

    proj2 = db.db_upsert_paper2code_project(
        "doc1",
        status="ready",
        active_task_id=None,
        repo_verified=True,
        repo_files=[{"path": "model.py", "bytes": 120}],
    )
    assert proj2["status"] == "ready"
    assert proj2["active_task_id"] is None
    assert proj2["language"] == "python"
    assert proj2["framework"] == "JAX"
    assert proj2["overview_summary"] == "Original summary"
    assert proj2["full_example_code"] == "print('hi')"
    assert proj2["verification_summary"] == {"verified": 1}
    assert proj2["repo_verified"] is True
    assert proj2["repo_files"] == [{"path": "model.py", "bytes": 120}]

    # Full example code update & reset
    fe = db.db_update_paper2code_full_example_code("doc1", "print('edited')")
    assert fe["full_example_user_code"] == "print('edited')"
    fe_reset = db.db_update_paper2code_full_example_code("doc1", None)
    assert fe_reset["full_example_user_code"] is None
    assert db.db_update_paper2code_full_example_code("missing", "x") is None

    # Concepts ordering, update, missing concept return None
    db.db_replace_paper2code_concepts(
        "doc1",
        [
            {"id": "c_b", "position": 1, "title": "Second", "original_code": "b = 2"},
            {"id": "c_a", "position": 0, "title": "First", "original_code": "a = 1"},
        ],
    )
    listed = db.db_list_paper2code_concepts("doc1")
    assert [c["id"] for c in listed] == ["c_a", "c_b"]
    assert db.db_update_paper2code_concept_code("doc1", "missing", "x") is None

    # Comments CRUD (concept + full_example)
    cmt1 = db.db_create_paper2code_comment("doc1", "concept", "c_a", 1, 2, "Initial")
    cmt2 = db.db_create_paper2code_comment("doc1", "full_example", None, 3, 5, "Example note")
    assert cmt2["p2c_concept_id"] is None
    cmt1_upd = db.db_update_paper2code_comment("doc1", cmt1["id"], content="Edited")
    assert cmt1_upd["content"] == "Edited"
    assert cmt1_upd["line_start"] == 1 and cmt1_upd["line_end"] == 2
    cmt1_lines = db.db_update_paper2code_comment("doc1", cmt1["id"], line_start=2, line_end=4)
    assert cmt1_lines["content"] == "Edited"
    assert cmt1_lines["line_start"] == 2 and cmt1_lines["line_end"] == 4
    assert db.db_update_paper2code_comment("doc1", "missing", content="x") is None
    assert len(db.db_list_paper2code_comments("doc1")) == 2
    assert db.db_delete_paper2code_comment("doc1", cmt1["id"]) is True
    assert db.db_delete_paper2code_comment("doc1", cmt1["id"]) is False
    assert [c["id"] for c in db.db_list_paper2code_comments("doc1")] == [cmt2["id"]]

    # Chats CRUD
    db.db_save_paper2code_chat("doc1", "user", "Q1", code_ref={"concept_id": "c_a", "line_start": 1, "line_end": 1})
    db.db_save_paper2code_chat("doc1", "assistant", "A1", evidence_verification={"status": "verified"})
    chats = db.db_list_paper2code_chats("doc1")
    assert len(chats) == 2
    assert chats[0]["code_ref"] == {"concept_id": "c_a", "line_start": 1, "line_end": 1}
    assert chats[1]["evidence_verification"] == {"status": "verified"}
    assert db.db_clear_paper2code_chats("doc1") == 2
    assert db.db_list_paper2code_chats("doc1") == []

    # Stale project recovery
    db.db_save_document("doc_gen", "alice", "g.pdf", str(tmp_path / "g.pdf"), 1, {})
    db.db_upsert_paper2code_project("doc_gen", status="generating", active_task_id="t_stale")
    assert db.db_recover_stale_paper2code_projects() == 1
    recovered = db.db_get_paper2code_project("doc_gen")
    assert recovered["status"] == "failed"
    assert recovered["error"] == "interrupted_by_restart"
    assert recovered["active_task_id"] is None
    assert db.db_get_paper2code_project("doc1")["status"] == "ready"


def test_paper2code_data_transfer_roundtrip_remaps_concept_fk(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "src.db"))
    monkeypatch.setattr("services.library.LIBRARY_DIR", str(tmp_path / "lib"))
    monkeypatch.setattr("services.library.UPLOAD_DIR", str(tmp_path / "up"))
    monkeypatch.setattr("services.cache.CACHE_DIR", str(tmp_path / "cache"))
    (tmp_path / "up").mkdir()
    (tmp_path / "cache").mkdir()
    db.init_db()
    db.create_user("alice", "hash")
    pdf = tmp_path / "lib" / "doc1" / "document.pdf"
    pdf.parent.mkdir(parents=True)
    pdf.write_bytes(b"%PDF-1.4\n%%EOF")
    db.db_save_document("doc1", "alice", "paper.pdf", str(pdf), 1, {})

    # Also seed a Research Graph concept to verify p2c_concept_id never collides with concepts.id
    rg_concept_id = db.db_upsert_concept("Transformer", "transformer", "architecture")
    db.db_link_paper_concept("doc1", rg_concept_id)

    db.db_upsert_paper2code_eligibility("doc1", status="ready", eligible=True, domain_category="cs_sw")
    db.db_upsert_paper2code_project("doc1", status="generating", active_task_id="t_active", language="python", overview_summary="ok")
    db.db_replace_paper2code_concepts("doc1", [{"id": "old_c1", "position": 0, "title": "C1", "original_code": "x = 1"}])
    db.db_create_paper2code_comment("doc1", "concept", "old_c1", 1, 1, "Note")
    db.db_create_paper2code_comment("doc1", "full_example", None, 2, 3, "Example note")
    db.db_save_paper2code_chat(
        "doc1",
        "user",
        "Hi",
        code_ref={"concept_id": "old_c1", "p2c_concept_id": "old_c1", "line_start": 1, "line_end": 1},
    )

    archive_path = tmp_path / "backup.zip"
    data_transfer.export_archive("alice", {}, archive_path)
    result = data_transfer.import_archive("alice", archive_path)
    new_doc_id = result["id_map"]["doc1"]

    imported_elig = db.db_get_paper2code_eligibility(new_doc_id)
    assert imported_elig is not None and imported_elig["eligible"] is True

    imported_proj = db.db_get_paper2code_project(new_doc_id)
    assert imported_proj["status"] == "failed"
    assert imported_proj["active_task_id"] is None

    imported_concepts = db.db_list_paper2code_concepts(new_doc_id)
    imported_comments = db.db_list_paper2code_comments(new_doc_id)
    assert len(imported_concepts) == 1
    assert imported_concepts[0]["id"] != "old_c1"
    concept_comments = [c for c in imported_comments if c["target_type"] == "concept"]
    example_comments = [c for c in imported_comments if c["target_type"] == "full_example"]
    assert len(concept_comments) == 1
    assert concept_comments[0]["p2c_concept_id"] == imported_concepts[0]["id"]
    assert len(example_comments) == 1
    assert example_comments[0]["p2c_concept_id"] is None
    imported_chats = db.db_list_paper2code_chats(new_doc_id)
    assert len(imported_chats) == 1
    assert imported_chats[0]["code_ref"] == {
        "concept_id": imported_concepts[0]["id"],
        "p2c_concept_id": imported_concepts[0]["id"],
        "line_start": 1,
        "line_end": 1,
    }


def test_paper2code_library_sync_canonical_and_offline(tmp_path, monkeypatch):
    for table in (
        "paper2code_eligibility",
        "paper2code_projects",
        "paper2code_concepts",
        "paper2code_comments",
        "paper2code_chats",
    ):
        assert table not in library_sync.OFFLINE_USER_TABLES

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "sync.db"))
    monkeypatch.setattr("services.library.LIBRARY_DIR", str(tmp_path / "lib"))
    monkeypatch.setattr("services.library.UPLOAD_DIR", str(tmp_path / "up"))
    monkeypatch.setattr("services.cache.CACHE_DIR", str(tmp_path / "cache"))
    (tmp_path / "up").mkdir()
    (tmp_path / "cache").mkdir()
    db.init_db()
    db.create_user("alice", "hash")
    db.create_user("bob", "hash")
    pdf = tmp_path / "lib" / "doc_sync" / "document.pdf"
    pdf.parent.mkdir(parents=True)
    pdf.write_bytes(b"%PDF-1.4\n%%EOF")
    db.db_save_document("doc_sync", "alice", "sync.pdf", str(pdf), 1, {})

    db.db_upsert_paper2code_eligibility("doc_sync", status="ready", eligible=True)
    db.db_upsert_paper2code_project("doc_sync", status="ready", language="python", overview_summary="Sync")
    db.db_replace_paper2code_concepts("doc_sync", [{"id": "sync_c1", "position": 0, "title": "C1", "original_code": "x = 1"}])
    db.db_create_paper2code_comment("doc_sync", "concept", "sync_c1", 1, 1, "Sync comment")
    db.db_save_paper2code_chat(
        "doc_sync",
        "user",
        "Sync chat",
        code_ref={"concept_id": "sync_c1", "p2c_concept_id": "sync_c1", "line_start": 1, "line_end": 1},
    )

    alice_zip = tmp_path / "alice.zip"
    bob_zip = tmp_path / "bob.zip"
    alice_snap = library_sync.export_snapshot("alice", alice_zip)
    bob_snap = library_sync.export_snapshot("bob", bob_zip)
    wire_concept_id = alice_snap["tables"]["paper2code_concepts"][0]["id"]
    assert wire_concept_id != "sync_c1"
    assert json.loads(alice_snap["tables"]["paper2code_chats"][0]["code_ref_json"])["concept_id"] == wire_concept_id
    assert json.loads(alice_snap["tables"]["paper2code_chats"][0]["code_ref_json"])["p2c_concept_id"] == wire_concept_id
    merged = library_sync.merge_snapshots(None, alice_snap, bob_snap)
    merged["sync"]["revision"] = uuid.uuid4().hex
    merged_zip = tmp_path / "merged.zip"
    library_sync.write_snapshot(merged, [alice_zip, bob_zip], merged_zip)
    res = library_sync.apply_snapshot(
        "bob", merged_zip, library_sync.raw_fingerprint("bob"), peer=alice_snap["sync"]["account"], checkpoint=merged
    )
    assert res["documents"] == 1
    bob_docs = db.db_list_documents("bob")
    assert len(bob_docs) == 1
    bob_doc_id = bob_docs[0]["id"]
    assert db.db_get_paper2code_eligibility(bob_doc_id)["eligible"] is True
    assert db.db_get_paper2code_project(bob_doc_id)["overview_summary"] == "Sync"
    bob_concepts = db.db_list_paper2code_concepts(bob_doc_id)
    bob_comments = db.db_list_paper2code_comments(bob_doc_id)
    assert len(bob_concepts) == 1
    assert bob_comments[0]["p2c_concept_id"] == bob_concepts[0]["id"]
    bob_chats = db.db_list_paper2code_chats(bob_doc_id)
    assert len(bob_chats) == 1
    assert bob_chats[0]["code_ref"] == {
        "concept_id": bob_concepts[0]["id"],
        "p2c_concept_id": bob_concepts[0]["id"],
        "line_start": 1,
        "line_end": 1,
    }

    # Re-export matches merged canonical fingerprint (no duplicate/unstable IDs)
    after_snap = library_sync.export_snapshot("bob", tmp_path / "bob_after.zip")
    assert library_sync.fingerprint(after_snap) == library_sync.fingerprint(merged)

    # Offline merge treats all paper2code_* tables as server-owned
    offline_local = json.loads(json.dumps(after_snap))
    offline_local["tables"]["paper2code_projects"] = []
    offline_merged = library_sync.offline_merge(after_snap, offline_local, after_snap)
    assert len(offline_merged["tables"]["paper2code_projects"]) == 1


def test_task_kinds_policies_and_rate_limit(monkeypatch):
    assert {"paper2code_eligibility", "paper2code_generate", "paper2code_full_example"} <= document_tasks.TASK_KINDS
    assert "paper2code" in rate_limiter.DEFAULT_RATE_POLICIES
    assert rate_limiter.DEFAULT_RATE_POLICIES["paper2code"] == (20, 60.0)

    monkeypatch.setattr("config.get_analysis_provider", lambda: "claude")
    assert processing_policy.provider_for_operation("paper2code") == "claude"
    disclosure = processing_policy.processing_disclosure("openai", "paper2code")
    assert disclosure["transfer_items"] == ["document_text", "document_metadata", "code_snippets"]

    with pytest.raises(Exception) as exc:
        processing_policy.ensure_processing_allowed(
            {"id": "d1", "processing_policy": "local_only", "classification_status": "confirmed"},
            "paper2code",
            provider="openai",
        )
    assert getattr(exc.value, "status_code", None) == 409


def test_github_token_config_and_settings_endpoints(tmp_path, monkeypatch, test_client):
    import config as cfg
    import routers.auth as auth_router

    monkeypatch.setenv("EASYPAPER_CONFIG_DIR", str(tmp_path))
    monkeypatch.setattr(cfg, "OLLAMA_HOST", "http://localhost:11434")
    monkeypatch.setattr(cfg, "TRANS_PROVIDER", "ollama")
    monkeypatch.setattr(cfg, "TRANS_MODEL", "m")
    monkeypatch.setattr(cfg, "CHAT_PROVIDER", "ollama")
    monkeypatch.setattr(cfg, "CHAT_MODEL", "m")
    monkeypatch.setattr(cfg, "DEFAULT_AI_PROVIDER", "")
    monkeypatch.setattr(cfg, "DEFAULT_AI_MODEL", "")
    monkeypatch.setattr(cfg, "ANALYSIS_PROVIDER", "")
    monkeypatch.setattr(cfg, "ANALYSIS_MODEL", "")
    monkeypatch.setattr(cfg, "LIBRARY_PROVIDER", "")
    monkeypatch.setattr(cfg, "LIBRARY_MODEL", "")
    monkeypatch.setattr(cfg, "OPENAI_API_KEY", "")
    monkeypatch.setattr(cfg, "GEMINI_API_KEY", "")
    monkeypatch.setattr(cfg, "CLAUDE_API_KEY", "")
    monkeypatch.setattr(cfg, "GITHUB_TOKEN", "")
    monkeypatch.setattr(cfg, "OPENALEX_MAILTO", "")
    monkeypatch.setattr(cfg, "PDF_PARSER_ENGINE", "pymupdf")
    monkeypatch.setattr(cfg, "TRANS_SERVER_ID", "")

    async def healthy():
        return {"available_models": []}

    monkeypatch.setattr(auth_router, "check_ollama_health", healthy)
    monkeypatch.setattr(auth_router.venv_manager, "restart_required_for_engine", lambda _e: False)
    monkeypatch.setattr(auth_router, "update_translation_prompt_template", lambda _v: None)

    assert cfg.get_github_token() == ""
    cfg.update_system_settings(
        ollama_host="http://localhost:11434",
        trans_provider="ollama",
        trans_model="m",
        chat_provider="ollama",
        chat_model="m",
        github_token="ghp_secret_9876",
    )
    assert cfg.get_github_token() == "ghp_secret_9876"
    assert "GITHUB_TOKEN=ghp_secret_9876" in (tmp_path / ".env").read_text(encoding="utf-8")

    # GET masks github token and never leaks raw secret
    resp = test_client.get("/api/settings/system")
    assert resp.status_code == 200
    assert "ghp_secret_9876" not in resp.text
    assert resp.json()["api_keys"]["github"] == {"configured": True, "masked": "••••9876"}

    # POST with empty github_token preserves existing token
    save_keep = test_client.post(
        "/api/settings/system",
        json={
            "ollama_host": "http://localhost:11434",
            "trans_provider": "ollama",
            "trans_model": "m",
            "chat_provider": "ollama",
            "chat_model": "m",
            "github_token": "",
        },
    )
    assert save_keep.status_code == 200
    assert cfg.get_github_token() == "ghp_secret_9876"

    # POST with delete_github_token=True clears token
    save_del = test_client.post(
        "/api/settings/system",
        json={
            "ollama_host": "http://localhost:11434",
            "trans_provider": "ollama",
            "trans_model": "m",
            "chat_provider": "ollama",
            "chat_model": "m",
            "delete_github_token": True,
        },
    )
    assert save_del.status_code == 200
    assert cfg.get_github_token() == ""


def test_recover_stale_preserves_ready_with_concepts_and_target_comment_delete(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "recover_ready.db"))
    db.init_db()
    db.create_user("alice", "hash")
    db.db_save_document("doc_with_concepts", "alice", "a.pdf", str(tmp_path / "a.pdf"), 2, {})
    db.db_save_document("doc_no_concepts", "alice", "b.pdf", str(tmp_path / "b.pdf"), 2, {})

    db.db_upsert_paper2code_project("doc_with_concepts", status="generating", active_task_id="t1")
    concepts = db.db_replace_paper2code_concepts(
        "doc_with_concepts",
        [{"id": "c1", "title": "Existing", "original_code": "x = 1\ny = 2"}],
    )
    db.db_upsert_paper2code_project("doc_no_concepts", status="generating", active_task_id="t2")

    # Target-scoped comment deletion removes only matching target_type
    db.db_create_paper2code_comment("doc_with_concepts", "concept", concepts[0]["id"], 1, 1, "keep concept note")
    db.db_create_paper2code_comment("doc_with_concepts", "full_example", None, 1, 1, "remove full example note")

    assert db.db_recover_stale_paper2code_projects() == 2
    rec_ready = db.db_get_paper2code_project("doc_with_concepts")
    assert rec_ready["status"] == "ready"
    assert rec_ready["error"] == "interrupted_by_restart"
    assert rec_ready["active_task_id"] is None

    rec_failed = db.db_get_paper2code_project("doc_no_concepts")
    assert rec_failed["status"] == "failed"
    assert rec_failed["error"] == "interrupted_by_restart"
    assert rec_failed["active_task_id"] is None

    deleted = db.db_delete_paper2code_comments_by_target("doc_with_concepts", "full_example")
    assert deleted == 1
    remaining = db.db_list_paper2code_comments("doc_with_concepts")
    assert len(remaining) == 1
    assert remaining[0]["target_type"] == "concept"


def test_data_transfer_clears_dangling_active_task_id_and_pending_eligibility(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "dt_src.db"))
    monkeypatch.setattr("services.library.LIBRARY_DIR", str(tmp_path / "lib"))
    monkeypatch.setattr("services.library.UPLOAD_DIR", str(tmp_path / "up"))
    monkeypatch.setattr("services.cache.CACHE_DIR", str(tmp_path / "cache"))
    (tmp_path / "up").mkdir()
    (tmp_path / "cache").mkdir()
    db.init_db()
    db.create_user("alice", "hash")
    pdf = tmp_path / "lib" / "doc_dt" / "document.pdf"
    pdf.parent.mkdir(parents=True)
    pdf.write_bytes(b"%PDF-1.4\n")
    db.db_save_document("doc_dt", "alice", "paper.pdf", str(pdf), 2, {}, document_mode="research")

    task = document_tasks.create_task("doc_dt", "paper2code_full_example", {}, status="running")
    db.db_upsert_paper2code_eligibility("doc_dt", status="running", eligible=False)
    db.db_upsert_paper2code_project(
        "doc_dt",
        status="ready",
        active_task_id=task["id"],
        full_example_code="print('prior')",
    )

    archive_path = tmp_path / "export.zip"
    data_transfer.export_archive("alice", {}, str(archive_path))

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "dt_dst.db"))
    monkeypatch.setattr("services.library.LIBRARY_DIR", str(tmp_path / "lib2"))
    monkeypatch.setattr("services.library.UPLOAD_DIR", str(tmp_path / "up2"))
    monkeypatch.setattr("services.cache.CACHE_DIR", str(tmp_path / "cache2"))
    (tmp_path / "lib2").mkdir()
    (tmp_path / "up2").mkdir()
    (tmp_path / "cache2").mkdir()
    db.init_db()
    db.create_user("bob", "hash")

    data_transfer.import_archive("bob", str(archive_path))
    docs = db.db_list_documents("bob")
    assert len(docs) == 1
    new_id = docs[0]["id"]

    imported_proj = db.db_get_paper2code_project(new_id)
    assert imported_proj["status"] == "ready"
    assert imported_proj["active_task_id"] is None

    imported_elig = db.db_get_paper2code_eligibility(new_id)
    assert imported_elig["status"] == "failed"


def test_permanent_delete_removes_nested_paper2code_cli_sessions(tmp_path, monkeypatch):
    from pathlib import Path
    from services import library

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "del.db"))
    monkeypatch.setattr(library, "LIBRARY_DIR", str(tmp_path / "lib"))
    monkeypatch.setattr(library, "UPLOAD_DIR", str(tmp_path / "up"))
    monkeypatch.setattr("services.cache.CACHE_DIR", str(tmp_path / "cache"))
    (tmp_path / "lib").mkdir()
    (tmp_path / "up").mkdir()
    (tmp_path / "cache").mkdir()
    db.init_db()
    db.create_user("admin", "hash")

    doc_id = "doc-with-p2c-chat"
    db.db_save_document(doc_id, "admin", "p.pdf", "/x", 1, {})
    home = tmp_path / "home"
    monkeypatch.setattr(library.os.path, "expanduser", lambda value: str(home / value.removeprefix("~/")))
    cli_home = home / ".gemini" / "antigravity-cli"

    for session, conv in [(doc_id, "conv-main"), (f"{doc_id}/paper2code", "conv-p2c"), ("other-doc", "conv-other")]:
        folder = Path(library.LIBRARY_DIR) / session
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "ai_session.json").write_text(
            json.dumps({"providers": {"antigravity": {"conversation_id": conv}}}),
            encoding="utf-8",
        )
        (cli_home / "conversations").mkdir(parents=True, exist_ok=True)
        (cli_home / "conversations" / f"{conv}.db").write_text("conv", encoding="utf-8")
        (cli_home / "brain" / conv).mkdir(parents=True, exist_ok=True)

    assert library.permanently_delete_document(doc_id)
    assert not (cli_home / "conversations" / "conv-main.db").exists()
    assert not (cli_home / "brain" / "conv-main").exists()
    assert not (cli_home / "conversations" / "conv-p2c.db").exists()
    assert not (cli_home / "brain" / "conv-p2c").exists()
    assert (cli_home / "conversations" / "conv-other.db").exists()
    assert (cli_home / "brain" / "conv-other").exists()
