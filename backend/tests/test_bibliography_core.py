"""Tests for Track 2 Task 2: rich bibliography core, SQLite schema,
user_tags/external_notes helpers, data_transfer integration, and offline guards."""

from __future__ import annotations

import io
import json
import sqlite3
import zipfile
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from services import data_transfer as transfer
from services import library_sync as sync
from services.bibliography import (
    extract_identifier,
    find_matching_document,
    generate_citekey,
    normalize_bibliography,
    normalize_external_notes,
    normalize_user_tags,
    resolve_identifier_metadata,
)
from services.desktop_connection import DesktopConnections, RemoteGateway
from services.reference_linker import resolve_paper_metadata


def test_generate_citekey_deterministic_and_collision_suffixes():
    base_bib = {
        "authors": ["Ashish Vaswani", "Noam Shazeer"],
        "year": 2017,
        "title": "Attention Is All You Need",
    }
    used: set[str] = set()

    first = generate_citekey(base_bib, used)
    assert first == "vaswani2017attention"
    used.add(first)

    # b..z collision suffixes (no underscore)
    for ch in "bcdefghijklmnopqrstuvwxyz":
        key = generate_citekey(base_bib, used)
        assert key == f"vaswani2017attention{ch}"
        used.add(key)

    # After z, fall back to _2, _3, ...
    key_2 = generate_citekey(base_bib, used)
    assert key_2 == "vaswani2017attention_2"
    used.add(key_2)
    assert generate_citekey(base_bib, used) == "vaswani2017attention_3"

    # Case-insensitive collision check
    assert generate_citekey(base_bib, {"Vaswani2017Attention"}) == "vaswani2017attentionb"

    # Non-ASCII surnames and comma-formatted names
    assert generate_citekey(
        {"authors": ["José Müller"], "year": 2021, "title": "The Art of Learning"},
        set(),
    ) == "muller2021art"
    assert generate_citekey(
        {"authors": ["Łukasz Kaiser"], "year": 2018, "title": "A Study on Scaling"},
        set(),
    ) == "kaiser2018study"
    assert generate_citekey(
        {"authors": ["Weiß, Hans"], "year": 2020, "title": "On the Measure of Intelligence"},
        set(),
    ) == "weiss2020measure"

    # Missing author / year / title fallbacks
    assert generate_citekey({"authors": [], "year": 2024, "title": "On Transformers"}, set()) == "paper2024transformers"
    assert generate_citekey({"authors": [], "year": 2024, "title": ""}, set()) == "paper2024"
    assert generate_citekey({"authors": ["Ashish Vaswani"], "year": None, "title": "Attention"}, set()) == "vaswaniattention"
    assert generate_citekey({}, set()) == "ref"
    assert generate_citekey({}, {"ref"}) == "refb"


def test_normalize_bibliography_locked_citekey_and_transient_stripping():
    raw = {
        "title": "  Attention Is All You Need  ",
        "authors": [" Ashish Vaswani ", "", "Noam Shazeer"],
        "year": "2017",
        "entry_type": "conference",
        "venue": "NeurIPS",
        "pages": "5998--6008",
        "doi": "https://doi.org/10.48550/arXiv.1706.03762",
        "citation_count": 120000,
        "oa_pdf_url": "https://arxiv.org/pdf/1706.03762.pdf",
        "source": "openalex",
    }
    norm = normalize_bibliography(raw, existing_keys={"vaswani2017attention"})
    assert norm["citekey"] == "vaswani2017attentionb"
    assert norm["citekey_locked"] is False
    assert norm["entry_type"] == "inproceedings"
    assert norm["title"] == "Attention Is All You Need"
    assert norm["authors"] == ["Ashish Vaswani", "Noam Shazeer"]
    assert norm["year"] == 2017
    assert norm["booktitle"] == "NeurIPS"
    assert norm["journal"] is None
    assert norm["pages"] == "5998-6008"
    assert norm["doi"] == "10.48550/arXiv.1706.03762"
    assert norm["arxiv_id"] == "1706.03762"
    assert norm["citation_count"] == 120000
    assert "oa_pdf_url" not in norm

    locked = normalize_bibliography(raw, keep_locked_citekey="my_custom_key")
    assert locked["citekey"] == "my_custom_key"
    assert locked["citekey_locked"] is True


