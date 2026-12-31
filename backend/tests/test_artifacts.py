"""Unit tests for artifacts schema, one-time backfill, and services.artifacts."""
import json
import pytest

from services import db
from services.conversations import create_conversation, delete_conversation


def _sandbox_surface(title="Attention Flow", html="<div class='ep-card'><h3>Core idea</h3><p>Key result on EEG signals.</p></div>", caption="Summary view"):
    return {
        "version": "1.0",
        "surfaceId": "s-test",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "SandboxVisual",
                "title": title,
                "html": html,
                "css": ".ep-card { padding: 8px; }",
                "js": "",
                "height": 320,
                "caption": caption,
            }
        ],
        "dataModel": {},
    }


def _a2ui_surface(title="Key Metric", text="Accuracy reached 94.2% on benchmark A."):
    return {
        "version": "1.0",
        "surfaceId": "s-a2ui",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "Card",
                "title": title,
                "children": ["t1"],
            },
            {
                "id": "t1",
                "type": "Text",
                "text": text,
                "variant": "body",
            },
        ],
        "dataModel": {},
    }


def _hybrid_surface(title="Hybrid Visual"):
    return {
        "version": "1.0",
        "surfaceId": "s-hybrid",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "Column",
                "children": ["t1", "v1"],
            },
            {
                "id": "t1",
                "type": "Text",
                "text": "Overview",
                "variant": "body",
            },
            {
                "id": "v1",
                "type": "SandboxVisual",
                "title": title,
                "html": "<div class='ep-card'><p>Interactive widget inside hybrid surface.</p></div>",
                "css": "",
                "js": "",
                "height": 240,
            },
        ],
        "dataModel": {},
    }


@pytest.fixture()
def artifacts_db(tmp_path, monkeypatch):
    db_path = tmp_path / "artifacts_test.db"
    monkeypatch.setattr(db, "DB_PATH", str(db_path))
    db.init_db()
    db.create_user("alice", "hash-alice")
    db.create_user("bob", "hash-bob")
    return db


def _seed_doc(doc_id="doc-1", username="alice", title="EEGNet Paper", document_mode="research", processing_policy="inherit", total_pages=10):
    return db.db_save_document(
        doc_id,
        username,
        f"{doc_id}.pdf",
        f"/fake/{doc_id}.pdf",
        total_pages,
        {"title": title},
        document_mode=document_mode,
        processing_policy=processing_policy,
    )


def test_archive_chat_artifact_dedups_by_message_and_survives_conversation_and_doc_deletion(artifacts_db):
    from services import artifacts

    _seed_doc("doc-1", "alice", title="EEGNet Paper")
    conv = create_conversation("alice", "document", "doc-1", "EEGNet Chat")
    msg_id = db.db_save_chat_message("doc-1", "assistant", "Here is a visual.", conversation_id=conv["id"])

    first = artifacts.archive_chat_artifact(
        "alice",
        _sandbox_surface(title="First Draft", html="<p>Version one visual content here.</p>"),
        source_kind="chat_document",
        conversation_id=conv["id"],
        message_id=msg_id,
        doc_ids=["doc-1"],
        document_mode="research",
    )
    listed = artifacts.list_artifacts("alice")
    assert len(listed["artifacts"]) == 1
    assert listed["artifacts"][0]["id"] == first["id"]
    assert listed["artifacts"][0]["source_conversation_exists"] is True
    assert listed["artifacts"][0]["artifact_kind"] == "sandbox_visual"
    assert listed["artifacts"][0]["local_only"] is False
    assert listed["artifacts"][0]["doc_ids"] == ["doc-1"]

    second = artifacts.archive_chat_artifact(
        "alice",
        _sandbox_surface(title="Updated Draft", html="<p>Version two visual content here.</p>"),
        source_kind="chat_document",
        conversation_id=conv["id"],
        message_id=msg_id,
        doc_ids=["doc-1"],
        document_mode="research",
    )
    assert second["id"] == first["id"]
    listed = artifacts.list_artifacts("alice")
    assert len(listed["artifacts"]) == 1
    assert listed["artifacts"][0]["title"] == "Updated Draft"
    loaded = artifacts.get_artifact(first["id"], "alice")
    assert loaded is not None
    assert "Version two" in loaded["payload"]["components"][0]["html"]

    assert delete_conversation(conv["id"], "alice") is True
    after_conv_delete = artifacts.get_artifact(first["id"], "alice")
    assert after_conv_delete is not None
    assert after_conv_delete["source_conversation_exists"] is False

    assert artifacts_db.db_delete_document("doc-1") is True
    with artifacts_db.get_db() as conn:
        links = conn.execute(
            "SELECT * FROM artifact_docs WHERE artifact_id = ?", (first["id"],)
        ).fetchall()
    assert links == []

    after_doc_delete = artifacts.get_artifact(first["id"], "alice")
    assert after_doc_delete is not None
    assert after_doc_delete["doc_ids"] == []
    assert after_doc_delete["local_only"] is False
    assert after_doc_delete["payload"] is not None
    assert "Version two" in after_doc_delete["payload"]["components"][0]["html"]


