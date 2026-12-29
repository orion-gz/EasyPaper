import io
import json
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from services import data_transfer as transfer


@pytest.fixture()
def dataset(isolated_dirs):
    db = isolated_dirs['db']
    root = isolated_dirs['library_dir']
    for user, doc in [('alice', 'paper-a'), ('alice', 'paper-b'), ('bob', 'private-b')]:
        folder = root / doc
        folder.mkdir()
        (folder / 'document.pdf').write_bytes(b'%PDF-test ' + doc.encode())
        db.db_save_document(doc, user, doc + '.pdf', str(folder / 'document.pdf'), 2, {'title': doc})
    (root / 'paper-a' / 'chat_images').mkdir()
    (root / 'paper-a' / 'chat_images' / 'qimg_1.png').write_bytes(b'image')
    (isolated_dirs['cache_dir'] / 'paper-a_page_1_ko.json').write_text('{"translation":"translated"}')
    with db.get_db() as conn:
        conn.execute("UPDATE documents SET is_deleted=1 WHERE id='paper-b'")
        conn.execute("INSERT INTO translations(doc_id,page_num,suffix,translation,saved_at) VALUES('paper-a',1,'ko','번역','now')")
        question = conn.execute("INSERT INTO chats(doc_id,role,content,created_at) VALUES('paper-a','user','why?','now')").lastrowid
        sample_ui = json.dumps({"version": "1.0", "surfaceId": "msg_1", "rootId": "root", "components": [{"id": "root", "type": "Badge", "label": "Verified"}], "dataModel": {}})
        answer = conn.execute("INSERT INTO chats(doc_id,role,content,ui_payload,created_at) VALUES('paper-a','assistant','because',?,'now')", (sample_ui,)).lastrowid
        conn.execute("INSERT INTO chats(doc_id,role,content,created_at) VALUES('private-b','user','private','now')")
        conn.execute("INSERT INTO chat_evidence(answer_message_id,doc_id,evidence_id,content_revision,page_num,quote,created_at) VALUES(?,'paper-a','e1',1,1,'quote','now')", (answer,))
        conn.execute("INSERT INTO compare_sessions VALUES('cmp_old','alice',?, 'now','now')", (json.dumps(['paper-a', 'paper-b']),))
        conn.execute("INSERT INTO chats(doc_id,role,content,created_at) VALUES('cmp_old','user','compare?','now')")
        concept = conn.execute("INSERT INTO concepts(name,normalized_name,created_at) VALUES('Science','science','now')").lastrowid
        conn.execute("INSERT INTO paper_concepts(doc_id,concept_id,created_at) VALUES('paper-a',?,'now')", (concept,))
        conn.execute("INSERT INTO question_papers(chat_id,doc_id,created_at) VALUES(?,'paper-a','now')", (question,))
        conn.execute("INSERT INTO question_concepts(chat_id,concept_id,created_at) VALUES(?,?,'now')", (question, concept))
        conn.execute("INSERT INTO folders VALUES('folder-a','alice',NULL,'Folder','#123456',0,'now','now')")
        conn.execute("INSERT INTO document_folders VALUES('paper-a','folder-a')")
        conn.execute("INSERT INTO annotations(doc_id,data,updated_at) VALUES('paper-a','{" + '"1":[]' + "}','now')")
        conn.execute("INSERT INTO memos(doc_id,data,updated_at) VALUES('paper-a','{" + '"1":[{"text":"memo"}]' + "}','now')")
        conn.execute("INSERT INTO reading_time(doc_id,username,day,category,seconds,updated_at) VALUES('paper-a','alice','2026-01-01','reading',120,'now')")
        conn.execute("INSERT INTO reading_sessions(id,username,paper_id,started_at,created_at,updated_at) VALUES('read-a','alice','paper-a','now','now','now')")
        conn.execute("INSERT INTO reading_page_evidence VALUES('alice','paper-a',1,1,120,1,'read-a','now')")
        conn.execute("INSERT INTO user_language_settings(username,ui_locale,default_source_language,target_language,updated_at) VALUES('alice','en','auto','ko','now')")
    return isolated_dirs


