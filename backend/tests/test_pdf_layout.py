"""Known-order PDF fixtures and conservative provenance/failure contracts."""
import copy
import fitz
import pytest

from services.pdf_layout import (normalize_page, native_blocks, normalize_document,
                                 attach_source_mappings, validate_ai_order)
from services.pdf_parser import extract_pages


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr('config.get_analysis_provider', lambda: 'unsupported')


def make_pdf(tmp_path, placements, rotation=0):
    path = tmp_path / 'layout.pdf'
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        for text, x, y in placements:
            page.insert_text((x, y), text, fontsize=10)
        page.set_rotation(rotation)
        doc.save(path)
    return path


@pytest.mark.parametrize('placements,expected', [
    ([('Second.', 40, 140), ('First.', 40, 80)], ['First.', 'Second.']),
    ([('R2.', 410, 140), ('L1.', 40, 80), ('R1.', 410, 85), ('L2.', 40, 145)], ['L1.', 'L2.', 'R1.', 'R2.']),
    ([('C2.', 440, 145), ('B1.', 240, 85), ('A2.', 40, 150), ('C1.', 440, 90), ('A1.', 40, 80), ('B2.', 240, 140)], ['A1.', 'A2.', 'B1.', 'B2.', 'C1.', 'C2.']),
    ([('Left article first.', 40, 100), ('Right article first.', 340, 105), ('Left article last.', 40, 200), ('Right article last.', 340, 210)], ['Left article first.', 'Left article last.', 'Right article first.', 'Right article last.']),
    ([('Slide group A.', 40, 100), ('Slide group B.', 350, 300)], ['Slide group A.', 'Slide group B.']),
])
@pytest.mark.parametrize('engine', ['pymupdf', 'pdfplumber'])
def test_known_pdf_order(tmp_path, placements, expected, engine):
    page = extract_pages(str(make_pdf(tmp_path, placements)), engine)[0]
    assert [b['text'] for b in page['blocks']] == expected
    assert not page['layout']['needs_review']
    assert len({b['id'] for b in page['blocks']}) == len(expected)


def block(text, box, **kwargs):
    return {'text': text, 'bbox': box, 'source_chars': [box] * len(text), **kwargs}


def normalize(blocks, resolve=None):
    return normalize_page({'page_num': 1, 'text': '\n\n'.join(b['text'] for b in blocks), 'blocks': blocks}, [], 600, 800, 'rev', resolve)


def test_mixed_full_width_heading_and_columns():
    blocks = [block('Heading', [30, 20, 570, 45]), block('Right 1', [350, 70, 550, 100]),
              block('Left 2', [30, 140, 260, 170]), block('Left 1', [30, 70, 260, 100]),
              block('Right 2', [350, 140, 550, 170]), block('Section', [30, 210, 570, 240]),
              block('End', [30, 280, 570, 310])]
    result = normalize(blocks)
    assert [b['text'] for b in result['blocks']] == ['Heading', 'Left 1', 'Left 2', 'Right 1', 'Right 2', 'Section', 'End']
    assert not result['layout']['needs_review']


@pytest.mark.parametrize('direction', ['rtl', 'vertical-rl', 'vertical-lr'])
def test_direction(direction):
    blocks = [block('Left', [30, 80, 100, 200], writing_direction=direction),
              block('Right', [350, 80, 420, 200], writing_direction=direction)]
    result = normalize(blocks)
    expected = ['Left', 'Right'] if direction == 'vertical-lr' else ['Right', 'Left']
    assert [b['text'] for b in result['blocks']] == expected


def test_roles_and_caption_link():
    blocks = [block('Body A', [30, 80, 280, 120]), block('Caption', [30, 190, 280, 215], role='caption'),
              block('Table', [30, 140, 280, 180], role='table'), block('Body B', [30, 250, 280, 280]),
              block('Footnote', [30, 710, 280, 740], role='footnote'),
              block('Formula', [30, 350, 280, 380], role='equation'),
              block('Header', [30, 10, 280, 25], role='header', include_in_translation=False)]
    result = normalize(blocks)
    assert result['text'].startswith('Body A\n\nBody B')
    assert 'Header' not in result['text']
    caption = next(b for b in result['blocks'] if b['role'] == 'caption')
    assert caption['object_id'] == 'p1-b2'
    assert len(result['blocks']) == len(blocks)
    assert result['original_blocks'] == blocks


def test_a_formula_keeps_its_place_between_the_paragraphs():
    blocks = [block('The loss is', [30, 80, 280, 120]), block('L = x + y (1)', [80, 140, 280, 160], role='equation'),
              block('where x is the input.', [30, 180, 280, 220])]
    result = normalize([blocks[0], blocks[2], blocks[1]])
    assert result['layout']['method'] == 'rules'
    assert result['text'] == 'The loss is\n\nL = x + y (1)\n\nwhere x is the input.'


