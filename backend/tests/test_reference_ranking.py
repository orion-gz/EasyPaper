"""One AI call ranks every reference of a document, and one stored result feeds every reading surface."""
import asyncio
import json
from contextlib import contextmanager
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from services import reference_ranking as ranking


def paper(count=3, cited=None, body=''):
    """Pages that cite references [1]..[count]; `cited` limits which of them the body mentions."""
    cited = range(1, count + 1) if cited is None else cited
    sentences = ' '.join(f'Study number {n} reports a finding [{n}].' for n in cited)
    entries = '\n\n'.join(f'[{n}] A. Author{n}. Paper title number {n}. 2020.' for n in range(1, count + 1))
    return [{'page_num': 1, 'text': f'Introduction\n{sentences}\n{body}'}, {'page_num': 2, 'text': f'References\n\n{entries}'}]


def reply(scores, others=None, evidence=None, **changes):
    """A valid model answer ranking `scores` (key -> score) with evidence ids per key."""
    top = [dict(key=key, score=score, relation='uses', reason=f'Reason {key}.', concepts=['attention'],
                evidence_ids=(evidence or {}).get(key, []), **changes) for key, score in scores.items()]
    return '\n'.join(json.dumps(line) for line in [*top, {'others': others or {}}])


class Model:
    """Stands in for the chat model at the stream boundary and answers from the request it receives."""

    def __init__(self, *answers, before=None):
        self.answers, self.before, self.calls = list(answers), before, []

    async def stream(self, system, messages, **options):
        request = messages[-1]['content']
        self.calls.append({'system': system, 'request': request, **options})
        if self.before:
            await self.before()
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        yield answer(request) if callable(answer) else answer


def grounded(scores=None, default=50):
    """Answer with one evidence id per reference, read from the request the way a model would."""
    def answer(request):
        sent = json.loads(request[request.index('{"title"'):])
        if 'target' in sent:
            ids = [context['id'] for context in sent['target'].get('contexts', [])]
            return json.dumps({'relation': 'background', 'reason': 'Detail reason.', 'concepts': ['detail'],
                               'evidence_ids': ids[:1], 'score': 77})
        evidence = {item['key']: [context['id'] for context in item.get('contexts', [])[:1]] for item in sent['references']}
        ranked = sorted(evidence, key=lambda key: -(scores or {}).get(key, default))
        return reply({key: (scores or {}).get(key, default) for key in ranked[:10]},
                     {key: (scores or {}).get(key, default) for key in ranked[10:]}, evidence)
    return answer


@contextmanager
def running(model, pages):
    with patch('services.library.get_pdf_path', return_value='/fake.pdf'), \
         patch('services.reparse.load_document_pages', return_value=pages), \
         patch('services.llm_client.stream_chat', new=model.stream):
        yield


@pytest.fixture
def doc(isolated_dirs):
    isolated_dirs['db'].db_save_document('doc-1', 'testuser', 'paper.pdf', '/x/paper.pdf', 2, {'title': 'Current paper'})
    return lambda: isolated_dirs['db'].db_get_document('doc-1')


def context(section='unknown', grouped=False, quote='We use it [1].', page_num=1, at=0):
    return {'page_num': page_num, 'section': section, 'quote': quote, 'grouped': grouped, 'at': at}


# ── input ─────────────────────────────────────────────────────────────────

def test_method_citations_outrank_intro_mentions_in_candidates():
    contexts = {'intro': [context('intro_related', grouped=True)] * 2, 'method': [context('method')],
                'results': [context('results')], 'never': []}
    assert ranking.select_candidates(contexts) == ['method', 'results', 'intro']


def test_every_reference_is_sent_even_when_cited_once():
    references = {str(n): f'Author{n}. Title {n}. 2020.' for n in range(1, 61)}
    contexts = {key: [context(quote=f'One sentence about {key} [{key}].')] for key in references}
    items, owner = ranking.build_input(references, contexts)
    assert [item['key'] for item in items] == list(references)
    assert all(item['contexts'] for item in items)
    assert {owner[context['id']] for item in items for context in item['contexts']} == set(references)


