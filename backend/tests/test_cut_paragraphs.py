"""Paragraphs that MuPDF cuts into several text blocks.

It starts a new block at every line that stands more than 1.4 text heights below the last one, as in most Korean,
Chinese and Japanese papers and in manuscripts, at a line that begins further left or right, and after a raised letter.
Each piece became a paragraph and a sentence of its own.
"""
import fitz
import pytest

from services.chunker import split_into_sentences
from services.pdf_layout import attach_source_mappings
from services.pdf_paragraphs import join_lines
from services.pdf_parser import extract_pages

FIRST = "本研究では文書の構造を解析する手法を提案しその有効性を実験により確認した結果について述べる。提案手法は文章の読み順を推定する。"
SECOND = "次に関連研究を紹介し本論文の位置付けを明らかにする。最後に今後の課題と展望について詳しく述べる。"


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


def lines(text, y, width=28, indent=1, hang=0, x=72, pitch=16, size=10):
    """A paragraph of full-width characters in lines of `width` characters: (text, x, y, size)."""
    rows, start = [], 0
    while start < len(text):
        shift = hang if rows else indent
        rows.append((text[start:start + width - shift], x + shift * size, y + len(rows) * pitch, size))
        start += width - shift
    return rows


def page_of(tmp_path, rows, font="japan"):
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        for text, x, y, size, *other in rows:
            page.insert_text((x, y), text, fontname=other[0] if other else font, fontsize=size)
        doc.save(path)
    return extract_pages(str(path), "pymupdf")[0]


def paragraphs(page):
    return [p.lstrip("\ue000") for p in page["text"].split("\n\n")]


def test_lines_set_far_apart_are_joined_to_paragraphs(tmp_path):
    page = page_of(tmp_path, lines(FIRST, 100) + lines(SECOND, 148))
    assert paragraphs(page) == [FIRST, SECOND]
    sentences = [{"src": s} for s in split_into_sentences(page["text"])]
    assert len(sentences) == 4
    attach_source_mappings(sentences, page)
    assert [s["source_mapping"]["status"] for s in sentences] == ["exact"] * 4


def test_a_short_line_ends_a_paragraph_that_is_not_indented(tmp_path):
    assert paragraphs(page_of(tmp_path, lines(FIRST, 100, indent=0) + lines(SECOND, 148, indent=0))) == [FIRST, SECOND]


def test_the_lines_of_a_list_item_hang_beside_its_marker(tmp_path):
    items = ["（１）" + FIRST, "（２）" + SECOND]
    page = page_of(tmp_path, lines(items[0], 100, indent=0, hang=3) + lines(items[1], 148, indent=0, hang=3))
    assert paragraphs(page) == items


def test_headings_and_the_other_column_stay_apart(tmp_path):
    left = [("二．関連研究について", 72, 100, 13), *lines(FIRST + SECOND, 126, width=20)]
    right = [("三．提案する手法", 310, 100, 13), *lines(SECOND + FIRST, 126, width=20, x=310)]
    page = page_of(tmp_path, left + right)
    assert paragraphs(page) == ["二．関連研究について", FIRST + SECOND, "三．提案する手法", SECOND + FIRST]


def test_the_rows_of_a_table_and_a_list_of_contents_stay_apart(tmp_path):
    table = ["手法 正解率 再現率", "提案手法 最高 良好", "従来手法 普通 普通", "基準手法 最低 不良"]
    cells = [(text, x, 200 + 16 * i, 10) for i, row in enumerate(table) for text, x in zip(row.split(), (72, 150, 220))]
    contents = [n + title + "．" * (24 - len(title)) + n
                for n, title in zip("１２３４５", ["はじめに", "関連する研究", "提案する手法", "実験と考察", "おわりに"])]
    text = lines((FIRST + SECOND)[:83], 152)
    page = page_of(tmp_path, text + cells + [(row, 72, 300 + 16 * n, 10) for n, row in enumerate(contents)])
    assert paragraphs(page) == [(FIRST + SECOND)[:83], *table, *contents]

    contents = ["Leaky units and other strategies for several time scales . . . . . . . 406",
                "The long memory and other networks that have gates . . . . . . . . . 408",
                "Better training for relations over a long time . . . . . . . . . . . . . . . . 413"]
    page = page_of(tmp_path, [(row, 72, 100 + 16 * n, 10) for n, row in enumerate(ENGLISH + contents)], "helv")
    assert paragraphs(page) == [" ".join(ENGLISH), *contents]