def test_find_matching_document_precedence():
    doc_doi = {
        "id": "doc-doi",
        "filename": "unrelated.pdf",
        "metadata": {
            "title": "Completely Different Stored Title",
            "bibliography": {
                "doi": "https://doi.org/10.1234/ABC.def",
                "title": "Completely Different Stored Title",
                "year": 2010,
            },
        },
    }
    doc_title = {
        "id": "doc-title",
        "filename": "attention.pdf",
        "metadata": {
            "title": "Attention Is All You Need",
            "bibliography": {
                "title": "Attention Is All You Need",
                "year": 2017,
            },
        },
    }
    doc_arxiv = {
        "id": "doc-arxiv",
        "filename": "arxiv.pdf",
        "metadata": {
            "title": "Versioned Preprint",
            "bibliography": {
                "arxiv_id": "1706.03762",
                "title": "Versioned Preprint",
                "year": 2017,
            },
        },
    }
    docs = [doc_title, doc_arxiv, doc_doi]

    # DOI match beats title mismatch (and beats another doc whose title+year matches)
    matched = find_matching_document(
        docs,
        {
            "doi": "10.1234/abc.def",
            "title": "Attention Is All You Need",
            "year": 2017,
        },
    )
    assert matched is doc_doi

    # arXiv versioned ID matches unversioned stored ID
    matched_arxiv = find_matching_document(
        docs,
        {
            "arxiv_id": "arXiv:1706.03762v5",
            "title": "Some Renamed Title",
            "year": 2023,
        },
    )
    assert matched_arxiv is doc_arxiv

    # Normalized title + year matches (case & punctuation insensitive)
    matched_title = find_matching_document(
        docs,
        {
            "title": "attention is all you need!",
            "year": 2017,
        },
    )
    assert matched_title is doc_title

    # Mismatched year must not falsely match
    assert (
        find_matching_document(
            docs,
            {"title": "Attention Is All You Need", "year": 2019},
        )
        is None
    )
    # Missing year must not falsely match by title alone
    assert (
        find_matching_document(
            docs,
            {"title": "Attention Is All You Need", "year": None},
        )
        is None
    )


