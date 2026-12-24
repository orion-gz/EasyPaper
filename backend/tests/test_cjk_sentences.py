import pytest

from services.chunker import split_into_sentences, tag_source_text, parse_tagged_translation


@pytest.mark.parametrize('text,expected', [
    ('First sentence. lowercase follows.', ['First sentence.', 'lowercase follows.']),
    ('Done. (Next sentence.) Last.', ['Done.', '(Next sentence.)', 'Last.']),
    ('He said "Done." Next.', ['He said "Done."', 'Next.']),
    ('첫 문장입니다.다음 문장입니다.', ['첫 문장입니다.', '다음 문장입니다.']),
    ('Done.Next sentence.', ['Done.', 'Next sentence.']),
    ('Count is 3. 2024 was next.', ['Count is 3.', '2024 was next.']),
    ('Use e.g. apples and pears. Next.', ['Use e.g. apples and pears.', 'Next.']),
    ('See Fig. 2 and Eq. 3. Next.', ['See Fig. 2 and Eq. 3.', 'Next.']),
    ('Use apples etc. Next.', ['Use apples etc.', 'Next.']),
    ('See example.com for version 3.14. Next.', ['See example.com for version 3.14.', 'Next.']),
    ('1. Introduction\nFirst sentence. Second.', ['1. Introduction\nFirst sentence.', 'Second.']),
    ('最初です。次です。最後です。', ['最初です。', '次です。', '最後です。']),
    ('本当！？はい。', ['本当！？', 'はい。']),
    ('「最初です。」次です。', ['「最初です。」', '次です。']),
    ('第一句。第二句！第三句？', ['第一句。', '第二句！', '第三句？']),
    ('最初です。\n 次です。', ['最初です。', '次です。']),
    ('Version 3.0 is ready. Next sentence.', ['Version 3.0 is ready.', 'Next sentence.']),
    ('Dr. Smith works here. Next sentence.', ['Dr. Smith works here.', 'Next sentence.']),
    ('The threshold is p = 0.38 in our test. Next sentence.', ['The threshold is p = 0.38 in our test.', 'Next sentence.']),
    ('यह पहला वाक्य है। यह दूसरा वाक्य है। तीसरा॥', ['यह पहला वाक्य है।', 'यह दूसरा वाक्य है।', 'तीसरा॥']),
    ('এটি প্রথম বাক্য। এটি দ্বিতীয়।', ['এটি প্রথম বাক্য।', 'এটি দ্বিতীয়।']),
    ('هل هذا صحيح؟ نعم.', ['هل هذا صحيح؟', 'نعم.']),
    ('یہ پہلا جملہ ہے۔ دوسرا جملہ۔', ['یہ پہلا جملہ ہے۔', 'دوسرا جملہ۔']),
    ('第一句。第二句！', ['第一句。', '第二句！']),
    # An ellipsis inside a formula is not a sentence end, spaced or not.
    ('Layers l ∈ {0, . . . , L − 1}. In this case, it moves.', ['Layers l ∈ {0, . . . , L − 1}.', 'In this case, it moves.']),
    ('Layers l ∈ {0,...,L − 1}. In this case, it moves.', ['Layers l ∈ {0,...,L − 1}.', 'In this case, it moves.']),
    ('We infer p(¯x0,t . . . x¯L−1,t|x¯L). This is hard.', ['We infer p(¯x0,t . . . x¯L−1,t|x¯L).', 'This is hard.']),
    ('We infer p(x0 . . . ¯xL) now. This is hard.', ['We infer p(x0 . . . ¯xL) now.', 'This is hard.']),
    ('The set (W1 . . . WL) is fixed. Next.', ['The set (W1 . . . WL) is fixed.', 'Next.']),
    ('For n = 1, 2, . . . we repeat. Next.', ['For n = 1, 2, . . . we repeat.', 'Next.']),
    ('Wait... Then it stopped.', ['Wait...', 'Then it stopped.']),
    ('Wait . . . Then it stopped.', ['Wait . . .', 'Then it stopped.']),
    ('For n = 1, 2, . . . . Then stop.', ['For n = 1, 2, . . . .', 'Then stop.']),
    ('(He waited...) Then it stopped.', ['(He waited...)', 'Then it stopped.']),
    ('글쎄... 그렇다.', ['글쎄...', '그렇다.']),
    ('Really...? Yes.', ['Really...?', 'Yes.']),
    ('Intro . . . . . . 12 Methods . . . . . . 15', ['Intro . . . . . .', '12 Methods . . . . . .', '15']),
    # A full stop inside LaTeX is part of the formula.
    ('$$\n\\left. \\frac { a } { b } \\right| = 0 . \\tag{3}\n$$', ['$$\n\\left. \\frac { a } { b } \\right| = 0 . \\tag{3}\n$$']),
    ('The $x _ { t } \\mathrm { i . e . , } y$ term is small. Next.', ['The $x _ { t } \\mathrm { i . e . , } y$ term is small.', 'Next.']),
    ('It moves at time $t$. The next step follows.', ['It moves at time $t$.', 'The next step follows.']),
    ('It costs $5. We paid $10. Done.', ['It costs $5.', 'We paid $10.', 'Done.']),
])
def test_sentence_boundaries(text, expected):
    assert split_into_sentences(text) == expected