def backup(dataset, browser=None):
    target = io.BytesIO()
    transfer.export_archive('alice', browser or {}, target)
    target.seek(0)
    return target


def rewrite(source, mutate):
    with zipfile.ZipFile(source) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    manifest = json.loads(entries['manifest.json'])
    mutate(manifest, entries)
    entries['manifest.json'] = json.dumps(manifest).encode()
    target = io.BytesIO()
    with zipfile.ZipFile(target, 'w') as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    target.seek(0)
    return target


def test_roundtrip_preserves_data_and_isolates_users(dataset):
    archive = backup(dataset, {'easypaper_annotations_paper-a': '{}', 'easypaper_annotations_private-b': 'private', 'easypaper_api_key': 'secret', 'easypaper_ui_locale': 'en'})
    with zipfile.ZipFile(archive) as handle:
        data = json.loads(handle.read('manifest.json'))
        assert 'users' not in data['tables']
        assert 'private-b' not in str(data)
        assert 'secret' not in str(data)
        assert data['browser_data'] == {'easypaper_annotations_paper-a': '{}', 'easypaper_ui_locale': 'en'}
    archive.seek(0)
    result = transfer.import_archive('bob', archive)
    doc = result['id_map']['paper-a']
    assert result['documents'] == 2
    assert (dataset['library_dir'] / doc / 'document.pdf').read_bytes() == b'%PDF-test paper-a'
    assert (dataset['library_dir'] / doc / 'chat_images/qimg_1.png').read_bytes() == b'image'
    assert (dataset['cache_dir'] / f'{doc}_page_1_ko.json').exists()
    with dataset['db'].get_db() as conn:
        assert conn.execute('SELECT COUNT(*) FROM documents').fetchone()[0] == 5
        assert conn.execute('SELECT username FROM documents WHERE id=?', (doc,)).fetchone()[0] == 'bob'
        assert conn.execute('SELECT translation FROM translations WHERE doc_id=?', (doc,)).fetchone()[0] == '번역'
        assert conn.execute('SELECT is_deleted FROM documents WHERE id=?', (result['id_map']['paper-b'],)).fetchone()[0] == 1
        assert conn.execute('SELECT COUNT(*) FROM concepts').fetchone()[0] == 1
        restored_ui = conn.execute("SELECT ui_payload FROM chats WHERE doc_id=? AND role='assistant'", (doc,)).fetchone()[0]
        assert json.loads(restored_ui)["rootId"] == "root"
        assert conn.execute('SELECT seconds FROM reading_time WHERE doc_id=?', (doc,)).fetchone()[0] == 120
        evidence = conn.execute('SELECT * FROM reading_page_evidence WHERE paper_id=?', (doc,)).fetchone()
        assert conn.execute('SELECT paper_id FROM reading_sessions WHERE id=?', (evidence['source_session_id'],)).fetchone()[0] == doc
        assert conn.execute('SELECT COUNT(*) FROM chat_evidence e JOIN chats c ON c.id=e.answer_message_id WHERE e.doc_id=? AND c.doc_id=?', (doc, doc)).fetchone()[0] == 1
        assert conn.execute('SELECT COUNT(*) FROM question_papers q JOIN chats c ON c.id=q.chat_id WHERE q.doc_id=? AND c.doc_id=?', (doc, doc)).fetchone()[0] == 1
        compare = conn.execute('SELECT * FROM compare_sessions WHERE username="bob"').fetchone()
        assert compare['id'] == result['id_map']['cmp_old']
        assert conn.execute('SELECT content FROM chats WHERE doc_id=?', (compare['id'],)).fetchone()[0] == 'compare?'
    # Repeated imports deliberately append without ID collisions.
    archive.seek(0)
    again = transfer.import_archive('bob', archive)
    assert again['id_map']['paper-a'] != doc


