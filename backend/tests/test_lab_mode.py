from contextlib import closing

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from services import db, lab
from services.auth import hash_password, create_session_token, verify_session_token
from services.lab_context import identity
from routers.lab import router


@pytest.fixture
def environment(tmp_path, monkeypatch):
    monkeypatch.setattr(db, 'DB_PATH', str(tmp_path / 'lab.db'))
    db.init_db()
    from config import get_app_username
    master = get_app_username()
    with closing(db.get_db()) as conn, conn:
        conn.execute('UPDATE users SET password_hash=? WHERE username=?', (hash_password('master-secret'), master))
    app = FastAPI()
    app.include_router(router, prefix='/api')
    client = TestClient(app)
    client.cookies.set('session_token', create_session_token(master))
    return client, master


def test_member_creation_and_session_revocation(environment):
    client, master = environment
    response = client.post('/api/lab/users', json={'username': 'alice'})
    assert response.status_code == 201
    alice = response.json()
    assert lab.account('alice')['must_change_password']
    assert client.post('/api/lab/users', json={'username': 'alice'}).status_code == 409
    token = create_session_token('alice')
    assert verify_session_token(token)
    assert client.post(f"/api/lab/users/{alice['id']}/reset-password").status_code == 200
    assert not verify_session_token(token)
    assert client.patch(f"/api/lab/users/{lab.account(master)['id']}", json={'active': False}).status_code == 404


def test_disabled_mode_and_member_admin_denial(environment):
    client, _ = environment
    alice = client.post('/api/lab/users', json={'username': 'alice'}).json()
    with closing(db.get_db()) as conn, conn:
        conn.execute('UPDATE lab_accounts SET must_change_password=0 WHERE username=?', ('alice',))
    assert client.put('/api/lab/settings', json={'enabled': True, 'password': 'wrong'}).status_code == 403
    assert client.put('/api/lab/settings', json={'enabled': True, 'password': 'master-secret'}).status_code == 200
    client.cookies.set('session_token', create_session_token('alice'))
    assert client.get('/api/auth/me').json()['role'] == 'member'
    assert client.get('/api/lab/users').status_code == 403
    with closing(db.get_db()) as conn, conn:
        conn.execute('UPDATE lab_settings SET enabled=0')
    assert client.get('/api/auth/me').status_code == 403


def test_renaming_the_master_keeps_the_account_and_ends_its_sessions(environment, monkeypatch):
    import config
    from routers import auth
    client, master = environment
    client.app.include_router(auth.router, prefix='/api')
    monkeypatch.setattr(auth, 'update_credentials_in_env', lambda username, _: monkeypatch.setattr(config, 'APP_USERNAME', username))
    before, session = lab.account(master), create_session_token(master)

    body = {'current_password': 'master-secret', 'new_username': 'renamed', 'new_password': 'another-secret'}
    assert client.post('/api/auth/change-credentials', json=body).status_code == 200

    after = lab.account('renamed')
    assert (after['id'], after['session_version']) == (before['id'], before['session_version'] + 1)
    assert lab.account(master) is None
    assert not verify_session_token(session)


def store_everywhere(username, monkeypatch, tmp_path):
    """Give a name something in each place that is found by username."""
    from routers import data_transfer, upload
    from services import conversations, library_sync, whiteboards
    from services.ssh_connections import secrets
    monkeypatch.setattr('config._get_config_dir', lambda: str(tmp_path))
    db.db_save_document('doc-1', username, 'thesis.pdf', '/x', 1, {})
    db.db_create_folder('folder-1', username, 'Drafts', None, '#fff')
    conversations.create_conversation(username, 'document', 'doc-1', 'A private question')
    whiteboards.create_whiteboard(username, 'A private board')
    library_sync.account_id(username)
    db.db_upsert_zotero_connection(username, user_id='42', enabled=True)
    monkeypatch.setitem(secrets.memory, f'zotero:{username}', {'api_key': 'private-key'})
    db.db_set_meta(f'ai_insights:{username}:research:ko', 'names private papers')
    monkeypatch.setattr(upload, 'sessions', {'doc-1': {'username': username}, 'doc-2': {'username': 'bob'}})
    monkeypatch.setattr(data_transfer, '_desktop_devices', {username: {'device': {}}, 'bob': {'device': {}}})