def test_archive_brief_artifact_preserves_redraw_history_and_dedups_identical_hash(artifacts_db):
    from services import artifacts

    doc = _seed_doc("doc-brief", "alice", title="RoFormer")
    v1_surface = _sandbox_surface(title="RoPE v1", html="<p>Rotary embeddings version 1.</p>")
    v2_surface = _sandbox_surface(title="RoPE v2", html="<p>Rotary embeddings version 2 with redraw.</p>")

    first = artifacts.archive_brief_artifact("alice", doc, "ko", v1_surface)
    duplicate = artifacts.archive_brief_artifact("alice", doc, "ko", v1_surface)
    assert duplicate["id"] == first["id"]
    assert len(artifacts.list_artifacts("alice", doc_id="doc-brief")["artifacts"]) == 1

    redrawn = artifacts.archive_brief_artifact("alice", doc, "ko", v2_surface)
    assert redrawn["id"] != first["id"]

    rows = artifacts.list_artifacts("alice", doc_id="doc-brief")["artifacts"]
    assert len(rows) == 2
    ids = {row["id"] for row in rows}
    assert ids == {first["id"], redrawn["id"]}
    assert "version 1" in artifacts.get_artifact(first["id"], "alice")["payload"]["components"][0]["html"]
    assert "version 2" in artifacts.get_artifact(redrawn["id"], "alice")["payload"]["components"][0]["html"]


def test_create_artifact_rejects_sandbox_visual_on_local_only_doc(artifacts_db):
    from services import artifacts

    _seed_doc("doc-local", "alice", title="Private Paper", processing_policy="local_only")

    with pytest.raises(ValueError):
        artifacts.create_artifact(
            "alice",
            payload=_sandbox_surface(),
            doc_ids=["doc-local"],
            document_mode="research",
        )

    with pytest.raises(ValueError):
        artifacts.create_artifact(
            "alice",
            payload=_hybrid_surface(),
            doc_ids=["doc-local"],
            document_mode="research",
        )

    inline_children_surface = {
        "version": "1.0",
        "surfaceId": "s-inline-children",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "Column",
                "children": [
                    {"id": "t1", "type": "Text", "text": "Header", "variant": "body"},
                    {
                        "id": "v-inline",
                        "type": "SandboxVisual",
                        "title": "Inline Child Visual",
                        "html": "<div class='ep-card'><p>Nested inside children.</p></div>",
                        "css": "",
                        "js": "",
                        "height": 220,
                        "caption": "Nested child caption",
                    },
                ],
            }
        ],
        "dataModel": {},
    }
    meta_title, meta_caption, meta_kind, _ = artifacts.extract_artifact_meta(inline_children_surface)
    assert (meta_title, meta_caption, meta_kind) == (
        "Inline Child Visual",
        "Nested child caption",
        "sandbox_visual",
    )
    with pytest.raises(ValueError, match="SandboxVisual"):
        artifacts.create_artifact(
            "alice",
            payload=inline_children_surface,
            doc_ids=["doc-local"],
            document_mode="research",
        )

    inline_tab_surface = {
        "version": "1.0",
        "surfaceId": "s-inline-tab",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "Tabs",
                "tabs": [
                    {
                        "id": "tab-1",
                        "label": "Visual",
                        "child": {
                            "id": "v-tab",
                            "type": "SandboxVisual",
                            "title": "Inline Tab Visual",
                            "html": "<div class='ep-card'><p>Nested inside tabs[].child.</p></div>",
                            "css": "",
                            "js": "",
                            "height": 220,
                            "caption": "Nested tab caption",
                        },
                    }
                ],
            }
        ],
        "dataModel": {},
    }
    tab_title, tab_caption, tab_kind, _ = artifacts.extract_artifact_meta(inline_tab_surface)
    assert (tab_title, tab_caption, tab_kind) == (
        "Inline Tab Visual",
        "Nested tab caption",
        "sandbox_visual",
    )
    with pytest.raises(ValueError, match="SandboxVisual"):
        artifacts.create_artifact(
            "alice",
            payload=inline_tab_surface,
            doc_ids=["doc-local"],
            document_mode="research",
        )

    allowed = artifacts.create_artifact(
        "alice",
        payload=_a2ui_surface(title="Local Summary", text="Declarative A2UI stays allowed."),
        doc_ids=["doc-local"],
        document_mode="research",
    )
    assert allowed["artifact_kind"] == "a2ui"
    assert allowed["local_only"] is True
    assert allowed["payload"]["components"][0]["title"] == "Local Summary"