def test_vision_may_put_a_formula_between_paragraphs():
    blocks = [{**b, 'id': str(i)} for i, b in enumerate(
        [block('Body', [30, 80, 280, 120]), block('L = x (1)', [30, 140, 280, 160], role='equation'), block('More', [30, 180, 280, 220])])]
    assert [b['id'] for b in validate_ai_order(answer(blocks), blocks)] == ['0', '1', '2']
    blocks[1].update(role='figure', text='')
    with pytest.raises(ValueError, match='object interrupts body'):
        validate_ai_order(answer(blocks), blocks)


def answer(blocks):
    return {'blocks': [{'id': b['id'], 'region': 'region', 'group': b['id'], 'direction': 'ltr'} for b in blocks]}


@pytest.mark.parametrize('bad', ['missing', 'duplicate', 'unknown', 'direction', 'group'])
def test_ai_invalid_preserves_source(bad):
    blocks = [block('A', [30, 80, 280, 120]), block('B', [40, 90, 270, 110])]
    def resolve(items):
        result = answer(items)
        if bad == 'missing': result['blocks'].pop()
        elif bad == 'duplicate': result['blocks'][1] = result['blocks'][0]
        elif bad == 'unknown': result['blocks'][0]['id'] = 'unknown'
        elif bad == 'direction': result['blocks'][0]['direction'] = 'up'
        else: result['blocks'][0]['group'] = []
        return result
    result = normalize(blocks, resolve)
    assert result['layout']['needs_review']
    assert result['layout']['method'] == 'parser_fallback'
    assert result['text'] == result['original_text']


def test_ai_only_called_for_uncertainty():
    calls = []
    def resolve(items):
        calls.append(items)
        return answer(items)
    good = normalize([block('A', [30, 80, 280, 120])], resolve)
    assert not calls
    fixed = normalize([block('A', [30, 80, 280, 120]), block('B', [40, 90, 270, 110])], resolve)
    assert len(calls) == 1
    assert fixed['layout']['method'] == 'vision'
    assert not fixed['layout']['needs_review']


@pytest.mark.parametrize('rotation', [0, 90, 180, 270])
def test_repeated_phrase_source_mapping(tmp_path, rotation):
    path = make_pdf(tmp_path, [('Repeated sentence.', 30, 80), ('Repeated sentence.', 340, 150)], rotation)
    page = extract_pages(str(path), 'pymupdf')[0]
    sentences = [{'src': 'Repeated sentence.', 'trans': 'x'} for _ in range(2)]
    attach_source_mappings(sentences, page)
    assert all(s['source_mapping']['status'] == 'exact' for s in sentences)
    boxes = [s['source_mapping']['segments'][0]['rects'][0] for s in sentences]
    assert boxes[0][0] < 100 and boxes[1][0] > 300
    assert sentences[0]['id'] != sentences[1]['id']


def test_multiple_blocks_and_no_invented_position():
    page = normalize([block('Across', [30, 80, 100, 100]), block('columns.', [350, 80, 420, 100])])
    sentences = [{'src': 'Across columns.'}, {'src': 'Not present.'}]
    attach_source_mappings(sentences, page)
    assert len(sentences[0]['source_mapping']['segments']) == 2
    assert sentences[1]['source_mapping'] == {'status': 'unresolved', 'segments': [], 'coordinate_space': 'unrotated-top-left', 'source_revision': 'rev', 'layout_revision': page['layout']['layout_revision']}
    legacy = [{'src': 'legacy'}]
    assert attach_source_mappings(legacy, {'text': 'legacy'}) == [{'src': 'legacy'}]


def test_missing_geometry_cannot_be_fixed_by_ai():
    result = normalize_page({'page_num': 1, 'text': 'Original', 'blocks': [{'text': 'Original'}]}, [], 600, 800, 'rev', answer)
    assert result['layout']['needs_review']
    sentences = [{'src': 'Original'}]
    attach_source_mappings(sentences, result)
    assert sentences[0]['source_mapping']['status'] == 'unresolved'