def found_by(username):
    """What the app finds under a name, apart from the account itself."""
    from routers import data_transfer, upload
    from services.ssh_connections import secrets
    with closing(db.get_db()) as conn:
        found = {table: conn.execute(f'SELECT COUNT(*) FROM "{table}" WHERE username=?', (username,)).fetchone()[0]
                 for (table,) in conn.execute(
                     "SELECT t.name FROM sqlite_master t JOIN pragma_table_info(t.name) c WHERE t.type='table' "
                     "AND c.name='username' AND t.name NOT IN ('users', 'lab_accounts')").fetchall()}
    found['insights'] = db.db_get_meta(f'ai_insights:{username}:research:ko')
    found['zotero key'] = secrets.get(f'zotero:{username}')
    found['open documents'] = [key for key, value in upload.sessions.items() if value['username'] == username]
    found['devices'] = data_transfer._desktop_devices.get(username)
    return {place: what for place, what in found.items() if what}


def test_a_new_member_gets_nothing_from_a_deleted_one_of_the_same_name(environment, monkeypatch, tmp_path):
    client, _ = environment
    first = client.post('/api/lab/users', json={'username': 'alice'}).json()
    store_everywhere('alice', monkeypatch, tmp_path)
    db.db_set_meta('ai_insights:bob:research:ko', 'of somebody else')
    assert db.db_list_enabled_zotero_connections()

    assert client.delete(f"/api/lab/users/{first['id']}").status_code == 200
    assert found_by('alice') == {}
    assert db.db_list_enabled_zotero_connections() == []  # The scheduled sync stops too.
    assert client.post('/api/lab/users', json={'username': 'alice'}).status_code == 201
    assert found_by('alice') == {}

    # Nothing is lost: the documents stay, under a name that no account can have.
    kept = db.db_get_document('doc-1')['username']
    assert kept.endswith(':alice') and db.get_user(kept) is None
    assert set(found_by('bob')) == {'insights', 'open documents', 'devices'}


def test_a_new_member_gets_nothing_that_earlier_versions_left_under_the_name(environment, monkeypatch, tmp_path):
    client, _ = environment
    store_everywhere('alice', monkeypatch, tmp_path)  # They deleted only the account.
    assert client.post('/api/lab/users', json={'username': 'alice'}).status_code == 201
    assert found_by('alice') == {}
    assert db.db_get_document('doc-1')


def test_a_name_in_use_is_refused_and_its_owner_keeps_everything(environment, monkeypatch, tmp_path):
    client, _ = environment
    client.post('/api/lab/users', json={'username': 'alice'})
    store_everywhere('alice', monkeypatch, tmp_path)
    before = found_by('alice')
    assert len(before) >= 10
    assert client.post('/api/lab/users', json={'username': 'alice'}).status_code == 409
    assert found_by('alice') == before


def test_cache_salt_scope_and_personal_configuration(environment):
    client, master = environment
    client.post('/api/lab/users', json={'username': 'alice'})
    assert client.put('/api/lab/settings', json={'enabled': True, 'password': 'master-secret'}).status_code == 200
    assert lab.cache_salt(master, 'doc', 1) != lab.cache_salt('alice', 'doc', 1)
    assert lab.cache_salt(master, 'doc', 1) != lab.cache_salt(master, 'doc', 2)
    assert client.put('/api/lab/inference', json={'engine': 'vllm', 'url': 'http://localhost:8001/v1', 'models': ['test'], 'model': 'test', 'api_key': 'secret'}).status_code == 200
    assert 'api_key' not in client.get('/api/lab/inference').json()
    token = identity.set(master)
    try:
        assert lab.selection()['provider'] == 'vllm'
        from config import get_chat_provider, get_chat_model
        assert get_chat_provider() == 'openai'
        assert get_chat_model() == 'test'
    finally:
        identity.reset(token)


@pytest.mark.asyncio
async def test_snapshot_gate_does_not_block_other_users(environment):
    from services.sync_gate import SyncGate
    gate = SyncGate()
    gate.requests['alice'] = 1
    async with gate.exclusive('bob'):
        assert gate.busy
        with pytest.raises(HTTPException):
            async with gate.exclusive('alice'):
                pass
    assert not gate.busy


def test_result_namespace_changes_with_model_and_owner(environment):
    client, master = environment
    client.post('/api/lab/users', json={'username': 'alice'})
    client.put('/api/lab/inference', json={'engine': 'ollama', 'url': 'http://localhost:11434', 'models': ['a', 'b'], 'model': 'a'})
    client.put('/api/lab/settings', json={'enabled': True, 'password': 'master-secret'})
    from services.document_policy import insight_cache_suffix
    token = identity.set(master)
    try:
        original = insight_cache_suffix('research', 'research_paper', 'ko')
        client.put('/api/me/model-settings', json={'provider': 'ollama', 'model': 'b'})
        assert insight_cache_suffix('research', 'research_paper', 'ko') != original
        identity.set('alice')
        assert insight_cache_suffix('research', 'research_paper', 'ko') != original
    finally:
        identity.reset(token)


