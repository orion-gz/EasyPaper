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
    """A text block of MuPDF with one line for each (text, x0, x1, top, bottom, baseline[, size])."""
    lines = [{"dir": (1, 0), "bbox": (x0, top, x1, bottom),
              "spans": [{"text": text, "size": size[0] if size else 10, "origin": (x0, base), "font": "Text", "flags": 4}]}
             for text, x0, x1, top, bottom, base, *size in pieces]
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


def test_a_note_in_the_margin_is_a_paragraph_of_its_own():
    first, second, third = ENGLISH[:3]
    cut = [block((first, 72, 372, 91, 103, 100), (second, 72, 372, 103, 115, 112), ("sharp and patch", 390, 450, 103, 115, 112),
                 ("electrodes", 390, 430, 115, 127, 124), (third, 72, 372, 115, 127, 124))]
    assert joined(cut) == [f"{first}|{second}|{third}", "sharp and patch|electrodes"]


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


@pytest.mark.parametrize("rows", [
    [(1, 27), (0, 28), (0, 16), (0, 16), (0, 16), (0, 6)],  # beside a figure on the right
    [(1, 17), (0, 18), (0, 18), (0, 23), (0, 18), (0, 5)],  # with a line that is too long
    [(12, 16), (12, 16), (12, 16), (0, 28), (0, 28), (0, 5)],  # beside a figure on the left and below it
    [(1, 27), (0, 28), (0, 28), (12, 16), (12, 9)],  # above and beside a figure on the left
])
def test_a_paragraph_keeps_its_lines_beside_a_figure(tmp_path, rows):
    text = FIRST[:-1] + "，" + SECOND
    placed = [(text[sum(width for _, width in rows[:i]):][:width], 72 + 10 * shift, 100 + 16 * i, 10)
              for i, (shift, width) in enumerate(rows)]
    assert paragraphs(page_of(tmp_path, placed)) == ["".join(row[0] for row in placed)]


def test_an_indented_line_that_mupdf_put_below_a_full_one_begins_its_paragraph():
    rows = [(ENGLISH[0], 72), (ENGLISH[1], 72), ("[3] shows that the method needs no training and works as well for", 82)]
    cut = [block(*((text, x, 372, 60 + 13 * i, 72 + 13 * i, 68 + 13 * i) for i, (text, x) in enumerate(rows))),
           *(block((text, 72, right, y, y + 12, y + 8)) for text, right, y in ((ENGLISH[2], 372, 99), (ENGLISH[3], 160, 112)))]
    assert joined(cut) == ["|".join([*(text for text, _ in rows), *ENGLISH[2:]])]