def test_scanned_page_uses_ocr_geometry(tmp_path, monkeypatch):
    from services.pdf_text_recovery import needs_text_recovery
    path = tmp_path / 'scan.pdf'
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        pixmap = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 50, 50), False)
        pixmap.clear_with(255)
        page.insert_image(page.rect, pixmap=pixmap)
        assert needs_text_recovery(page)
        doc.save(path)
    raw = {'blocks': [{'bbox': [30, 70, 180, 90], 'lines': [{'bbox': [30, 70, 180, 90], 'wmode': 0,
           'dir': [1, 0], 'spans': [{'text': 'Recovered sentence.', 'bbox': [30, 70, 180, 90], 'size': 10, 'flags': 0,
           'font': 'GlyphLessFont', 'origin': [30, 86]}]}]}]}
    monkeypatch.setattr('services.pdf_text_recovery.recover_text', lambda *args: raw)
    page = extract_pages(str(path), 'pymupdf')[0]
    assert page['text_recovery'] == 'ocr'
    assert not page['layout']['needs_review']
    sentences = [{'src': 'Recovered sentence.'}]
    attach_source_mappings(sentences, page)
    assert sentences[0]['source_mapping']['segments'][0]['rects'] == [[30, 70, 180, 90]]


def test_vertical_progression_requires_confirmation():
    result = normalize([block('Vertical', [30, 80, 50, 300], lines=[{'wmode': 1, 'dir': [0, 1]}])])
    assert result['layout']['needs_review']
    assert 'ambiguous_direction' in result['layout']['reasons']


def test_rtl_unicode_detection():
    result = normalize([block('שלום', [30, 80, 100, 100]), block('עולם', [350, 80, 420, 100])])
    assert [b['text'] for b in result['blocks']] == ['עולם', 'שלום']


def test_vision_cache_and_revision_model_invalidation(tmp_path, monkeypatch):
    from services import pdf_layout_vision as vision
    path = make_pdf(tmp_path, [('Text.', 30, 80)])
    monkeypatch.setattr('config.CACHE_DIR', str(tmp_path / 'cache'))
    monkeypatch.setattr('config.get_analysis_provider', lambda: 'openai')
    monkeypatch.setattr('config.get_analysis_model', lambda: 'configured-model')
    calls = []
    blocks = [{'id': 'p1-b0', 'text': 'Text.', 'bbox': [30, 60, 80, 90]}]
    async def analyze(prompt, image, provider, model):
        calls.append((image, provider, model))
        return answer(blocks)
    monkeypatch.setattr(vision, '_analyze', analyze)
    resolve = vision.resolver_for_page(str(path), 1, 'rev1')
    assert resolve(blocks) == resolve(blocks)
    assert len(calls) == 1
    vision.resolver_for_page(str(path), 1, 'rev2')(blocks)
    monkeypatch.setattr('config.get_analysis_model', lambda: 'other-model')
    vision.resolver_for_page(str(path), 1, 'rev2')(blocks)
    monkeypatch.setattr(vision, 'RULE_VERSION', 'next')
    vision.resolver_for_page(str(path), 1, 'rev2')(blocks)
    assert len(calls) == 4


def test_vision_failure_and_unsupported_model(tmp_path, monkeypatch):
    from services import pdf_layout_vision as vision
    assert vision.resolver_for_page('unused.pdf', 1, 'rev') is None
    path = make_pdf(tmp_path, [('Text.', 30, 80)])
    monkeypatch.setattr('config.CACHE_DIR', str(tmp_path / 'cache'))
    monkeypatch.setattr('config.get_analysis_provider', lambda: 'openai')
    monkeypatch.setattr('config.get_analysis_model', lambda: 'unsupported-model')
    async def fail(*args):
        raise RuntimeError('model does not support images')
    monkeypatch.setattr(vision, '_analyze', fail)
    result = normalize([block('A', [30, 80, 280, 120]), block('B', [40, 90, 270, 110])],
                       vision.resolver_for_page(str(path), 1, 'rev'))
    assert result['text'] == result['original_text']
    assert result['layout']['needs_review']
    assert not list((tmp_path / 'cache').glob('**/*.json'))


def test_sentence_ending_punctuation_has_real_geometry(tmp_path):
    path = make_pdf(tmp_path, [('A complete sentence.', 30, 80)])
    page = extract_pages(str(path), 'pymupdf')[0]
    sentences = attach_source_mappings([{'src': 'A complete sentence.'}], page)
    segment = sentences[0]['source_mapping']['segments'][0]
    assert segment['char_range'] == [0, len('A complete sentence.')]
    with fitz.open(path) as doc:
        chars = doc[0].get_text('rawdict')['blocks'][0]['lines'][0]['spans'][0]['chars']
        assert list(chars[-1]['bbox']) in segment['rects']


def test_plain_text_is_read_without_a_layout(tmp_path, monkeypatch):
    path = make_pdf(tmp_path, [('Plain text.', 30, 80)])
    monkeypatch.setattr('services.pdf_layout.normalize_document', lambda *args: pytest.fail('arranged'))
    assert 'layout' not in extract_pages(str(path), 'pymupdf', normalize_layout=False)[0]


