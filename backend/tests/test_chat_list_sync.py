"""AI Chats paper groups (name, pin, lock) and the papers of graph chats travel with the library sync."""
import json

import pytest

from services import data_transfer as transfer, library_sync as sync, whiteboards
from services.conversations import (add_conversation_docs, create_conversation, delete_conversation,
                                    list_conversations, set_pin_order, update_conversation, update_paper_group)
from services.memory_items import Shelf
from test_desktop_sync import TARGET
from test_glossary_sync import desktop
from test_user_data_transfer import dataset


@pytest.fixture
def lists(desktop):
    desktop.capabilities = [*desktop.capabilities, 'chat_lists']

    def paper(user, name='paper-a'):
        with desktop.db.get_db() as conn:
            return conn.execute('SELECT id FROM documents WHERE username=? AND filename=?', (user, name + '.pdf')).fetchone()['id']

    def group(user, name='paper-a'):
        with desktop.db.get_db() as conn:
            row = conn.execute('SELECT title, pin_order IS NOT NULL AS pinned, locked FROM chat_paper_groups WHERE username=? AND doc_id=?',
                               (user, paper(user, name))).fetchone()
            return (row['title'], bool(row['pinned']), bool(row['locked'])) if row else ('', False, False)

    def graph_papers(user):
        with desktop.db.get_db() as conn:
            return sorted((row['title'], row['filename']) for row in conn.execute(
                '''SELECT c.title, d.filename FROM conversation_docs l JOIN conversations c ON c.id=l.conversation_id
                   JOIN documents d ON d.id=l.doc_id WHERE c.username=? AND d.username=?''', (user, user)))

    desktop.paper, desktop.group, desktop.graph_papers = paper, group, graph_papers
    desktop.edit = lambda user, name='paper-a', **changes: update_paper_group(user, paper(user, name), **changes)
    return desktop


def test_groups_follow_both_directions_over_repeated_syncs(lists):
    lists.edit('alice', title='서버 이름', locked=True)
    lists.edit('bob', 'private-b', pinned=True)
    graph = create_conversation('alice', 'graph', 'graph', 'Graph chat')
    add_conversation_docs(graph['id'], [lists.paper('alice')])
    lists.sync()
    for user in ('alice', 'bob'):
        assert lists.group(user) == ('서버 이름', False, True)
        assert lists.group(user, 'private-b') == ('', True, False)
        assert lists.graph_papers(user) == [('Graph chat', 'paper-a.pdf')]

    # Nothing changed: neither library is rewritten.
    lists.sync()
    assert lists.applied == []

    # Different settings of one group changed on each device are both kept.
    lists.edit('alice', title='새 이름')
    lists.edit('bob', pinned=True, locked=False)
    lists.sync()
    assert lists.group('alice') == lists.group('bob') == ('새 이름', True, False)

    # The same setting changed on both does not stop the sync: the starting device wins.
    lists.edit('alice', title='서버')
    lists.edit('bob', title='데스크톱')
    lists.sync()
    assert lists.group('alice') == lists.group('bob') == ('데스크톱', True, False)

    # Taking a name back travels, and so does deleting the graph chat.
    lists.edit('alice', title='', pinned=False)
    copy = next(row for row in list_conversations('bob') if row['kind'] == 'graph')
    delete_conversation(copy['id'], 'bob')
    lists.sync()
    assert lists.group('alice') == lists.group('bob') == ('', False, False)
    assert lists.graph_papers('alice') == lists.graph_papers('bob') == []
    lists.sync()
    assert lists.applied == []


@pytest.mark.parametrize('action, name', [('replace_local', '서버'), ('replace_remote', '데스크톱')])
def test_replacing_a_library_replaces_its_groups(lists, action, name):
    lists.sync()
    lists.edit('alice', title='서버', pinned=True)
    lists.edit('bob', title='데스크톱', locked=True)
    lists.sync(action)
    assert lists.group('alice') == lists.group('bob') == (name, name == '서버', name != '서버')


def test_offline_user_data_carries_the_groups(lists):
    lists.manager.config['access_modes'] = {TARGET: 'offline'}
    lists.edit('alice', title='서버')
    lists.sync()
    user = lists.manager.local_user(TARGET)
    assert lists.group(user) == ('서버', False, False)
    lists.edit(user, pinned=True)
    lists.edit('alice', locked=True)
    lists.sync()
    assert lists.group('alice') == lists.group(user) == ('서버', True, True)


