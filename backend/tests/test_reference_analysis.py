import pytest
from services.reference_analysis import find_contexts, sample_contexts
from services.reference_parser import parse_references


def collect_contexts(pages, key, limit=12, style=None):
    return sample_contexts(find_contexts(pages, {key: ''}, style)[key], limit)


@pytest.mark.parametrize('text,key', [
    ('We use [ 1 ].', '1'), ('We use [3–5].', '4'), ('We use [BCV13, LBH+15].', 'LBH+15'),
    ('Prior work (Smith, 2020; Jones et al., 2019) supports this.', 'smith2020'),
    ('Smith et al. (2020) proposed this.', 'smith2020'),
    ('Li and Wang (2023) proposed this.', 'li2023'),
])
def test_supported_citations(text, key):
    result = collect_contexts([{'page_num': 2, 'text': text}], key)
    assert result[0]['quote'] == text
    assert result[0]['page_num'] == 2


def test_excludes_bibliography_preserves_before_header_and_appendix():
    pages = [{'page_num': 1, 'text': 'We use [1].\nReferences\n[1] Title.'},
             {'page_num': 2, 'text': '[1] More bibliography.\nAppendix A\nWe extend [1].'}]
    found = collect_contexts(pages, '1')
    assert len(found) == 2
    assert all('bibliography' not in row['quote'] and 'Title' not in row['quote'] for row in found)


def test_deduplication_grouping_and_budget():
    pages = [{'page_num': n, 'text': f'Experiment {n} uses [1,2].'} for n in range(1, 30)]
    found = collect_contexts(pages, '1')
    assert len(found) == 12
    assert found[0]['page_num'] == 1 and found[-1]['page_num'] == 29
    assert all(row['grouped'] for row in found)
    assert len(collect_contexts(pages[:1] * 3, '1')) == 1
    assert collect_contexts([{'page_num': 1, 'text': 'See [1-999].'}], '1') == []


def test_author_year_collision_is_not_attributed_to_first_reference():
    pages = [{'page_num': 1, 'text': 'Smith (2020) proposed this.\nReferences\n'
              'Smith, A. (2020). First title.\nSmith, A. (2020). Second title.'}]
    assert parse_references(pages).ambiguous == {'smith2020'}


def test_references_word_in_body_is_not_a_bibliography_header():
    pages = [{'page_num': 1, 'text': 'References to [1] motivate our method.\n'
              'We implement the algorithm from [1].\nReferences\n[1] Someone. A paper. 2020.'}]
    contexts = collect_contexts(pages, '1')
    assert contexts and 'implement the algorithm' in contexts[0]['quote']
    assert all('Someone' not in context['quote'] for context in contexts)


@pytest.mark.parametrize('header', ['References', '**References**', 'Bibliography', '참고문헌'])
def test_inline_first_reference_participates_in_collision_detection(header):
    pages = [{'page_num': 1, 'text': f'Smith (2020) introduced the method.\n{header} '
              'Smith, A. (2020). First title.\nSmith, A. (2020). Second title.'}]
    assert parse_references(pages).ambiguous == {'smith2020'}
    assert all('First title' not in context['quote'] for context in collect_contexts(pages, 'smith2020'))


def test_sampling_preserves_sole_method_evidence_among_thirteen_contexts():
    pages = [{'page_num': i + 1, 'text': ('Methods\nWe reproduce the core algorithm from [1].'
              if i == 6 else f'Background\nExample {i} mentions [1].')} for i in range(13)]
    contexts = collect_contexts(pages, '1')
    assert len(contexts) == 12
    assert any('core algorithm' in item['quote'] and item['section'] == 'method' for item in contexts)
    assert {item['section'] for item in contexts} == {'method', 'intro_related'}


def test_sampling_reserves_all_sections_and_keeps_page_order():
    pages = [{'page_num': i + 1, 'text': f'Background\nBackground context {i} cites [1].'} for i in range(20)]
    pages += [{'page_num': 21, 'text': '2. Methods\nWe implement [1].'},
              {'page_num': 22, 'text': '3. Experiments\nWe evaluate [1].'},
              {'page_num': 23, 'text': '4. Discussion\nWe question [1].'},
              {'page_num': 24, 'text': 'Appendix A\nDetails of [1].'}]
    contexts = collect_contexts(pages, '1')
    assert {item['section'] for item in contexts} == {'intro_related', 'method', 'results', 'conclusion', 'appendix'}
    assert [item['page_num'] for item in contexts] == sorted(item['page_num'] for item in contexts)
    assert len(contexts) == 12


@pytest.mark.parametrize('header', ['Methods', '2. Methodology', '2.1 Approach', '**Materials and Methods**', '## 3. 방법론', 'Model Architecture', 'Training'])
def test_section_state_crosses_pages_and_heading_formats(header):
    pages = [{'page_num': 1, 'text': header + '\nWe adopt [1].'},
             {'page_num': 2, 'text': 'The implementation details of [1] follow.'}]
    assert [item['section'] for item in collect_contexts(pages, '1')] == ['method', 'method']


def test_unheaded_documents_keep_distributed_fallback_and_small_budget():
    pages = [{'page_num': i + 1, 'text': f'Context {i} cites [1].'} for i in range(20)]
    contexts = collect_contexts(pages, '1')
    assert len(contexts) == 12
    assert contexts[0]['page_num'] == 1 and contexts[-1]['page_num'] == 20
    assert len(collect_contexts(pages, '1', limit=1)) == 1
    assert collect_contexts(pages, '1', limit=0) == []


def test_the_last_two_of_three_authors_are_no_citation_of_their_own():
    pages = [{'page_num': 1, 'text': 'Tavanaei, Masquelier, and Maida (2018b) improved it.\n\n'
                                     'However, Masquelier and Kheradpisheh (2018) disagree.'}]
    found = find_contexts(pages, {'tavanaei+masquelier2018b': '', 'masquelier2018': ''}, 'author-year')
    assert [item['quote'] for item in found['tavanaei+masquelier2018b']] == ['Tavanaei, Masquelier, and Maida (2018b) improved it.']
    assert [item['quote'] for item in found['masquelier2018']] == ['However, Masquelier and Kheradpisheh (2018) disagree.']


def test_contexts_do_not_join_across_sections_or_removed_bibliography():
    text = ('Methods\nWe implement [1].\nReferences\n[1] Someone. Title.\n'
            'Appendix A\nWe extend [1].')
    contexts = collect_contexts([{'page_num': 1, 'text': text}], '1')
    assert len(contexts) == 2
    assert all(item['quote'] in text for item in contexts)
    assert {item['section'] for item in contexts} == {'method', 'appendix'}
    assert all('Someone' not in item['quote'] for item in contexts)


def test_duplicate_excerpt_retains_grouped_citation_warning():
    pages = [{'page_num': 1, 'text': 'We use [1] and compare [1,2].'}]
    contexts = collect_contexts(pages, '1')
    assert len(contexts) == 1
    assert contexts[0]['grouped'] is True


