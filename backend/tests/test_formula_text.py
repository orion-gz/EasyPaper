"""The text of a displayed formula: one paragraph, at the place where the formula is printed.

PDF text blocks tear a formula at every fraction and sum, or join it to the prose around it. Each piece
then became a sentence of its own, and the formulas of an easy page moved behind all of its text.
"""
import fitz
import pytest

from services import pdf_parser
from services.chunker import split_into_sentences
from services.pdf_layout import attach_source_mappings
from services.pdf_parser import extract_pages
from tests.test_pdf_layout import tall_font


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


ABOVE = "The loss of a whole batch is the mean of the losses of all its samples:"
BELOW = "Here N = 8 is the number of samples in a batch and it stays the same in all runs."


def page_of(tmp_path, placements, font=None):
    path = tmp_path / "formula.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        if font:
            page.insert_font(fontname="tall", fontfile=font)
        for text, x, y, *style in placements:
            page.insert_text((x, y), text, **dict(zip(("fontsize", "fontname"), style or [10])))
        doc.save(path)
    return extract_pages(str(path), "pymupdf")[0]


FRACTION = [("L =", 200, 140), ("1", 226, 133), ("N", 224, 147), ("S", 240, 142, 14), ("i=1", 239, 153, 7),
            ("f(x) - g(x),", 256, 140), ("(4)", 508, 140)]


def test_the_pieces_of_a_formula_are_one_paragraph_between_its_sentences(tmp_path):
    page = page_of(tmp_path, [(ABOVE, 72, 100), *FRACTION, (BELOW, 72, 180)])
    assert page["text"].split("\n\n") == [ABOVE, "L = 1 N S i=1 f(x) - g(x), (4)", BELOW]

    sentences = [{"src": s} for s in split_into_sentences(page["text"])]
    assert [s["src"] for s in sentences] == page["text"].split("\n\n")
    attach_source_mappings(sentences, page)
    assert [s["source_mapping"]["status"] for s in sentences] == ["exact"] * 3


def test_a_formula_drawn_in_several_places_of_the_file_keeps_its_glyphs(tmp_path):
    below = "N is 8 in all runs, so one step takes the same time on all of the machines."
    page = page_of(tmp_path, [(ABOVE, 72, 100), *FRACTION[:-1], (below, 72, 180), FRACTION[-1]])
    formula = next(b for b in page["blocks"] if b["text"].startswith("L ="))
    assert formula["text"] == "L = 1 N S i=1 f(x) - g(x), (4)"
    assert formula["mapping_status"] == "exact"
    left = {char: box[0] for char, box in zip(formula["text"], formula["source_chars"]) if box}
    assert left["L"] == pytest.approx(200, abs=1) and left["4"] == pytest.approx(511, abs=1)


def test_a_page_is_searched_for_its_formulas_once(tmp_path, monkeypatch):
    """A search reads every picture of the page again. That takes seconds on a page with many."""
    searched, find = [], pdf_parser._find_page_equations
    monkeypatch.setattr(pdf_parser, "_find_page_equations", lambda page: searched.append(page.number) or find(page))
    page = page_of(tmp_path, [(ABOVE, 72, 100), *FRACTION, (BELOW, 72, 180)])
    assert searched == [0]
    raw = extract_pages(str(tmp_path / "formula.pdf"), "pymupdf", normalize_layout=False)[0]
    assert [key for key in [*page, *raw] if key.startswith("_")] == []


def test_a_formula_is_no_part_of_the_paragraph_that_goes_on_around_it(tmp_path):
    page = page_of(tmp_path, [([ABOVE, " " * 60 + "x = y + z    (3)", BELOW], 72, 100)])
    assert len(fitz.open(tmp_path / "formula.pdf")[0].get_text("blocks")) == 1  # one block in the PDF
    assert page["text"].split("\n\n") == [ABOVE, "x = y + z (3)", BELOW]