@pytest.mark.parametrize('damage', ['checksum', 'traversal', 'version', 'reference', 'table', 'original'])
def test_invalid_import_leaves_database_and_files_unchanged(dataset, damage):
    def mutate(manifest, entries):
        if damage == 'checksum':
            entries['library/paper-a/document.pdf'] = b'corrupt'
        elif damage == 'traversal':
            entries['../outside'] = b'bad'
        elif damage == 'version':
            manifest['version'] = 999
        elif damage == 'reference':
            manifest['tables']['chat_evidence'][0]['answer_message_id'] = 99999
        elif damage == 'table':
            manifest['tables']['users'] = []
        else:
            del entries['library/paper-a/document.pdf']
            del manifest['files']['library/paper-a/document.pdf']
    archive = rewrite(backup(dataset), mutate)
    before = sorted(str(p) for p in dataset['library_dir'].rglob('*'))
    with pytest.raises(transfer.InvalidArchive):
        transfer.import_archive('bob', archive)
    assert sorted(str(p) for p in dataset['library_dir'].rglob('*')) == before
    with dataset['db'].get_db() as conn:
        assert conn.execute('SELECT COUNT(*) FROM documents').fetchone()[0] == 3
        assert conn.execute('SELECT COUNT(*) FROM chats').fetchone()[0] == 4


def test_file_publish_failure_rolls_back_database(dataset, monkeypatch):
    archive = backup(dataset)
    def fail(*args, **kwargs):
        raise OSError('disk full')
    monkeypatch.setattr(transfer.shutil, 'copyfileobj', fail)
    with pytest.raises(OSError, match='disk full'):
        transfer.import_archive('bob', archive)
    assert sorted(p.name for p in dataset['library_dir'].iterdir()) == ['paper-a', 'paper-b', 'private-b']
    with dataset['db'].get_db() as conn:
        assert conn.execute('SELECT COUNT(*) FROM documents').fetchone()[0] == 3


def test_html_original_roundtrip(dataset):
    root = dataset['library_dir'] / 'paper-a'
    (root / 'article').mkdir()
    (root / 'article/article.json').write_text('{"units":[]}')
    with dataset['db'].get_db() as conn:
        conn.execute("UPDATE documents SET content_kind='html_article' WHERE id='paper-a'")
    result = transfer.import_archive('bob', backup(dataset))
    doc = dataset['db'].db_get_document(result['id_map']['paper-a'])
    assert Path(doc['pdf_path']).read_text() == '{"units":[]}'


def test_endpoint_auth_and_roundtrip(dataset):
    from routers.data_transfer import router
    from services.auth import get_current_user
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: 'alice'
    with TestClient(app) as client:
        response = client.post('/user-data/export', json={'easypaper_ui_locale': 'ko'})
        assert response.status_code == 200
        assert response.headers['content-type'] == 'application/zip'
        imported = client.post('/user-data/import', content=response.content, headers={'Content-Type': 'application/zip'})
        assert imported.status_code == 200, imported.text
        assert imported.json()['documents'] == 2
        assert client.post('/user-data/import', content=b'bad').status_code == 400
    app.dependency_overrides.clear()
    # Assert both operations always depend on the authentication boundary.
    for route in app.routes:
        if route.path.startswith('/user-data/'):
            assert any(dep.call is get_current_user for dep in route.dependant.dependencies)


def test_historical_reading_and_receipts_roundtrip(dataset):
    with dataset['db'].get_db() as conn:
        conn.execute("INSERT INTO reading_time_receipts VALUES('alice','request-a')")
        conn.execute("INSERT INTO reading_time(doc_id,username,day,category,seconds,updated_at) VALUES('deleted','alice','2026-01-01','reading',60,'now')")
        conn.execute("INSERT INTO reading_sessions(id,username,paper_id,started_at,created_at,updated_at) VALUES('read-deleted','alice','deleted','now','now','now')")
        conn.execute("INSERT INTO document_tasks(id,doc_id,kind,status,created_at,updated_at) VALUES('task-a','paper-a','translation','running','now','now')")
        conn.execute("INSERT INTO document_task_pages(task_id,page_num,status,updated_at) VALUES('task-a',1,'running','now')")
    result = transfer.import_archive('bob', backup(dataset))
    assert result['documents'] == 2
    with dataset['db'].get_db() as conn:
        assert conn.execute('SELECT doc_id FROM reading_time WHERE username="bob" AND seconds=60').fetchone()[0] == result['id_map']['deleted']
        assert conn.execute('SELECT paper_id FROM reading_sessions WHERE id=?', (result['id_map']['read-deleted'],)).fetchone()[0] == result['id_map']['deleted']
        assert conn.execute('SELECT request_id FROM reading_time_receipts WHERE username="bob"').fetchone()[0] == result['id_map']['request-a']
        assert conn.execute('SELECT status FROM document_tasks WHERE doc_id=?', (result['id_map']['paper-a'],)).fetchone()[0] == 'cancelled'


