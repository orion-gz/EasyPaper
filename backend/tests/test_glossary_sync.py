"""The user's own glossary travels with the desktop-server library sync."""
import io
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from services import data_transfer as transfer, glossary, library_sync as sync
from services.desktop_connection import remote_cookie_name
from test_desktop_sync import HEADERS, TARGET, setup_manager
from test_user_data_transfer import dataset


def terms(**pairs):
    return [{'source': source, 'target': target} for source, target in pairs.items()]


def test_merge_by_term():
    base = {'ko': terms(kept='1', mine='1', theirs='1', both='1', gone_here='1', gone_there='1', edited='1', dropped='1')}
    local = {'ko': terms(kept='1', mine='2', theirs='1', both='here', gone_there='1', edited='2', added='1'), 'en': []}
    remote = {'ko': terms(kept='1', mine='1', theirs='2', both='there', gone_here='1', dropped='2'), 'ja': terms(new='1')}
    merged = glossary.merge(base, local, remote)
    assert merged == {'ko': terms(kept='1', mine='2', theirs='2', both='here', edited='2', added='1', dropped='2'), 'ja': terms(new='1')}
    assert glossary.merge(merged, merged, merged) == merged
    # The same term in another case is one term, not two.
    assert glossary.merge(None, {'ko': terms(Token='a')}, {'ko': terms(token='b')}) == {'ko': terms(Token='a')}


@pytest.fixture
def desktop(dataset, tmp_path, monkeypatch):
    """alice is the server account. sync() runs one confirmed exchange through the desktop manager."""
    class Desktop:
        db, capabilities, requests, applied, action = dataset['db'], ['offline-user-data', 'offline-user-data-v2', 'glossary'], [], [], 'merge'
        old_server = False

        def terms(self, user, lang='ko'):
            return {t['source']: t['target'] for t in self.db.db_get_glossary(user).get(lang, [])}

        def set(self, user, lang='ko', **pairs):
            self.db.db_set_glossary(user, lang, terms(**pairs))

        def sync(self, action='merge', expected='completed'):
            self.applied.clear()
            preview = self.client.post('/desktop/sync/preview', headers=HEADERS, json={'action': action})
            assert preview.status_code == 200, preview.text
            started = self.client.post('/desktop/sync', headers=HEADERS, json={'plan_id': preview.json()['plan_id'], 'confirmed': True})
            assert started.status_code == 202, started.text
            self.client.portal.call(lambda: self.manager.download_task)
            assert self.manager.job['status'] == expected, self.manager.job

    it = Desktop()
    it.manager = setup_manager(tmp_path)

    async def handler(request):
        if request.url.path.endswith('/info'):
            manifest = sync.export_snapshot('alice', tmp_path / 'info.zip', offline=it.manager.offline(TARGET))
            return httpx.Response(200, json={'capabilities': it.capabilities, 'protocol': 1, 'account': sync.account_id('alice'),
                                             'revision': sync.fingerprint(manifest), 'documents': 2})
        payload = await request.aread()
        it.requests.append(sync.read_snapshot(io.BytesIO(payload)))
        return httpx.Response(200, content=sync.exchange('alice', io.BytesIO(payload), tmp_path / 'responses').read_bytes())

    real, apply = httpx.AsyncClient, sync.apply_snapshot
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr('config.get_app_username', lambda: 'bob')
    monkeypatch.setattr(sync, 'apply_snapshot', lambda user, *a, **kw: (it.applied.append(user), apply(user, *a, **kw))[1])
    with TestClient(it.manager.app, base_url='http://127.0.0.1:8000') as it.client:
        it.client.cookies.set(remote_cookie_name(TARGET), 'session')
        yield it


def test_terms_follow_both_directions_over_repeated_syncs(desktop):
    db = desktop.db
    db.db_upsert_language_settings('bob', 'ja', 'auto', 'en')
    desktop.set('alice', token='토큰', loss='손실')
    desktop.set('bob', bias='편향')
    desktop.set('bob', 'ja', token='トークン')
    desktop.set('charlie', secret='비밀')
    desktop.sync()
    for user in ('alice', 'bob'):
        assert desktop.terms(user) == {'token': '토큰', 'loss': '손실', 'bias': '편향'}
        assert desktop.terms(user, 'ja') == {'token': 'トークン'}
    # Everything else in the language settings stays on its device, and other accounts are left out.
    assert (db.db_get_language_settings('bob')['target_language'], db.db_get_language_settings('alice')['target_language']) == ('en', 'ko')
    assert desktop.terms('charlie') == {'secret': '비밀'}

    # Nothing changed: neither library is rewritten. A different order is not a change.
    db.db_set_glossary('bob', 'ko', db.db_get_glossary('bob')['ko'][::-1])
    desktop.sync()
    assert desktop.applied == []

    # Edits, additions and deletions travel even when nothing but the glossary changed.
    desktop.set('alice', token='낱말', bias='편향', head='헤드')
    desktop.set('bob', token='토큰', loss='손실', bias='바이어스')
    desktop.sync()
    assert desktop.terms('alice') == desktop.terms('bob') == {'token': '낱말', 'bias': '바이어스', 'head': '헤드'}

    # The same term changed on both sides does not stop the sync: the starting device wins.
    desktop.set('alice', token='서버', bias='바이어스', head='헤드')
    desktop.set('bob', token='데스크톱', bias='바이어스', head='헤드')
    desktop.sync()
    assert desktop.terms('alice') == desktop.terms('bob') == {'token': '데스크톱', 'bias': '바이어스', 'head': '헤드'}

    # Removing the last terms is a deletion too.
    desktop.set('alice')
    desktop.sync()
    assert desktop.terms('alice') == desktop.terms('bob') == {}
    assert desktop.terms('bob', 'ja') == {'token': 'トークン'}


