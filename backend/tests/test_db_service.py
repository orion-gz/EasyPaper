"""services/db.py CRUD 및 app_meta 테스트 (격리된 임시 DB 사용)."""

import json


def test_document_crud_round_trip(isolated_dirs):
    db = isolated_dirs["db"]
    doc = db.db_save_document("doc-1", "admin", "paper.pdf", "/x/paper.pdf", 10, {"title": "T"})
    assert doc["id"] == "doc-1"

    fetched = db.db_get_document("doc-1")
    assert fetched["username"] == "admin"
    assert fetched["metadata"]["title"] == "T"

    assert db.db_get_document("nonexistent") is None


def test_patch_document_metadata_preserves_unrelated_fields(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_save_document(
        "doc-patch",
        "admin",
        "paper.pdf",
        "/x/paper.pdf",
        10,
        {"title": "Original", "bibliography": {"doi": "old"}, "read": True},
    )

    updated = db.db_patch_document_metadata(
        "doc-patch", {"title": "Renamed"}, ("bibliography",),
    )
    assert updated == {"title": "Renamed", "read": True}

    # A later background update must merge into the current metadata instead of
    # restoring the title snapshot it started with.
    db.db_patch_document_metadata("doc-patch", {"graph_synced_at": "now"})
    assert db.db_get_document("doc-patch")["metadata"] == {
        "title": "Renamed", "read": True, "graph_synced_at": "now",
    }


def test_list_documents_filters_by_username(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_save_document("doc-a1", "alice", "a1.pdf", "/x", 1, {})
    db.db_save_document("doc-a2", "alice", "a2.pdf", "/x", 1, {})
    db.db_save_document("doc-b1", "bob", "b1.pdf", "/x", 1, {})

    alice_docs = db.db_list_documents("alice")
    bob_docs = db.db_list_documents("bob")
    assert {d["id"] for d in alice_docs} == {"doc-a1", "doc-a2"}
    assert {d["id"] for d in bob_docs} == {"doc-b1"}


def test_soft_delete_and_restore(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_save_document("doc-1", "admin", "p.pdf", "/x", 1, {})

    assert db.db_soft_delete_document("doc-1") is True
    assert db.db_list_documents("admin") == []
    assert len(db.db_list_documents("admin", only_trash=True)) == 1

    assert db.db_restore_document("doc-1") is True
    assert len(db.db_list_documents("admin")) == 1
    assert db.db_list_documents("admin", only_trash=True) == []


def test_soft_delete_nonexistent_document_returns_false(isolated_dirs):
    db = isolated_dirs["db"]
    assert db.db_soft_delete_document("no-such-doc") is False


def test_update_user_credentials_propagates_username_to_documents(isolated_dirs):
    """지난 세션에서 수정한 버그(아이디 변경 시 문서가 사라지던 문제)의 회귀 테스트."""
    db = isolated_dirs["db"]
    db.db_save_document("doc-1", "admin", "p1.pdf", "/x", 1, {})
    db.db_save_document("doc-2", "admin", "p2.pdf", "/x", 1, {})
    assert len(db.db_list_documents("admin")) == 2

    ok = db.update_user_credentials("admin", "newname", "newhash:abcd")
    assert ok is True

    assert len(db.db_list_documents("newname")) == 2, \
        "아이디를 바꾸면 documents.username도 함께 갱신되어야 한다"
    assert db.db_list_documents("admin") == [], \
        "예전 아이디로는 더 이상 문서가 조회되지 않아야 한다"


def test_update_user_credentials_propagates_username_to_user_data(isolated_dirs):
    """아이디 변경 시 사용자별 리딩/비교 데이터도 함께 이전한다."""
    db = isolated_dirs["db"]
    now = "2026-08-09T00:00:00+00:00"

    with db.get_db() as conn:
        conn.execute(
            """INSERT INTO reading_time
               (doc_id, username, day, category, seconds, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            ("doc-1", "admin", "2026-08-09", "reading", 120, now),
        )
        conn.execute(
            """INSERT INTO reading_sessions
               (id, username, paper_id, started_at, active_reading_time,
                created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            ("session-1", "admin", "doc-1", now, 120, now, now),
        )
        conn.execute(
            """INSERT INTO user_reading_profiles
               (username, ema_seconds_per_page, session_count, updated_at)
               VALUES (?, ?, ?, ?)""",
            ("admin", 300.0, 1, now),
        )
        conn.execute(
            """INSERT INTO reading_page_evidence
               (username, paper_id, page_number, best_score, evidence_time,
                interaction_quality, source_session_id, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            ("admin", "doc-1", 1, 80.0, 120.0, 3.0, "session-1", now),
        )
        conn.execute(
            """INSERT INTO paper_reading_stats
               (username, paper_id, reading_score, reading_confidence,
                reading_depth, verified_pages_count, meaningful_pages_count,
                total_pages, active_reading_time, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            ("admin", "doc-1", 70.0, 80.0, "Reading", 1, 1, 5, 120, now),
        )
        conn.execute(
            """INSERT INTO compare_sessions
               (id, username, doc_ids, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)""",
            ("compare-1", "admin", '["doc-1", "doc-2"]', now, now),
        )
        conn.execute(
            """INSERT INTO folders
               (id, username, name, color, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            ("folder-1", "admin", "읽을 논문", "#64748b", now, now),
        )
        conn.commit()

    assert db.update_user_credentials("admin", "newname", "newhash:abcd") is True

    with db.get_db() as conn:
        for table in (
            "reading_time",
            "reading_sessions",
            "reading_page_evidence",
            "paper_reading_stats",
            "user_reading_profiles",
            "compare_sessions",
            "folders",
        ):
            assert conn.execute(
                f"SELECT COUNT(*) FROM {table} WHERE username = ?", ("newname",)
            ).fetchone()[0] == 1
            assert conn.execute(
                f"SELECT COUNT(*) FROM {table} WHERE username = ?", ("admin",)
            ).fetchone()[0] == 0


def test_renaming_the_account_keeps_chats_and_whiteboards(isolated_dirs):
    """아이디를 바꾸면 AI 대화, 논문 묶음 이름, 화이트보드가 사라지던 문제의 회귀 테스트."""
    from services import conversations, whiteboards
    db = isolated_dirs["db"]
    db.db_save_document("doc-1", "admin", "p1.pdf", "/x", 1, {})
    board = whiteboards.create_whiteboard("admin", "보드")["id"]
    created = {
        conversations.create_conversation("admin", kind, target, "질문")["id"]
        for kind, target in (("document", "doc-1"), ("whiteboard", board), ("library", "research"))
    }
    conversations.update_paper_group("admin", "doc-1", title="먼저 읽을 것")

    assert db.update_user_credentials("admin", "newname", "newhash:abcd") is True

    chats = conversations.list_conversations("newname")
    assert {chat["id"] for chat in chats} == created
    assert conversations.paper_groups("newname", chats)["doc-1"]["name"] == "먼저 읽을 것"
    assert [item["id"] for item in whiteboards.list_whiteboards("newname")] == [board]
    assert conversations.list_conversations("admin") == []
    assert whiteboards.list_whiteboards("admin") == []


def test_renaming_back_shows_chats_left_under_the_earlier_name(isolated_dirs):
    """예전 버전에서 아이디를 바꾼 사람의 대화는 옛 아이디에 남아 있다. 그 아이디로 되돌리면 다시 보인다.
    같은 논문의 묶음이 양쪽에 있으면 지금 쓰던 것이 남는다."""
    from services import conversations
    db = isolated_dirs["db"]
    db.db_save_document("doc-1", "admin", "p1.pdf", "/x", 1, {})
    left = conversations.create_conversation("earlier", "document", "doc-1", "예전 질문")["id"]
    with db.get_db() as conn:
        conn.execute("INSERT INTO chat_paper_groups (username, doc_id, title) VALUES ('earlier', 'doc-1', '예전 이름')")
    current = conversations.create_conversation("admin", "document", "doc-1", "지금 질문")["id"]
    conversations.update_paper_group("admin", "doc-1", title="지금 이름")

    assert db.update_user_credentials("admin", "earlier", "newhash:abcd") is True

    chats = conversations.list_conversations("earlier")
    assert {chat["id"] for chat in chats} == {left, current}
    assert conversations.paper_groups("earlier", chats)["doc-1"]["name"] == "지금 이름"


def test_renaming_to_another_accounts_name_changes_nothing(isolated_dirs):
    """이미 있는 계정의 아이디로는 바꿀 수 없고, 두 계정의 데이터도 그대로다."""
    from services import conversations
    db = isolated_dirs["db"]
    db.create_user("bob", "hash")
    mine = conversations.create_conversation("admin", "library", "research", "내 질문")["id"]
    theirs = conversations.create_conversation("bob", "library", "research", "다른 사람 질문")["id"]

    assert db.update_user_credentials("admin", "bob", "newhash:abcd") is False

    assert [chat["id"] for chat in conversations.list_conversations("admin")] == [mine]
    assert [chat["id"] for chat in conversations.list_conversations("bob")] == [theirs]
    assert db.get_user("bob")["password_hash"] == "hash"


def test_update_user_credentials_same_username_is_noop_for_documents(isolated_dirs):
    """비밀번호만 바꾸고 아이디는 그대로인 경우, 불필요한 UPDATE가 안전하게 스킵된다."""
    db = isolated_dirs["db"]
    db.db_save_document("doc-1", "admin", "p1.pdf", "/x", 1, {})
    ok = db.update_user_credentials("admin", "admin", "newhash:xyz")
    assert ok is True
    assert len(db.db_list_documents("admin")) == 1


def test_app_meta_get_set_round_trip(isolated_dirs):
    db = isolated_dirs["db"]
    assert db.db_get_meta("some_key") is None

    db.db_set_meta("some_key", "value1")
    assert db.db_get_meta("some_key") == "value1"

    # 같은 키를 다시 쓰면 덮어써야 한다 (INSERT가 아니라 upsert)
    db.db_set_meta("some_key", "value2")
    assert db.db_get_meta("some_key") == "value2"


def test_delete_folder_removes_nested_folders_and_keeps_their_documents(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("parent", "admin", "Parent", None, "#64748b")
    db.db_create_folder("child", "admin", "Child", "parent", "#64748b")
    db.db_create_folder("grandchild", "admin", "Grandchild", "child", "#64748b")
    db.db_create_folder("sibling", "admin", "Sibling", None, "#64748b")
    db.db_save_document("nested-doc", "admin", "nested.pdf", "/x", 1, {})
    db.db_move_documents_to_folder(["nested-doc"], "admin", "grandchild")

    assert db.db_delete_folder("parent", "admin", delete_papers=False) is True

    assert {folder["id"] for folder in db.db_list_folders("admin")} == {"sibling"}
    assert db.db_get_document_folder_map("admin")["nested-doc"] is None
    assert {doc["id"] for doc in db.db_list_documents("admin")} == {"nested-doc"}


def test_delete_folder_trashes_documents_in_nested_folders(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("parent", "admin", "Parent", None, "#64748b")
    db.db_create_folder("child", "admin", "Child", "parent", "#64748b")
    db.db_save_document("parent-doc", "admin", "parent.pdf", "/x", 1, {})
    db.db_save_document("child-doc", "admin", "child.pdf", "/x", 1, {})
    db.db_move_documents_to_folder(["parent-doc"], "admin", "parent")
    db.db_move_documents_to_folder(["child-doc"], "admin", "child")

    assert db.db_delete_folder("parent", "admin", delete_papers=True) is True

    assert db.db_list_folders("admin") == []
    assert db.db_list_documents("admin") == []
    assert {doc["id"] for doc in db.db_list_documents("admin", only_trash=True)} == {
        "parent-doc",
        "child-doc",
    }


def test_permanent_document_delete_removes_folder_mapping(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("folder", "admin", "Folder", None, "#64748b")
    db.db_save_document("doc", "admin", "paper.pdf", "/x", 1, {})
    db.db_move_documents_to_folder(["doc"], "admin", "folder")

    assert db.db_delete_document("doc") is True

    with db.get_db() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM document_folders WHERE doc_id = ?",
            ("doc",),
        ).fetchone()[0] == 0


def test_bulk_translation_rows_groups_by_doc_id(isolated_dirs):
    """list_documents()의 N+1 쿼리를 대체하는 벌크 조회 함수 - 문서마다 새
    커넥션을 여는 대신 한 번의 커넥션으로 여러 문서의 번역 행을 모아온다."""
    db = isolated_dirs["db"]
    db.db_save_document("doc-1", "admin", "p1.pdf", "/x", 3, {})
    db.db_save_document("doc-2", "admin", "p2.pdf", "/x", 3, {})
    db.db_save_translation("doc-1", 1, "a", suffix="ko_formal")
    db.db_save_translation("doc-1", 2, "b", suffix="ko_formal")
    db.db_save_translation("doc-2", 5, "c", suffix="en_casual")

    rows = db.db_bulk_translation_rows(["doc-1", "doc-2"])
    assert sorted(r[0] for r in rows["doc-1"]) == [1, 2]
    assert {r[1] for r in rows["doc-1"]} == {"ko_formal"}
    assert sorted(r[0] for r in rows["doc-2"]) == [5]


def test_bulk_translation_rows_returns_empty_list_for_doc_without_translations(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_save_document("doc-1", "admin", "p1.pdf", "/x", 3, {})

    rows = db.db_bulk_translation_rows(["doc-1"])
    assert rows == {"doc-1": []}


def test_bulk_translation_rows_empty_doc_ids_returns_empty_dict(isolated_dirs):
    db = isolated_dirs["db"]
    assert db.db_bulk_translation_rows([]) == {}


def test_reading_analytics_v2_migrates_legacy_sessions(isolated_dirs):
    db = isolated_dirs["db"]
    pages = [
        {"page": page, "activeTime": 1, "scrollCoverage": 0.05, "interaction": {}}
        for page in range(1, 7)
    ] + [
        {
            "page": page, "activeTime": 600, "scrollCoverage": 0.8,
            "interaction": {"scroll": 10, "highlight": 1},
        }
        for page in range(7, 10)
    ]
    db.db_save_reading_session(
        session_id="legacy", username="admin", paper_id="paper",
        started_at="2026-08-10T01:00:00+00:00",
        ended_at="2026-08-10T02:00:00+00:00", active_reading_time=1806,
        version=1, page_sessions_json=json.dumps(pages),
        interaction_summary_json=json.dumps({"scroll": 30, "highlight": 3}),
        reading_depth="Browsing", reading_score=37.9, reading_confidence=42.2,
        verified_pages_count=3, total_pages=19, reading_activity="browsed",
        analytics_version=1,
    )

    db.db_migrate_reading_analytics_v2()

    migrated = db.db_get_reading_session("legacy", "admin")
    assert migrated["analytics_version"] == 2
    assert migrated["reading_activity"] == "read"
    assert migrated["reading_confidence"] >= 90
    assert migrated["reading_score"] >= 70
    assert db.db_get_user_reading_profile("admin")["session_count"] == 1


def test_reading_analytics_v3_builds_cumulative_page_evidence(isolated_dirs):
    db = isolated_dirs["db"]
    pages = [{
        "page": 3,
        "activeTime": 600,
        "visibleTime": 600,
        "scrollCoverage": 0.8,
        "interaction": {"highlight": 1},
    }]
    db.db_save_reading_session(
        session_id="v2-session", username="admin", paper_id="paper",
        started_at="2026-08-10T01:00:00+00:00",
        ended_at="2026-08-10T02:00:00+00:00", active_reading_time=600,
        version=1, page_sessions_json=json.dumps(pages),
        interaction_summary_json=json.dumps({"highlight": 1}),
        reading_depth="Reading", reading_score=60.0, reading_confidence=80.0,
        verified_pages_count=1, verified_pages_json="[3]", total_pages=10,
        reading_activity="read", analytics_version=2,
    )

    db.db_migrate_reading_analytics_v3()

    migrated = db.db_get_reading_session("v2-session", "admin")
    stats = db.db_get_paper_reading_stats("paper", "admin")
    assert migrated["analytics_version"] == 3
    assert stats["verified_pages_count"] == 1
    assert stats["meaningful_pages_count"] == 1
    assert stats["page_scores"][3] >= 50.0


def test_backfill_document_title_preserves_metadata_and_snapshot(
    isolated_dirs, tmp_path, monkeypatch,
):
    db = isolated_dirs["db"]
    pdf_path = tmp_path / "paper.pdf"
    pdf_path.write_bytes(b"placeholder")
    db.db_save_document(
        "paper-title", "admin", "uploaded-name.pdf", str(pdf_path), 5,
        {"last_read_at": "2026-08-10T00:00:00+00:00"},
    )
    db.db_add_reading_time("paper-title", "admin", "reading", 10)

    import services.pdf_parser as pdf_parser
    monkeypatch.setattr(
        pdf_parser, "get_pdf_metadata",
        lambda _path: {"title": "Extracted Research Title"},
    )

    db.db_backfill_document_titles()

    metadata = db.db_get_document("paper-title")["metadata"]
    assert metadata == {
        "last_read_at": "2026-08-10T00:00:00+00:00",
        "title": "Extracted Research Title",
    }
    with db.get_db() as conn:
        snapshot = conn.execute(
            "SELECT doc_title FROM reading_time WHERE doc_id = ?", ("paper-title",),
        ).fetchone()["doc_title"]
    assert snapshot == "Extracted Research Title"


def test_chat_ui_payload_persists_and_preserves_legacy_history_shape(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_save_document("doc-ui", "admin", "paper.pdf", "/x", 4, {"title": "Paper"})
    q_id = db.db_save_chat_message("doc-ui", "user", "핵심 수치를 보여줘")
    a_id = db.db_save_chat_message("doc-ui", "assistant", "정확도는 94.2%입니다.")
    assert q_id is not None and a_id is not None

    surface = {
        "version": "1.0",
        "surfaceId": f"msg_{a_id}",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [{"id": "root", "type": "Metric", "label": "Accuracy", "value": "94.2%"}],
        "dataModel": {},
    }
    db.db_save_chat_ui(a_id, surface)

    # include_revision=False keeps legacy exact dict shape when ui_payload is absent
    plain_history = db.db_get_chat_history("doc-ui", include_revision=False)
    assert plain_history[0] == {"role": "user", "content": "핵심 수치를 보여줘"}
    assert plain_history[1]["role"] == "assistant"
    assert plain_history[1]["ui"] == surface

    # include_revision=True includes `ui` on every row (None when absent)
    rich_history = db.db_get_chat_history("doc-ui", include_revision=True)
    assert rich_history[0]["ui"] is None
    assert rich_history[1]["ui"] == surface



def test_delete_folder_trashes_only_documents_of_the_given_mode(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("shared", "admin", "Shared", None, "#64748b")
    db.db_save_document("paper", "admin", "paper.pdf", "/x", 1, {}, document_mode="research")
    db.db_save_document("contract", "admin", "contract.pdf", "/x", 1, {}, document_mode="general", document_type="other")
    db.db_move_documents_to_folder(["paper", "contract"], "admin", "shared")

    assert db.db_delete_folder("shared", "admin", delete_papers=True, document_mode="research") is True

    assert {doc["id"] for doc in db.db_list_documents("admin", only_trash=True)} == {"paper"}
    assert {doc["id"] for doc in db.db_list_documents("admin")} == {"contract"}


def test_delete_folder_api_passes_the_document_mode(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("shared", "testuser", "Shared", None, "#64748b")
    db.db_save_document("contract", "testuser", "contract.pdf", "/x", 1, {}, document_mode="general", document_type="other")
    db.db_move_documents_to_folder(["contract"], "testuser", "shared")

    response = test_client.delete("/api/library/folders/shared", params={"delete_papers": True, "document_mode": "research"})

    assert response.status_code == 200
    assert {doc["id"] for doc in db.db_list_documents("testuser")} == {"contract"}