def test_new_translation_has_one_tag_per_japanese_sentence():
    tagged, sources = tag_source_text('最初です。次です。最後です。')
    assert sources == ['最初です。', '次です。', '最後です。']
    assert '[S0]' in tagged and '[S1]' in tagged and '[S2]' in tagged
    _, pairs = parse_tagged_translation('[S0] 첫 문장입니다. [S1] 다음 문장입니다. [S2] 마지막입니다.', sources)
    assert [p['src'] for p in pairs] == sources
    assert len(pairs) == 3


def test_untagged_translation_never_merges_source_sentences():
    sources = ['First.', 'Second.', 'Third.']
    _, pairs = parse_tagged_translation('하나로 합쳐진 번역입니다.', sources)
    assert [pair['src'] for pair in pairs] == sources
    assert all(pair['trans'] for pair in pairs)


def test_validate_evidence_citations_splits_spaceless_cjk_and_hindi_and_uses_english_placeholders():
    import re
    from services.context_retrieval import validate_evidence_citations, validate_page_citations

    ev = [{'evidence_id': 'ev_a', 'page_num': 1}]

    # Spaceless CJK/Hindi: numeric claim in first sentence lacks citation even though second sentence has one.
    _, _, uncited_cjk = validate_evidence_citations('精度は94.2%です。次の文です。[E:ev_a]', ev)
    assert 'uncited_numeric_claim' in uncited_cjk['risks']

    _, _, uncited_hi = validate_evidence_citations('यह 50% है।अगला वाक्य [E:ev_a]', ev)
    assert 'uncited_numeric_claim' in uncited_hi['risks']

    # Trailing citation immediately after CJK/Hindi terminator covers that sentence.
    _, _, cited_cjk = validate_evidence_citations('精度は94.2%です。[E:ev_a]次の文です。', ev)
    assert 'uncited_numeric_claim' not in cited_cjk['risks']

    _, _, cited_hi = validate_evidence_citations('यह 50% है।[E:ev_a]अगला वाक्य।', ev)
    assert 'uncited_numeric_claim' not in cited_hi['risks']

    # Invalid citation placeholders contain no Hangul and use standard English strings.
    displayed_ev, _, _ = validate_evidence_citations('Claim [E:ev_bad].', ev)
    assert '[unverified citation removed]' in displayed_ev
    assert re.search(r'[가-힣]', displayed_ev) is None

    displayed_page, invalid_pages = validate_page_citations('See [p.99].', {1})
    assert invalid_pages == ['[p.99]']
    assert '[unverified page citation removed]' in displayed_page
    assert re.search(r'[가-힣]', displayed_page) is None