def test_expanded_archive_limit(dataset, monkeypatch):
    archive = backup(dataset)
    monkeypatch.setattr(transfer, 'MAX_EXPANDED_BYTES', 1)
    with pytest.raises(transfer.InvalidArchive, match='size limit'):
        transfer.import_archive('bob', archive)


def test_stream_upload_limit(dataset, monkeypatch):
    from routers.data_transfer import router
    from services.auth import get_current_user
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: 'alice'
    monkeypatch.setattr(transfer, 'MAX_ARCHIVE_BYTES', 3)
    with TestClient(app) as client:
        assert client.post('/user-data/import', content=b'1234').status_code == 413


@pytest.mark.parametrize('deleted', [('paper-b',), ('paper-a', 'paper-b')])
def test_comparison_history_survives_deleted_sources(dataset, deleted):
    db = dataset['db']
    with db.get_db() as conn:
        conn.execute("INSERT INTO chats(doc_id,role,content,created_at) VALUES('cmp_old','assistant','comparison answer','now')")
        conn.execute("INSERT INTO compare_sessions VALUES('cmp_private','bob','[\"private-b\"]','now','now')")
        conn.execute("INSERT INTO chats(doc_id,role,content,created_at) VALUES('cmp_private','user','private comparison','now')")
    for doc_id in deleted:
        db.db_delete_document(doc_id)
    archive = backup(dataset)
    with zipfile.ZipFile(archive) as handle:
        manifest = json.loads(handle.read('manifest.json'))
        assert [row['id'] for row in manifest['tables']['compare_sessions']] == ['cmp_old']
        assert 'private comparison' not in str(manifest)
        for doc_id in deleted:
            assert not any(name.startswith(f'library/{doc_id}/') for name in handle.namelist())
    archive.seek(0)
    result = transfer.import_archive('bob', archive)
    assert result['documents'] == 2 - len(deleted)
    with db.get_db() as conn:
        comparison = conn.execute('SELECT doc_ids FROM compare_sessions WHERE id=?', (result['id_map']['cmp_old'],)).fetchone()
        assert json.loads(comparison['doc_ids']) == [result['id_map']['paper-a'], result['id_map']['paper-b']]
        history = conn.execute('SELECT content FROM chats WHERE doc_id=? ORDER BY id', (result['id_map']['cmp_old'],)).fetchall()
        assert [row['content'] for row in history] == ['compare?', 'comparison answer']
        for doc_id in deleted:
            assert not conn.execute('SELECT 1 FROM documents WHERE id=?', (result['id_map'][doc_id],)).fetchone()
        if 'paper-a' in deleted:
            reading = conn.execute('SELECT paper_id FROM reading_sessions WHERE id=?', (result['id_map']['read-a'],)).fetchone()
            assert reading['paper_id'] == result['id_map']['paper-a']
    # A restored archive must also preserve deleted-paper comparisons on re-export.
    again = io.BytesIO()
    transfer.export_archive('bob', {}, again)
    again.seek(0)
    with zipfile.ZipFile(again) as handle:
        manifest = json.loads(handle.read('manifest.json'))
        assert any(row['id'] == result['id_map']['cmp_old'] for row in manifest['tables']['compare_sessions'])


