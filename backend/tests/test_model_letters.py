"""Marker and MinerU tell what is a paragraph and a formula; the letters of its words come from the PDF."""
import fitz
import pytest

from services.pdf_layout import native_blocks, normalize_page

WORDS = "The filters of the second layer combine the signals of all channels"


def _read(printed, text, engine="mineru", role="body", font="helv"):
    """What becomes of the text a model has read where these lines are printed."""
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        for row, line in enumerate(printed):
            page.insert_text((40, 100 + 14 * row), line, fontsize=10, fontname=font)
        native = native_blocks(page)
    box = [38, 86, 590, 90 + 14 * len(printed)]
    if engine == "mineru":
        box = [box[0] / .6, box[1] / .8, box[2] / .6, box[3] / .8]
    block = {"text": text, "type": 0, "role": role, "bbox": box}
    result = normalize_page({"page_num": 1, "parser_engine": engine, "text": text, "blocks": [block]}, native, 600, 800, "rev")
    [block] = [b for b in result["blocks"] if b["text"]]
    assert result["text"] == block["text"]
    assert len(block["source_chars"]) == len(block["text"])
    return block


@pytest.mark.parametrize("engine", ["mineru", "marker"])
@pytest.mark.parametrize("read", [
    WORDS.replace("filters", "fiters"),  # MinerU loses a letter of a ligature
    WORDS.replace("second", "sec0nd"),
    WORDS.replace("second layer", "secondlayer"),  # the end of a line
])
def test_a_misread_word_is_spelled_as_printed(engine, read):
    block = _read([WORDS + "."], read + ".", engine)
    assert block["text"] == WORDS + "."
    assert block["mapping_status"] == "exact"
    assert all(box for box, c in zip(block["source_chars"], block["text"]) if c != " ")


@pytest.mark.parametrize("read", ["The eficiency", "The efciency", "The eficency"])
def test_a_ligature_is_one_glyph_for_all_its_letters(read):
    with fitz.open() as doc:
        page, writer = doc.new_page(width=600, height=800), fitz.TextWriter((0, 0, 600, 800))
        writer.append((40, 100), "The e\ufb03ciency of the second layer grows with its \ufb01lters.", font=fitz.Font("cjk"), fontsize=10)
        writer.write_text(page)
        native = native_blocks(page)
    text = read + " of the second layer grows with its flters."
    result = normalize_page({"page_num": 1, "parser_engine": "marker", "text": text, "blocks": [
        {"text": text, "type": 0, "bbox": [38, 86, 590, 104]}]}, native, 600, 800, "rev")
    assert result["text"] == "The efficiency of the second layer grows with its filters."


def test_the_lost_end_of_a_paragraph_comes_back():
    assert _read([WORDS + "."], WORDS[:-1])["text"] == WORDS + "."


def test_spaces_quotes_and_line_breaks_of_the_model_stay():
    read = WORDS.replace("of all", "of  all").replace("second", '"second"')
    assert _read([WORDS[:32], WORDS[33:]], read)["text"] == read


def test_a_space_the_model_sees_in_a_name_stays():
    assert _read([WORDS.replace("second", "L1")], WORDS.replace("second", "L 1"))["text"] == WORDS.replace("second", "L 1")


def test_a_hyphen_the_model_left_out_is_no_space():
    assert _read([WORDS.replace("second", "long-range")], WORDS.replace("second", "longrange"))["text"] == WORDS.replace("second", "longrange")


def test_a_formula_the_model_left_out_stays_out():
    assert _read([WORDS.replace("second", "f(x) = ax + by + cz + dw + ev second")], WORDS)["text"] == WORDS


def test_a_formula_stays_as_the_model_wrote_it():
    assert _read([WORDS + " x1 in a network of this size."], WORDS.replace("filters", "fiters") + " $x _ { 1 }$ in a netwrk of this size.")["text"] == (
        WORDS + " $x _ { 1 }$ in a network of this size.")


def test_a_text_layer_of_nonsense_does_not_replace_what_the_model_reads():
    read = "The filters of the second layer will then combine the signals"
    assert _read(["The filters of the qwzxv bnmkp jhgf dsaq combine the signals"], read)["text"] == read


def test_a_letter_of_a_formula_comes_back_between_its_spaces():
    assert _read([WORDS.replace("layer", "layer n")], WORDS)["text"] == WORDS.replace("layer", "layer n")


def test_words_the_page_prints_elsewhere_do_not_become_the_formula_beside_them():
    """The model sees "so" behind a formula it could not read. The PDF prints that word as a text of its own."""
    block = _read([WORDS + " ei,j"], WORDS + " so")
    assert block["text"].startswith(WORDS) and block["text"].endswith(" so")


def test_korean_words_cut_by_a_line_end_are_whole_again():
    read = "본 논문에서는 문서의 구조를 분석하여 읽는 순서를 추 정하는방법을 제안한다"
    assert _read(["본 논문에서는 문서의 구조를 분석하여 읽는 순서를 추정하는 방법을 제안한다"], read, font="korea")["text"] == (
        "본 논문에서는 문서의 구조를 분석하여 읽는 순서를 추정하는 방법을 제안한다")


def test_a_letter_without_a_glyph_of_its_own_stays():
    assert _read([WORDS + " GRU y"], WORDS + " GR\xdaa $y$")["text"] == WORDS + " GRUa $y$"


def test_an_accent_that_is_printed_apart_is_no_letter():
    assert _read([WORDS.replace("second", "s\xb4econd")], WORDS)["text"] == WORDS


def test_the_text_of_a_page_without_a_clear_order_is_corrected_too():
    """Such a page keeps the text of the parser instead of a new one made of its blocks."""
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((40, 100), "Filters", fontsize=10)
        page.insert_text((40, 140), WORDS, fontsize=10)
        native = native_blocks(page)
    read = WORDS.replace("signals", "signas")
    blocks = [{"text": "Fiters", "type": 0, "bbox": [38, 86, 590, 104]}, {"text": read, "type": 0, "bbox": [38, 126, 590, 144]}]
    result = normalize_page({"page_num": 1, "parser_engine": "marker", "text": f"{read}\n\nFiters", "blocks": blocks, "text_recovery": "failed"},
                            native, 600, 800, "rev")
    assert result["layout"]["method"] == "parser_fallback"
    assert result["text"].split("\n\n") == [WORDS, result["blocks"][0]["text"]]
    assert [result["text"][slice(*b["text_range"])] for b in result["blocks"]] == [b["text"] for b in result["blocks"]]


def test_a_table_keeps_its_text():
    read = WORDS.replace("filters", "fiters")
    assert _read([WORDS], read, role="table")["text"] == read


def test_japanese_text_is_corrected_without_spaces_or_the_next_words():
    printed = "提案手法では文書の構造を 3 段階で解析して順序を推定するネットワークを用いる結果を示す"
    read = "提案手法では文書の構造を3段階で解析して順序を推定するネツトワークを用いる"
    assert _read([printed], read, font="japan")["text"] == read.replace("ネツト", "ネット")


def test_a_wide_letter_comes_back_as_a_model_writes_it():
    assert _read(["提案手法では文書の構造を解析するｎｅｔｗｏｒｋ"], "提案手法では文書の構造を解析するnetwor", font="japan")["text"] == (
        "提案手法では文書の構造を解析するnetwork")


def test_a_number_that_is_one_glyph_is_written_once():
    printed = "Ⅲ. 提案手法では文書の構造を解析する"
    assert _read([printed], printed.replace("Ⅲ", "II"), font="japan")["text"] == printed.replace("Ⅲ", "III")
