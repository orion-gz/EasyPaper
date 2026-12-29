import copy
import hashlib
import json
from pathlib import Path
import uuid

import pytest

from services import library_sync as sync, data_transfer as transfer
from test_user_data_transfer import dataset


def snapshot(user, path):
    return sync.export_snapshot(user, path)


def apply(user, desired, sources, path, peer):
    desired = copy.deepcopy(desired)
    desired['sync'].setdefault('revision', uuid.uuid4().hex)
    sync.write_snapshot(desired, sources, path)
    return sync.apply_snapshot(user, path, sync.raw_fingerprint(user), peer=peer, checkpoint=desired)


def test_canonical_roundtrip_preserves_ids_and_does_not_duplicate(dataset, tmp_path):
    alice_path, bob_path = tmp_path / 'alice.zip', tmp_path / 'bob.zip'
    alice = snapshot('alice', alice_path)
    bob = snapshot('bob', bob_path)
    merged = sync.merge_snapshots(None, alice, bob)
    existing_bob = dataset['db'].db_get_document('private-b')
    result = apply('bob', merged, [alice_path, bob_path], tmp_path / 'merged.zip', alice['sync']['account'])
    assert result['documents'] == 3
    assert dataset['db'].db_get_document('private-b') == existing_bob
    with dataset['db'].get_db() as conn:
        comparison = conn.execute('SELECT * FROM compare_sessions WHERE username=?', ('bob',)).fetchone()
        reopened_id = 'cmp_' + hashlib.sha256(':'.join(sorted(json.loads(comparison['doc_ids']))).encode()).hexdigest()[:20]
        assert comparison['id'] == reopened_id
        assert conn.execute('SELECT content FROM chats WHERE doc_id=?', (reopened_id,)).fetchone()[0] == 'compare?'
    after = snapshot('bob', tmp_path / 'after.zip')
    assert sync.fingerprint(after) == sync.fingerprint(merged)
    apply('bob', after, [tmp_path / 'after.zip'], tmp_path / 'again.zip', alice['sync']['account'])
    assert len(dataset['db'].db_list_documents('bob', include_deleted=True)) == 3
    assert sync.fingerprint(snapshot('bob', tmp_path / 'last.zip')) == sync.fingerprint(after)


def test_three_way_merge_additions_changes_and_deletions(dataset, tmp_path):
    base = snapshot('alice', tmp_path / 'base.zip')
    local, remote = copy.deepcopy(base), copy.deepcopy(base)
    local['tables']['documents'][0]['filename'] = 'local title.pdf'
    remote['tables']['documents'][1]['filename'] = 'server title.pdf'
    merged = sync.merge_snapshots(base, local, remote)
    assert {r['filename'] for r in merged['tables']['documents']} == {'local title.pdf', 'server title.pdf'}
    remote = copy.deepcopy(base)
    remote['tables']['documents'][0]['filename'] = 'conflicting title.pdf'
    with pytest.raises(sync.SyncConflict):
        sync.merge_snapshots(base, local, remote)
    local = copy.deepcopy(base)
    local['tables']['translations'] = []
    assert sync.merge_snapshots(base, local, base)['tables']['translations'] == []


def test_exchange_retries_return_same_snapshot(dataset, tmp_path):
    incoming = snapshot('bob', tmp_path / 'bob.zip')
    incoming['sync'].update(request_id='request-one', policy='merge', baseline='')
    request = tmp_path / 'request.zip'
    sync.write_snapshot(incoming, [tmp_path / 'bob.zip'], request)
    response = sync.exchange('alice', request, tmp_path / 'responses')
    first = response.read_bytes()
    assert sync.exchange('alice', request, tmp_path / 'responses').read_bytes() == first
    assert len(dataset['db'].db_list_documents('alice', include_deleted=True)) == 3
    response_manifest = sync.read_snapshot(response)
    apply('bob', response_manifest, [response], tmp_path / 'received.zip', response_manifest['sync']['account'])
    assert sync.fingerprint(snapshot('alice', tmp_path / 'a2.zip')) == sync.fingerprint(snapshot('bob', tmp_path / 'b2.zip'))