def test_same_pdf_changed_order_changes_layout_revision():
    blocks = [block('A', [30, 80, 280, 120]), block('B', [40, 90, 270, 110])]
    first = normalize(blocks, answer)
    def reverse(items):
        return answer(list(reversed(items)))
    second = normalize(blocks, reverse)
    assert first['layout']['source_revision'] == second['layout']['source_revision']
    assert first['layout']['layout_revision'] != second['layout']['layout_revision']


def test_marker_layout_keeps_roles_and_coordinates():
    from types import SimpleNamespace as Node
    from services.pdf_parser import _marker_layout_blocks
    leaf = lambda kind, html, box: Node(block_type=kind, html=html, bbox=box, children=[])
    tree = Node(bbox=[0, 0, 1200, 1600], children=[
        leaf('PageHeader', '<p>Header</p>', [20, 10, 300, 40]),
        Node(block_type='TableGroup', children=[
            leaf('Table', '<table><tr><td>Cell</td></tr></table>', [40, 400, 500, 600]),
            leaf('Caption', '<p>Table 1</p>', [40, 610, 500, 650]),
        ]),
        leaf('Footnote', '<p>Note</p>', [40, 1500, 500, 1540]),
    ])
    blocks = _marker_layout_blocks(tree)
    assert [b['role'] for b in blocks] == ['header', 'table', 'caption', 'footnote']
    assert blocks[1]['group_id'] == blocks[2]['group_id']
    assert blocks[1]['bbox'][1] == 250



def test_parser_block_without_box_takes_only_its_matched_glyphs():
    # A MinerU cross-page spillover has no box of its own. Its source text shares a
    # PyMuPDF block with the next paragraph; borrowing that whole block box would
    # overlap the next paragraph and fake a region conflict.
    tail, following = 'Tail of a paragraph.', 'Next paragraph starts here.'
    native = [{'text': f'{tail}\n{following}', 'bbox': [50, 60, 300, 90], 'lines': [],
               'source_chars': [[50, 60, 300, 70]] * len(tail) + [None] + [[50, 80, 300, 90]] * len(following)}]
    page = {'page_num': 1, 'parser_engine': 'mineru', 'text': f'{tail}\n\n{following}',
            'blocks': [{'text': tail, 'type': 0}, {'text': following, 'type': 0, 'bbox': [83.4, 100, 500, 112.5]}]}
    result = normalize_page(page, native, 600, 800, 'rev')
    assert result['blocks'][0]['text'] == tail
    assert result['blocks'][0]['bbox'] == [50, 60, 300, 70]
    assert not result['layout']['needs_review']


def mineru_layout(tmp_path, placements, blocks):
    """MinerU blocks carry normalized-1000 boxes over a real 600x800 PDF page."""
    with fitz.open(make_pdf(tmp_path, placements)) as doc:
        native = native_blocks(doc[0])
    blocks = [{**b, 'type': 0, 'bbox': [b['bbox'][0] / .6, b['bbox'][1] / .8, b['bbox'][2] / .6, b['bbox'][3] / .8]}
              for b in blocks]
    page = {'page_num': 1, 'parser_engine': 'mineru', 'text': '\n\n'.join(b['text'] for b in blocks), 'blocks': blocks}
    return normalize_page(page, native, 600, 800, 'rev')


def exact(page, src):
    sentences = [{'src': src}]
    attach_source_mappings(sentences, page)
    return sentences[0]['source_mapping']


def test_mineru_inline_latex_maps_to_the_glyphs_between_its_words(tmp_path):
    src = 'The raw trials are of size $c h \\times s p ,$ where ch is channels.'
    page = mineru_layout(tmp_path, [('The raw trials are of size ch × sp, where ch is channels.', 40, 100)],
                         [{'text': src, 'bbox': [38, 88, 400, 104]}])
    assert page['blocks'][0]['mapping_status'] == 'exact'
    mapping = exact(page, src)
    assert mapping['status'] == 'exact'
    # Every glyph box lies on the real line; nothing is invented elsewhere.
    assert all(88 <= r[1] and r[3] <= 104 for s in mapping['segments'] for r in s['rects'])


def test_mineru_display_equation_maps_to_the_glyphs_inside_its_box(tmp_path):
    blocks = [{'text': 'Intro text here.', 'bbox': [38, 88, 300, 104]},
              {'text': '$$\nx = a + b \\tag{1}\n$$', 'bbox': [190, 128, 300, 146]},
              {'text': 'After the equation.', 'bbox': [38, 168, 300, 184]}]
    page = mineru_layout(tmp_path, [('Intro text here.', 40, 100), ('x = a + b (1)', 200, 140),
                                    ('After the equation.', 40, 180)], blocks)
    assert [b['mapping_status'] for b in page['blocks']] == ['exact'] * 3
    assert not page['layout']['needs_review']
    mapping = exact(page, blocks[1]['text'])
    assert mapping['status'] == 'exact'
    assert all(190 <= r[0] and r[2] <= 300 for s in mapping['segments'] for r in s['rects'])


