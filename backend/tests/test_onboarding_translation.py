import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest


def test_preview_discovers_and_calls_selected_ollama(test_client):
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            calls.append((self.path, self.headers.get('Authorization')))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"models":[{"name":"test-model"}]}')

        def do_POST(self):
            calls.append((self.path, self.headers.get('Authorization')))
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            assert body['model'] == 'test-model'
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"message":{"content":"example translation"},"done":true}\n')

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as httpd:
        worker = threading.Thread(target=httpd.serve_forever, daemon=True)
        worker.start()
        try:
            target = dict(name='test', engine='ollama', url=f'http://127.0.0.1:{httpd.server_port}',
                          credentials={'api_key': 'preview-token'})
            discovery = test_client.post('/api/settings/discover-models', json=target)
            assert discovery.json()['models'] == ['test-model']
            response = test_client.post('/api/settings/translation-preview', json={
                'provider': 'ollama', 'model': 'test-model', 'server': target})
            assert response.json() == {'translation': 'example translation'}
            assert calls == [('/api/tags', 'Bearer preview-token'), ('/api/chat', 'Bearer preview-token')]
        finally:
            httpd.shutdown()
            worker.join()


def test_remote_translation_respects_local_only(isolated_dirs, monkeypatch):
    import config
    from services import inference_servers
    from services.processing_policy import processing_disclosure
    monkeypatch.setattr(config, 'TRANS_SERVER_ID', 'remote')
    monkeypatch.setattr(config, 'OLLAMA_HOST', 'http://localhost:11434')
    monkeypatch.setattr(inference_servers, 'get', lambda _: {'engine': 'ollama', 'url': 'https://models.example.org'})
    assert not processing_disclosure('ollama', 'translate')['local_processing']
    assert processing_disclosure('ollama', 'chat')['local_processing']


@pytest.mark.asyncio
async def test_vllm_unsupported_host(monkeypatch):
    from services import onboarding_vllm as setup
    monkeypatch.setattr(setup.platform, 'system', lambda: 'Darwin')
    monkeypatch.setattr(setup, 'status', 'idle')
    monkeypatch.setattr(setup, 'job', None)
    started = await setup.start(setup.MODELS[0])
    assert started['status'] == 'installing'
    await setup.job
    assert setup.snapshot()['status'] == 'failed'
    assert 'Linux' in setup.snapshot()['log'][-1]


GROUPS = ('trans', 'default_ai', 'chat', 'analysis', 'library', 'paper2code', 'whiteboard', 'figure')


def _store_models(config, monkeypatch, tmp_path, **chosen):
    """Isolated settings where every feature uses the shipped default, except the ones in `chosen`."""
    monkeypatch.setenv('EASYPAPER_CONFIG_DIR', str(tmp_path))
    monkeypatch.setattr(config, 'TRANS_SERVER_ID', '')
    for group in GROUPS:
        shipped = ('ollama', 'gemma4:e4b') if group in ('trans', 'chat') else ('', '')
        provider, model = chosen.get(group, shipped)
        monkeypatch.setattr(config, f'{group}_provider'.upper(), provider)
        monkeypatch.setattr(config, f'{group}_model'.upper(), model)


def _used_models(config):
    return {group: (getattr(config, f'get_{group}_provider')(), getattr(config, f'get_{group}_model')()) for group in GROUPS}


def _choose(test_client, provider, model, server_id=''):
    result = test_client.put('/api/settings/translation-model', json={
        'provider': provider, 'model': model, 'server_id': server_id})
    assert result.status_code == 200
    return result.json()


def test_first_model_is_used_by_every_ai_feature(test_client, monkeypatch, tmp_path):
    import config
    _store_models(config, monkeypatch, tmp_path)
    result = _choose(test_client, 'claude_code', 'sonnet|low')
    assert _used_models(config) == {group: ('claude_code', 'sonnet|low') for group in GROUPS}
    assert (result['chat_provider'], result['chat_model']) == ('claude_code', 'sonnet|low')
    stored = (tmp_path / '.env').read_text().splitlines()
    assert 'CHAT_PROVIDER=claude_code' in stored and 'CHAT_MODEL=sonnet|low' in stored


def test_saving_an_api_key_first_does_not_hold_the_other_features_back(test_client, monkeypatch, tmp_path):
    import config
    _store_models(config, monkeypatch, tmp_path)
    for name in ('OLLAMA_HOST', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_API_KEY', 'GITHUB_TOKEN', 'OPENALEX_MAILTO', 'PDF_PARSER_ENGINE'):
        monkeypatch.setattr(config, name, getattr(config, name))
    # This stores a model for every feature, so none of them is empty any more.
    assert test_client.post('/api/settings/system', json={'gemini_api_key': 'test-key'}).status_code == 200
    _choose(test_client, 'gemini', 'gemini-helium')
    assert set(_used_models(config).values()) == {('gemini', 'gemini-helium')}


def test_a_feature_with_its_own_model_keeps_it(test_client, monkeypatch, tmp_path):
    import config
    _store_models(config, monkeypatch, tmp_path, chat=('codex', 'keep-chat'), library=('gemini', 'keep-library'))
    (tmp_path / '.env').write_text('CHAT_PROVIDER=codex\nCHAT_MODEL=keep-chat\nPDF_PARSER_ENGINE=pdfplumber\n')
    result = _choose(test_client, 'ollama', 'selected')
    used = _used_models(config)
    assert used['trans'] == used['default_ai'] == ('ollama', 'selected')
    assert used['chat'] == used['analysis'] == ('codex', 'keep-chat')
    assert used['library'] == ('gemini', 'keep-library')
    assert result['chat_model'] == 'keep-chat'
    assert (tmp_path / '.env').read_text().startswith('CHAT_PROVIDER=codex\nCHAT_MODEL=keep-chat\nPDF_PARSER_ENGINE=pdfplumber\n')


def test_a_model_server_is_used_for_translation_only(test_client, monkeypatch, tmp_path):
    import config
    from services import inference_servers
    _store_models(config, monkeypatch, tmp_path)
    monkeypatch.setattr(inference_servers, 'get', lambda *_, **__: {'engine': 'vllm', 'models': ['team-model']})
    result = _choose(test_client, 'openai', 'team-model', 'team')
    assert config.TRANS_SERVER_ID == 'team'
    assert config.TRANS_MODEL == 'team-model'
    assert (config.CHAT_PROVIDER, config.CHAT_MODEL) == ('ollama', 'gemma4:e4b')
    assert (result['chat_provider'], result['chat_model']) == ('ollama', 'gemma4:e4b')