def test_replace_remote_checks_preview_and_preserves_other_accounts(dataset, tmp_path):
    remote = snapshot('alice', tmp_path / 'alice.zip')
    local = snapshot('bob', tmp_path / 'bob.zip')
    local['sync'].update(request_id='replace-one', policy='replace_remote', expected_remote='stale')
    request = tmp_path / 'request.zip'
    sync.write_snapshot(local, [tmp_path / 'bob.zip'], request)
    with pytest.raises(sync.SyncConflict):
        sync.exchange('alice', request, tmp_path / 'responses')
    assert len(dataset['db'].db_list_documents('alice', include_deleted=True)) == 2
    local['sync']['expected_remote'] = sync.fingerprint(remote)
    sync.write_snapshot(local, [tmp_path / 'bob.zip'], request)
    sync.exchange('alice', request, tmp_path / 'responses')
    assert len(dataset['db'].db_list_documents('alice', include_deleted=True)) == 1
    assert dataset['db'].db_get_document('private-b')['username'] == 'bob'
    assert not (dataset['library_dir'] / 'paper-a').exists()


def test_transaction_failure_restores_files_and_database(dataset, tmp_path, monkeypatch):
    local = snapshot('alice', tmp_path / 'alice.zip')
    original = (dataset['library_dir'] / 'paper-a' / 'document.pdf').read_bytes()
    from services.sync_transaction import SyncTransaction
    def fail(*args):
        raise OSError('disk full')
    monkeypatch.setattr(SyncTransaction, 'checkpoint', fail)
    with pytest.raises(OSError, match='disk full'):
        apply('alice', local, [tmp_path / 'alice.zip'], tmp_path / 'merged.zip', 'peer')
    assert (dataset['library_dir'] / 'paper-a' / 'document.pdf').read_bytes() == original
    assert dataset['db'].db_get_document('paper-a')['username'] == 'alice'


def test_local_changes_since_snapshot_are_not_overwritten(dataset, tmp_path):
    local = snapshot('alice', tmp_path / 'alice.zip')
    local['sync']['revision'] = 'revision'
    expected = sync.raw_fingerprint('alice')
    with dataset['db'].get_db() as conn:
        conn.execute("UPDATE documents SET filename='changed.pdf' WHERE id='paper-a'")
    with pytest.raises(transfer.InvalidArchive, match='changed during'):
        sync.apply_snapshot('alice', tmp_path / 'alice.zip', expected, peer='peer', checkpoint=local)
    assert dataset['db'].db_get_document('paper-a')['filename'] == 'changed.pdf'


def test_second_exchange_merges_both_sides_and_propagates_deletion(dataset, tmp_path):
    def roundtrip(number):
        source = tmp_path / f'client-{number}.zip'
        local = snapshot('bob', source)
        server_id = sync.account_id('alice')
        previous = sync.peer_state('bob', server_id)
        local['sync'].update(request_id=f'request-{number}', policy='merge', expected_account=server_id,
                             baseline=previous['revision'] if previous else '')
        request = tmp_path / f'request-{number}.zip'
        sync.write_snapshot(local, [source], request)
        response = sync.exchange('alice', request, tmp_path / 'responses')
        manifest = sync.read_snapshot(response)
        apply('bob', manifest, [response], tmp_path / f'applied-{number}.zip', server_id)
    roundtrip(1)
    with dataset['db'].get_db() as conn:
        conn.execute("UPDATE documents SET filename='server edit.pdf' WHERE id='paper-a'")
        conn.execute("UPDATE documents SET filename='local edit.pdf' WHERE id='private-b'")
    from services.library import permanently_delete_document
    permanently_delete_document('paper-b')
    roundtrip(2)
    a, b = snapshot('alice', tmp_path / 'a.zip'), snapshot('bob', tmp_path / 'b.zip')
    assert sync.fingerprint(a) == sync.fingerprint(b)
    assert {r['filename'] for r in a['tables']['documents']} == {'server edit.pdf', 'local edit.pdf'}
    roundtrip(3)
    assert len(dataset['db'].db_list_documents('alice', include_deleted=True)) == 2
    assert len(dataset['db'].db_list_documents('bob', include_deleted=True)) == 2


