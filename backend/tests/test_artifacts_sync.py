"""Artifacts Vault backup/restore archives and OPTIONAL_KEYS three-way sync."""
import json
import zipfile

import pytest

from services import data_transfer as transfer, library_sync as sync
from services.conversations import create_conversation
from test_desktop_sync import TARGET
from test_glossary_sync import desktop
from test_user_data_transfer import backup, dataset, rewrite


def _make_surface(label='Verified', doc_id=None):
    comp = {'id': 'root', 'type': 'Badge', 'label': label}
    if doc_id is not None:
        comp['doc_id'] = doc_id
    return {
        'version': '1.0',
        'surfaceId': f'surf_{label}',
        'rootId': 'root',
        'components': [comp],
        'dataModel': {},
    }


def _insert_artifact(
    conn,
    artifact_id,
    username,
    *,
    title='Visual',
    caption='Caption',
    artifact_kind='a2ui',
    source_kind='chat_document',
    source_conversation_id=None,
    source_message_id=None,
    document_mode='research',
    payload=None,
    payload_hash='hash_1',
    pin_order=None,
    created_at='2026-12-30T00:00:00+00:00',
    updated_at='2026-12-30T00:00:00+00:00',
    doc_ids=(),
):
    payload_json = json.dumps(payload or _make_surface(), sort_keys=True, ensure_ascii=False)
    conn.execute(
        '''INSERT INTO artifacts (
               id, username, title, caption, artifact_kind, source_kind,
               source_conversation_id, source_message_id, document_mode,
               payload_json, payload_hash, pin_order, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        (
            artifact_id, username, title, caption, artifact_kind, source_kind,
            source_conversation_id, source_message_id, document_mode,
            payload_json, payload_hash, pin_order, created_at, updated_at,
        ),
    )
    for doc_id in doc_ids:
        conn.execute('INSERT INTO artifact_docs (artifact_id, doc_id) VALUES (?, ?)', (artifact_id, doc_id))


def _artifact_row(payload_id='art_1', **overrides):
    row = {
        'id': payload_id,
        'username': 'sync-account',
        'title': 'Original',
        'caption': 'Cap',
        'artifact_kind': 'a2ui',
        'source_kind': 'brief',
        'source_conversation_id': None,
        'source_message_id': None,
        'document_mode': 'research',
        'payload_json': json.dumps(_make_surface(), sort_keys=True, ensure_ascii=False),
        'payload_hash': 'h_same',
        'pin_order': None,
        'created_at': '2026-12-30T01:00:00+00:00',
        'updated_at': '2026-12-30T01:00:00+00:00',
    }
    row.update(overrides)
    return row


def _user_artifacts(db, username):
    with db.get_db() as conn:
        rows = [dict(r) for r in conn.execute(
            'SELECT * FROM artifacts WHERE username = ? ORDER BY id', (username,)
        ).fetchall()]
        for row in rows:
            row['doc_ids'] = [r['doc_id'] for r in conn.execute(
                'SELECT doc_id FROM artifact_docs WHERE artifact_id = ? ORDER BY doc_id', (row['id'],)
            ).fetchall()]
        return rows


def test_export_import_roundtrip_preserves_artifacts_and_remaps_ids(dataset):
    db = dataset['db']
    conv = create_conversation('alice', 'document', 'paper-a', 'Artifact chat')
    msg_id = db.db_save_chat_message('paper-a', 'assistant', 'here is a visual', conversation_id=conv['id'])
    with db.get_db() as conn:
        _insert_artifact(
            conn, 'art_alice_1', 'alice',
            title='Alice Visual',
            caption='Important chart',
            artifact_kind='sandbox_visual',
            source_kind='chat_document',
            source_conversation_id=conv['id'],
            source_message_id=msg_id,
            document_mode='research',
            payload=_make_surface('Chart', doc_id='paper-a'),
            payload_hash='hash_alice',
            pin_order=0,
            doc_ids=['paper-a'],
        )
        _insert_artifact(
            conn, 'art_bob_private', 'bob',
            title='Bob Secret',
            payload_hash='hash_bob',
            doc_ids=['private-b'],
        )

    archive = backup(dataset)
    with zipfile.ZipFile(archive) as zf:
        manifest = json.loads(zf.read('manifest.json'))
    assert 'artifacts' not in manifest['tables']
    assert 'artifact_docs' not in manifest['tables']
    assert 'Bob Secret' not in json.dumps(manifest)
    assert len(manifest['artifacts']['items']) == 1
    assert manifest['artifacts']['items'][0]['id'] == 'art_alice_1'
    assert manifest['artifacts']['doc_links'] == [{'artifact_id': 'art_alice_1', 'doc_id': 'paper-a'}]

    archive.seek(0)
    result = transfer.import_archive('carol', archive)
    new_doc = result['id_map']['paper-a']
    carol_artifacts = _user_artifacts(db, 'carol')
    assert len(carol_artifacts) == 1
    restored = carol_artifacts[0]
    assert restored['id'] != 'art_alice_1'
    assert restored['username'] == 'carol'
    assert restored['title'] == 'Alice Visual'
    assert restored['caption'] == 'Important chart'
    assert restored['artifact_kind'] == 'sandbox_visual'
    assert restored['source_kind'] == 'chat_document'
    assert restored['pin_order'] == 0
    assert restored['payload_hash'] == 'hash_alice'
    assert restored['doc_ids'] == [new_doc]
    assert json.loads(restored['payload_json'])['components'][0]['doc_id'] == new_doc
    with db.get_db() as conn:
        conv_row = conn.execute(
            'SELECT id, username FROM conversations WHERE id = ?', (restored['source_conversation_id'],)
        ).fetchone()
        assert conv_row and conv_row['username'] == 'carol'
        msg_row = conn.execute(
            'SELECT id, doc_id, conversation_id FROM chats WHERE id = ?', (restored['source_message_id'],)
        ).fetchone()
        assert msg_row and msg_row['doc_id'] == new_doc and msg_row['conversation_id'] == conv_row['id']

    # Repeated import appends cleanly without primary key collisions.
    archive.seek(0)
    transfer.import_archive('carol', archive)
    assert len(_user_artifacts(db, 'carol')) == 2


def test_import_drops_unmapped_doc_links_and_clears_missing_source_refs(dataset):
    with dataset['db'].get_db() as conn:
        _insert_artifact(conn, 'art_1', 'alice', title='Orphaned refs', doc_ids=['paper-a'])

    def inject_missing_refs(manifest, _entries):
        manifest['artifacts']['items'][0]['source_conversation_id'] = 'missing_conv'
        manifest['artifacts']['items'][0]['source_message_id'] = 999999
        manifest['artifacts']['doc_links'].append({'artifact_id': 'art_1', 'doc_id': 'private-b'})

    result = transfer.import_archive('carol', rewrite(backup(dataset), inject_missing_refs))
    restored = _user_artifacts(dataset['db'], 'carol')
    assert len(restored) == 1
    assert restored[0]['doc_ids'] == [result['id_map']['paper-a']]
    assert restored[0]['source_conversation_id'] is None
    assert restored[0]['source_message_id'] is None


def test_import_older_backup_without_artifacts_preserves_existing(dataset):
    with dataset['db'].get_db() as conn:
        _insert_artifact(conn, 'art_bob_keep', 'bob', title='Keep Me', doc_ids=['private-b'])

    def strip_artifacts(manifest, _entries):
        manifest.pop('artifacts', None)

    transfer.import_archive('bob', rewrite(backup(dataset), strip_artifacts))
    bob_artifacts = _user_artifacts(dataset['db'], 'bob')
    assert [(a['id'], a['title'], a['doc_ids']) for a in bob_artifacts] == [
        ('art_bob_keep', 'Keep Me', ['private-b'])
    ]


def test_merge_artifacts_lww_edit_vs_edit():
    base = {'items': [_artifact_row('art_1', title='Base', updated_at='2026-12-30T01:00:00+00:00')],
            'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    older_local = {'items': [_artifact_row('art_1', title='Local Old', updated_at='2026-12-30T02:00:00+00:00')],
                   'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    newer_remote = {'items': [_artifact_row('art_1', title='Remote New', updated_at='2026-12-30T03:00:00+00:00')],
                    'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    merged = sync.merge_artifacts(base, older_local, newer_remote, {'doc_1'})
    assert [i['title'] for i in merged['items']] == ['Remote New']

    newer_local = {'items': [_artifact_row('art_1', title='Local New', updated_at='2026-12-30T04:00:00+00:00')],
                   'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    merged2 = sync.merge_artifacts(base, newer_local, newer_remote, {'doc_1'})
    assert [i['title'] for i in merged2['items']] == ['Local New']

    # Deterministic tie-break on identical updated_at: local wins.
    tied_local = {'items': [_artifact_row('art_1', title='Local Tie', updated_at='2026-12-30T05:00:00+00:00')],
                  'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    tied_remote = {'items': [_artifact_row('art_1', title='Remote Tie', updated_at='2026-12-30T05:00:00+00:00')],
                   'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    merged3 = sync.merge_artifacts(base, tied_local, tied_remote, {'doc_1'})
    assert [i['title'] for i in merged3['items']] == ['Local Tie']


def test_merge_artifacts_edit_vs_delete_keeps_edited_without_conflict():
    base = {'items': [_artifact_row('art_1', title='Base', updated_at='2026-12-30T01:00:00+00:00')],
            'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    edited = {'items': [_artifact_row('art_1', title='Renamed', pin_order=0, updated_at='2026-12-30T02:00:00+00:00')],
              'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    deleted = {'items': [], 'doc_links': []}

    # Local edited, remote deleted -> edit wins (no SyncConflict)
    assert [i['title'] for i in sync.merge_artifacts(base, edited, deleted, {'doc_1'})['items']] == ['Renamed']
    # Remote edited, local deleted -> edit wins (no SyncConflict)
    assert [i['title'] for i in sync.merge_artifacts(base, deleted, edited, {'doc_1'})['items']] == ['Renamed']
    # Local untouched, remote deleted -> deleted
    assert sync.merge_artifacts(base, base, deleted, {'doc_1'}) == {'items': [], 'doc_links': []}
    # Local deleted, remote untouched -> deleted
    assert sync.merge_artifacts(base, deleted, base, {'doc_1'}) == {'items': [], 'doc_links': []}


def test_merge_artifacts_deduplicates_dual_device_backfill_and_drops_deleted_doc_links():
    local = {
        'items': [
            _artifact_row('art_bf_local', source_kind='brief', payload_hash='bf_hash_1',
                          title='Backfilled Local', updated_at='2026-12-30T02:00:00+00:00'),
        ],
        'doc_links': [
            {'artifact_id': 'art_bf_local', 'doc_id': 'doc_1'},
            {'artifact_id': 'art_bf_local', 'doc_id': 'doc_deleted'},
        ],
    }
    remote = {
        'items': [
            _artifact_row('art_bf_remote', source_kind='brief', payload_hash='bf_hash_1',
                          title='Backfilled Remote', updated_at='2026-12-30T03:00:00+00:00'),
        ],
        'doc_links': [
            {'artifact_id': 'art_bf_remote', 'doc_id': 'doc_1'},
            {'artifact_id': 'art_bf_remote', 'doc_id': 'doc_deleted'},
        ],
    }
    merged = sync.merge_artifacts(None, local, remote, {'doc_1'})
    assert len(merged['items']) == 1
    assert merged['items'][0]['id'] == 'art_bf_remote'
    assert merged['items'][0]['title'] == 'Backfilled Remote'
    assert merged['doc_links'] == [{'artifact_id': 'art_bf_remote', 'doc_id': 'doc_1'}]

    # Preserves artifact row even when all linked docs were deleted.
    merged_no_docs = sync.merge_artifacts(None, local, remote, set())
    assert len(merged_no_docs['items']) == 1
    assert merged_no_docs['doc_links'] == []

    # Different payload_hash or source_kind are NOT collapsed.
    distinct_remote = {
        'items': [_artifact_row('art_bf_other', source_kind='brief', payload_hash='bf_hash_2')],
        'doc_links': [{'artifact_id': 'art_bf_other', 'doc_id': 'doc_1'}],
    }
    assert len(sync.merge_artifacts(None, local, distinct_remote, {'doc_1'})['items']) == 2


def test_sync_info_advertises_artifacts_capability(test_client):
    assert 'artifacts' in test_client.get('/api/user-data/sync/info').json()['capabilities']


@pytest.fixture
def vault(desktop):
    desktop.capabilities = [*desktop.capabilities, 'artifacts']

    def paper(user, name='paper-a'):
        with desktop.db.get_db() as conn:
            return conn.execute(
                'SELECT id FROM documents WHERE username=? AND filename=?', (user, name + '.pdf')
            ).fetchone()['id']

    desktop.paper = paper
    desktop.artifacts = lambda user: _user_artifacts(desktop.db, user)
    return desktop


def test_artifacts_two_way_sync_dedup_and_edit_wins(vault):
    vault.sync()  # Share paper-a across alice and bob first.
    alice_doc, bob_doc = vault.paper('alice'), vault.paper('bob')

    # Independently backfilled identical brief visual on both devices before first artifact sync.
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_bf_alice_1', 'alice', title='Brief A', source_kind='brief',
                         payload_hash='same_bf', updated_at='2026-12-30T02:00:00+00:00', doc_ids=[alice_doc])
        _insert_artifact(conn, 'art_bf_bob_1', 'bob', title='Brief B', source_kind='brief',
                         payload_hash='same_bf', updated_at='2026-12-30T03:00:00+00:00', doc_ids=[bob_doc])
    vault.sync()
    alice_items, bob_items = vault.artifacts('alice'), vault.artifacts('bob')
    assert len(alice_items) == len(bob_items) == 1
    assert alice_items[0]['title'] == bob_items[0]['title'] == 'Brief B'
    assert alice_items[0]['doc_ids'] == [alice_doc]
    assert bob_items[0]['doc_ids'] == [bob_doc]

    # Idempotent: nothing changed -> no rewrite.
    vault.sync()
    assert vault.applied == []

    # Concurrent edit on alice vs delete on bob -> edit wins without SyncConflict.
    with vault.db.get_db() as conn:
        conn.execute(
            "UPDATE artifacts SET title='Renamed On Server', updated_at='2026-12-30T04:00:00+00:00' WHERE username='alice'"
        )
        conn.execute("DELETE FROM artifact_docs WHERE artifact_id IN (SELECT id FROM artifacts WHERE username='bob')")
        conn.execute("DELETE FROM artifacts WHERE username='bob'")
    vault.sync()
    assert [a['title'] for a in vault.artifacts('alice')] == ['Renamed On Server']
    assert [a['title'] for a in vault.artifacts('bob')] == ['Renamed On Server']

    # Untouched delete propagates cleanly.
    with vault.db.get_db() as conn:
        conn.execute("DELETE FROM artifact_docs WHERE artifact_id IN (SELECT id FROM artifacts WHERE username='bob')")
        conn.execute("DELETE FROM artifacts WHERE username='bob'")
    vault.sync()
    assert vault.artifacts('alice') == vault.artifacts('bob') == []


def test_server_without_artifacts_capability_leaves_artifacts_untouched(vault):
    vault.capabilities = [name for name in vault.capabilities if name != 'artifacts']
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_alice_old', 'alice', title='Server Keep', doc_ids=[vault.paper('alice')])
        _insert_artifact(conn, 'art_bob_old', 'bob', title='Desktop Keep', doc_ids=[vault.paper('bob', 'private-b')])
    for _ in range(2):
        vault.set('alice', token=f'tok_{_}')
        vault.sync()
        assert 'artifacts' not in vault.requests[-1]
        assert [a['title'] for a in vault.artifacts('alice')] == ['Server Keep']
        assert [a['title'] for a in vault.artifacts('bob')] == ['Desktop Keep']
    vault.capabilities = [*vault.capabilities, 'artifacts']
    vault.sync()
    assert sorted(a['title'] for a in vault.artifacts('alice')) == ['Desktop Keep', 'Server Keep']
    assert sorted(a['title'] for a in vault.artifacts('bob')) == ['Desktop Keep', 'Server Keep']


def test_offline_user_data_carries_artifacts(vault):
    vault.manager.config['access_modes'] = {TARGET: 'offline'}
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_srv', 'alice', title='Server Visual', doc_ids=[vault.paper('alice')])
    vault.sync()
    local_user = vault.manager.local_user(TARGET)
    assert [a['title'] for a in vault.artifacts(local_user)] == ['Server Visual']
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_off', local_user, title='Offline Visual',
                         payload_hash='off_hash', doc_ids=[vault.paper(local_user)])
    vault.sync()
    assert sorted(a['title'] for a in vault.artifacts('alice')) == ['Offline Visual', 'Server Visual']
    assert sorted(a['title'] for a in vault.artifacts(local_user)) == ['Offline Visual', 'Server Visual']


def test_raw_fingerprint_detects_artifact_changes(vault):
    before = sync.raw_fingerprint('alice')
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_fp', 'alice', title='New Visual', doc_ids=[vault.paper('alice')])
    assert sync.raw_fingerprint('alice') != before


@pytest.mark.parametrize('bad', [
    None,
    [],
    {'items': []},
    {'items': {}, 'doc_links': []},
    {'items': [{'id': 'art_1'}], 'doc_links': []},
    {'items': [_artifact_row('bad id!')], 'doc_links': []},
    {'items': [_artifact_row('art_1', pin_order='x')], 'doc_links': []},
    {'items': [_artifact_row('art_1', pin_order=True)], 'doc_links': []},
    {'items': [_artifact_row('art_dup'), _artifact_row('art_dup', title='Dup 2')], 'doc_links': []},
    {'items': [], 'doc_links': [{'artifact_id': 'art_1'}]},
])
def test_malformed_artifacts_are_refused(dataset, tmp_path, bad):
    manifest = sync.export_snapshot('bob', tmp_path / 'bob.zip')
    manifest['artifacts'] = bad
    with pytest.raises(transfer.InvalidArchive, match='artifacts'):
        sync.write_snapshot(manifest, [tmp_path / 'bob.zip'], tmp_path / 'bad.zip')


def test_import_strips_deleted_doc_refs_and_never_persists_sentinel(dataset):
    payload = {
        'version': '1.0',
        'surfaceId': 'surf_refs',
        'rootId': 'root',
        'components': [
            {
                'id': 'root',
                'type': 'SandboxVisual',
                'title': 'Multi Ref',
                'doc_id': 'paper-a',
                '_doc_id': 'missing-doc',
                'left_doc_id': 'paper-a',
                'right_doc_id': 'missing-doc',
                'doc_ids': ['paper-a', 'missing-doc'],
                'html': (
                    '<button data-ep-doc="paper-a" data-ep-page="1">A</button>'
                    '<button data-ep-doc="missing-doc" data-ep-page="2">M</button>'
                    '<button data-ep-doc="${docId}">T</button>'
                ),
            }
        ],
        'dataModel': {},
    }
    with dataset['db'].get_db() as conn:
        _insert_artifact(conn, 'art_refs', 'alice', title='Multi Ref', artifact_kind='sandbox_visual',
                         payload=payload, doc_ids=['paper-a'])

    result = transfer.import_archive('carol', backup(dataset))
    new_doc = result['id_map']['paper-a']
    restored = _user_artifacts(dataset['db'], 'carol')
    assert len(restored) == 1
    raw_payload = restored[0]['payload_json']
    assert '__unowned_import_doc__' not in raw_payload
    comp = json.loads(raw_payload)['components'][0]
    assert comp['doc_id'] == new_doc
    assert comp['left_doc_id'] == new_doc
    assert '_doc_id' not in comp
    assert 'right_doc_id' not in comp
    assert comp['doc_ids'] == [new_doc]
    assert f'data-ep-doc="{new_doc}"' in comp['html']
    assert 'missing-doc' not in comp['html']
    assert 'data-ep-doc="${docId}"' in comp['html']


def test_merge_artifacts_doc_deletion_does_not_resurrect_deleted_artifact():
    base_payload = {
        'version': '1.0',
        'surfaceId': 's1',
        'rootId': 'root',
        'components': [
            {
                'id': 'root',
                'type': 'SandboxVisual',
                'doc_id': 'doc_1',
                'html': '<button data-ep-doc="doc_1" data-ep-page="1">Ref</button>',
            }
        ],
        'dataModel': {},
    }
    stripped_payload = {
        'version': '1.0',
        'surfaceId': 's1',
        'rootId': 'root',
        'components': [
            {
                'id': 'root',
                'type': 'SandboxVisual',
                'html': '<button data-ep-page="1">Ref</button>',
            }
        ],
        'dataModel': {},
    }
    base = {'items': [_artifact_row('art_1', payload_json=json.dumps(base_payload, sort_keys=True))],
            'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}]}
    local_after_doc_delete = {
        'items': [_artifact_row('art_1', payload_json=json.dumps(stripped_payload, sort_keys=True))],
        'doc_links': [],
    }
    remote_deleted_artifact = {'items': [], 'doc_links': []}

    assert sync.merge_artifacts(base, local_after_doc_delete, remote_deleted_artifact, set()) == {
        'items': [],
        'doc_links': [],
    }

    # A genuine concurrent edit (e.g., rename) alongside doc deletion still wins without sentinel or stale doc ref.
    local_edited_and_doc_deleted = {
        'items': [_artifact_row('art_1', title='Edited', updated_at='2026-12-30T02:00:00+00:00',
                                payload_json=json.dumps(stripped_payload, sort_keys=True))],
        'doc_links': [],
    }
    merged_edited = sync.merge_artifacts(base, local_edited_and_doc_deleted, remote_deleted_artifact, set())
    assert [i['title'] for i in merged_edited['items']] == ['Edited']
    assert '__unowned_import_doc__' not in merged_edited['items'][0]['payload_json']
    assert 'doc_1' not in merged_edited['items'][0]['payload_json']


def test_sync_doc_deletion_with_concurrent_artifact_deletion_keeps_artifact_deleted(vault):
    vault.sync()
    alice_doc = vault.paper('alice')
    payload = {
        'version': '1.0',
        'surfaceId': 's_doc_del',
        'rootId': 'root',
        'components': [
            {
                'id': 'root',
                'type': 'SandboxVisual',
                'doc_id': alice_doc,
                'html': f'<button data-ep-doc="{alice_doc}" data-ep-page="1">Jump</button>',
            }
        ],
        'dataModel': {},
    }
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_doc_del', 'alice', title='Doc Ref Visual',
                         artifact_kind='sandbox_visual', payload=payload, doc_ids=[alice_doc])
    vault.sync()
    assert len(vault.artifacts('alice')) == len(vault.artifacts('bob')) == 1

    # Alice deletes the referenced document without editing the artifact; Bob deletes the artifact.
    vault.db.db_delete_document(alice_doc)
    with vault.db.get_db() as conn:
        conn.execute("DELETE FROM artifact_docs WHERE artifact_id IN (SELECT id FROM artifacts WHERE username='bob')")
        conn.execute("DELETE FROM artifacts WHERE username='bob'")
    vault.sync()
    assert vault.artifacts('alice') == []
    assert vault.artifacts('bob') == []


def test_import_ignores_bool_source_message_id(dataset):
    conv = create_conversation('alice', 'document', 'paper-a', 'Chat')
    msg_id = dataset['db'].db_save_chat_message('paper-a', 'assistant', 'Msg 1', conversation_id=conv['id'])
    with dataset['db'].get_db() as conn:
        first_chat_id = conn.execute('SELECT id FROM chats ORDER BY id LIMIT 1').fetchone()['id']
        assert first_chat_id == 1
        _insert_artifact(conn, 'art_bool_msg', 'alice', title='Bool Msg',
                         source_conversation_id=conv['id'], source_message_id=msg_id, doc_ids=['paper-a'])

    def make_bool_msg(manifest, _entries):
        manifest['artifacts']['items'][0]['source_message_id'] = True

    transfer.import_archive('carol', rewrite(backup(dataset), make_bool_msg))
    restored = _user_artifacts(dataset['db'], 'carol')
    assert len(restored) == 1
    assert restored[0]['source_message_id'] is None


def test_merge_artifacts_conv_deletion_does_not_resurrect_deleted_artifact():
    base = {
        'items': [_artifact_row('art_1', source_kind='chat_document',
                                source_conversation_id='conv_1', source_message_id='msg_1')],
        'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}],
    }
    local_after_conv_delete = {
        'items': [_artifact_row('art_1', source_kind='chat_document',
                                source_conversation_id=None, source_message_id=None)],
        'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}],
    }
    remote_deleted = {'items': [], 'doc_links': []}

    assert sync.merge_artifacts(
        base, local_after_conv_delete, remote_deleted, {'doc_1'},
        conversations=set(), chat_ids=set(),
    ) == {'items': [], 'doc_links': []}

    # Surviving artifact clears dead source refs cleanly when neither device deletes it.
    surviving = sync.merge_artifacts(
        base, base, base, {'doc_1'},
        conversations=set(), chat_ids=set(),
    )
    assert len(surviving['items']) == 1
    assert surviving['items'][0]['source_conversation_id'] is None
    assert surviving['items'][0]['source_message_id'] is None

    # Genuine concurrent edit alongside conv deletion still wins and strips dead source refs.
    local_edited = {
        'items': [_artifact_row('art_1', title='Renamed', source_kind='chat_document',
                                source_conversation_id='conv_1', source_message_id='msg_1',
                                updated_at='2026-12-30T02:00:00+00:00')],
        'doc_links': [{'artifact_id': 'art_1', 'doc_id': 'doc_1'}],
    }
    edited_winner = sync.merge_artifacts(
        base, local_edited, remote_deleted, {'doc_1'},
        conversations=set(), chat_ids=set(),
    )
    assert [i['title'] for i in edited_winner['items']] == ['Renamed']
    assert edited_winner['items'][0]['source_conversation_id'] is None
    assert edited_winner['items'][0]['source_message_id'] is None


def test_sync_conv_deletion_with_concurrent_artifact_deletion_keeps_artifact_deleted(vault):
    from services.conversations import delete_conversation

    vault.sync()
    alice_doc = vault.paper('alice')
    conv = create_conversation('alice', 'document', alice_doc, 'Source Chat')
    msg_id = vault.db.db_save_chat_message(alice_doc, 'assistant', 'Answer with visual', conversation_id=conv['id'])
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_conv_del', 'alice', title='Conv Ref Visual',
                         source_kind='chat_document', source_conversation_id=conv['id'],
                         source_message_id=msg_id, doc_ids=[alice_doc])
    vault.sync()
    assert len(vault.artifacts('alice')) == len(vault.artifacts('bob')) == 1

    # Alice deletes the source conversation; Bob deletes the artifact concurrently.
    assert delete_conversation(conv['id'], 'alice') is True
    with vault.db.get_db() as conn:
        conn.execute("DELETE FROM artifact_docs WHERE artifact_id IN (SELECT id FROM artifacts WHERE username='bob')")
        conn.execute("DELETE FROM artifacts WHERE username='bob'")
    vault.sync()
    assert vault.artifacts('alice') == []
    assert vault.artifacts('bob') == []

    # When the artifact survives conversation deletion, cleared source refs sync cleanly to both devices.
    conv2 = create_conversation('alice', 'document', alice_doc, 'Second Chat')
    msg2_id = vault.db.db_save_chat_message(alice_doc, 'assistant', 'Second visual', conversation_id=conv2['id'])
    with vault.db.get_db() as conn:
        _insert_artifact(conn, 'art_conv_keep', 'alice', title='Surviving Visual',
                         source_kind='chat_document', source_conversation_id=conv2['id'],
                         source_message_id=msg2_id, payload_hash='hash_keep', doc_ids=[alice_doc])
    vault.sync()
    assert delete_conversation(conv2['id'], 'alice') is True
    vault.sync()
    alice_art = vault.artifacts('alice')
    bob_art = vault.artifacts('bob')
    assert len(alice_art) == len(bob_art) == 1
    # Bob (client) received the merged snapshot with cleared source refs; Alice (server) skips rewrite when
    # transformed fingerprint(merged) == fingerprint(current), so verify live existence is False on Alice.
    from services import artifacts as artifacts_svc
    assert bob_art[0]['source_conversation_id'] is None
    assert bob_art[0]['source_message_id'] is None
    assert artifacts_svc.get_artifact(alice_art[0]['id'], 'alice')['source_conversation_exists'] is False