def test_list_filter_pin_reorder_rename_and_delete(artifacts_db):
    from services import artifacts

    _seed_doc("doc-a", "alice", title="EEGNet Decoding", document_mode="research")
    _seed_doc("doc-b", "alice", title="Transformer Survey", document_mode="research")
    _seed_doc("doc-g", "alice", title="Tax Guide", document_mode="general")

    a1 = artifacts.create_artifact(
        "alice",
        payload=_sandbox_surface(title="EEG Dashboard", caption="Depthwise conv breakdown"),
        source_kind="chat_document",
        doc_ids=["doc-a"],
        document_mode="research",
    )
    a2 = artifacts.create_artifact(
        "alice",
        payload=_a2ui_surface(title="Survey Table", text="Compares 12 architectures."),
        source_kind="brief",
        doc_ids=["doc-b"],
        document_mode="research",
    )
    a3 = artifacts.create_artifact(
        "alice",
        payload=_a2ui_surface(title="Tax Checklist", text="Deductions overview."),
        source_kind="manual",
        doc_ids=["doc-g"],
        document_mode="general",
    )

    research = artifacts.list_artifacts("alice", document_mode="research")
    assert {a["id"] for a in research["artifacts"]} == {a1["id"], a2["id"]}
    assert set(research["papers"].keys()) == {"doc-a", "doc-b"}
    assert research["papers"]["doc-a"] == {
        "id": "doc-a",
        "title": "EEGNet Decoding",
        "document_mode": "research",
    }
    assert "payload" not in research["artifacts"][0]

    general = artifacts.list_artifacts("alice", document_mode="general")
    assert [a["id"] for a in general["artifacts"]] == [a3["id"]]

    by_doc = artifacts.list_artifacts("alice", doc_id="doc-a", include_payload=True)
    assert [a["id"] for a in by_doc["artifacts"]] == [a1["id"]]
    assert by_doc["artifacts"][0]["payload"] is not None

    by_source = artifacts.list_artifacts("alice", source_kind="brief")
    assert [a["id"] for a in by_source["artifacts"]] == [a2["id"]]

    by_kind = artifacts.list_artifacts("alice", artifact_kind="a2ui", document_mode="research")
    assert [a["id"] for a in by_kind["artifacts"]] == [a2["id"]]

    by_query = artifacts.list_artifacts("alice", query="depthwise")
    assert [a["id"] for a in by_query["artifacts"]] == [a1["id"]]

    by_paper_title = artifacts.list_artifacts("alice", query="Transformer Survey")
    assert [a["id"] for a in by_paper_title["artifacts"]] == [a2["id"]]

    # Pinning & reordering
    artifacts.update_artifact(a1["id"], "alice", pinned=True)
    artifacts.update_artifact(a2["id"], "alice", pinned=True)
    pinned = artifacts.list_artifacts("alice", document_mode="research", pinned_only=True)
    assert [a["id"] for a in pinned["artifacts"]] == [a2["id"], a1["id"]]

    artifacts.set_artifact_pin_order("alice", [a1["id"], a2["id"]])
    reordered = artifacts.list_artifacts("alice", document_mode="research", pinned_only=True)
    assert [a["id"] for a in reordered["artifacts"]] == [a1["id"], a2["id"]]

    # Rename & validation
    renamed = artifacts.update_artifact(a1["id"], "alice", title="EEGNet Final", caption="Updated caption")
    assert renamed is not None
    assert renamed["title"] == "EEGNet Final"
    assert renamed["caption"] == "Updated caption"
    with pytest.raises(ValueError):
        artifacts.update_artifact(a1["id"], "alice", title="   ")

    # User isolation
    assert artifacts.get_artifact(a1["id"], "bob") is None
    assert artifacts.update_artifact(a1["id"], "bob", title="Hack") is None
    assert artifacts.delete_artifact(a1["id"], "bob") is False

    # Unpin & delete
    unpinned = artifacts.update_artifact(a1["id"], "alice", pinned=False)
    assert unpinned["pin_order"] is None
    assert artifacts.delete_artifact(a1["id"], "alice") is True
    assert artifacts.delete_artifact(a1["id"], "alice") is False
    assert artifacts.get_artifact(a1["id"], "alice") is None
    with artifacts_db.get_db() as conn:
        leftover_links = conn.execute(
            "SELECT * FROM artifact_docs WHERE artifact_id = ?", (a1["id"],)
        ).fetchall()
    assert leftover_links == []