@pytest.mark.parametrize('right', [250, 425])  # MinerU's box can end before the number
def test_the_number_of_a_mineru_equation_maps_to_the_printed_number(tmp_path, right):
    src = '$$\nx = a + b \\tag{1}\n$$'
    page = mineru_layout(tmp_path, [('Equation (1) comes first.', 40, 100), ('x = a + b', 200, 140), ('(1)', 400, 140),
                                    ('(1) in another column.', 440, 140)], [{'text': src, 'bbox': [190, 128, right, 146]}])
    chars, tag = page['blocks'][0]['source_chars'], src.index('\\tag')
    width = fitz.get_text_length
    assert [chars[src.index('1')][i] for i in (0, 2)] == pytest.approx([400, 400 + width('(1)', fontsize=10)], abs=.1)
    formula = [box for box in chars[:tag] + chars[tag + len('\\tag{1}'):] if box]
    assert [formula[0][0], formula[-1][2]] == pytest.approx([200, 200 + width('x = a + b', fontsize=10)], abs=.1)
    assert exact(page, src)['status'] == 'exact'


def test_mineru_paragraph_continues_in_next_column_past_a_footnote(tmp_path):
    # Content order: left column, footnote, right column. MinerU merges the paragraph
    # and gives only the left part's box.
    src = 'Among various techniques, EEG is widely employed, using a cap with multiple electrodes on the scalp.'
    page = mineru_layout(tmp_path, [('Among various techniques, EEG is widely employed,', 40, 700),
                                    ('Manuscript received 20 September 2022.', 40, 760),
                                    ('using a cap with multiple electrodes on the scalp.', 320, 80)],
                         [{'text': src, 'bbox': [38, 688, 300, 704]},
                          {'text': 'Manuscript received 20 September 2022.', 'bbox': [38, 748, 300, 764], 'role': 'footnote'}])
    assert page['blocks'][0]['mapping_status'] == 'exact'
    mapping = exact(page, src)
    assert mapping['status'] == 'exact'
    lefts = sorted(r[0] for s in mapping['segments'] for r in s['rects'])
    assert lefts[0] < 100 and lefts[-1] > 300
    assert not any(r[1] > 740 for s in mapping['segments'] for r in s['rects'])


def test_mineru_text_absent_from_the_pdf_stays_unresolved(tmp_path):
    page = mineru_layout(tmp_path, [('Something else entirely.', 40, 100)],
                         [{'text': 'Nothing like this $x$ exists here.', 'bbox': [38, 88, 300, 104]}])
    assert page['blocks'][0]['mapping_status'] == 'unresolved'
    assert exact(page, 'Nothing like this $x$ exists here.')['status'] == 'unresolved'


def test_ligature_letters_share_the_ligature_glyph_box():
    # PyMuPDF splits the "fi" ligature glyph into "f" plus a zero-width "i".
    raw = {'blocks': [{'bbox': [10, 10, 30, 20], 'lines': [{'bbox': [10, 10, 30, 20], 'dir': [1, 0], 'spans': [
        {'bbox': [10, 10, 30, 20], 'size': 10, 'flags': 0, 'font': 'F', 'origin': [10, 18], 'chars': [
        {'c': 'f', 'bbox': [10, 10, 16, 20]}, {'c': 'i', 'bbox': [16, 10, 16, 20]}, {'c': 'e', 'bbox': [16, 10, 21, 20]}]}]}]}]}
    [source] = native_blocks(None, raw)
    assert source['source_chars'] == [[10, 10, 16, 20], [10, 10, 16, 20], [16, 10, 21, 20]]



def tall_font(path):
    """A font like TeX's symbol fonts: it declares three lines below the baseline for every glyph."""
    builder = pytest.importorskip('fontTools.fontBuilder').FontBuilder(1000, isTTF=True)
    from fontTools.pens.ttGlyphPen import TTGlyphPen

    def rectangle(x0, y0, x1, y1):
        pen = TTGlyphPen(None)
        pen.moveTo((x0, y0))
        for point in ((x0, y1), (x1, y1), (x1, y0)):
            pen.lineTo(point)
        pen.closePath()
        return pen.glyph()

    # A summation sign that hangs from the baseline, and a minus sign.
    glyphs = {'.notdef': rectangle(0, 0, 10, 10), 'S': rectangle(50, -1400, 950, 0), 'hyphen': rectangle(80, 230, 690, 270)}
    builder.setupGlyphOrder(list(glyphs))
    builder.setupCharacterMap({ord('S'): 'S', ord('-'): 'hyphen'})
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({name: (1000, 0) for name in glyphs})
    builder.setupHorizontalHeader(ascent=770, descent=-2960)
    builder.setupNameTable({'familyName': 'Tall', 'styleName': 'Regular'})
    builder.setupOS2(sTypoAscender=770, sTypoDescender=-2960, usWinAscent=770, usWinDescent=2960)
    builder.setupPost()
    builder.save(path)
    return str(path)