def test_english_manuscripts_are_joined_with_spaces(tmp_path):
    first = ("In this paper we study how the structure of a document can be found from the places where its letters are "
             "printed. The method needs no training and works for papers with one or two columns alike.")
    path = tmp_path / "manuscript.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        for top in (80, 200):
            page.insert_textbox((72, top, 372, top + 110), first, fontsize=11, lineheight=1.8, align=fitz.TEXT_ALIGN_JUSTIFY)
        doc.save(path)
    assert paragraphs(extract_pages(str(path), "pymupdf")[0]) == [first, first]


ENGLISH = ["The structure of a document can be found from the places where its", "letters are printed. The method needs no "
           "training and works well for", "papers with one or two columns alike. We show this for many papers", "of the last ten years."]


def test_an_indented_first_line_belongs_to_its_paragraph(tmp_path):
    rows = [(text, 72 if i % 4 else 84, 100 + 12 * i, 10) for i, text in enumerate(ENGLISH * 2)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [" ".join(ENGLISH)] * 2


def test_the_lines_of_a_reference_hang_below_the_first_one(tmp_path):
    reference = ["Writer, A., Reader, B., and Printer, C. (2019). The places of the letters.",
                 "Methods for papers with one or two columns. Journal of Pages, 12."]
    rows = [(text, 88 if i % 2 else 72, 100 + 12 * i, 10) for i, text in enumerate(reference * 3)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [" ".join(reference)] * 3


def test_an_indented_line_starts_a_paragraph_below_a_full_line_that_ends_a_sentence(tmp_path):
    first = "Here x is the value that was drawn from the given distribution before."
    rows = [(first, 72, 100, 10), ("The next step of the method needs all of the values that were", 84, 112, 10),
            ("drawn, as the sum of them has to be known for the last step, which", 72, 124, 10), ("is the longest.", 72, 136, 10)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [first, " ".join(row[0] for row in rows[1:])]


def test_a_raised_letter_at_the_end_of_a_row_does_not_cut_the_paragraph(tmp_path):
    first = "We draw from the given distribution of all of the values one value x"
    rows = [(first, 72, 100, 10), ("(i)", 72 + fitz.get_text_length(first, "helv", 10), 95, 7),
            ("and keep it for the next step of the method, which needs all of the", 72, 112, 10), ("values.", 72, 124, 10)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [
        f"{first}(i) and keep it for the next step of the method, which needs all of the values."]


def block(*pieces):
    """A text block of MuPDF with one line for each (text, x0, x1, top, bottom, baseline)."""
    lines = [{"dir": (1, 0), "bbox": (x0, top, x1, bottom),
              "spans": [{"text": text, "size": 10, "origin": (x0, base), "font": "Text", "flags": 4}]}
             for text, x0, x1, top, bottom, base in pieces]
    return {"type": 0, "bbox": (min(p[1] for p in pieces), min(p[3] for p in pieces), max(p[2] for p in pieces),
                                max(p[4] for p in pieces)), "lines": lines}


def joined(blocks):
    return ["|".join(line["spans"][0]["text"] for line in block["lines"]) for block in join_lines(blocks)]


def test_a_tall_sign_belongs_to_the_row_that_it_reaches_down_to():
    cut = [block(("is as follows. Given the deterministic mapping we know that q", 108, 465, 690, 702, 699), ("∏", 465, 473, 684, 729, 691)),
           block(("i dz =", 473, 504, 692, 705, 699), ("p", 108, 128, 702, 714, 711), ("∏", 128, 137, 696, 741, 704)),
           block(("i. Therefore, q(z|x)f(z) dz = p(n)f(z) dn = p(n)f(g(n, x)) dn. It follows", 137, 504, 702, 714, 711))]
    assert joined(cut) == [
        "is as follows. Given the deterministic mapping we know that q|∏|i dz =|p|∏|i. Therefore, q(z|x)f(z) dz = p(n)f(z) dn = p(n)f(g(n, x)) dn. It follows"]
    formula = [block(("And:", 108, 128, 83, 95, 92), ("∫", 187, 193, 90, 127, 97), ("q(z) log q(z) dz", 199, 282, 104, 114, 111))]
    assert joined(formula) == ["And:", "∫|q(z) log q(z) dz"]


def test_the_words_of_a_stretched_line_are_not_the_cells_of_a_table():
    words, address = "The letters of this page are".split(), "https://example.org/a/long/address/that/does/not/fit/on/the/line"
    cut = [block((text, 72, 357, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, text in enumerate(ENGLISH[:3])]
    cut += [block(*((word, 72 + 51 * i, 102 + 51 * i, 108, 120, 116) for i, word in enumerate(words))),
            block((address, 72, 350, 124, 136, 132))]
    assert joined(cut) == ["|".join([*ENGLISH[:3], *words, address])]


def test_a_heading_close_to_wide_lines_stays_a_paragraph_of_its_own(tmp_path):
    page = page_of(tmp_path, [("二．関連研究について", 72, 100, 13), *lines(FIRST + SECOND, 118)])
    assert paragraphs(page) == ["二．関連研究について", FIRST + SECOND]


def test_long_headings_stay_apart_from_the_text_below(tmp_path):
    large, bold = "3. The method that finds the paragraphs of a document", "3.1. A search for the rows of a page and all that belongs to them"
    rows = [(large, 72, 100, 12), *((text, 72, 116 + 16 * i, 10) for i, text in enumerate(ENGLISH)),
            (bold, 72, 188, 10, "hebo"), *((text, 72, 204 + 16 * i, 10) for i, text in enumerate(ENGLISH))]
    assert [text.replace("*", "") for text in paragraphs(page_of(tmp_path, rows, "helv"))] == [
        large, " ".join(ENGLISH), bold, " ".join(ENGLISH)]

    rows = [(text, 72, 100 + 16 * i, 10, "heit" if i == 2 else "helv") for i, text in enumerate(
        [*ENGLISH[:2], "papers with one or two columns alike, and the rows are pieces of it", "that no one has to draw."])]
    assert paragraphs(page_of(tmp_path, rows)) == [" ".join(row[0] for row in rows)]


def test_only_the_lines_of_one_centred_caption_are_joined(tmp_path):
    def centred(text, y):
        return text, 222 - fitz.get_text_length(text, "helv", 9) / 2, y, 9

    text = [(row, 72, 100 + 16 * i, 10) for i, row in enumerate(ENGLISH)]
    captions = ["The rows of the page with all of their paragraphs in one colour,", "and the same rows after the first change of the method,",
                "which joins them.", "Die Zeilen der Seite mit allen ihren bunten Bereichen darin", "Les lignes de la page, paragraphes en couleur"]
    page = page_of(tmp_path, text + [centred(row, 180 + 14 * i) for i, row in enumerate(captions)], "helv")
    assert paragraphs(page) == [" ".join(ENGLISH), " ".join(captions[:3]), *captions[3:]]


def test_full_last_lines_end_a_paragraph_before_a_wider_gap_and_before_a_list_item(tmp_path):
    full = [ENGLISH[1], ENGLISH[2], "last ten years, and for all of the other papers that we could find now."]
    rows = [(text, 72, 100 + 16 * i + 4 * (i // 3), 10) for i, text in enumerate(full * 2)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [" ".join(full)] * 2

    items = [f"[{n}] {full[1][:-4]}" for n in (1, 2, 3)]
    rows = [(text, 72, 100 + 16 * i, 10) for i, text in enumerate(row for item in items for row in (item, full[2]))]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [f"{item} {full[2]}" for item in items]


def test_a_citation_at_the_start_of_a_line_is_not_the_marker_of_an_item(tmp_path):
    first = [ENGLISH[0], "letters are printed and the way to find it works for all of the pages."]
    for start, joined_ in (("[3] shows that the method needs no training and works as well for", True),
                           ("(1) The method needs no training and works as well for the papers", False)):
        rows = [*first, start, "that are older than ten years."]
        page = page_of(tmp_path, [(text, 72, 100 + 16 * i, 10) for i, text in enumerate(rows)], "helv")
        assert paragraphs(page) == ([" ".join(rows)] if joined_ else [" ".join(first), " ".join(rows[2:])])


def test_the_bullets_of_symbol_fonts_start_an_item():
    rows = ["\uf06eThe first computers were large and only a few people could use them", "\uf06eToday they are small and nearly all of the people have one of them",
            "\uf06eIn the future they will be in most of the things that we see and use"]
    assert joined([block((text, 72, 360, 91 + 12 * i, 103 + 12 * i, 100 + 12 * i)) for i, text in enumerate(rows)]) == rows


def test_a_long_item_among_short_ones_keeps_its_second_line(tmp_path):
    items = ["(1) The first item is short.", "(2) The second item is much longer than all of the others in this", "list of items.",
             "(3) The third item is short.", "(4) So is the fourth item."]
    rows = [(text, 72, 100 + 16 * i, 10) for i, text in enumerate(ENGLISH)]
    rows += [(text, 72 if text[0] == "(" else 90, 180 + 16 * i, 10) for i, text in enumerate(items)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [" ".join(ENGLISH), items[0], " ".join(items[1:3]), *items[3:]]

    far = [block(("(2)", 72, 85, 91, 103, 100), (ENGLISH[1], 100, 372, 91, 103, 100)), block((ENGLISH[3], 100, 190, 107, 119, 116))]
    assert joined(far) == [f"(2)|{ENGLISH[1]}|{ENGLISH[3]}"]


def test_a_formula_between_the_lines_stays_apart(tmp_path):
    formula = "p(x, y) = f(x) + g(y) + h(x, y) + k(x) + m(y) + n(x, y) + o(x) + q(y)"
    rows = [*ENGLISH[:3], formula, "where f is the first and g the second part of the sum that is found", "in all of the papers."]
    page = page_of(tmp_path, [(text, 72 if text != formula else 95, 100 + 16 * i, 10) for i, text in enumerate(rows)], "helv")
    assert paragraphs(page) == [" ".join(rows[:3]), formula, " ".join(rows[4:])]


def test_the_lines_of_one_block_at_the_normal_distance_stay_together(tmp_path):
    path = tmp_path / "address.pdf"
    address = ["Department of Documents and Pages", "University of the Letters", "Long Street 12"]
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 100), address, fontname="helv", fontsize=10, lineheight=1.2)
        for i, text in enumerate(ENGLISH):
            page.insert_text((72, 200 + 16 * i), text, fontname="helv", fontsize=10)
        doc.save(path)
    assert paragraphs(extract_pages(str(path), "pymupdf")[0]) == [" ".join(address), " ".join(ENGLISH)]


def test_two_short_lines_do_not_make_a_paragraph(tmp_path):
    text = [(row, 72, 100 + 16 * i, 10) for i, row in enumerate(ENGLISH * 2)]
    short = ["Received by the journal on the fifth day of October 2023", "Accepted by the journal on the ninth day of November 2023"]
    page = page_of(tmp_path, text + [(row, 72, 300 + 16 * i, 10) for i, row in enumerate(short)], "helv")
    assert paragraphs(page) == [" ".join(ENGLISH)] * 2 + short

    short = ["この論文は二〇二三年十月五日に受け付けられた", "この論文は二〇二三年十一月九日に採録された"]
    page = page_of(tmp_path, lines(FIRST + SECOND, 100) + [(row, 72, 200 + 16 * i, 10) for i, row in enumerate(short)])
    assert paragraphs(page) == [FIRST + SECOND, *short]


def test_a_block_with_lines_of_different_length_is_not_cut():
    rows = [("The rows of a page are found with rules, and the first one depends on", 372), ("a small number of values that hold for", 345),
            ("a page of any kind. Each of the rows is then compared with the ones", 372), ("above and below it.", 160)]
    cut = [block(*((text, 72, right, 91 + 14.3 * i, 103 + 14.3 * i, 100 + 14.3 * i) for i, (text, right) in enumerate(rows)))]
    assert joined(cut) == ["|".join(text for text, _ in rows)]


def test_a_list_of_topics_below_a_paragraph_stays_a_list(tmp_path):
    topics = ["networks of neurons", "learning from spikes of all kinds", "representations of pages that need no labels from the people who read",
              "vision and language", "graphs and their nodes", "planning with models", "language models"]
    page = page_of(tmp_path, [(text, 72, 100 + 16 * i, 10) for i, text in enumerate(ENGLISH + topics)], "helv")
    assert paragraphs(page) == [" ".join(ENGLISH), *topics]


def test_the_labels_of_a_figure_stay_apart(tmp_path):
    text = [(row, 72, 100 + 16 * i, 10) for i, row in enumerate(ENGLISH)]
    labels = ["the first input layer", "the second hidden layer", "the third output layer"]
    page = page_of(tmp_path, text + [(row, 72, 200 + 16 * i, 10) for i, row in enumerate(labels)], "helv")
    assert paragraphs(page) == [" ".join(ENGLISH), *labels]


def test_a_page_written_with_a_typewriter_is_text_and_not_code(tmp_path):
    text = ["The structure of a document can be found from its places", "where its letters are printed and from nothing else at all,",
            "so that the method needs no training."]
    page = page_of(tmp_path, [(row, 72, 100 + 20 * i, 10) for i, row in enumerate(text * 2)], "cour")
    assert paragraphs(page) == [" ".join(text)] * 2


def test_the_lines_of_an_algorithm_and_of_code_stay_apart(tmp_path):
    steps = [f"{n}: the next {word} is taken from the list with all of the values below it" for n, word in
             enumerate(("value", "place", "word", "row"), 1)]
    rows = [(text, 72, 100 + 16 * i, 10) for i, text in enumerate(ENGLISH + steps)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [" ".join(ENGLISH), *steps]

    code = ["values = sorted(numbers, key=lambda number: number.size)", "for value in values_of_the_page_with_the_text:",
            "print_the_value_of_the_page(value, end_of_the_line)"]
    path = tmp_path / "code.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        for i, text in enumerate(ENGLISH):
            page.insert_text((72, 100 + 16 * i), text, fontname="helv", fontsize=10)
        for i, text in enumerate(code):
            page.insert_text((72, 180 + 16 * i), text, fontname="cour", fontsize=9)
        doc.save(path)
    assert paragraphs(extract_pages(str(path), "pymupdf")[0]) == [" ".join(ENGLISH), *code]


def test_a_link_printed_after_its_row_keeps_its_place(tmp_path):
    rest = "shows how the structure of a document can be found from"
    end = 72 + fitz.get_text_length("Figure 1.3 ", "helv", 10)
    rows = [(rest, end, 100, 10), ("Figure 1.3", 72, 100, 10), (ENGLISH[1], 72, 116, 10), (ENGLISH[2], 72, 132, 10), (ENGLISH[3], 72, 148, 10)]
    assert paragraphs(page_of(tmp_path, rows, "helv")) == [f"Figure 1.3 {rest} {' '.join(ENGLISH[1:])}"]


def test_a_note_in_the_margin_stays_where_it_was_printed():
    first, second, third = ENGLISH[:3]
    cut = [block((first, 72, 372, 91, 103, 100), (second, 72, 372, 103, 115, 112), ("sharp and patch", 390, 450, 103, 115, 112),
                 ("electrodes", 390, 430, 115, 127, 124), (third, 72, 372, 115, 127, 124))]
    assert joined(cut) == [f"{first}|{second}|sharp and patch|electrodes|{third}"]


def test_a_running_head_is_read_from_left_to_right():
    assert joined([block(("783", 511, 527, 67, 88, 82), ("Vol. 4", 64, 75, 69, 87, 82), ("Survey of deep learning", 241, 350, 76, 85, 82))]) == [
        "Vol. 4|Survey of deep learning|783"]


def test_text_that_runs_from_right_to_left_stays_as_it_was_printed():
    rows = ["\u05d4\u05e9\u05d5\u05e8\u05d4 \u05d4\u05e8\u05d0\u05e9\u05d5\u05e0\u05d4 \u05e9\u05dc \u05d4\u05e4\u05e1\u05e7\u05d4 \u05d4\u05d6\u05d0\u05ea",
            "\u05d4\u05e9\u05d5\u05e8\u05d4 \u05d4\u05e9\u05e0\u05d9\u05d9\u05d4 \u05e9\u05dc \u05d4\u05e4\u05e1\u05e7\u05d4 \u05d4\u05d6\u05d0\u05ea"]
    cut = [block((rows[0], 172, 372, 91, 103, 100), ("[1]", 160, 172, 91, 103, 100)), block((rows[1], 172, 372, 107, 119, 116))]
    assert joined(cut) == [f"{rows[0]}|[1]", rows[1]]


def test_the_caption_in_a_second_language_is_a_paragraph_of_its_own():
    captions = ["그림 4. 특정한 시점에서 값을 갖는 모든 속성과 그 속성의 예시", "Figure 4. An example of all of the attributes that have a value"]
    cut = [block((text, 72, 357, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, text in enumerate(ENGLISH[:3])]
    cut += [block((text, 72, 357, 160 + 16 * i, 172 + 16 * i, 168 + 16 * i)) for i, text in enumerate(captions)]
    assert joined(cut) == ["|".join(ENGLISH[:3]), *captions]