@pytest.mark.parametrize('username', ['alice', 'bob'])
def test_primer_reference_cache_points_to_imported_documents(dataset, username):
    from services.primer import get_cached_primer, _primer_cache_suffix
    content = {
        'hook': 'paper-b', 'questions': ['Explain paper-b'],
        'citation_graph': {
            'library': [{'doc_id': 'paper-b', 'title': 'paper-b', 'ref_num': 1},
                        {'doc_id': 'missing', 'title': 'Deleted source', 'ref_num': 2}],
            'external': [{'title': 'paper-b', 'url': 'https://example.com/paper-b'}],
        },
    }
    with dataset['db'].get_db() as conn:
        conn.execute("INSERT INTO page_insights(doc_id,page_num,kind,suffix,content,saved_at) VALUES('paper-a',0,'primer_v2',?,?,'now')", (_primer_cache_suffix('auto', 'ko'), json.dumps(content)))
    restored = transfer.import_archive(username, backup(dataset))
    # Exercise the same cache getter used by the primer endpoint.
    actual = get_cached_primer(restored['id_map']['paper-a'])
    assert actual['citation_graph']['library'] == [
        {'doc_id': restored['id_map']['paper-b'], 'title': 'paper-b', 'ref_num': 1},
    ]
    assert actual['hook'] == content['hook']
    assert actual['questions'] == content['questions']
    assert actual['citation_graph']['external'] == content['citation_graph']['external']
    linked = dataset['db'].db_get_document(actual['citation_graph']['library'][0]['doc_id'])
    assert linked['username'] == username
    assert linked['id'] != 'paper-b'


@pytest.mark.parametrize('kind,content', [
    ('summary', '{"doc_id":"paper-b","text":"paper-b"}'),
    ('primer_v2', 'legacy non-JSON result'),
    ('primer_v2', '{"hook":"paper-b"}'),
    ('primer_v2', '["paper-b"]'),
])
def test_reference_remapping_leaves_unrelated_content_intact(kind, content):
    assert transfer._remap_insight_references(kind, content, {'paper-b': 'new'}) == content


def test_chat_ui_payload_remaps_doc_ids_and_strips_malicious_sandbox_on_import():
    raw_surface = {
        "version": "1.0",
        "surfaceId": "msg_1",
        "catalogId": "https://easypaper.app/catalogs/reader-primitives/v1/catalog.json",
        "rootId": "root",
        "components": [
            {"id": "root", "type": "Column", "children": ["chip_ok", "chip_stale", "btn_cmp", "evil_vis"]},
            {"id": "chip_ok", "type": "CitationChip", "page_num": 2, "label": "p.2", "doc_id": "old_doc_a"},
            {"id": "chip_stale", "type": "CitationChip", "page_num": 1, "label": "stale", "doc_id": "unowned_doc"},
            {
                "id": "btn_cmp",
                "type": "Button",
                "label": "Compare",
                "variant": "secondary",
                "action": {"scope": "local", "name": "compare_docs", "doc_ids": ["old_doc_a", "old_doc_b"]},
            },
            {
                "id": "evil_vis",
                "type": "SandboxVisual",
                "title": "Evil",
                "html": '<meta http-equiv="refresh" content="0;url=https://evil.test">',
                "css": "",
                "js": 'fetch("https://evil.test")',
                "height": 240,
                "fallbackText": "Blocked unsafe",
            },
        ],
        "dataModel": {"__proto__": {"polluted": True}, "ok": 1},
    }
    remapped_raw = transfer._remap_and_validate_chat_ui(
        json.dumps(raw_surface),
        live_document_ids={"old_doc_a": "new_doc_a", "old_doc_b": "new_doc_b"},
        total_pages_by_new_doc={"new_doc_a": 10, "new_doc_b": 8},
        default_doc_id="new_doc_a",
    )
    assert remapped_raw is not None
    remapped = json.loads(remapped_raw)
    by_id = {c["id"]: c for c in remapped["components"]}
    assert by_id["chip_ok"]["doc_id"] == "new_doc_a"
    assert "chip_stale" not in by_id
    assert by_id["btn_cmp"]["action"]["doc_ids"] == ["new_doc_a", "new_doc_b"]
    assert by_id["evil_vis"]["type"] == "Text"
    assert by_id["evil_vis"]["text"] == "Blocked unsafe"
    assert "__proto__" not in remapped["dataModel"]
    assert remapped["dataModel"]["ok"] == 1