def test_long_author_lists_do_not_push_the_title_out_of_the_input():
    authors = ', '.join(f'Firstname{index} Lastname{index}' for index in range(14))
    items, _ = ranking.build_input(
        {'1': f'{authors}. MS MARCO: A human generated machine reading comprehension dataset. arXiv:1611.09268, 2016.'}, {})
    assert len(items[0]['text']) <= 180
    assert items[0]['text'].startswith('Firstname0 Lastname0')
    assert 'MS MARCO: A human generated machine reading comprehension dataset' in items[0]['text']


@pytest.mark.parametrize('letter', ['x', '가'])
def test_input_stays_under_limit_for_400_references(letter):
    references = {str(n): f'Author{n}. ' + letter * 300 for n in range(1, 401)}
    contexts = {key: [context('method' if int(key) <= 25 else 'unknown', quote=f'{letter * 500} [{key}] {letter * 500}', at=501)] * 3
                for key in references}
    items, owner = ranking.build_input(references, contexts)
    sent = [item['key'] for item in items]
    assert len(json.dumps(items, ensure_ascii=False).encode()) <= ranking.MAX_INPUT_BYTES
    assert set(ranking.select_candidates(contexts)) <= set(sent)
    assert len(sent) > 25
    assert set(owner.values()) <= set(sent)


def test_context_window_keeps_the_citation_itself():
    quote = 'a ' * 400 + 'we adopt this encoder [7] for time features ' + 'b ' * 400
    items, _ = ranking.build_input({'7': 'Author. Title.'}, {'7': [context(quote=quote, at=quote.index('[7]'))]})
    sent = items[0]['contexts'][0]['quote']
    assert 'we adopt this encoder [7] for time features' in sent and len(sent) <= 500


# ── validation ────────────────────────────────────────────────────────────

def test_validation_sorts_top_and_clamps_the_rest():
    keys = [str(n) for n in range(1, 13)]
    scores = {key: 50 + int(key) for key in keys[:10]}
    result = ranking.validate_ranking(reply(scores, {'11': 99, '12': 5}), keys, {})
    top = sorted((item for item in result.values() if item['rank']), key=lambda item: item['rank'])
    assert [item['score'] for item in top] == sorted(scores.values(), reverse=True)
    assert result['10']['rank'] == 1
    assert (result['11']['score'], result['11']['rank']) == (51, None)
    assert result['12']['score'] == 5


def test_validation_rejects_unknown_key_duplicate_and_foreign_evidence():
    owner = {'1#1': '1', '2#1': '2'}
    evidence = {'1': ['1#1'], '2': ['2#1']}
    assert ranking.validate_ranking(reply({'1': 90, '2': 80}, evidence=evidence), ['1', '2'], owner)
    mixed = reply({'1': 90, '2': 80}, evidence={'1': ['1#1', '2#1'], '2': ['2#1', '2#9']})
    assert ranking.validate_ranking(mixed, ['1', '2'], owner)  # its own sentence is enough
    duplicate = reply({'1': 90}, evidence=evidence)
    for broken in (reply({'1': 90, '9': 80}, evidence=evidence), f'{duplicate}\n{duplicate}',
                   reply({'1': 90, '2': 80}, evidence={'1': ['1#1'], '2': ['1#1']}),
                   reply({'1': 90, '2': 80}, evidence={'1': ['1#1'], '2': ['2#7']}),
                   reply({'1': 90, '2': 80}, evidence={'1': ['1#1']}),
                   reply({'1': 90}, evidence=evidence), reply({'1': 101, '2': 80}, evidence=evidence),
                   reply({'1': 90, '2': 80}, evidence=evidence).replace('uses', 'invented'), 'not json'):
        with pytest.raises(ValueError):
            ranking.validate_ranking(broken, ['1', '2'], owner)


def test_answer_may_be_fenced_wrapped_or_hold_one_reference_too_many():
    lines = reply({str(n): 50 + n for n in range(1, 12)}, {'12': 5}).split('\n')
    keys = [str(n) for n in range(1, 13)]
    expected = ranking.validate_ranking('\n'.join(lines), keys, {})
    assert sorted(item['rank'] for item in expected.values() if item['rank']) == list(range(1, 11))
    assert (expected['1']['score'], expected['1']['rank']) == (51, None)
    for raw in ('```json\n' + '\n'.join(lines) + '\n```', '[' + ',\n'.join(lines) + ']', 'Here it is:\n' + ' '.join(lines)):
        assert ranking.validate_ranking(raw, keys, {}) == expected