def test_a_server_without_support_changes_no_groups(lists):
    lists.capabilities = [name for name in lists.capabilities if name != 'chat_lists']
    lists.sync()
    lists.edit('alice', title='서버')
    lists.edit('bob', title='데스크톱', pinned=True)
    for _ in range(2):
        lists.set('alice', token=f'토큰 {_}')  # something else to bring over
        lists.sync()
        assert 'chat_lists' not in lists.requests[-1]
        assert lists.group('alice') == ('서버', False, False) and lists.group('bob') == ('데스크톱', True, False)
    lists.capabilities = [*lists.capabilities, 'chat_lists']
    lists.edit('alice', locked=True)
    lists.sync()
    assert lists.group('alice') == lists.group('bob') == ('데스크톱', True, True)


@pytest.fixture
def chats(lists):
    """Three pinned chats that both libraries have. ``ids(user)`` finds a user's own copy by its first title."""
    for title in ('a', 'b', 'c'):
        chat = create_conversation('alice', 'document', lists.paper('alice'), title)
        update_conversation(chat['id'], 'alice', pinned=True)
        lists.db.db_save_chat_message(lists.paper('alice'), 'user', title, conversation_id=chat['id'])
    lists.sync()

    known = {user: {row['title']: row['id'] for row in list_conversations(user)} for user in ('alice', 'bob')}
    lists.ids = known.__getitem__

    def pinned(user):
        with lists.db.get_db() as conn:
            return [row['title'] for row in conn.execute(
                'SELECT title FROM conversations WHERE username=? AND pin_order IS NOT NULL ORDER BY pin_order', (user,))]
    lists.pinned = pinned
    lists.order = lambda user, *titles: set_pin_order(user, [known[user][title] for title in titles], [])
    return lists


def test_pinned_chats_reordered_on_both_devices_do_not_stop_the_sync(chats):
    chats.order('alice', 'b', 'c', 'a')
    chats.order('bob', 'c', 'a', 'b')
    chats.sync()
    assert chats.pinned('alice') == chats.pinned('bob') == ['c', 'a', 'b']  # the starting device wins
    chats.sync()
    assert chats.applied == []


def test_different_settings_of_one_chat_are_both_kept(chats):
    update_conversation(chats.ids('alice')['a'], 'alice', title='새 이름')
    update_conversation(chats.ids('bob')['a'], 'bob', pinned=False, locked=True)
    chats.sync()
    for user in ('alice', 'bob'):
        row = next(row for row in list_conversations(user) if row['id'] == chats.ids(user)['a'])
        assert (row['title'], row['pin_order'], row['locked']) == ('새 이름', None, 1)


def test_a_chat_deleted_on_one_device_while_the_pins_were_reordered_on_the_other_stays_deleted(chats):
    delete_conversation(chats.ids('alice')['b'], 'alice')
    chats.order('bob', 'c', 'b', 'a')
    chats.sync()
    assert chats.pinned('alice') == chats.pinned('bob') == ['c', 'a']


def test_a_chat_locked_on_one_device_and_deleted_on_the_other_still_asks(chats):
    delete_conversation(chats.ids('alice')['b'], 'alice')
    update_conversation(chats.ids('bob')['b'], 'bob', locked=True)
    chats.sync(expected='conflict')
    assert 'b' in chats.pinned('bob') and 'b' not in chats.pinned('alice')


def test_a_group_changed_during_the_exchange_is_noticed(lists):
    before = sync.raw_fingerprint('alice')
    lists.edit('alice', title='방금 바꿈')
    assert sync.raw_fingerprint('alice') != before


def say(db, user, kind, question, answer, docs=()):
    """A page or graph chat with one answer; returns the id of the answer."""
    chat = create_conversation(user, kind, 'research' if kind == 'library' else kind, question)['id']
    db.db_save_chat_message(chat, 'user', question, conversation_id=chat)
    add_conversation_docs(chat, docs)
    return db.db_save_chat_message(chat, 'assistant', answer, conversation_id=chat)


def remembered(user):
    """The answers that other chats of this user may look up."""
    return sorted(item.text.split('A: ')[1] for item in Shelf(user).items() if item.kind == 'question')