def test_glyphs_of_a_font_with_an_extreme_height_keep_to_their_own_line(tmp_path):
    """TeX's symbol fonts declare up to three lines below the baseline for every glyph."""
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_font(fontname='tall', fontfile=tall_font(tmp_path / 'tall.ttf'))
        page.insert_text((100, 100), 'S-', fontname='tall', fontsize=10)
        [source] = native_blocks(page)
    assert source['text'] == 'S-'
    summation, minus = source['source_chars']
    assert summation[1::2] == pytest.approx([100, 114], abs=.2)
    # A flat glyph gets the height of a normal line, not its own.
    assert minus[1::2] == pytest.approx([92.5, 102.5], abs=.2)


def test_an_extreme_font_height_without_outlines_falls_back_to_the_baseline():
    span = {'bbox': [10, 80, 16, 130], 'size': 10, 'font': 'CMEX10', 'ascender': .77, 'descender': -2.96, 'flags': 0, 'origin': [10, 100],
            'chars': [{'c': 'x', 'bbox': [10, 80, 16, 130], 'origin': [10, 100]}]}
    raw = {'blocks': [{'bbox': [10, 80, 16, 130], 'lines': [{'bbox': [10, 80, 16, 130], 'dir': [1, 0], 'spans': [span]}]}]}
    [source] = native_blocks(None, raw)
    assert source['source_chars'] == [[10, 92.5, 16, 102.5]]


def test_sentences_keep_their_glyphs_when_the_reading_order_stays_unconfirmed(tmp_path):
    path = tmp_path / 'across.pdf'
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        # A line that ends in a space, two equal labels and words that are printed across each other.
        page.insert_text((60, 200), ['Those with wide data paths are as fast ', 'as those with narrow ones. The end.'], fontsize=10)
        page.insert_text((60, 300), 'Total cost', fontsize=10)
        page.insert_text((60, 400), 'Total cost', fontsize=10)
        page.insert_text((60, 600), ['Large words', 'of a picture'], fontsize=20)
        page.insert_text((150, 605), ['Small words', 'of a picture'], fontsize=9)
        doc.save(path)
    page = extract_pages(str(path), 'pymupdf')[0]
    assert page['layout']['method'] == 'parser_fallback'
    sentences = [{'src': src} for src in ('Those with wide data paths are as fast as those with narrow ones.', 'The end.',
                                          'Total cost', 'Total cost')]
    attach_source_mappings(sentences, page)
    assert [s['source_mapping']['status'] for s in sentences] == ['exact'] * 4
    first, second = [s['source_mapping']['segments'][0]['rects'][0] for s in sentences[2:]]
    assert first[3] < 310 < second[1]


def test_one_line_of_text_is_not_split_into_columns(tmp_path):
    path = tmp_path / 'heading.pdf'
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        # PyMuPDF reports the number and the title as two lines of one block.
        page.insert_text((60, 200), '1', fontsize=10)
        page.insert_text((78, 200), 'Introduction', fontsize=10)
        page.insert_text((60, 260), 'Deep models are trained with large amounts of data on many devices.', fontsize=10)
        page.insert_text((150, 300), 'a = b + c', fontsize=10)
        page.insert_text((220, 300), '(1)', fontsize=10)
        doc.save(path)
    page = extract_pages(str(path), 'pymupdf')[0]
    assert page['text'].split('\n\n') == ['1 Introduction', 'Deep models are trained with large amounts of data on many devices.', 'a = b + c (1)']
    sentences = [{'src': src} for src in page['text'].split('\n\n')]
    attach_source_mappings(sentences, page)
    assert [s['source_mapping']['status'] for s in sentences] == ['exact'] * 3