def test_prose_right_below_a_formula_stays_prose(tmp_path):
    prose = [("with the ratio of both models r =", 72, 170), ("a(x)", 226, 164), ("b(x)", 226, 177)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *FRACTION, *prose, (BELOW, 72, 200)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


def moved_left(distance):
    return [(text, x - distance, *rest) for text, x, *rest in FRACTION[:-1]] + FRACTION[-1:]


# The same formula close to the left margin.
LEFT = moved_left(120)


def formula_in(page, number):
    return next(p for p in page["text"].split("\n\n") if f"({number})" in p)


# An index cuts the row into pieces. A short one stands close to the formula.
@pytest.mark.parametrize("row, formula", [
    ([("let {(e", 72, 118), ("n", 104, 114, 7), (")} denote a batch of pairs, where N is the number of its samples.", 109, 118)], LEFT),
    ([("with the mean of all x", 72, 118), ("i:", 175, 121, 7)], FRACTION),
])
def test_a_sentence_in_pieces_above_a_formula_stays_prose(tmp_path, row, formula):
    page = page_of(tmp_path, [(ABOVE, 72, 106), *row, *formula, (BELOW, 72, 180)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


def test_a_sentence_with_a_tall_symbol_above_a_formula_stays_prose(tmp_path):
    # The font of the sum declares a height that reaches down to the row of the formula.
    row = "of a sum over the loss of all the samples L ="
    symbol = ("S", 75 + fitz.get_text_length(row, fontsize=10), 118, 10, "tall")
    page = page_of(tmp_path, [(ABOVE, 72, 106), (row, 72, 118), symbol, *LEFT, (BELOW, 72, 180)],
                   tall_font(tmp_path / "tall.ttf"))
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


@pytest.mark.parametrize("last", ["objective is:", "becomes 0.2;", "f(a) = a in the 1D (line) case, or"])
def test_the_short_last_line_of_the_paragraph_above_a_formula_stays_prose(tmp_path, last):
    page = page_of(tmp_path, [([ABOVE[:-1] + " and the", last], 72, 106), *LEFT, (BELOW, 72, 180)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


@pytest.mark.parametrize("marker", ["2. ", "(a) ", "- "])
def test_the_short_last_line_of_a_list_item_above_a_formula_stays_prose(tmp_path, marker):
    indent = 72 + fitz.get_text_length(marker, fontsize=10)
    page = page_of(tmp_path, [(marker + ABOVE[:-1] + " and the", 72, 106), ("becomes 0.2;", indent, 118), *moved_left(30), (BELOW, 72, 180)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


def test_a_short_sentence_with_a_formula_in_it_stays_prose(tmp_path):
    page = page_of(tmp_path, [(ABOVE, 72, 118), *moved_left(30), ("where k(0) = 1.", 72, 168), (BELOW, 72, 186)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


def test_the_first_row_of_a_long_formula_may_start_at_the_margin(tmp_path):
    rows = [("loss = f(x) + g(x) + h(x) + f(y) + g(y)", 72, 134), ("+ h(y) + f(z)", 200, 150), ("(6)", 508, 150)]
    page = page_of(tmp_path, [(ABOVE, 72, 108), *rows, (BELOW, 72, 190)])
    assert formula_in(page, 6) == "loss = f(x) + g(x) + h(x) + f(y) + g(y) + h(y) + f(z) (6)"


@pytest.mark.parametrize("font, below", [("korea", "여기 이 값은 늘 같다."), ("china-s", "其中分母是一个批次的样本数。")])
def test_a_short_sentence_without_latin_words_stays_prose(tmp_path, font, below):
    page = page_of(tmp_path, [(ABOVE, 72, 100), *LEFT, (below, 72, 168, 10, font)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"
    assert below in page["text"].split("\n\n")


def test_the_heading_below_a_formula_is_no_part_of_it(tmp_path):
    heading = [("3.7", 72, 170, 12), ("Hierarchical Contrastive Learning", 103, 170, 12)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *LEFT, *heading, (BELOW, 72, 190)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


def test_a_formula_may_have_rows_as_wide_as_the_text(tmp_path):
    rows = [("F = Norm(Pool(Conv(E))) + Norm(Pool(Conv(G))) + Norm(Pool(Conv(H)))", 85, 120), ("K = Conv(F)", 85, 135), ("(7)", 508, 135)]
    page = page_of(tmp_path, [(ABOVE, 72, 90), *rows, (BELOW, 72, 170)])
    assert formula_in(page, 7) == " ".join(text for text, *_ in rows)


def test_functions_and_indexed_variables_in_a_row_are_no_sentence(tmp_path):
    rows = [("C =", 200, 134), ("xi log yi + zi log wi,", 224, 134), ("where y = f(x)", 205, 150), ("(6)", 508, 150)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *rows, (BELOW, 72, 190)])
    assert formula_in(page, 6) == "C = xi log yi + zi log wi, where y = f(x) (6)"


def test_what_stands_between_two_formulas_belongs_to_the_nearer_one(tmp_path):
    second = [("K =", 200, 176), ("M", 241, 160, 7), ("S", 240, 178, 14), ("j=1", 239, 189, 7), ("h(x),", 256, 176), ("(5)", 508, 176)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *FRACTION, *second, (BELOW, 72, 215)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"
    assert formula_in(page, 5) == "K = M S j=1 h(x), (5)"


@pytest.mark.parametrize("pitch", [8, 6.5])  # half of the space between the rows
def test_the_conditions_of_a_formula_with_cases_belong_to_it(tmp_path, pitch):
    cases = [("s(t) =", 184, 140), ("{", 212, 148, 30), ("1", 230, 140 - pitch), ("if the neuron spikes", 244, 140 - pitch),
             ("0", 230, 140 + pitch), ("otherwise,", 244, 140 + pitch), ("(5)", 508, 140)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *cases, (BELOW, 72, 190)])
    assert page["text"].split("\n\n") == [ABOVE, "s(t) = { 1 if the neuron spikes 0 otherwise, (5)", BELOW]


@pytest.mark.parametrize("replacement, text", [
    (rb"(\\protect \\mathbf  {x}_i^e)", "where xi is the input of the model"),
    (rb"(\040\040x_i)", "where xi is the input of the model"),
    (b"(\xfe\xff\x00f\x00f\x00i)", "where ffi is the input of the model"),
    (b"<FEFF006600660069>", "where ffi is the input of the model"),
])
def test_the_latex_source_stored_with_a_formula_is_not_its_text(tmp_path, replacement, text):
    """Some papers store it as the text to copy. The viewer and the reader see the printed letters."""
    path = tmp_path / "formula.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        for word, x in (("where", 72), ("xi", 102), ("is the input of the model", 115)):
            page.insert_text((x, 100), word, fontsize=10)
        xref = page.get_contents()[1]
        doc.update_stream(xref, b"/Span<</ActualText" + replacement + b">>BDC\n" + doc.xref_stream(xref) + b"\nEMC")
        doc.save(path)
    assert extract_pages(str(path), "pymupdf")[0]["text"] == text


def test_a_page_with_a_missing_content_stream_keeps_its_text(tmp_path):
    path = tmp_path / "damaged.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 100), "The file ends too early", fontsize=10)
        doc.xref_set_key(page.xref, "Contents", f"[{page.get_contents()[0]} 0 R 9999 0 R]")
        doc.save(path)
    assert extract_pages(str(path), "pymupdf")[0]["text"] == "The file ends too early"


def test_the_block_of_a_formula_ends_where_its_letters_do(tmp_path):
    """The font of the sum declares a height of three lines below it, down to the text that follows."""
    formula = [(text, *place, *(("tall",) if text == "S" else ())) for text, *place in LEFT]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *formula, (BELOW, 72, 172)], tall_font(tmp_path / "tall.ttf"))
    block = next(b for b in page["blocks"] if b["text"].startswith("L ="))
    assert block["role"] == "equation" and block["bbox"][3] < 162


@pytest.mark.parametrize("note", [("mean loss", 14, 140, 8), ("mean loss", 530, 140, 8)])
def test_a_note_in_the_margin_beside_a_formula_is_no_part_of_it(tmp_path, note):
    page = page_of(tmp_path, [(ABOVE, 72, 100), *FRACTION, note, (BELOW, 72, 180)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


@pytest.mark.parametrize("words", ["and", "where", "is given by", "(by equation 2.49)"])
def test_words_between_two_formulas_are_no_part_of_them(tmp_path, words):
    second = [("y = a x + b", 110, 190), ("(5)", 508, 190)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *moved_left(90), (words, 72, 170), *second, (BELOW, 72, 220)])
    assert page["text"].split("\n\n") == [ABOVE, "L = 1 N S i=1 f(x) - g(x), (4)", words, "y = a x + b (5)", BELOW]


def test_words_between_two_formulas_are_no_column(tmp_path):
    """Formulas in the middle of the page leave a gap between them and the margin."""
    above, below = "After every step of training, " + ABOVE.lower(), BELOW[:-1] + " of ours."
    page = page_of(tmp_path, [(above, 72, 100), *FRACTION, ("and", 72, 170), ("y = a x + b", 200, 190), ("(5)", 508, 190), (below, 72, 220)])
    assert page["text"].split("\n\n") == [above, "L = 1 N S i=1 f(x) - g(x), (4)", "and", "y = a x + b (5)", below]


def test_a_column_of_text_beside_formulas_is_read_as_a_whole(tmp_path):
    first, second = (["The first model reads the words of", "one batch and ends there."], ["The second one goes on with the", "next batch and never ends."])
    page = page_of(tmp_path, [
        ("After every step of training, " + ABOVE.lower(), 72, 100), (first, 72, 140), ("y = a x + b", 330, 146), ("(5)", 508, 146),
        (second, 72, 190), ("z = c x + d", 330, 196), ("(6)", 508, 196), (BELOW[:-1] + " of ours.", 72, 240)])
    assert page["text"].split("\n\n")[1:-1] == [" ".join(first), " ".join(second), "y = a x + b (5)", "z = c x + d (6)"]


def test_a_word_alone_below_a_formula_at_the_margin_is_no_part_of_it(tmp_path):
    page = page_of(tmp_path, [(ABOVE, 72, 100), *moved_left(128), ("while", 72, 165), (BELOW, 72, 210)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


def test_a_long_formula_can_start_with_a_word_at_the_margin(tmp_path):
    rows = [("Loss", 72, 134), ("= f(x) + g(x) + h(x) + f(y) + g(y)", 100, 134), ("+ h(y) + f(z)", 200, 150), ("(6)", 508, 150)]
    page = page_of(tmp_path, [(ABOVE, 72, 108), *rows, (BELOW, 72, 190)])
    assert formula_in(page, 6) == "Loss = f(x) + g(x) + h(x) + f(y) + g(y) + h(y) + f(z) (6)"


def test_a_number_on_the_line_below_its_formula(tmp_path):
    """TeX moves the number of a wide formula there. What stands above the next formula belongs to that one."""
    right = 72 + fitz.get_text_length(BELOW, fontsize=10) - fitz.get_text_length("(2.75)", fontsize=10)
    first = [("y = a b c", 90, 130), ("+ d e f + g h i + k l m + n o p + q r s + t u v + x", 150, 130), ("(2.75)", right, 144)]
    second = [("z =", 90, 174), ("M", 121, 158, 7), ("S", 120, 176, 14), ("j=1", 119, 187, 7), ("h(x) + d e f + g h i + k l m + n o p + q r s", 140, 174), ("(2.76)", right, 200)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *first, *second, (BELOW, 72, 230)])
    assert formula_in(page, 2.75) == "y = a b c + d e f + g h i + k l m + n o p + q r s + t u v + x (2.75)"
    assert formula_in(page, 2.76) == "z = M S j=1 h(x) + d e f + g h i + k l m + n o p + q r s (2.76)"


def test_a_formula_of_many_rows_is_whole(tmp_path):
    rows = [("y =", 180, 180), *(("+ a x + b" if at else "a x + b", 200, 120 + 15 * at) for at in range(9)), ("(7)", 508, 180)]
    page = page_of(tmp_path, [(ABOVE, 72, 90), *rows, (BELOW, 72, 280)])
    assert formula_in(page, 7).count("a x + b") == 9


def test_a_blank_line_at_the_margin_is_no_part_of_a_formula(tmp_path):
    page = page_of(tmp_path, [(ABOVE, 72, 100), ("  ", 72, 140), *FRACTION, (BELOW, 72, 180)])
    block = next(b for b in page["blocks"] if b["text"].startswith("L ="))
    assert block["bbox"][0] > 195


def test_a_number_between_the_rows_of_its_formula(tmp_path):
    right = 72 + fitz.get_text_length(BELOW, fontsize=10) - fitz.get_text_length("(1-11)", fontsize=10)
    rows = [("f = a b", 200, 134), ("g = a c", 200, 154), ("h = b c", 200, 174), ("k = c d", 200, 194), ("(1-11)", right, 164)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *rows, (BELOW, 72, 230)])
    assert formula_in(page, "1-11") == "f = a b g = a c h = b c k = c d (1-11)"


def test_letters_with_accents_are_no_words(tmp_path):
    path = tmp_path / "formula.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        writer = fitz.TextWriter(page.rect)
        for text, x, y in ((ABOVE, 72, 100), ("E =", 76, 134), ("Wi,jWi,kˆhjˆhk", 100, 134), ("+ c(v)", 120, 150), ("(5)", 508, 150), (BELOW, 72, 190)):
            writer.append((x, y), text, fitz.Font("helv"), 10)
        writer.write_text(page)
        doc.save(path)
    assert formula_in(extract_pages(str(path), "pymupdf")[0], 5) == "E = Wi,jWi,kˆhjˆhk + c(v) (5)"


def test_a_formula_can_start_with_words(tmp_path):
    """TeX prints the "_" of log_learning_rate apart, so the words start left of all other pieces."""
    rows = [("log learning rate", 180, 140), ("_", 194, 140), ("_", 232, 140), ("~ u(-1, -5)", 262, 140), ("(11)", 508, 140)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *rows, (BELOW, 72, 180)])
    assert "log learning rate" in formula_in(page, 11)


def test_a_word_between_the_rows_of_a_formula(tmp_path):
    rows = [("y = a b", 200, 134), ("with", 200, 148), ("c = d + e", 200, 162), ("(5)", 508, 162)]
    page = page_of(tmp_path, [(ABOVE, 72, 100), *rows, (BELOW, 72, 200)])
    assert formula_in(page, 5) == "y = a b with c = d + e (5)"


def test_a_sentence_of_a_word_and_a_formula_stays_prose(tmp_path):
    page = page_of(tmp_path, [(ABOVE, 72, 100), *moved_left(90), ("where", 72, 168), ("x = 2.", 112, 168), (BELOW, 72, 200)])
    assert formula_in(page, 4) == "L = 1 N S i=1 f(x) - g(x), (4)"


UNNUMBERED = [("Q(k, c) =", 200, 140), ("N", 249, 131, 7), ("S", 246, 146, 20), ("i=1", 247, 156, 7), ("(y", 268, 140),
              ("i", 276, 143, 7), ("- m),", 281, 140)]


def test_the_pieces_of_a_formula_without_a_number_are_one_paragraph(tmp_path):
    page = page_of(tmp_path, [(ABOVE, 72, 100), *UNNUMBERED, (BELOW, 72, 180)])
    first, formula, last = page["text"].split("\n\n")
    assert (first, last) == (ABOVE, BELOW)
    assert sorted("".join(formula.split())) == sorted("".join("".join(text.split()) for text, *_ in UNNUMBERED))
    [block] = [b for b in page["blocks"] if "Q(k" in b["text"]]
    assert block["role"] == "equation" and block["mapping_status"] == "exact"


@pytest.mark.parametrize("pieces", [
    [("x = 1", 240, 140), ("(a + b + c + d + e) since y = 2", 268, 148)],  # a sentence
    [("0.6", 200, 140), ("= 0.7", 222, 148)],  # the ticks of an axis
    [("a 7.7 ± 0.2", 200, 140), ("b 7.5 ± 0.5", 262, 148)],  # cells of a table
    [("x + y", 200, 140), ("a b", 232, 148)],
    [("4: H = f(x)", 200, 140), ("5: y = g(H)", 256, 148)],  # an algorithm
    [("a = b", 200, 140), ("c = d", 260, 148)]])  # two formulas
def test_what_stands_side_by_side_is_not_always_a_formula(tmp_path, pieces):
    path = tmp_path / "pieces.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        for text, x, y, *size in pieces:
            page.insert_text((x, y), text, fontsize=size[0] if size else 10)
        assert pdf_parser._find_formula_pieces(page, [], []) == []


def test_a_formula_in_a_figure_belongs_to_it():
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        for text, x, y, *size in UNNUMBERED:
            page.insert_text((x, y), text, fontsize=size[0] if size else 10)
        [formula] = pdf_parser._find_formula_pieces(page, [], [])
        assert len(formula["lines"]) >= 4
        assert pdf_parser._find_formula_pieces(page, [], [[190, 100, 500, 200]]) == []