def test_backfill_existing_artifacts_runs_once_and_never_resurrects_deleted(artifacts_db):
    from services import artifacts

    _seed_doc("doc-legacy", "alice", title="Legacy Paper", document_mode="research")
    conv = create_conversation("alice", "document", "doc-legacy", "Legacy Chat")
    msg_id = artifacts_db.db_save_chat_message("doc-legacy", "assistant", "Legacy answer", conversation_id=conv["id"])
    artifacts_db.db_save_chat_ui(
        msg_id,
        _sandbox_surface(title="Legacy Chat Visual", html="<p>Backfilled from chats.ui_payload.</p>"),
    )
    artifacts_db.db_save_page_insight(
        "doc-legacy",
        0,
        "brief_visual_v1",
        json.dumps(_sandbox_surface(title="Legacy Brief Visual", html="<p>Backfilled from page_insights.</p>")),
        suffix="ko",
    )

    with artifacts_db.get_db() as conn:
        conn.execute("DELETE FROM app_meta WHERE key = ?", ("artifacts_backfilled_v1",))
        conn.commit()

    imported = artifacts.backfill_existing_artifacts()
    assert imported == 2
    assert artifacts_db.db_get_meta("artifacts_backfilled_v1") == "1"

    rows = artifacts.list_artifacts("alice")["artifacts"]
    assert len(rows) == 2
    assert all(row["id"].startswith("art_bf_") for row in rows)
    assert {row["source_kind"] for row in rows} == {"chat_document", "brief"}

    to_delete = next(row["id"] for row in rows if row["source_kind"] == "brief")
    assert artifacts.delete_artifact(to_delete, "alice") is True

    # Running again must be a no-op and must not resurrect deleted backfilled rows.
    assert artifacts.backfill_existing_artifacts() == 0
    remaining = artifacts.list_artifacts("alice")["artifacts"]
    assert len(remaining) == 1
    assert remaining[0]["id"] != to_delete
    assert remaining[0]["source_kind"] == "chat_document"

    # Deleting the meta flag and calling init_db() also triggers the one-time backfill.
    with artifacts_db.get_db() as conn:
        conn.execute("DELETE FROM artifacts")
        conn.execute("DELETE FROM artifact_docs")
        conn.execute("DELETE FROM app_meta WHERE key = ?", ("artifacts_backfilled_v1",))
        conn.commit()
    artifacts_db.init_db()
    assert artifacts_db.db_get_meta("artifacts_backfilled_v1") == "1"
    assert len(artifacts.list_artifacts("alice")["artifacts"]) == 2


def test_clean_doc_ids_skips_none_and_pin_order_packs_omitted_items(artifacts_db):
    from services import artifacts

    assert artifacts._clean_doc_ids(["doc-a", None, "  ", "doc-a", "doc-b"]) == ["doc-a", "doc-b"]

    created = []
    for idx in range(3):
        art = artifacts.create_artifact(
            "alice",
            payload=_a2ui_surface(title=f"Pin {idx}"),
            document_mode="research",
        )
        artifacts.update_artifact(art["id"], "alice", pinned=True)
        created.append(art["id"])

    with artifacts_db.get_db() as conn:
        conn.execute(
            "UPDATE artifacts SET updated_at = '2026-01-01T00:00:00+00:00' WHERE username = 'alice'"
        )
        conn.commit()

    # Pass only one pinned item; the two omitted pinned items must get clean trailing slots (no negatives).
    artifacts.set_artifact_pin_order("alice", [created[0]])
    pinned = artifacts.list_artifacts("alice", pinned_only=True)["artifacts"]
    assert pinned[0]["id"] == created[0]
    assert [item["pin_order"] for item in pinned] == [0, 1, 2]
    assert all(item["updated_at"] > "2026-01-01T00:00:00+00:00" for item in pinned)