def test_uncited_reference_may_omit_evidence():
    result = ranking.validate_ranking(reply({'1': 90, '2': 80}, evidence={'1': ['1#1']}), ['1', '2'], {'1#1': '1'})
    assert result['2']['rank'] == 2


def test_missing_other_scores_become_none_not_zero():
    keys = [str(n) for n in range(1, 13)]
    result = ranking.validate_ranking(reply({key: 60 for key in keys[:10]}, {'11': 20, '99': 50}), keys, {})
    assert result['12'] == {'score': None, 'rank': None, 'relation': None, 'reason': '', 'concepts': []}
    assert '99' not in result


# ── running and storing ───────────────────────────────────────────────────

@pytest.mark.asyncio
async def test_result_lists_pages_text_and_entry_page(doc):
    model = Model(grounded({'2': 94, '1': 80, '3': 10}))
    with running(model, paper(3, cited=[1, 2])):
        result = await ranking.request_ranking(doc(), 'ko')
    assert result['status'] == 'complete' and result['target_lang'] == 'ko' and result['top'] == ['2', '1', '3']
    assert result['items']['2'] == {'score': 94, 'rank': 1, 'relation': 'uses', 'reason': 'Reason 2.', 'concepts': ['attention'],
                                    'pages': [1], 'entry_page': 2, 'text': 'A. Author2. Paper title number 2. 2020.'}
    assert result['items']['3']['pages'] == []
    assert ranking.load_ranking('doc-1', 'ko') == result


@pytest.mark.asyncio
async def test_prompt_is_one_shot_and_labelled(doc):
    from services.llm_client import ephemeral_session_id
    model = Model(grounded())
    with running(model, paper(3)):
        await ranking.request_ranking(doc(), 'en')
    call = model.calls[0]
    assert call['session_id'] == ephemeral_session_id('doc-1') and call['usage_label'] == 'reference_ranking'
    assert 'English' in call['system']


@pytest.mark.asyncio
async def test_one_repair_then_error(doc):
    model = Model('not json')
    with running(model, paper(3)), pytest.raises(ValueError):
        await ranking.request_ranking(doc(), 'ko')
    assert len(model.calls) == 2 and 'not json' in model.calls[1]['request']
    repaired = Model('not json', grounded())
    with running(repaired, paper(3)):
        assert (await ranking.request_ranking(doc(), 'ko'))['status'] == 'complete'


@pytest.mark.asyncio
async def test_transport_error_is_not_retried(doc):
    model = Model(ConnectionError('offline'))
    with running(model, paper(3)), pytest.raises(ConnectionError):
        await ranking.request_ranking(doc(), 'ko')
    assert len(model.calls) == 1


@pytest.mark.asyncio
async def test_result_survives_model_change_but_not_content_revision(doc, isolated_dirs):
    model = Model(grounded())
    with running(model, paper(3)):
        await ranking.request_ranking(doc(), 'ko')
        with patch('config.get_chat_model', return_value='another-model'):
            await ranking.request_ranking(doc(), 'ko')
        assert len(model.calls) == 1
        assert ranking.load_ranking('doc-1', 'en') is None
        with isolated_dirs['db'].get_db() as conn:
            conn.execute('UPDATE documents SET content_revision = content_revision + 1 WHERE id = ?', ('doc-1',))
            conn.commit()
        assert ranking.load_ranking('doc-1', 'ko') is None


@pytest.mark.asyncio
async def test_failed_rerun_keeps_previous_result(doc):
    with running(Model(grounded({'1': 90})), paper(3)):
        first = await ranking.request_ranking(doc(), 'ko')
    with running(Model('broken'), paper(3)), pytest.raises(ValueError):
        await ranking.request_ranking(doc(), 'ko', force=True)
    assert ranking.load_ranking('doc-1', 'ko') == first