def test_chat_ui_payload_remaps_compare_diff_left_and_right_doc_ids():
    raw_surface = {
        "version": "1.0",
        "surfaceId": "cmp_5",
        "rootId": "diff",
        "components": [{
            "id": "diff",
            "type": "CompareDiff",
            "title": "Compare",
            "leftTitle": "A",
            "rightTitle": "B",
            "items": [{
                "aspect": "Method",
                "left": "Old",
                "right": "New",
                "left_doc_id": "old_a",
                "left_page_num": 2,
                "right_doc_id": "old_b",
                "right_page_num": 3,
            }],
        }],
        "dataModel": {},
    }
    remapped_raw = transfer._remap_and_validate_chat_ui(
        json.dumps(raw_surface),
        live_document_ids={"old_a": "new_a", "old_b": "new_b"},
        total_pages_by_new_doc={"new_a": 5, "new_b": 6},
        default_doc_id=None,
    )
    assert remapped_raw is not None
    item = json.loads(remapped_raw)["components"][0]["items"][0]
    assert item["left_doc_id"] == "new_a"
    assert item["right_doc_id"] == "new_b"


def test_chat_ui_payload_remaps_all_five_new_widgets_and_blocks_deep_recursion():
    raw_surface = {
        "version": "1.0",
        "surfaceId": "all5_remap",
        "rootId": "root",
        "components": [
            {"id": "root", "type": "Column", "children": ["algo", "plot", "hm", "tl", "diff"]},
            {"id": "algo", "type": "AlgorithmStepper", "steps": [{"title": "Step 1", "doc_id": "old_a", "page_num": 2}]},
            {"id": "plot", "type": "LineScatterChart", "series": [{"label": "S", "points": [{"x": 1, "y": 2, "doc_id": "old_a", "page_num": 3}]}]},
            {"id": "hm", "type": "MatrixHeatmap", "rows": ["R1"], "cols": ["C1"], "values": [[0.5]], "doc_id": "old_b", "page_num": 4},
            {"id": "tl", "type": "Timeline", "events": [
                {"date": "2024", "title": "Doc only", "doc_id": "old_b"},
                {"date": "2025", "title": "Paged", "doc_id": "old_a", "page_num": 1},
            ]},
            {"id": "diff", "type": "CompareDiff", "leftTitle": "A", "rightTitle": "B", "items": [
                {"aspect": "Cost", "left": "High", "right": "Low", "left_doc_id": "foreign_doc", "left_page_num": 1, "right_doc_id": "old_b", "right_page_num": 5},
            ]},
        ],
        "dataModel": {},
    }
    remapped_raw = transfer._remap_and_validate_chat_ui(
        json.dumps(raw_surface),
        live_document_ids={"old_a": "new_a", "old_b": "new_b"},
        total_pages_by_new_doc={"new_a": 5, "new_b": 6},
        default_doc_id=None,
    )
    assert remapped_raw is not None
    by_id = {c["id"]: c for c in json.loads(remapped_raw)["components"]}
    assert by_id["algo"]["steps"][0]["doc_id"] == "new_a"
    assert by_id["plot"]["series"][0]["points"][0]["doc_id"] == "new_a"
    assert by_id["hm"]["doc_id"] == "new_b"
    assert by_id["tl"]["events"][0]["doc_id"] == "new_b"
    assert by_id["tl"]["events"][1]["doc_id"] == "new_a"
    assert "left_doc_id" not in by_id["diff"]["items"][0]
    assert "left_page_num" not in by_id["diff"]["items"][0]
    assert by_id["diff"]["items"][0]["right_doc_id"] == "new_b"

    # Deeply nested untrusted payload must return None instead of raising RecursionError
    nested = {"leaf": 1}
    for _ in range(60):
        nested = {"nested": nested}
    assert transfer._remap_and_validate_chat_ui(
        json.dumps(nested),
        live_document_ids={"old_a": "new_a"},
        total_pages_by_new_doc={"new_a": 5},
        default_doc_id="new_a",
    ) is None


def _fresh_conversation(dataset, user='alice', doc='paper-a'):
    from services.conversations import create_conversation
    conv = create_conversation(user, 'document', doc, 'fresh')
    dataset['db'].db_save_chat_message(doc, 'user', 'q', conversation_id=conv['id'])
    dataset['db'].db_save_chat_message(doc, 'assistant', 'a', conversation_id=conv['id'])
    return conv