def test_mineru_keeps_its_own_reading_order():
    # Each display row is "equation | domain". Geometric column cuts would read every
    # equation before every domain; MinerU's layout model reads row by row.
    rows = [block('X0 = x + RPE', [100, 100, 300, 120]), block('X0 in R', [400, 100, 500, 120]),
            block('Y = CH(X)', [100, 140, 300, 160]), block('Y in R', [400, 140, 500, 160])]
    def page(blocks):
        return {'page_num': 1, 'parser_engine': 'mineru', 'text': '\n\n'.join(b['text'] for b in blocks), 'blocks': blocks}
    result = normalize_page(page(copy.deepcopy(rows)), [], 600, 800, 'rev')
    assert [b['text'] for b in result['blocks']] == ['X0 = x + RPE', 'X0 in R', 'Y = CH(X)', 'Y in R']
    assert result['layout']['method'] == 'parser' and not result['layout']['needs_review']
    assert result['text'] == page(rows)['text']
    # An unmapped block is no reason to ask a vision model to reorder MinerU's page.
    unmapped = copy.deepcopy(rows) + [{'text': 'Not in the PDF.', 'bbox': [100, 180, 300, 200]}]
    result = normalize_page(page(unmapped), [], 600, 800, 'rev', lambda items: pytest.fail('vision called'))
    assert [b['text'] for b in result['blocks']][:4] == ['X0 = x + RPE', 'X0 in R', 'Y = CH(X)', 'Y in R']


def test_unplaceable_parser_text_leaves_only_its_sentence_unresolved(tmp_path):
    # MinerU invented a phrase; the sentences around it still map exactly.
    second = 'Second sentence has a phrase nobody printed here word.'
    src = f'First sentence is right here. {second} Third sentence is fine too.'
    page = mineru_layout(tmp_path, [('First sentence is right here.', 40, 100), ('Second sentence has word.', 40, 115),
                                    ('Third sentence is fine too.', 40, 130)], [{'text': src, 'bbox': [38, 88, 300, 134]}])
    assert page['blocks'][0]['mapping_status'] == 'unresolved'
    sentences = [{'src': 'First sentence is right here.'}, {'src': second}, {'src': 'Third sentence is fine too.'}]
    attach_source_mappings(sentences, page)
    assert [s['source_mapping']['status'] for s in sentences] == ['exact', 'unresolved', 'exact']


def highlighted(tmp_path, placements, blocks, src):
    """The PDF glyphs, in page order, under the boxes of one sentence of a MinerU page."""
    mapping = exact(mineru_layout(tmp_path, placements, blocks), src)
    assert mapping['status'] == 'exact'
    rects = [r for s in mapping['segments'] for r in s['rects']]
    with fitz.open(tmp_path / 'layout.pdf') as doc:
        glyphs = [(c, box) for b in native_blocks(doc[0]) for c, box in zip(b['text'], b['source_chars'])
                  if box and not c.isspace()]
    return ''.join(c for c, box in glyphs if any(
        r[0] <= (box[0] + box[2]) / 2 <= r[2] and r[1] <= (box[1] + box[3]) / 2 <= r[3] for r in rects))


@pytest.mark.parametrize('src,lines', [
    # Punctuation at a line break, and the hyphen the parser removed.
    ('We compute the mean, then the experimental variance.', ['We compute the mean,', 'then the experi-', 'mental variance.']),
    # A bracket that opens a line.
    ('We compute the mean value (over all trials) here.', ['We compute the mean value', '(over all trials) here.']),
    # Fewer LaTeX characters than glyphs.
    ('The size of $f$, and more, is known.', ['The size of f(x), and more, is known.']),
    # A formula of several rows of glyphs that ends the paragraph.
    ('The bound on this divergence is $\\mathcal { F } _ { t }$', ['The bound on this divergence is Ft']),
    # One letter the parser misread, and one it lost.
    ('Second sentence has QQQ word for thee.', ['Second sentence has xyzzy word for the e.']),
    # An opening that the text itself repeats, beside letters the parser could not decode.
    ('L = ( 1 - \ufffd\ufffd)L 1 + \ufffd\ufffdLD-SSIM (7)', ['L = (1 - k)L1 + kLD-SSIM (7)']),
])
def test_a_sentence_covers_every_glyph_between_its_words(tmp_path, src, lines):
    placements = [(line, 40, 100 + 12 * i) for i, line in enumerate(lines)]
    block = {'text': src, 'bbox': [38, 88, 400, 92 + 12 * len(lines)]}
    assert highlighted(tmp_path, placements, [block], src) == ''.join(''.join(lines).split())


def test_a_paragraph_carried_over_from_the_previous_page_keeps_its_last_formula(tmp_path):
    # The parser box belongs to the previous page, so the block has none here.
    src = 'are optimized by minimizing an upper bound on this divergence $\\mathcal { F } _ { t }$'
    placements = [('are optimized by minimizing an upper bound', 40, 100), ('on this divergence Ft', 40, 112),
                  ('The next paragraph starts on this line.', 40, 124)]
    page = mineru_layout(tmp_path, placements, [{'text': src, 'bbox': [38, 88, 400, 116]}])
    page = normalize_page({'page_num': 1, 'parser_engine': 'mineru', 'text': src, 'blocks': [{'text': src, 'type': 0, 'bbox': None}]},
                          native_of(tmp_path), 600, 800, 'rev')
    mapping = exact(page, src)
    assert mapping['status'] == 'exact'
    assert max(r[3] for s in mapping['segments'] for r in s['rects']) < 118


