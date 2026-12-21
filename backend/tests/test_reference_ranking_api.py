"""The ranking and the per-reference analysis are two views of one stored result."""
import asyncio
from unittest.mock import patch

import pytest

from test_reference_ranking import Model, grounded, paper, running

RANKING = '/api/library/doc-1/reference-ranking'
ANALYSIS = '/api/library/doc-1/references/{}/analysis'


@pytest.fixture
def client(test_client, isolated_dirs):
    isolated_dirs['db'].db_save_document('doc-1', 'testuser', 'paper.pdf', '/x/paper.pdf', 2, {'title': 'Current paper'})
    isolated_dirs['db'].db_save_document('other', 'otheruser', 'paper.pdf', '/x/a.pdf', 1, {})
    return test_client


def test_reading_never_calls_the_model(client):
    model = Model(grounded())
    with running(model, paper(12)):
        assert client.get(RANKING).json() == {'status': 'not_analyzed'}
        assert client.get(ANALYSIS.format('1')).json() == {'status': 'not_analyzed'}
    assert model.calls == []


def test_both_addresses_show_the_same_evaluation(client):
    model = Model(grounded({'3': 91}, default=40))
    with running(model, paper(12)):
        ranking = client.post(RANKING, json={'target_lang': 'ko'}).json()
        top = client.post(ANALYSIS.format('3'), json={'target_lang': 'ko'}).json()
    assert len(model.calls) == 1
    assert ranking['status'] == 'complete' and ranking['top'][0] == '3'
    assert top == {'status': 'complete', 'key': '3', **ranking['items']['3']}
    assert client.get(RANKING, params={'target_lang': 'ko'}).json() == ranking
    assert client.get(ANALYSIS.format('3'), params={'target_lang': 'ko'}).json() == top
    assert client.get(RANKING, params={'target_lang': 'en'}).json() == {'status': 'not_analyzed'}


def test_analysis_ranks_first_and_explains_a_lower_reference(client):
    model = Model(grounded({'12': 5}))
    with running(model, paper(12)):
        item = client.post(ANALYSIS.format('12'), json={}).json()
    assert len(model.calls) == 2
    assert (item['score'], item['rank'], item['reason']) == (5, None, 'Detail reason.')
    assert client.get(RANKING).json()['items']['12']['reason'] == 'Detail reason.'


def test_force_ranks_again(client):
    model = Model(grounded({'1': 60}), grounded({'1': 80}))
    with running(model, paper(3)):
        client.post(RANKING, json={})
        assert client.post(RANKING, json={}).json()['items']['1']['score'] == 60
        assert client.post(RANKING, json={'force': True}).json()['items']['1']['score'] == 80


def test_paper_without_references(client):
    with running(Model(grounded()), [{'page_num': 1, 'text': 'A letter without sources.'}]):
        assert client.post(RANKING, json={}).json() == {'status': 'no_references'}
        assert client.post(ANALYSIS.format('1'), json={}).status_code == 404


def test_top_reference_links_a_paper_added_later(client, isolated_dirs):
    with running(Model(grounded({'2': 90})), paper(3)):
        client.post(RANKING, json={})
    isolated_dirs['db'].db_save_document('two', 'testuser', 'two.pdf', '/x/two.pdf', 1, {'title': 'Author2 paper title number'})
    assert client.get(RANKING).json()['items']['2']['library_doc_id'] == 'two'
    assert client.get(ANALYSIS.format('2')).json()['library_doc_id'] == 'two'


def test_reading_does_not_work_out_the_settings_of_every_paper(client, isolated_dirs):
    with running(Model(grounded()), paper(3)):
        client.post(RANKING, json={})
    for number in range(5):
        isolated_dirs['db'].db_save_document(f'more-{number}', 'testuser', 'm.pdf', '/x/m.pdf', 1, {'title': f'More {number}'})
    # It takes many queries per paper, so a library of 100 papers would hold the server for seconds.
    with patch('services.processing_policy.document_processing_status', return_value={}) as status:
        assert client.get(RANKING).json()['status'] == 'complete'
    assert status.call_count <= 1