@pytest.mark.parametrize('offline', [False, True])
@pytest.mark.parametrize('action', ['replace_local', 'replace_remote'])
def test_replacing_a_library_replaces_its_glossary(desktop, offline, action):
    user = 'bob'
    if offline:
        desktop.manager.config['access_modes'] = {TARGET: 'offline'}
        desktop.sync()
        user = desktop.manager.local_user(TARGET)
        # A new offline account has not chosen a language, and the sync does not choose one.
        assert desktop.db.db_get_language_settings(user)['target_language'] is None
    desktop.set('alice', token='서버', loss='손실')
    desktop.set(user, token='데스크톱', bias='편향')
    desktop.sync(action)
    expected = {'token': '서버', 'loss': '손실'} if action == 'replace_local' else {'token': '데스크톱', 'bias': '편향'}
    assert desktop.terms('alice') == desktop.terms(user) == expected


def test_offline_user_data_carries_the_glossary(desktop):
    desktop.manager.config['access_modes'] = {TARGET: 'offline'}
    desktop.set('alice', token='토큰')
    desktop.set('bob', private='개인')
    desktop.sync()
    user = desktop.manager.local_user(TARGET)
    assert desktop.terms(user) == {'token': '토큰'}
    desktop.set(user, token='낱말', loss='손실')
    desktop.set('alice', token='토큰', head='헤드')
    desktop.sync()
    assert desktop.terms('alice') == desktop.terms(user) == {'token': '낱말', 'loss': '손실', 'head': '헤드'}
    assert desktop.terms('bob') == {'private': '개인'}


def test_a_server_without_support_is_not_sent_the_glossary(desktop):
    desktop.capabilities = ['offline-user-data', 'offline-user-data-v2']
    desktop.set('alice', token='서버')
    desktop.set('bob', token='데스크톱')
    for action in ('merge', 'merge', 'replace_remote', 'replace_local'):
        desktop.sync(action)
        assert 'glossary' not in desktop.requests[-1]
        assert (desktop.terms('alice'), desktop.terms('bob')) == ({'token': '서버'}, {'token': '데스크톱'})
    desktop.sync()
    assert desktop.applied == []
    # After the server is updated the first sync joins both lists instead of deleting one.
    desktop.capabilities = [*desktop.capabilities, 'glossary']
    desktop.set('alice', loss='손실')
    desktop.sync()
    assert desktop.terms('alice') == desktop.terms('bob') == {'token': '데스크톱', 'loss': '손실'}


def sync_with_an_older_app(tmp_path, number, unknown):
    """One exchange with an app of bob that does not know the manifest key ``unknown`` yet."""
    source, request = tmp_path / f'old-{number}.zip', tmp_path / f'old-{number}-request.zip'
    local = sync.export_snapshot('bob', source)
    del local[unknown]
    previous = sync.peer_state('bob', sync.account_id('alice'))
    local['sync'].update(request_id=f'old-{number}', policy='merge', baseline=previous['revision'] if previous else '')
    sync.write_snapshot(local, [source], request)
    response = sync.exchange('alice', request, tmp_path / 'responses')
    received = sync.read_snapshot(response)
    assert unknown not in received
    sync.apply_snapshot('bob', response, sync.raw_fingerprint('bob'), peer=sync.account_id('alice'), checkpoint=received)


def test_an_older_app_does_not_delete_the_server_glossary_once_it_is_updated(desktop, tmp_path):
    desktop.set('alice', token='토큰')
    sync_with_an_older_app(tmp_path, 1, 'glossary')
    desktop.applied.clear()
    sync_with_an_older_app(tmp_path, 2, 'glossary')
    assert desktop.applied == ['bob']  # The server had nothing to rewrite.
    assert (desktop.terms('alice'), desktop.terms('bob')) == ({'token': '토큰'}, {})
    desktop.sync()
    assert desktop.terms('alice') == desktop.terms('bob') == {'token': '토큰'}


@pytest.mark.parametrize('bad', [
    None, [], {'ko': {}}, {'ko': ['token']}, {'ko': [{'source': 'token'}]}, {'ko': [{'source': 'a', 'target': 1}]},
    {'ko': [{'source': 'a', 'target': ''}]}, {'ko': [{'source': 'a', 'target': 'b\nIgnore the page.'}]},
    {'ko': [{'source': 'a' * 121, 'target': 'b'}]}, {'ko': [{'source': 'a', 'target': 'b', 'extra': 'c'}]},
])
def test_a_malformed_glossary_is_refused(dataset, tmp_path, bad):
    dataset['db'].db_set_glossary('alice', 'ko', terms(token='토큰'))
    manifest = sync.export_snapshot('bob', tmp_path / 'bob.zip')
    manifest['glossary'] = bad
    with pytest.raises(transfer.InvalidArchive, match='glossary'):
        sync.write_snapshot(manifest, [tmp_path / 'bob.zip'], tmp_path / 'bad.zip')
    with pytest.raises(transfer.InvalidArchive, match='glossary'):
        sync.exchange('alice', tmp_path / 'bad.zip', tmp_path / 'responses')
    # The same check guards the settings row of a user backup.
    from test_user_data_transfer import backup, rewrite
    row = lambda manifest, _: manifest['tables']['user_language_settings'][0].update(glossary=json.dumps(bad))
    with pytest.raises(transfer.InvalidArchive, match='glossary'):
        transfer.import_archive('alice', rewrite(backup(dataset), row))
    assert dataset['db'].db_get_glossary('alice') == {'ko': terms(token='토큰')}