@pytest.mark.asyncio
async def test_extract_identifier_and_openalex_fields():
    assert extract_identifier("10.1038/nature12373") == {"doi": "10.1038/nature12373", "arxiv_id": None}
    assert extract_identifier("https://doi.org/10.1038/nature12373") == {"doi": "10.1038/nature12373", "arxiv_id": None}
    assert extract_identifier("doi: 10.48550/arXiv.1706.03762") == {
        "doi": "10.48550/arXiv.1706.03762",
        "arxiv_id": "1706.03762",
    }
    assert extract_identifier("arXiv:2305.10403v2") == {"doi": None, "arxiv_id": "2305.10403v2"}
    assert extract_identifier("2305.10403") == {"doi": None, "arxiv_id": "2305.10403"}
    assert extract_identifier("https://arxiv.org/abs/2305.10403v2") == {"doi": None, "arxiv_id": "2305.10403v2"}
    assert extract_identifier("https://arxiv.org/pdf/2305.10403.pdf") == {"doi": None, "arxiv_id": "2305.10403"}
    assert extract_identifier("doi.org/10.1038/nature12373") == {"doi": "10.1038/nature12373", "arxiv_id": None}
    assert extract_identifier("arxiv.org/abs/2305.10403v2") == {"doi": None, "arxiv_id": "2305.10403v2"}
    assert extract_identifier("https://arxiv.org/abs/hep-th/9901001v1") == {"doi": None, "arxiv_id": "hep-th/9901001v1"}
    assert extract_identifier("not an identifier") == {"doi": None, "arxiv_id": None}

    openalex_work = {
        "title": "Attention Is All You Need",
        "publication_year": 2017,
        "type": "proceedings-article",
        "doi": "https://doi.org/10.48550/arXiv.1706.03762",
        "cited_by_count": 120000,
        "authorships": [
            {"author": {"display_name": "Ashish Vaswani"}},
            {"author": {"display_name": "Noam Shazeer"}},
        ],
        "biblio": {
            "volume": "30",
            "issue": "1",
            "first_page": "5998",
            "last_page": "6008",
        },
        "primary_location": {
            "landing_page_url": "https://proceedings.neurips.cc/paper/2017",
            "pdf_url": "https://proceedings.neurips.cc/paper/2017/file/attention.pdf",
            "source": {
                "display_name": "Advances in Neural Information Processing Systems",
                "host_organization_name": "Curran Associates, Inc.",
            },
        },
        "open_access": {
            "oa_url": "https://arxiv.org/pdf/1706.03762.pdf",
        },
        "locations": [
            {
                "source": {"display_name": "arXiv (Cornell University)"},
                "landing_page_url": "https://arxiv.org/abs/1706.03762",
                "pdf_url": "https://arxiv.org/pdf/1706.03762.pdf",
            },
        ],
    }
    mock_resp = httpx.Response(
        200,
        json={"results": [openalex_work]},
        request=httpx.Request("GET", "https://api.openalex.org/works"),
    )

    # Backward-compatible single-argument call
    with patch("httpx.AsyncClient.get", new=AsyncMock(return_value=mock_resp)):
        meta = await resolve_paper_metadata("Attention Is All You Need")

    assert meta is not None
    # Backward-compatible keys
    assert meta["venue"] == "Advances in Neural Information Processing Systems"
    assert meta["doi"] == "10.48550/arXiv.1706.03762"
    assert meta["arxiv_id"] == "1706.03762"
    assert meta["citation_count"] == 120000
    # Rich bibliography keys
    assert meta["title"] == "Attention Is All You Need"
    assert meta["authors"] == ["Ashish Vaswani", "Noam Shazeer"]
    assert meta["year"] == 2017
    assert meta["volume"] == "30"
    assert meta["issue"] == "1"
    assert meta["pages"] == "5998-6008"
    assert meta["publisher"] == "Curran Associates, Inc."
    assert meta["entry_type"] == "inproceedings"
    assert meta["booktitle"] == "Advances in Neural Information Processing Systems"
    assert meta["journal"] is None
    assert meta["url"] == "https://arxiv.org/abs/1706.03762"
    assert meta["oa_pdf_url"] == "https://proceedings.neurips.cc/paper/2017/file/attention.pdf"
    assert meta["source"] == "openalex"

    # arXiv Atom XML fallback when OpenAlex has no match
    atom_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
      <entry>
        <id>http://arxiv.org/abs/2305.10403v2</id>
        <published>2023-05-17T17:00:00Z</published>
        <title>PaLM 2 Technical
          Report</title>
        <author><name>Rohan Anil</name></author>
        <author><name>Andrew M. Dai</name></author>
        <link title="pdf" href="https://arxiv.org/pdf/2305.10403v2" rel="related" type="application/pdf"/>
      </entry>
    </feed>
    """

    async def fake_get(self, url, *args, **kwargs):
        if "openalex.org" in str(url):
            return httpx.Response(200, json={"results": []}, request=httpx.Request("GET", str(url)))
        return httpx.Response(200, text=atom_xml, request=httpx.Request("GET", str(url)))

    with patch("httpx.AsyncClient.get", new=fake_get):
        fallback = await resolve_identifier_metadata("arXiv:2305.10403v2")

    assert fallback is not None
    assert fallback["title"] == "PaLM 2 Technical Report"
    assert fallback["authors"] == ["Rohan Anil", "Andrew M. Dai"]
    assert fallback["year"] == 2023
    assert fallback["arxiv_id"] == "2305.10403v2"
    assert fallback["oa_pdf_url"] == "https://arxiv.org/pdf/2305.10403v2"
    assert fallback["source"] == "arxiv"


def test_normalize_user_tags_and_external_notes():
    # Trims, deduplicates case-insensitively keeping first casing
    tags = normalize_user_tags(["  Transformer ", "transformer", "TRANSFORMER", "", "   ", "NLP", "nlp"])
    assert tags == ["Transformer", "NLP"]

    # Enforces 64-char cap and 100-tag cap
    long_tag = "a" * 80
    many_tags = [long_tag, *[f"tag-{i}" for i in range(150)]]
    normalized_many = normalize_user_tags(many_tags)
    assert len(normalized_many) == 100
    assert len(normalized_many[0]) == 64

    # Validates external_notes schema
    notes = normalize_external_notes(
        [
            {
                "id": "n1",
                "source": "zotero",
                "title": "  Reading Summary ",
                "content_md": "Key takeaway",
                "zotero_key": "NOTE1234",
                "updated_at": "2026-12-21T00:00:00+00:00",
            },
            {
                "source": "unknown_source",
                "title": "",
                "content_md": "Auto-id note",
            },
            {
                "title": "   ",
                "content_md": "   ",
            },
            "not-a-dict",
        ]
    )
    assert len(notes) == 2
    assert notes[0] == {
        "id": "n1",
        "source": "zotero",
        "title": "Reading Summary",
        "content_md": "Key takeaway",
        "zotero_key": "NOTE1234",
        "updated_at": "2026-12-21T00:00:00+00:00",
    }
    assert notes[1]["id"]
    assert notes[1]["source"] == "manual"
    assert notes[1]["content_md"] == "Auto-id note"
    assert notes[1]["zotero_key"] is None
    assert notes[1]["updated_at"]


def test_db_schema_tables_and_crud_roundtrip(isolated_dirs):
    db = isolated_dirs["db"]
    root = isolated_dirs["library_dir"]

    # 1. Verify all 4 new tables exist & zotero_connections never stores API keys
    with db.get_db() as conn:
        tables = {
            row["name"]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert {"pending_imports", "zotero_connections", "zotero_links", "zotero_conflicts"} <= tables

        zotero_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info('zotero_connections')").fetchall()
        }
        assert {
            "username",
            "user_id",
            "library_type",
            "group_ids_json",
            "allow_group_folder_push",
            "enabled",
            "auto_sync_interval_min",
            "remote_delete_policy",
            "local_delete_policy",
            "prefer_local_api",
            "sync_notes",
            "sync_tags",
            "sync_auto_tags",
            "push_ai_tags",
            "sync_collections",
            "sync_pdfs",
            "last_library_version",
            "group_versions_json",
            "last_synced_at",
            "last_status",
            "last_error",
            "backoff_until",
            "updated_at",
        } <= zotero_cols
        assert "api_key" not in zotero_cols

    # 2. pending_imports CRUD
    db.create_user("alice", "hash")
    db.create_user("bob", "hash")
    db.db_create_folder("folder-1", "alice", "Reading", None, "#64748b")

    created_pi = db.db_create_pending_import(
        "alice",
        "bibtex",
        "Attention Is All You Need",
        {"citekey": "vaswani2017attention", "year": 2017},
        external_key="ZKEY1",
        folder_id="folder-1",
        tags=["Transformer"],
        note_html="<p>Note</p>",
        pdf_url="https://arxiv.org/pdf/1706.03762.pdf",
    )
    assert created_pi["status"] == "awaiting_pdf"
    assert created_pi["bibliography"]["citekey"] == "vaswani2017attention"
    assert created_pi["tags"] == ["Transformer"]
    assert db.db_get_pending_import(created_pi["id"], "alice")["title"] == "Attention Is All You Need"
    assert db.db_get_pending_import(created_pi["id"], "bob") is None
    assert len(db.db_list_pending_imports("alice")) == 1

    updated_pi = db.db_update_pending_import(
        created_pi["id"],
        "alice",
        status="failed",
        error_code="oa_pdf_not_found",
    )
    assert updated_pi["status"] == "failed"
    assert updated_pi["error_code"] == "oa_pdf_not_found"

    # 3. zotero_connections CRUD + safe defaults + no api_key allowed
    conn_row = db.db_upsert_zotero_connection("alice", user_id="12345", enabled=True)
    assert conn_row["user_id"] == "12345"
    assert conn_row["allow_group_folder_push"] is False
    assert conn_row["sync_auto_tags"] is False
    assert conn_row["push_ai_tags"] is False
    assert conn_row["remote_delete_policy"] == "trash"
    assert conn_row["local_delete_policy"] == "unlink_only"
    assert db.db_get_zotero_connection("alice")["user_id"] == "12345"
    assert [c["username"] for c in db.db_list_enabled_zotero_connections()] == ["alice"]

    with pytest.raises(ValueError):
        db.db_upsert_zotero_connection("alice", api_key="never-store-in-db")

    # 4. zotero_links CRUD + both UNIQUE constraints enforced
    link = db.db_upsert_zotero_link(
        "alice",
        "item",
        "doc-1",
        "user:12345",
        "ZITEM1",
        last_synced_version=10,
        base_snapshot={"title": "Paper", "secondary_collection_keys": ["COL_B"]},
        local_hash="abc123",
    )
    assert db.db_get_zotero_link_by_local("alice", "item", "doc-1")["id"] == link["id"]
    assert db.db_get_zotero_link_by_remote("alice", "item", "user:12345", "ZITEM1")["id"] == link["id"]
    assert len(db.db_list_zotero_links("alice", entity_type="item")) == 1

    # Idempotent update on the exact same link pair
    updated_link = db.db_upsert_zotero_link(
        "alice",
        "item",
        "doc-1",
        "user:12345",
        "ZITEM1",
        last_synced_version=12,
        base_snapshot={"title": "Paper v2"},
        local_hash="def456",
    )
    assert updated_link["id"] == link["id"]
    assert updated_link["last_synced_version"] == 12

    # UNIQUE(username, entity_type, local_id) violation
    with pytest.raises(sqlite3.IntegrityError):
        db.db_upsert_zotero_link("alice", "item", "doc-1", "group:999", "ZITEM_OTHER")

    # UNIQUE(username, entity_type, zotero_library, zotero_key) violation
    with pytest.raises(sqlite3.IntegrityError):
        db.db_upsert_zotero_link("alice", "item", "doc-2", "user:12345", "ZITEM1")

    # 5. zotero_conflicts CRUD
    conflict = db.db_create_zotero_conflict(
        "alice",
        "item",
        "doc-1",
        "user:12345",
        "ZITEM1",
        "field_edit",
        base={"title": "Base"},
        local={"title": "Local"},
        remote={"title": "Remote"},
    )
    assert conflict["status"] == "open"
    assert db.db_get_zotero_conflict(conflict["id"], "alice")["conflict_kind"] == "field_edit"
    assert db.db_get_zotero_conflict(conflict["id"], "bob") is None
    assert len(db.db_list_zotero_conflicts("alice", status="open")) == 1

    resolved = db.db_resolve_zotero_conflict(conflict["id"], "keep_local", username="alice")
    assert resolved["status"] == "resolved"
    assert resolved["resolution"] == "keep_local"
    assert resolved["resolved_at"] is not None
    assert db.db_list_zotero_conflicts("alice", status="open") == []

    # 6. data_transfer exports pending_imports (with folder_id remap) and excludes zotero_* tables
    assert "pending_imports" in transfer.USER_TABLES
    assert "pending_imports" in transfer.OPTIONAL_TABLES
    for z_table in ("zotero_connections", "zotero_links", "zotero_conflicts"):
        assert z_table not in transfer.TABLES
        assert z_table not in sync.OFFLINE_USER_TABLES
    assert "pending_imports" not in sync.OFFLINE_USER_TABLES

    doc_dir = root / "doc-1"
    doc_dir.mkdir()
    (doc_dir / "document.pdf").write_bytes(b"%PDF-1.7 test")
    db.db_save_document("doc-1", "alice", "paper.pdf", str(doc_dir / "document.pdf"), 1, {"title": "Paper"})

    buf = io.BytesIO()
    transfer.export_archive("alice", {}, buf)
    buf.seek(0)
    with zipfile.ZipFile(buf) as zf:
        manifest = json.loads(zf.read("manifest.json"))
    assert "pending_imports" in manifest["tables"]
    assert len(manifest["tables"]["pending_imports"]) == 1
    for z_table in ("zotero_connections", "zotero_links", "zotero_conflicts"):
        assert z_table not in manifest["tables"]

    buf.seek(0)
    imported = transfer.import_archive("bob", buf)
    bob_pending = db.db_list_pending_imports("bob")
    assert len(bob_pending) == 1
    assert bob_pending[0]["id"] != created_pi["id"]
    assert bob_pending[0]["folder_id"] == imported["id_map"]["folder-1"]
    assert bob_pending[0]["title"] == "Attention Is All You Need"

    # Legacy archive without pending_imports (OPTIONAL_TABLES) still imports cleanly
    buf.seek(0)
    with zipfile.ZipFile(buf) as src_zf:
        entries = {name: src_zf.read(name) for name in src_zf.namelist()}
    legacy_manifest = json.loads(entries["manifest.json"])
    legacy_manifest["tables"].pop("pending_imports", None)
    entries["manifest.json"] = json.dumps(legacy_manifest).encode("utf-8")
    legacy_buf = io.BytesIO()
    with zipfile.ZipFile(legacy_buf, "w") as dst_zf:
        for name, content in entries.items():
            dst_zf.writestr(name, content)
    legacy_buf.seek(0)
    db.create_user("carol", "hash")
    transfer.import_archive("carol", legacy_buf)
    assert db.db_list_pending_imports("carol") == []

    # library_sync round-trip syncs pending_imports as server-owned while never touching zotero_*
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as sync_tmp:
        tmp = Path(sync_tmp)
        alice_zip, carol_zip, merged_zip = tmp / "alice.zip", tmp / "carol.zip", tmp / "merged.zip"
        alice_snap = sync.export_snapshot("alice", alice_zip)
        carol_snap = sync.export_snapshot("carol", carol_zip)
        assert len(alice_snap["tables"]["pending_imports"]) == 1
        for z_table in ("zotero_connections", "zotero_links", "zotero_conflicts"):
            assert z_table not in alice_snap["tables"]
        offline_merged = sync.offline_merge(None, carol_snap, alice_snap)
        assert len(offline_merged["tables"]["pending_imports"]) == 1
        offline_merged["sync"]["revision"] = "rev-1"
        sync.write_snapshot(offline_merged, [alice_zip, carol_zip], merged_zip)
        sync.apply_snapshot(
            "carol",
            merged_zip,
            sync.raw_fingerprint("carol"),
            peer=alice_snap["sync"]["account"],
            checkpoint=offline_merged,
        )
        assert len(db.db_list_pending_imports("carol")) == 1
        assert db.db_get_zotero_connection("carol") is None

    # Deleting a folder clears pending_imports.folder_id cleanly (no orphan FK)
    assert db.db_delete_folder("folder-1", "alice", delete_papers=False) is True
    assert db.db_get_pending_import(created_pi["id"], "alice")["folder_id"] is None

    # Cleanup deletions work cleanly
    assert db.db_delete_pending_import(created_pi["id"], "alice") is True
    assert db.db_delete_pending_import(created_pi["id"], "alice") is False
    assert db.db_delete_zotero_link(link["id"], "alice") is True
    assert db.db_delete_zotero_connection("alice") is True
    assert db.db_get_zotero_connection("alice") is None


def test_remote_gateway_offline_blocks_track2_mutations(tmp_path):
    target = "https://papers.example.com/easypaper"
    app = FastAPI()

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    async def catch_all(rest: str):
        return {"ok": True, "path": rest}

    manager = DesktopConnections(app, tmp_path / "connection.json", 8000)
    manager.config.update(enabled=True, server_url=target, onboarded=True)
    manager.config["access_modes"] = {target: "offline"}
    manager.config["sync_options"][target] = {
        "action": "merge",
        "automatic": False,
        "account": "acct-1",
        "offline_ready": True,
    }

    with TestClient(RemoteGateway(manager, target), base_url="http://127.0.0.1:9000") as client:
        # All Track 2 mutation routes must return HTTP 409 in offline mode
        assert client.post("/api/library/import-identifier", json={"identifier": "2305.10403"}).status_code == 409
        assert client.post("/api/library/import-citations").status_code == 409
        assert client.post("/api/library/pending-imports/p1/attach-pdf").status_code == 409
        assert client.post("/api/library/pending-imports/p1/fetch-oa").status_code == 409
        assert client.delete("/api/library/pending-imports/p1").status_code == 409
        assert client.delete("/api/library/doc1").status_code == 409
        assert client.patch("/api/library/doc1/bibliography", json={"citekey": "k1"}).status_code == 409
        assert client.put("/api/library/doc1/user-tags", json={"tags": ["a"]}).status_code == 409
        assert client.put("/api/library/doc1/external-notes", json={"notes": []}).status_code == 409
        assert client.post("/api/zotero/sync").status_code == 409
        assert client.put("/api/zotero/connection", json={}).status_code == 409
        assert client.delete("/api/zotero/connection").status_code == 409
        assert client.post("/api/zotero/conflicts/c1/resolve", json={"resolution": "keep_local"}).status_code == 409

        # Read-only GET routes and read-only local batch/single export POST routes remain allowed in offline mode
        assert client.get("/api/library/doc1/bibliography").status_code == 200
        assert client.get("/api/library/pending-imports").status_code == 200
        assert client.get("/api/zotero/connection").status_code == 200
        assert client.post("/api/library/export-citations", json={"scope": "all", "format": "bibtex"}).status_code == 200
        assert client.post("/api/library/export-obsidian", json={"scope": "all"}).status_code == 200
        assert client.post("/api/library/doc1/export-obsidian", json={}).status_code == 200

    # Verify main.app exposes app.state.desktop_connections
    import main as main_module
    assert hasattr(main_module.app.state, "desktop_connections")