def test_a_similar_top_reference_is_not_taken_for_a_paper_of_the_user(client, isolated_dirs):
    pages = paper(12)
    pages[1]['text'] = pages[1]['text'].replace('A. Author2. Paper title number 2.', 'K. Simonyan. Very deep networks for large scale image recognition.')
    pages[1]['text'] = pages[1]['text'].replace('A. Author7. Paper title number 7.', 'K. He. Deep residual networks for image recognition.')
    isolated_dirs['db'].db_save_document('resnet', 'testuser', 'r.pdf', '/x/r.pdf', 1, {'title': 'Deep residual networks for image recognition'})
    with running(Model(grounded({'2': 90, '7': 1})), pages):
        view = client.post(RANKING, json={}).json()
    assert view['top'][0] == '2' and '7' not in view['top']
    assert {key for key, item in view['items'].items() if item.get('library_doc_id')} == {'7'}


@pytest.mark.parametrize('path', [RANKING, ANALYSIS.format('1')])
def test_errors(client, isolated_dirs, path):
    foreign = path.replace('doc-1', 'other')
    assert client.get(foreign).status_code == client.post(foreign, json={}).status_code == 404
    assert client.get(path, params={'target_lang': 'nonsense'}).status_code == 422
    assert client.post(path, json={'target_lang': 'nonsense'}).status_code == 422

    with running(Model('not json'), paper(3)):
        assert client.post(path, json={}).status_code == 502
    with running(Model(asyncio.TimeoutError()), paper(3)):
        assert client.post(path, json={}).status_code == 504

    async def replace_document():
        with isolated_dirs['db'].get_db() as conn:
            conn.execute("UPDATE documents SET content_revision = content_revision + 1 WHERE id = 'doc-1'")
            conn.commit()
    with running(Model(grounded(), before=replace_document), paper(3)):
        assert client.post(path, json={}).status_code == 409

    isolated_dirs['db'].db_update_processing_policy('doc-1', 'local_only')
    model = Model(grounded())
    with running(model, paper(3)), patch('config.get_chat_provider', return_value='openai'):
        blocked = client.post(path, json={})
    assert (blocked.status_code, blocked.json()['code']) == (409, 'external_processing_blocked')
    assert model.calls == []


def test_unknown_reference(client):
    with running(Model(grounded()), paper(3)):
        assert client.post(ANALYSIS.format('99'), json={}).status_code == 404
    assert client.get(ANALYSIS.format('99')).status_code == 404


def test_reference_ranking_endpoints_resolve_omitted_target_lang(client, isolated_dirs):
    db = isolated_dirs['db']

    # 1. Brand-new user (no user_language_settings row): omitted target_lang resolves to "en", not "ko"
    model_en = Model(grounded({'1': 85}))
    with running(model_en, paper(3)):
        created_en = client.post(RANKING, json={}).json()
    assert created_en['target_lang'] == 'en'
    assert 'English' in model_en.calls[0]['system']
    assert client.get(RANKING).json()['target_lang'] == 'en'
    assert client.get(RANKING, params={'target_lang': 'ko'}).json() == {'status': 'not_analyzed'}
    assert client.get(ANALYSIS.format('1')).json()['status'] == 'complete'

    # 2. User with target_language="ja": omitted target_lang resolves to "ja"
    db.db_upsert_language_settings('testuser', 'en', 'auto', 'ja')
    assert client.get(RANKING).json() == {'status': 'not_analyzed'}
    model_ja = Model(grounded({'2': 92}))
    with running(model_ja, paper(3)):
        created_ja = client.post(RANKING, json={}).json()
    assert created_ja['target_lang'] == 'ja'
    assert 'Japanese' in model_ja.calls[0]['system']
    assert client.get(RANKING).json()['target_lang'] == 'ja'

    # 3. Document preferred_target_language takes precedence over user target_language
    db.db_update_document_languages('doc-1', 'auto', 'fr')
    model_fr = Model(grounded({'3': 88}))
    with running(model_fr, paper(3)):
        created_fr = client.post(RANKING, json={}).json()
    assert created_fr['target_lang'] == 'fr'
    assert 'French' in model_fr.calls[0]['system']
    assert client.get(RANKING).json()['target_lang'] == 'fr'