@pytest.mark.asyncio
async def test_concurrent_requests_make_one_call(doc):
    model = Model(grounded(), before=lambda: asyncio.sleep(0.02))
    with running(model, paper(3)):
        results = await asyncio.gather(*(ranking.request_ranking(doc(), 'ko', force=force) for force in (False, True, False)))
    assert len(model.calls) == 1 and results[0] == results[1] == results[2]


@pytest.mark.asyncio
async def test_detail_and_rerun_do_not_overwrite_each_other(doc):
    pages = paper(12)
    low = {'12': 5, '11': 6}
    with running(Model(grounded(low)), pages):
        await ranking.request_ranking(doc(), 'ko')
    slow = Model(grounded({**low, '3': 91}), before=lambda: asyncio.sleep(0.02))
    with running(slow, pages):
        rerun = asyncio.create_task(ranking.request_ranking(doc(), 'ko', force=True))
        await asyncio.sleep(0.005)
        await ranking.request_reference_detail(doc(), '12', 'ko')
        await rerun
    stored = ranking.load_ranking('doc-1', 'ko')
    assert stored['items']['3']['score'] == 91 and stored['items']['12']['reason'] == 'Detail reason.'
    # And a rerun that finishes after a detail keeps it as well.
    with running(Model(grounded(low)), pages):
        await ranking.request_ranking(doc(), 'ko', force=True)
    assert ranking.load_ranking('doc-1', 'ko')['items']['12']['reason'] == 'Detail reason.'


@pytest.mark.asyncio
async def test_detail_never_changes_an_existing_score(doc):
    model = Model(grounded({'12': 5, '11': 6}))
    with running(model, paper(12)):
        await ranking.request_ranking(doc(), 'ko')
        item = await ranking.request_reference_detail(doc(), '12', 'ko')
        assert (item['score'], item['rank'], item['relation'], item['concepts']) == (5, None, 'background', ['detail'])
        calls = len(model.calls)
        # A reference that already has its reason, such as any in the top 10, costs nothing.
        assert (await ranking.request_reference_detail(doc(), '1', 'ko'))['reason'] == 'Reason 1.'
        assert len(model.calls) == calls


@pytest.mark.asyncio
async def test_detail_scores_a_skipped_reference_below_tenth(doc):
    def skip_last(request):
        answer = grounded({str(n): 60 for n in range(1, 11)} | {'11': 6, '12': 5})(request)
        return answer.replace(', "12": 5', '')
    with running(Model(skip_last), paper(12)):
        before = await ranking.request_ranking(doc(), 'ko')
        assert before['items']['12']['score'] is None
        item = await ranking.request_reference_detail(doc(), '12', 'ko')
    assert item['score'] == 60


@pytest.mark.asyncio
async def test_detail_of_unknown_reference_is_404(doc):
    with running(Model(grounded()), paper(3)), pytest.raises(HTTPException) as error:
        await ranking.request_reference_detail(doc(), '99', 'ko')
    assert error.value.status_code == 404


@pytest.mark.asyncio
async def test_document_changed_during_ranking_is_not_saved(doc, isolated_dirs):
    async def reparse():
        with isolated_dirs['db'].get_db() as conn:
            conn.execute('UPDATE documents SET content_revision = content_revision + 1 WHERE id = ?', ('doc-1',))
            conn.commit()
    with running(Model(grounded(), before=reparse), paper(3)), pytest.raises(HTTPException) as error:
        await ranking.request_ranking(doc(), 'ko')
    assert error.value.status_code == 409
    assert ranking.load_ranking('doc-1', 'ko') is None


@pytest.mark.asyncio
async def test_document_without_references_is_not_stored_and_not_sent(doc):
    model = Model(grounded())
    with running(model, [{'page_num': 1, 'text': 'Lecture notes without a bibliography.'}]):
        assert await ranking.request_ranking(doc(), 'ko') == {'status': 'no_references'}
    assert not model.calls and ranking.load_ranking('doc-1', 'ko') is None