def test_a_formula_at_the_start_of_a_block_leaves_the_line_above_alone(tmp_path):
    """The box of a block that starts with a summation sign reaches into the line above."""
    page = mineru_layout(tmp_path, [('Two terms of the sum are given on the line right above it here', 60, 200),
                                    ('L S', 60, 214), ('f(z) is the value of the term', 80, 214)],
                         [{'text': '$L \\sum$ f(z) is the value of the term', 'bbox': [60, 192, 300, 218]}])
    assert page['blocks'][0]['mapping_status'] == 'exact'
    assert all(box[1] > 200 for box in page['blocks'][0]['source_chars'] if box)


def native_of(tmp_path):
    with fitz.open(tmp_path / 'layout.pdf') as doc:
        return native_blocks(doc[0])


def test_a_table_drawn_by_columns_is_found_by_rows(tmp_path):
    # Marker writes a table row by row, also one that the PDF draws column by column.
    rows = [('Plenoxels', '0.626', '23.08'), ('INGP-Base', '0.671', '25.30'), ('Plenoxels', '0.719', '21.08')]
    placements = [(row[n], 40 + 100 * n, 100 + 14 * y) for n in range(3) for y, row in enumerate(rows)]
    texts = [' '.join(row) for row in rows]
    page = mineru_layout(tmp_path, placements, [{'text': '\n\n'.join(texts), 'role': 'table', 'bbox': [38, 88, 300, 134]}])
    for y, text in enumerate(texts):
        mapping = exact(page, text)
        assert mapping['status'] == 'exact'
        assert all(86 + 14 * y < r[1] and r[3] < 106 + 14 * y for s in mapping['segments'] for r in s['rects'])


def test_a_formula_without_glyphs_borrows_none_from_another_sentence(tmp_path):
    first, second = 'The value $x _ { t }$ of it holds.', 'Another, longer sentence follows.'
    placements = [('The value of it holds. Another, longer sentence follows.', 40, 100)]
    block = {'text': f'{first} {second}', 'bbox': [38, 88, 400, 104]}
    assert highlighted(tmp_path, placements, [block], first) == 'Thevalueofitholds.'
    assert highlighted(tmp_path, placements, [block], second) == 'Another,longersentencefollows.'


def test_a_panel_title_repeated_by_the_caption_maps_to_the_one_beside_the_panel(tmp_path):
    # MinerU gives the box of the picture; its title is printed below it.
    title = '(b) Sketch of a Generative PCN'
    placements = [(title, 60, 210), ('Figure 1: (a) Overview. ' + title + '.', 40, 260)]
    page = mineru_layout(tmp_path, placements, [{'text': title, 'bbox': [50, 100, 250, 198]}])
    mapping = exact(page, title)
    assert mapping['status'] == 'exact'
    assert all(195 < r[1] < 215 for s in mapping['segments'] for r in s['rects'])


def test_a_line_drawn_in_pieces_is_found_as_it_is_printed(tmp_path):
    # The tall bracket of a formula begins higher, so that its end comes before the rest of the line.
    path = make_pdf(tmp_path, [('Wi', 40, 100), ('( Yi(0), Yi(1)', 60, 100), (') Xi.', 124, 100)])
    with fitz.open(path) as doc:
        start, middle, end = native_blocks(doc[0])
    text = 'Wi ( Yi(0), Yi(1) ) Xi.'
    page = normalize_page({'page_num': 1, 'text': text, 'blocks': [{'text': text, 'bbox': [40, 88, 152, 104]}]}, [start, end, middle], 600, 800, 'rev')
    placed = page['blocks'][0]
    assert placed['mapping_status'] == 'exact'
    lefts = [box[0] for char, box in zip(text, placed['source_chars']) if char != ' ']
    assert lefts == sorted(lefts)


def test_signs_without_a_letter_have_a_place(tmp_path):
    with fitz.open(make_pdf(tmp_path, [('=', 40, 100), ('+', 60, 100), ('=', 40, 300)])) as doc:
        native = native_blocks(doc[0])

    def placed(text):
        page = normalize_page({'page_num': 1, 'text': text, 'blocks': [{'text': text, 'bbox': [38, 88, 70, 104]}]}, native, 600, 800, 'rev')
        return page['blocks'][0]
    signs = placed('= +')
    assert signs['mapping_status'] == 'exact'
    assert [box and round(box[0]) for box in signs['source_chars']] == [40, None, 60]
    assert placed('= -')['mapping_status'] == 'unresolved'