def test_roundtrip_keeps_conversations_and_their_messages(dataset):
    from services.conversations import conversation_messages, list_conversations
    _fresh_conversation(dataset)
    list_conversations('alice')  # writes the derived legacy row; export must not carry it
    with zipfile.ZipFile(backup(dataset)) as handle:
        rows = json.loads(handle.read('manifest.json'))['tables']['conversations']
        assert [r['title'] for r in rows] == ['fresh']
    result = transfer.import_archive('carol', backup(dataset))
    convs = list_conversations('carol', kind='document')
    assert sorted(c['title'] for c in convs) == ['fresh', 'why?']
    fresh = next(c for c in convs if not c['legacy'])
    assert fresh['target'] == result['id_map']['paper-a']
    assert fresh['session_key'] == f"{fresh['target']}/conv/{fresh['id']}"
    assert [m['content'] for m in conversation_messages(fresh)] == ['q', 'a']
    legacy = next(c for c in convs if c['legacy'])
    assert [m['content'] for m in conversation_messages(legacy)] == ['why?', 'because']


def test_import_accepts_archive_without_conversations_table(dataset):
    def drop(manifest, entries):
        manifest['tables'].pop('conversations', None)
    transfer.import_archive('carol', rewrite(backup(dataset), drop))


def test_export_drops_messages_of_a_deleted_conversation(dataset, monkeypatch):
    from services.conversations import delete_conversation
    monkeypatch.setattr('services.library.reset_cli_session', lambda key: None)
    conv = _fresh_conversation(dataset)
    delete_conversation(conv['id'], 'alice')
    # An answer that finished streaming after the delete lands without its conversation.
    dataset['db'].db_save_chat_message('paper-a', 'assistant', 'late', conversation_id=conv['id'])
    transfer.import_archive('carol', backup(dataset))


def _screen_conversations(dataset, user='alice'):
    from services.conversations import compare_key, create_conversation
    db = dataset['db']
    db.db_create_whiteboard('wb_old', user, 'Board', '{}', '{}')
    convs = {kind: create_conversation(user, kind, target, kind) for kind, target in (
        ('graph', 'graph'), ('whiteboard', 'wb_old'), ('compare', 'paper-a,paper-gone'), ('library', 'research'))}
    db.db_upsert_compare_session(compare_key(['paper-a', 'paper-gone']), user, ['paper-a', 'paper-gone'])
    for kind, conv in convs.items():
        key = compare_key(['paper-a', 'paper-gone']) if kind == 'compare' else conv['id']
        db.db_save_chat_message(key, 'user', f'{kind} q', conversation_id=conv['id'])
        db.db_save_chat_message(key, 'assistant', f'{kind} a', conversation_id=conv['id'])
    return convs


def test_export_import_keeps_graph_whiteboard_and_compare_conversations(dataset):
    from services.conversations import compare_target, conversation_messages, list_conversations
    _screen_conversations(dataset)
    result = transfer.import_archive('carol', backup(dataset))
    rows = {r['kind']: r for r in list_conversations('carol') if not r['legacy']}
    assert set(rows) == {'graph', 'whiteboard', 'compare', 'library'}
    assert rows['whiteboard']['target'] in {b['id'] for b in dataset['db'].db_list_whiteboards('carol')}
    assert rows['compare']['target'] == compare_target([result['id_map']['paper-a'], result['id_map']['paper-gone']])
    assert rows['library']['target'] == 'research' and rows['library']['session_key'] == f"conv_{rows['library']['id']}"
    assert rows['graph']['session_key'] == f"conv_{rows['graph']['id']}"
    for kind in ('graph', 'whiteboard', 'compare', 'library'):
        assert [m['content'] for m in conversation_messages(rows[kind])] == [f'{kind} q', f'{kind} a']