@pytest.mark.asyncio
async def test_local_only_document_never_reaches_an_external_model(doc, isolated_dirs):
    isolated_dirs['db'].db_update_processing_policy('doc-1', 'local_only')
    model = Model(grounded())
    with running(model, paper(3)), patch('config.get_chat_provider', return_value='openai'), pytest.raises(HTTPException) as error:
        await ranking.request_ranking(doc(), 'ko')
    assert error.value.status_code == 409 and error.value.detail['code'] == 'external_processing_blocked'
    assert not model.calls


@pytest.mark.asyncio
async def test_citations_shared_by_two_entries_are_not_attributed(doc):
    pages = [{'page_num': 1, 'text': 'Smith (2020) introduced the method.'},
             {'page_num': 2, 'text': 'References\n\nSmith, A. (2020). First title.\n\nSmith, B. (2020). Second title.'}]
    model = Model(grounded())
    with running(model, pages):
        result = await ranking.request_ranking(doc(), 'ko')
    assert result['items']['smith2020']['pages'] == []
    assert 'introduced the method' not in json.dumps(json.loads(
        model.calls[0]['request'][model.calls[0]['request'].index('{"title"'):])['references'])


@pytest.mark.asyncio
async def test_view_links_papers_added_after_the_ranking(doc, isolated_dirs):
    with running(Model(grounded({'2': 90})), paper(3)):
        stored = await ranking.request_ranking(doc(), 'ko')
    assert 'library_doc_id' not in ranking.ranking_view('doc-1', stored, 'testuser')['items']['2']
    isolated_dirs['db'].db_save_document('two', 'testuser', 'two.pdf', '/x/two.pdf', 1, {'title': 'Author2 paper title number'})
    isolated_dirs['db'].db_save_document('foreign', 'someone', 'three.pdf', '/x/three.pdf', 1, {'title': 'Author3 paper title number'})
    view = ranking.ranking_view('doc-1', stored, 'testuser')
    assert view['items']['2']['library_doc_id'] == 'two'
    assert 'library_doc_id' not in view['items']['3']
    assert 'library_doc_id' not in stored['items']['2']


def test_insights_of_many_documents_come_from_current_revisions_newest_first(isolated_dirs):
    db = isolated_dirs['db']
    for doc_id in ('a', 'b'):
        db.db_save_document(doc_id, 'testuser', 'p.pdf', '/x/p.pdf', 1, {})
    db.db_save_page_insight('a', 0, 'reference_ranking', 'old', suffix='v1_ko')
    db.db_save_page_insight('a', 0, 'reference_ranking', 'new', suffix='v1_en')
    db.db_save_page_insight('b', 0, 'reference_ranking', 'stale', suffix='v1_ko', content_revision=99)
    db.db_save_page_insight('b', 0, 'other', 'x')
    assert db.db_list_page_insights_for_docs(['a', 'b', 'missing'], 'reference_ranking') == {'a': [('v1_en', 'new'), ('v1_ko', 'old')]}
    assert db.db_list_page_insights_for_docs([], 'reference_ranking') == {}


def test_stored_rankings_handles_none_target_language(isolated_dirs):
    db = isolated_dirs['db']
    db.db_save_document('doc-1', 'brandnewuser', 'p.pdf', '/x/p.pdf', 2, {'title': 'Paper'})
    doc = db.db_get_document('doc-1')
    en_payload = {'status': 'complete', 'target_lang': 'en', 'top': ['1'], 'items': {'1': {'score': 90, 'reason': 'English reason'}}}
    ko_payload = {'status': 'complete', 'target_lang': 'ko', 'top': ['1'], 'items': {'1': {'score': 90, 'reason': 'Korean reason'}}}
    # Save en first, ko second so ko is newer; a brand-new user (target_language=None) resolves to 'en' and must pick v1_en, never v1_None.
    db.db_save_page_insight('doc-1', 0, ranking.KIND, json.dumps(en_payload), suffix=f'v{ranking.VERSION}_en')
    db.db_save_page_insight('doc-1', 0, ranking.KIND, json.dumps(ko_payload), suffix=f'v{ranking.VERSION}_ko')

    result = ranking.stored_rankings([doc], 'brandnewuser')
    assert result['doc-1']['target_lang'] == 'en'
    assert result['doc-1']['items']['1']['reason'] == 'English reason'