def test_recover_uncommitted_file_swap_after_restart(dataset, tmp_path):
    from services.sync_transaction import SyncTransaction, recover_transactions
    local = snapshot('alice', tmp_path / 'alice.zip')
    original = (dataset['library_dir'] / 'paper-a' / 'document.pdf').read_bytes()
    context = SyncTransaction('alice', sync.raw_fingerprint('alice'), 'peer', local, '', '', '')
    conn = dataset['db'].get_db()
    conn.execute('BEGIN IMMEDIATE')
    context.begin(conn, {}, [])
    context.move_old_files()
    assert not (dataset['library_dir'] / 'paper-a').exists()
    conn.close()  # SQLite rolls back; the on-disk journal survives the process.
    recover_transactions()
    assert (dataset['library_dir'] / 'paper-a' / 'document.pdf').read_bytes() == original
    assert dataset['db'].db_get_document('paper-a')['username'] == 'alice'


def test_pending_commit_cleanup_never_rolls_back_committed_data(dataset, tmp_path, monkeypatch):
    from services.sync_transaction import SyncTransaction, recover_transactions
    local = snapshot('alice', tmp_path / 'alice.zip')
    local['tables']['documents'][0]['filename'] = 'committed.pdf'
    monkeypatch.setattr(SyncTransaction, 'finish', lambda self: None)
    apply('alice', local, [tmp_path / 'alice.zip'], tmp_path / 'merged.zip', 'peer')
    recover_transactions()
    assert 'committed.pdf' in {r['filename'] for r in dataset['db'].db_list_documents('alice', include_deleted=True)}
    assert (dataset['library_dir'] / 'paper-a' / 'document.pdf').exists()


def test_account_rename_keeps_shared_ids_and_checkpoints(dataset, tmp_path):
    from services.conversations import create_conversation
    db = dataset['db']
    db.create_user('alice', 'hash')
    # A chat missing after the rename would look deleted and be deleted on the other device as well.
    create_conversation('alice', 'document', 'paper-a', 'why?')
    initial = snapshot('alice', tmp_path / 'alice.zip')
    initial['sync']['revision'] = 'first-revision'
    with db.get_db() as conn:
        sync.save_checkpoint(conn, 'alice', 'peer', initial)
    assert db.update_user_credentials('alice', 'renamed', 'new-hash')
    renamed = snapshot('renamed', tmp_path / 'renamed.zip')
    assert renamed['sync']['account'] == initial['sync']['account']
    assert sync.fingerprint(renamed) == sync.fingerprint(initial)
    assert sync.peer_state('renamed', 'peer')['revision'] == 'first-revision'


def test_shared_concept_display_names_do_not_conflict(dataset, tmp_path):
    base = snapshot('alice', tmp_path / 'alice.zip')
    other = copy.deepcopy(base)
    other['tables']['concepts'][0]['name'] = 'SCIENCE'
    other['tables']['concepts'][0]['created_at'] = 'later'
    assert sync.fingerprint(sync.merge_snapshots(None, base, other)) == sync.fingerprint(base)


def test_request_cannot_replace_a_different_server_account(dataset, tmp_path):
    incoming = snapshot('bob', tmp_path / 'bob.zip')
    incoming['sync'].update(request_id='wrong-account', policy='replace_remote', expected_account='some-other-account')
    sync.write_snapshot(incoming, [tmp_path / 'bob.zip'], tmp_path / 'request.zip')
    with pytest.raises(transfer.InvalidArchive, match='account changed'):
        sync.exchange('alice', tmp_path / 'request.zip', tmp_path / 'responses')
    assert len(dataset['db'].db_list_documents('alice', include_deleted=True)) == 2


def test_conflict_reports_document_name_without_note_contents(dataset, tmp_path):
    base = snapshot('alice', tmp_path / 'base.zip')
    local, remote = copy.deepcopy(base), copy.deepcopy(base)
    local['tables']['memos'][0]['data'] = '{"private":"local note"}'
    remote['tables']['memos'][0]['data'] = '{"private":"server note"}'
    with pytest.raises(sync.SyncConflict) as error:
        sync.merge_snapshots(base, local, remote)
    assert error.value.conflicts == [{'table': 'memos', 'key': sync.record_key('memos', local['tables']['memos'][0]),
                                      'document': 'paper-a.pdf'}]
    assert 'private' not in str(error.value.conflicts)