def test_recovery_owner_rejects_disabled_member_and_restores_context(environment):
    client, master = environment
    member = client.post('/api/lab/users', json={'username': 'alice'}).json()
    from services.lab_context import recovery_owner
    token = identity.set(master)
    try:
        with recovery_owner('not-yet-parsed', 'alice') as permitted:
            assert not permitted  # Lab Mode is off.
        assert identity.get() == master
        client.put('/api/lab/settings', json={'enabled': True, 'password': 'master-secret'})
        with recovery_owner('not-yet-parsed', 'alice') as permitted:
            assert permitted and identity.get() == 'alice'
        assert identity.get() == master
        client.patch(f"/api/lab/users/{member['id']}", json={'active': False})
        with recovery_owner('not-yet-parsed', 'alice') as permitted:
            assert not permitted
    finally:
        identity.reset(token)


def test_lab_sync_requires_account_binding_capability(environment):
    client, _ = environment
    client.put('/api/lab/settings', json={'enabled': True, 'password': 'master-secret'})
    from routers.data_transfer import require_sync_binding
    from starlette.requests import Request
    request = Request({'type': 'http', 'headers': []})
    with pytest.raises(HTTPException) as error:
        require_sync_binding(request)
    assert error.value.status_code == 426
    require_sync_binding(Request({'type': 'http', 'headers': [(b'x-easypaper-sync-binding', b'1')]}))


@pytest.mark.asyncio
async def test_vllm_health_uses_lab_endpoint_without_openai_key(environment, monkeypatch):
    client, master = environment
    client.put('/api/lab/inference', json={'engine': 'vllm', 'url': 'http://inference:8000/v1', 'models': ['test'], 'model': 'test'})
    client.put('/api/lab/settings', json={'enabled': True, 'password': 'master-secret'})
    class Response:
        def raise_for_status(self):
            pass
        def json(self):
            return {'data': [{'id': 'test'}]}
    class Connection:
        def __init__(self, **kwargs):
            pass
        async def __aenter__(self):
            return self
        async def __aexit__(self, *args):
            pass
        async def get(self, url, **kwargs):
            assert url == 'http://inference:8000/v1/models'
            return Response()
    monkeypatch.setattr('httpx.AsyncClient', Connection)
    token = identity.set(master)
    try:
        assert (await lab.inference_health())['model_available'] is True
    finally:
        identity.reset(token)


@pytest.mark.asyncio
async def test_terminal_login_is_not_reported_as_authenticated(environment, monkeypatch):
    client, master = environment
    client.put('/api/lab/settings', json={'enabled': True, 'password': 'master-secret'})
    client.put('/api/me/model-settings', json={'provider': 'antigravity', 'model': 'test'})
    async def operation(*args):
        return {'status': 'terminal_required'}
    monkeypatch.setattr('services.lab_runner.operation', operation)
    token = identity.set(master)
    try:
        health = await lab.inference_health()
        assert health['status'] == 'error'
        assert not health['model_available']
        assert health['authentication'] == 'terminal_required'
    finally:
        identity.reset(token)


def test_default_inference_url_follows_ollama_host(environment, monkeypatch):
    import config
    monkeypatch.setattr(config, 'OLLAMA_HOST', 'http://host.docker.internal:11434')
    assert lab.configuration()['url'] == 'http://host.docker.internal:11434'


def test_default_admin_password_must_change_except_on_desktop(environment, monkeypatch):
    from config import DEFAULT_PASSWORD_HASH
    from services.auth import default_admin_password_in_use
    client, master = environment
    monkeypatch.delenv('EASYPAPER_DESKTOP', raising=False)
    assert not default_admin_password_in_use(master)
    assert client.get('/api/lab/users').status_code == 200
    with closing(db.get_db()) as conn, conn:
        conn.execute('UPDATE users SET password_hash=? WHERE username=?', (DEFAULT_PASSWORD_HASH, master))
    assert default_admin_password_in_use(master)
    client.cookies.set('session_token', create_session_token(master))  # tokens are bound to the hash
    blocked = client.get('/api/lab/users')
    assert blocked.status_code == 403 and 'password' in blocked.json()['detail']
    monkeypatch.setenv('EASYPAPER_DESKTOP', '1')
    assert not default_admin_password_in_use(master)
    assert client.get('/api/lab/users').status_code == 200