def test_the_short_last_line_of_a_centred_caption_belongs_to_it():
    text = [block((row, 72, 357, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, row in enumerate(ENGLISH[:3])]
    for first, second in (("그림 7. 셔플링과 정규화가 추가된 딥러닝 모델의 값과 ", "데이터의 모습"),
                          ("Fig. 5 Comparison of the accuracy of two prediction ", "Models of Pages")):
        cut = [*text, block((first, 85, 347, 160, 172, 168)), block((second, 175, 246, 176, 188, 184))]  # the first line ends in a space
        assert joined(cut) == ["|".join(ENGLISH[:3]), f"{first}|{second}"]


def test_a_line_full_of_numbers_or_names_belongs_to_its_paragraph():
    for row, other, hang in (("6편, 2019년 13편, 2020년 26편, 2021년에는 14편의 논문이 출", "판된 것을 확인하였다. 그림 1을 통해 출판되는 탐사 분야의 논문", 0),
                             ("Kim, H.J., Lee, B.S., Jung, Y.H., Jung, J.H., Kim, B.Y.,", "and Han, S.U. (2020), Searching of photos in large archives of", 9)):
        cut = [block((row, 72, 357, 60, 72, 68)), block((other, 72 + hang, 357, 76, 88, 84)), block(("the last ten years.", 72 + hang, 160, 92, 104, 100))]
        assert joined(cut) == [f"{row}|{other}|the last ten years."]
    formula = [block(("y = max(a, b) + min(c, d) + p(x, y) + q(x, y) + r(x, y)", 80, 357, 60, 72, 68)), block((ENGLISH[1], 72, 357, 76, 88, 84))]
    assert len(joined(formula)) == 2


def test_the_index_below_a_formula_in_the_text_does_not_cut_the_paragraph():
    cut = [block((ENGLISH[0], 72, 357, 60, 72, 68)),
           block((ENGLISH[1], 72, 357, 76, 88, 84), ("letters (m = argmin", 72, 200, 92, 104, 100), ("k", 180, 185, 103, 110, 108.5, 7), ("P(k)) and all of the values", 204, 357, 92, 104, 100)),
           block((ENGLISH[2], 72, 357, 108, 120, 116)), block((ENGLISH[3], 72, 160, 124, 136, 132))]
    assert joined(cut) == ["|".join([*ENGLISH[:2], "letters (m = argmin", "k", "P(k)) and all of the values", *ENGLISH[2:]])]


def test_a_full_last_line_without_a_full_stop_does_not_join_two_references():
    kim = [("Kim, H.J., Lee, B.S., and Jung, Y.H. (2020), Searching of the", 72), ("photos in large archives of the papers, Journal of Images of", 81),
           ("the World, Vol. 38, No. 1, pp. 23-33. (in Korean with abstract)", 81)]
    lee = [("Lee, K.H., Chung, M.W., and Shin, D.H. (2020), Localization of", 72), ("damage at bridges with cameras, Journal of Civil Engineers", 81)]
    cut = [block((text, x, 357, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, (text, x) in enumerate(kim + lee)]
    assert joined(cut) == ["|".join(text for text, _ in rows) for rows in (kim, lee)]
    named = ["[富永17] 富永泰規：外国特許文献への分類付与に関する機械学習(2017)", "[Zichao 16] Zichao, Y., Yang, D., Dyer, C., He, X., and Smola (2016)"]
    assert joined([block((text, 72, 357, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, text in enumerate(named)]) == named


def test_a_reference_starts_left_of_the_full_line_of_its_translation():
    """Chinese journals give a reference in Chinese and, below it, in English."""
    rows = [("[31] Dicecco R, Lacey G. Caffeinated FPGAs: a framework for convolutional networks. Piscataway, 2017.", 63, 530),
            ("[32] A review of convolutional neural networks (in Chinese), 2017.", 63, 350),
            ("Zhou F Y, Jin L P, Dong J. Review of convolutional networks. Chinese Journal of Computers, 2017.", 87, 515),
            ("[33] Sutskever I. Training recurrent neural networks. Toronto, 2013.", 63, 406)]
    entries = [block((text, x0, x1, 60 + 13 * i, 72 + 13 * i, 68 + 13 * i)) for i, (text, x0, x1) in enumerate(rows)]
    assert joined(entries)[-1] == rows[-1][0]


def test_the_heading_of_a_group_of_table_rows_stays_apart():
    rows = [(f"{name} benchmark {value} of the answers [−4.2, +3.9]", 79) for name, value in (("easy", "95.0"), ("hard", "68.2"), ("normal", "87.7"))]
    rows = [("Difficulty of the questions", 72), *rows, ("Domain of the questions", 72), *rows]
    cut = [block(*((text, x, 357 if x > 72 else 180, 60 + 15 * i, 72 + 15 * i, 68 + 15 * i) for i, (text, x) in enumerate(rows)))]
    assert [text.split("|")[0] for text in joined(cut) if "Domain" in text] == ["Domain of the questions"]


def test_a_caption_over_two_columns_stays_apart_from_the_column_below():
    caption = "(그림2) Structure of the model that is a DAE (Denoising Autoencoders)"
    cut = [block((caption, 104, 501, 62, 74, 70)), block((ENGLISH[0], 53, 286, 82, 94, 90)),
           *(block((text, 42, right, y, y + 12, y + 8)) for text, right, y in ((ENGLISH[1], 286, 98), (ENGLISH[2], 286, 114), (ENGLISH[3], 160, 130)))]
    assert joined(cut) == [caption, "|".join(ENGLISH)]


def test_a_full_stop_beside_the_column_does_not_cut_a_short_paragraph():
    rows = [("今後，摂動の候補を選択する際の優先度を見直すこと", 82, 312), ("で，生成される文書の品質の改善やクエリ数の削減を図る．", 72, 317)]
    assert joined([block((text, x0, x1, 60 + 13 * i, 70 + 13 * i, 68 + 13 * i)) for i, (text, x0, x1) in enumerate(rows)]) == ["|".join(row[0] for row in rows)]


def test_the_last_line_belongs_to_a_line_that_begins_behind_a_formula():
    rows = [("is the ratio between the current and the old values, and it", 130, 372), ("denotes the advantage.", 72, 190)]
    assert joined([block((text, x0, x1, 60 + 13 * i, 72 + 13 * i, 68 + 13 * i)) for i, (text, x0, x1) in enumerate(rows)]) == ["|".join(row[0] for row in rows)]


def test_the_paragraph_after_a_list_stays_apart_from_its_last_item():
    item = [("• The images of the cloud service that we used for all of the", 72), ("tests of the last years (Text Analytics)", 82)]
    text = [(row, 72) for row in ("Models of the language are used in many papers of the last", *ENGLISH[1:3])]
    cut = [block((row, x, 357, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, (row, x) in enumerate(item + text)]
    assert joined(cut) == ["|".join(row for row, _ in rows) for rows in (item, text)]


def test_references_of_one_full_and_one_short_line_keep_their_lines():
    lists = [[(f"[{n}] Butts, D., and Weng, C. Temporal precision in the code of vision. Nature reviews", 72, 532), ("of Neuroscience, 449(7158), 92-95.", 88, 250)] for n in range(1, 5)]
    lists += [[(f"[{n}] Seo, J. A chip with many cores. Nature, 2011.", 72, 250 + 20 * n)] for n in range(5, 8)]
    lists += [[("[8] 胡琴琴．基于文档的数据可视化技术研究与应用［Ｄ］．北京工业大学．", 72, 376)],
              [("ＨｕＱＱ．Ｒｅｓｅａｒｃｈｏｎｄａｔａｉｎｄｏｃｕｍｅｎｔｓ［Ｄ］．Ｂｅｉｊｉｎｇ，", 88, 530), ("２０１６．", 88, 116)]]
    text = [(row, 72, 532 if row != ENGLISH[3] else 160) for row in ENGLISH]  # tells the line distance of the page
    cut = [block((text, x0, x1, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, (text, x0, x1) in enumerate(text + sum(lists, []))]
    assert joined(cut)[1:] == ["|".join(row[0] for row in rows) for rows in lists]


def test_a_full_stop_ends_a_reference_and_a_formula_ends_no_line_of_text():
    first = [("Butts, D., Weng, C., and Jin, J. (2007). Temporal precision", 72), ("of codes. In Advances in neural information systems of 2007.", 81)]
    second = [("Seo, J., Brezzo, B., and Liu, Y. (2011). A chip with many", 72), ("cores that finds its way. In Custom integrated circuits.", 81)]
    text = [(row, 72) for row in ENGLISH]  # tells the line distance of the page
    cut = [block((text, x, 357 if text != ENGLISH[3] else 160, 60 + 16 * i, 72 + 16 * i, 68 + 16 * i)) for i, (text, x) in enumerate(text + first + second)]
    assert joined(cut)[1:] == ["|".join(row[0] for row in rows) for rows in (first, second)]
    formula = "D = { sequence of values i | value in the set E, i = 1, 2, 3 } (2)"
    cut = [block((formula, 150, 357, 60, 72, 68)), *(block((text, 72, 357, 76 + 16 * i, 88 + 16 * i, 84 + 16 * i)) for i, text in enumerate(ENGLISH[:3]))]
    assert joined(cut) == [formula, "|".join(ENGLISH[:3])]
    assert joined([*cut[1:], block(("1", 210, 215, 124, 136, 132))]) == ["|".join(ENGLISH[:3]), "1"]


def test_the_captions_of_two_figures_side_by_side_stay_apart():
    """MuPDF makes one block of them if each is one line long and no picture was printed between them."""
    captions = ("Fig. 9. Maps of the attention", 60, 210, 100, 112, 109), ("Fig. 10. Results of the tasks", 320, 470, 100, 112, 109)
    assert joined([block(*captions)]) == [text for text, *_ in captions]
    for together in (
        [("Fig. 9. The attention of", 60, 210, 100, 112, 109), ("(a) small ones", 320, 390, 100, 112, 109)],
        [("Fig. 9. The same tasks as in", 60, 210, 100, 112, 109), ("Table 1. Higher is better", 60, 200, 112, 124, 121)],
        [("Results of the tasks", 60, 210, 100, 112, 109), ("Table 1", 320, 360, 100, 112, 109)],  # a row of a table
    ):
        assert joined([block(*together)]) == ["|".join(text for text, *_ in together)]


def test_the_terms_in_the_margin_of_a_textbook_are_no_part_of_the_sentences_beside_them(tmp_path):
    text = ["the dendritic tree allows a neuron to receive inputs from many other cells", "through its synapses. The figure does not show the full extent of the long",
            "axons of these cells. Axons from single neurons can traverse large parts of", "the brain or, in some cases, of the entire body. The membrane potential is",
            "the difference between the inside and the outside of a cell, and it changes", "when ions flow through the channels."]
    notes = {2: ("axons and", "dendrites"), 5: ("ion channels",)}
    rows = []
    for at, line in enumerate(text):
        rows.append((line, 144, 100 + 14 * at, 10, "helv"))
        rows += [(note, 50, 100 + 14 * (at + i), 10, "helv") for i, note in enumerate(notes.get(at, ()))]
    page = page_of(tmp_path, rows)
    assert paragraphs(page) == [" ".join(text), "axons and dendrites", "ion channels"]


def text_block(top, *beside, x=144, count=3):
    """Lines of text and what stands beside them: (text, x, number of the line)."""
    rows = [(ENGLISH[at % len(ENGLISH)], x, x + 324, top + 12 * at) for at in range(count)] + [(text, left, left + 5 * len(text), top + 12 * at) for text, left, at in beside]
    return block(*((text, left, right, y - 9, y + 3, y) for text, left, right, y in sorted(rows, key=lambda row: row[3])))


def test_what_a_list_explains_keeps_its_terms():
    listed = [text_block(100, ("Kernel", 50, 0)), text_block(160, ("Threshold", 50, 0)), text_block(220)]
    assert joined(listed) == ["|".join(line["spans"][0]["text"] for line in part["lines"]) for part in listed]
    assert len(joined([*listed, text_block(280), text_block(340)])) == 7  # two terms in the margin of a page of text
    assert len(joined([text_block(100, ("Kernel", 480, 0)), text_block(160, ("Threshold", 480, 0))])) == 4  # terms stand on the left


def test_marks_and_what_is_not_beside_the_text_are_no_notes():
    text = "|".join(ENGLISH[:3])
    for note in (("(12)", 480, 1), ("= 3", 480, 1), ("[Bengio03]", 80, 1), ("• first", 80, 1)):
        assert len(joined([text_block(100, note)])) == 1
    assert len(joined([text_block(100, ("the end.", 60, 3))])) == 1  # the text goes on below a picture
    assert joined([text_block(100, ("the end.", 60, 2))]) == [text, "the end."]


def test_a_term_that_mupdf_already_set_apart_is_a_note_too():
    blocks = join_lines([text_block(100), block(("Kernel", 50, 85, 103, 115, 112))])
    assert [part.get("role") for part in blocks] == [None, "footnote"]
    rows = [text_block(top, count=1) for top in (140, 170)]  # of a table, set further right than its heading
    assert [part.get("role") for part in join_lines([block(("Parameters", 50, 105, 91, 103, 100)), *rows])] == [None] * 3