def test_three_clients_reconcile_independent_changes(dataset, tmp_path):
    def roundtrip(username, number):
        request = tmp_path / f'{username}-{number}.zip'
        local = snapshot(username, request)
        previous = sync.peer_state(username, sync.account_id('alice'))
        local['sync'].update(request_id=f'{username}-{number}', policy='merge',
                             baseline=previous['revision'] if previous else '')
        outgoing = tmp_path / f'{username}-{number}-out.zip'
        sync.write_snapshot(local, [request], outgoing)
        response = sync.exchange('alice', outgoing, tmp_path / 'responses')
        received = sync.read_snapshot(response)
        apply(username, received, [response], tmp_path / f'{username}-{number}-received.zip', sync.account_id('alice'))

    roundtrip('bob', 1)
    roundtrip('charlie', 1)
    with dataset['db'].get_db() as conn:
        conn.execute("UPDATE documents SET filename='bob-edit.pdf' WHERE id='private-b'")
        conn.execute("UPDATE documents SET filename='charlie-edit.pdf' WHERE username='charlie' AND filename='paper-a.pdf'")
    roundtrip('bob', 2)
    roundtrip('charlie', 2)
    roundtrip('bob', 3)
    fingerprints = {sync.fingerprint(snapshot(user, tmp_path / f'{user}-final.zip')) for user in ('alice', 'bob', 'charlie')}
    assert len(fingerprints) == 1
    for user in ('alice', 'bob', 'charlie'):
        assert len(dataset['db'].db_list_documents(user, include_deleted=True)) == 3


def test_streamed_original_survives_sync_and_corruption_is_rejected(dataset, tmp_path):
    import hashlib
    import os
    import zipfile
    original = dataset['library_dir'] / 'paper-a' / 'document.pdf'
    # Incompressible content exercises multiple read/write chunks, not a tiny
    # fixture that ZIP reduces to a few bytes.
    original.write_bytes(b'%PDF-' + os.urandom(16 * 1024 * 1024))
    original_hash = hashlib.sha256(original.read_bytes()).hexdigest()
    source = tmp_path / 'source.zip'
    desired = snapshot('alice', source)
    assert source.stat().st_size > 16 * 1024 * 1024
    result = apply('bob', desired, [source], tmp_path / 'received.zip', sync.account_id('alice'))
    shared = next(r['id'] for r in desired['tables']['documents'] if r['filename'] == 'paper-a.pdf')
    restored = dataset['library_dir'] / result['id_map'][shared] / 'document.pdf'
    assert hashlib.sha256(restored.read_bytes()).hexdigest() == original_hash
    corrupt = tmp_path / 'corrupt.zip'
    with zipfile.ZipFile(source) as old, zipfile.ZipFile(corrupt, 'w') as new:
        for name in old.namelist():
            new.writestr(name, b'damaged' if name.endswith('/document.pdf') else old.read(name))
    before = sync.raw_fingerprint('bob')
    with pytest.raises(transfer.InvalidArchive, match='checksum'):
        sync.read_snapshot(corrupt)
    assert sync.raw_fingerprint('bob') == before


def test_three_way_merge_brings_desktop_conversation_to_server(dataset, tmp_path):
    from services.conversations import create_conversation, conversation_messages, list_conversations
    conv = create_conversation('alice', 'document', 'paper-a', 'fresh')
    dataset['db'].db_save_chat_message('paper-a', 'user', 'q', conversation_id=conv['id'])
    alice_path, bob_path = tmp_path / 'alice.zip', tmp_path / 'bob.zip'
    alice = snapshot('alice', alice_path)
    bob = snapshot('bob', bob_path)
    merged = sync.merge_snapshots(None, alice, bob)
    assert len(merged['tables']['conversations']) == 1
    apply('bob', merged, [alice_path, bob_path], tmp_path / 'merged.zip', alice['sync']['account'])
    fresh = next(c for c in list_conversations('bob') if not c['legacy'])
    assert fresh['title'] == 'fresh' and fresh['session_key'] == f"{fresh['target']}/conv/{fresh['id']}"
    assert [m['content'] for m in conversation_messages(fresh)] == ['q']
    after = snapshot('bob', tmp_path / 'after.zip')
    assert sync.fingerprint(after) == sync.fingerprint(merged)