def test_import_skips_conversation_of_a_missing_whiteboard(dataset):
    from services.conversations import list_conversations
    _screen_conversations(dataset)

    def drop_board(manifest, entries):
        manifest['tables']['research_whiteboards'] = []
    transfer.import_archive('carol', rewrite(backup(dataset), drop_board))
    assert {r['kind'] for r in list_conversations('carol') if not r['legacy']} == {'graph', 'compare', 'library'}
    with dataset['db'].get_db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM chats WHERE content LIKE 'whiteboard%'").fetchone()[0] == 2  # alice's only


def test_roundtrip_keeps_paper_group_names_and_the_papers_of_graph_chats(dataset):
    from services.conversations import add_conversation_docs, create_conversation
    graph = create_conversation('alice', 'graph', 'graph', 'Graph chat')
    add_conversation_docs(graph['id'], ['paper-a'])
    with dataset['db'].get_db() as conn:
        conn.execute("INSERT INTO chat_paper_groups VALUES('alice','paper-a','My group',3,1)")
        conn.execute("INSERT INTO chat_paper_groups VALUES('bob','private-b','Private',NULL,0)")

    archive = backup(dataset)
    with zipfile.ZipFile(archive) as handle:
        assert 'Private' not in handle.read('manifest.json').decode()
    paper = transfer.import_archive('carol', archive)['id_map']['paper-a']
    with dataset['db'].get_db() as conn:
        groups = [tuple(row) for row in conn.execute("SELECT doc_id,title,pin_order,locked FROM chat_paper_groups WHERE username='carol'")]
        docs = [row['doc_id'] for row in conn.execute(
            "SELECT d.doc_id FROM conversation_docs d JOIN conversations c ON c.id=d.conversation_id WHERE c.username='carol'")]
    assert groups == [(paper, 'My group', 3, 1)]
    assert docs == [paper]


def test_roundtrip_keeps_what_the_chats_remember_from_elsewhere(dataset):
    """A chat about a paper that was deleted for good stays out of it, and what an answer looked up still opens."""
    from services.conversations import add_conversation_docs, create_conversation
    from services.memory_items import Shelf
    from services.whiteboards import create_whiteboard
    db = dataset['db']

    def say(answer, paper):
        graph = create_conversation('alice', 'graph', 'graph', 'Why?')['id']
        db.db_save_chat_message(graph, 'user', 'Why?', conversation_id=graph)
        add_conversation_docs(graph, [paper])
        return db.db_save_chat_message(graph, 'assistant', answer, conversation_id=graph)

    board = create_whiteboard('alice', 'Board', state={})['id']
    looked_up = {'memory': [{'id': 'paper-a', 'kind': 'paper'}, {'id': board, 'kind': 'board'}]}
    db.db_save_chat_verification(say('about a', 'paper-a'), looked_up)
    db.db_save_paper2code_chat('paper-a', 'assistant', 'code', evidence_verification=looked_up)
    say('about b', 'paper-b')
    db.db_delete_document('paper-b')

    ids = transfer.import_archive('carol', backup(dataset))['id_map']
    assert [item.text for item in Shelf('carol').items() if 'about' in item.text] == ['Q: Why?\nA: about a']
    with db.get_db() as conn:
        for row in conn.execute("SELECT evidence_verification FROM chats WHERE content='about a' AND id > ? UNION ALL "
                                "SELECT evidence_verification FROM paper2code_chats WHERE doc_id=?",
                                (conn.execute("SELECT MIN(id) FROM chats WHERE content='about a'").fetchone()[0], ids['paper-a'])).fetchall():
            assert [source['id'] for source in json.loads(row[0])['memory']] == [ids['paper-a'], ids[board]]


def test_import_ignores_paper_groups_of_papers_that_are_not_in_the_backup(dataset):
    def foreign(manifest, _entries):
        manifest['chat_lists'] = {'chat_paper_groups': [{'doc_id': 'private-b', 'title': 'x', 'pin_order': None, 'locked': 0}],
                                  'conversation_docs': [{'conversation_id': 'nope', 'doc_id': 'private-b'}]}
    transfer.import_archive('carol', rewrite(backup(dataset), foreign))
    with dataset['db'].get_db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM chat_paper_groups WHERE username='carol'").fetchone()[0] == 0
        assert conn.execute('SELECT COUNT(*) FROM conversation_docs').fetchone()[0] == 0