@pytest.mark.parametrize('policy, hidden', [('inherit', ['cited', 'graph']), ('local_only', ['cited', 'graph', 'meanwhile', 'other'])])
def test_a_deleted_paper_keeps_its_chats_out_of_the_memory_of_both_devices(lists, policy, hidden):
    db, paper = lists.db, lists.paper('alice')
    db.db_update_processing_policy(paper, policy)
    cited = say(db, 'alice', 'library', 'Which one?', 'cited')
    db.db_save_chat_evidence(cited, '', [{'doc_id': paper, 'evidence_id': 'ev1', 'page_num': 1}], {})
    say(db, 'alice', 'graph', 'What builds on it?', 'graph', docs=[paper])
    say(db, 'alice', 'library', 'What is next?', 'other')
    lists.sync()
    # bob asks before he hears of the deletion, so his device could still use the paper.
    say(db, 'bob', 'library', 'What is new?', 'meanwhile')
    db.db_delete_document(paper)
    lists.sync()
    say(db, 'bob', 'library', 'And now?', 'after')
    lists.sync()
    kept = sorted({'after', 'cited', 'graph', 'meanwhile', 'other'} - set(hidden))
    assert remembered('alice') == remembered('bob') == kept
    lists.sync()
    assert lists.applied == []


def test_an_older_server_does_not_open_the_chats_of_a_deleted_paper_again(lists, monkeypatch):
    def older(*args, merge=sync.merge_chat_lists):
        merged = merge(*args)
        return {**merged, 'conversation_docs': [link for link in merged['conversation_docs'] if link['doc_id'] != transfer.DELETED_PAPER]}
    monkeypatch.setattr(sync, 'merge_chat_lists', older)
    paper = lists.paper('bob', 'private-b')
    say(lists.db, 'bob', 'library', 'What does it say?', 'secret')
    lists.db.db_update_processing_policy(paper, 'local_only')
    lists.db.db_delete_document(paper)
    lists.set('alice', token='토큰')  # something to bring over
    lists.sync()
    assert 'bob' in lists.applied and 'secret' not in remembered('bob')


def test_what_an_answer_looked_up_opens_on_the_other_device(lists):
    board = whiteboards.create_whiteboard('alice', 'Variants', state={})['id']
    answer = say(lists.db, 'alice', 'library', 'What did I find?', 'Both.')
    lists.db.db_save_chat_verification(answer, {'risks': [], 'memory': [
        {'id': lists.paper('alice'), 'kind': 'paper', 'title': 'A', 'found': ['brief']},
        {'id': board, 'kind': 'board', 'title': 'Variants', 'found': ['whiteboard']}, {'id': '', 'kind': 'other'}]})
    lists.sync()

    def looked_up(user):
        with lists.db.get_db() as conn:
            row = conn.execute("""SELECT c.evidence_verification, b.id AS board FROM chats c JOIN conversations v ON v.id = c.conversation_id
                                  JOIN research_whiteboards b ON b.username = v.username
                                  WHERE v.username = ? AND c.role = 'assistant' AND v.kind = 'library'""", (user,)).fetchone()
        return [source['id'] for source in json.loads(row['evidence_verification'])['memory']], row['board']
    for user in ('alice', 'bob'):
        ids, board = looked_up(user)
        assert ids == [lists.paper(user), board, '']
        assert 'Both.' in remembered(user)
    lists.sync()
    assert lists.applied == []


@pytest.mark.parametrize('bad', [
    None, [], {'chat_paper_groups': []}, {'chat_paper_groups': {}, 'conversation_docs': []},
    {'chat_paper_groups': [{'doc_id': 'a'}], 'conversation_docs': []},
    {'chat_paper_groups': [{'doc_id': 'a', 'title': 1, 'pin_order': None, 'locked': 0}], 'conversation_docs': []},
    {'chat_paper_groups': [{'doc_id': 'a', 'title': '', 'pin_order': 'x', 'locked': 0}], 'conversation_docs': []},
    {'chat_paper_groups': [], 'conversation_docs': [{'conversation_id': 'a'}]},
])
def test_malformed_lists_are_refused(dataset, tmp_path, bad):
    manifest = sync.export_snapshot('bob', tmp_path / 'bob.zip')
    manifest['chat_lists'] = bad
    with pytest.raises(transfer.InvalidArchive, match='chat lists'):
        sync.write_snapshot(manifest, [tmp_path / 'bob.zip'], tmp_path / 'bad.zip')


def test_the_server_announces_support(test_client):
    assert 'chat_lists' in test_client.get('/api/user-data/sync/info').json()['capabilities']