def test_offline_merge_keeps_local_conversations():
    assert 'conversations' in sync.OFFLINE_USER_TABLES


def test_message_added_to_a_conversation_deleted_elsewhere_is_a_conflict(dataset, tmp_path, monkeypatch):
    from services.conversations import create_conversation, delete_conversation
    monkeypatch.setattr('services.library.reset_cli_session', lambda key: None)
    conv = create_conversation('alice', 'document', 'paper-a', 'fresh')
    dataset['db'].db_save_chat_message('paper-a', 'user', 'q', conversation_id=conv['id'])
    base = snapshot('alice', tmp_path / 'base.zip')
    dataset['db'].db_save_chat_message('paper-a', 'assistant', 'added on the other device', conversation_id=conv['id'])
    remote = snapshot('alice', tmp_path / 'remote.zip')
    delete_conversation(conv['id'], 'alice')
    local = snapshot('alice', tmp_path / 'local.zip')
    with pytest.raises(sync.SyncConflict):
        sync.merge_snapshots(base, local, remote)


def test_sync_maps_conversation_message_keys(dataset, tmp_path):
    from services.conversations import conversation_messages, list_conversations
    from test_user_data_transfer import _screen_conversations
    _screen_conversations(dataset)
    alice_path, bob_path = tmp_path / 'alice.zip', tmp_path / 'bob.zip'
    alice = snapshot('alice', alice_path)
    tables = alice['tables']
    graph = next(r for r in tables['conversations'] if r['kind'] == 'graph')
    # Snapshot rows are ordered by shared id, not by time; the order after apply is checked below.
    assert sorted(r['content'] for r in tables['chats'] if r['doc_id'] == graph['id']) == ['graph a', 'graph q']
    board = next(r for r in tables['conversations'] if r['kind'] == 'whiteboard')
    assert board['target'] == tables['research_whiteboards'][0]['id']
    merged = sync.merge_snapshots(None, alice, snapshot('bob', bob_path))
    apply('bob', merged, [alice_path, bob_path], tmp_path / 'merged.zip', alice['sync']['account'])
    rows = {r['kind']: r for r in list_conversations('bob') if not r['legacy']}
    for kind in ('graph', 'whiteboard', 'compare', 'library'):
        assert [m['content'] for m in conversation_messages(rows[kind])] == [f'{kind} q', f'{kind} a']
    after = snapshot('bob', tmp_path / 'after.zip')
    assert sync.fingerprint(after) == sync.fingerprint(merged)


def test_offline_merge_preserves_reading_mode_metadata(dataset, tmp_path):
    base = snapshot('alice', tmp_path / 'base.zip')
    local, remote = copy.deepcopy(base), copy.deepcopy(base)

    local_doc = next(r for r in local['tables']['documents'] if r['filename'] == 'paper-a.pdf')
    local_meta = json.loads(local_doc['metadata'])
    local_meta['last_page'] = 4
    local_meta['reading_mode'] = 'source_only'
    local_doc['metadata'] = json.dumps(local_meta)

    remote_doc = next(r for r in remote['tables']['documents'] if r['filename'] == 'paper-a.pdf')
    remote_meta = json.loads(remote_doc['metadata'])
    remote_meta['title'] = 'Server Authoritative Title'
    remote_doc['metadata'] = json.dumps(remote_meta)

    merged = sync.offline_merge(base, local, remote)
    merged_doc = next(r for r in merged['tables']['documents'] if r['filename'] == 'paper-a.pdf')
    assert json.loads(merged_doc['metadata']) == {
        'title': 'Server Authoritative Title',
        'last_page': 4,
        'reading_mode': 'source_only',
    }

    # Conflicting local and remote reading_mode edits raise SyncConflict
    conflict_remote = copy.deepcopy(remote)
    conflict_doc = next(r for r in conflict_remote['tables']['documents'] if r['filename'] == 'paper-a.pdf')
    conflict_meta = json.loads(conflict_doc['metadata'])
    conflict_meta['reading_mode'] = 'bilingual'
    conflict_doc['metadata'] = json.dumps(conflict_meta)
    with pytest.raises(sync.SyncConflict):
        sync.offline_merge(base, local, conflict_remote)
