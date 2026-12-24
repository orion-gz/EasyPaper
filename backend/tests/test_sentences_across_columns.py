"""Sentences that begin at the end of one column and go on at the top of the next one or behind a figure."""
import fitz
import pytest

from services.chunker import split_into_sentences
from services.pdf_layout import _join_parts, attach_source_mappings
from services.pdf_parser import extract_pages

LEFT = ["The places of the letters on a page tell",
        "us where its columns are, and the gutter",
        "between two of them is wide enough to be",
        "seen. A sentence that reaches the end of"]
RIGHT = ["the first column goes on at the top of a",
         "second one. The two parts are one piece."]


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


def page_of(tmp_path, *columns, font="cour", image=None):
    """A page with columns of (lines, x, y, size)."""
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        if image:
            page.insert_image(image, pixmap=fitz.Pixmap(fitz.csRGB, (0, 0, 24, 6), 0))
        for lines, x, y, *size in columns:
            for i, line in enumerate(lines):
                page.insert_text((x, y + 12 * i), line, fontname=font, fontsize=size[0] if size else 10)
        doc.save(path)
    return extract_pages(str(path), "pymupdf")[0]


def paragraphs(page):
    return page["text"].split("\n\n")


def mapped(page):
    sentences = [{"src": s} for s in split_into_sentences(page["text"])]
    attach_source_mappings(sentences, page)
    assert all(s["source_mapping"]["status"] == "exact" for s in sentences)
    return sentences


def test_a_sentence_goes_on_in_the_next_column(tmp_path):
    page = page_of(tmp_path, (LEFT * 3, 40, 100), (RIGHT * 3, 310, 100))
    assert paragraphs(page) == [" ".join(LEFT * 3 + RIGHT * 3)]
    [broken] = [s for s in mapped(page) if s["src"].startswith("A sentence") and "second one" in s["src"]]
    before, after = (segment["rects"] for segment in broken["source_mapping"]["segments"])
    assert max(box[2] for box in before) < 300 < min(box[0] for box in after)


def test_a_title_above_the_columns_has_no_part_in_it(tmp_path):
    page = page_of(tmp_path, (["Sentences across the Columns of Papers"], 40, 60, 16), (LEFT, 40, 100), (RIGHT, 310, 100))
    assert paragraphs(page)[1:] == [" ".join(LEFT + RIGHT)]


def test_two_full_lines_show_where_the_column_ends(tmp_path):
    page = page_of(tmp_path, (LEFT[2:], 40, 300), (RIGHT, 310, 100))
    assert paragraphs(page) == [" ".join(LEFT[2:] + RIGHT)]


def test_a_long_word_did_not_fit_in_the_last_line(tmp_path):
    left, right = [*LEFT[:3], "seen. A sentence that goes on behind"], ["typographical gaps of the page that is s", "hown in a second column of the same page."]
    assert "goes on behind typographical gaps" in page_of(tmp_path, (left, 40, 100), (right, 310, 100))["text"]


def test_columns_with_letters_of_two_fonts():
    def column(name, x, *rows):
        """Rows of 24 letters whose boxes are as tall as their font."""
        text, chars = "", []
        for i, (row, height) in enumerate(rows):
            text += row + " "
            chars += [[x + 10 * n, 100 + 14 * i, x + 10 * n + 10, 100 + 14 * i + height] if c != " " else None for n, c in enumerate(row)] + [None]
        return {"id": name, "text": text[:-1], "source_chars": chars[:-1], "bbox": [x, 100, x + 240, 100 + 14 * len(rows)],
                "role": "body", "writing_direction": "ltr"}

    korean, latin = "문서의 구조를 분석하는 방법을 제안하고 효과를", "Kim et al., 2018, and Lee"
    left = column("left", 40, *[(korean, 10)] * 3, (latin, 9.4))
    right = column("right", 310, (latin.lower(), 9.4), (latin, 9.4), ("실험으로 확인하였다.", 10))
    assert _join_parts([left, right]) == ([left, right], {"right"})


def test_a_word_cut_at_the_end_of_a_column_is_put_together(tmp_path):
    left = [*LEFT[:3], "seen. A sentence that reaches the bound-"]
    page = page_of(tmp_path, (left, 40, 100), (["ary of a column goes on in the next one.", *RIGHT], 310, 100))
    assert "that reaches the boundary of a column goes on" in page["text"]
    mapped(page)


@pytest.mark.parametrize("first", ["Paris, London and Rome, where the pages ", "2019 papers of the last ten years, which"])
def test_the_rest_can_begin_with_a_name_or_a_number(tmp_path, first):
    page = page_of(tmp_path, (LEFT, 40, 100), ([first, *RIGHT], 310, 100))
    assert paragraphs(page) == [" ".join([*LEFT, first.strip(), *RIGHT])]


def test_chinese_and_japanese_go_on_without_a_space(tmp_path):
    left = ["本研究では文書の構造を解析する手法を提案しそ", "の有効性を実験により確認した結果について述べ"]
    right = ["る。提案手法は文章の読み順を推定する。最後に", "今後の課題と展望について詳しく述べる。"]
    page = page_of(tmp_path, (left * 2, 40, 100), (right, 310, 100), font="japan")
    assert paragraphs(page) == ["".join(left * 2 + right)]
    mapped(page)


def test_a_sentence_goes_on_below_a_figure_with_labels(tmp_path):
    labels = [(["Input"], 60, 180, 7), (["Output"], 200, 180, 7)]
    page = page_of(tmp_path, (LEFT, 40, 100), *labels, (RIGHT, 40, 240), image=(40, 160, 280, 215))
    assert paragraphs(page) == [" ".join(LEFT + RIGHT), "Input Output"]
    mapped(page)


@pytest.mark.parametrize("left, first, shift", [
    ([*LEFT[:3], "seen. A sentence ends at the last column."], "the first column goes on at the top of a", 0),
    ([*LEFT[:3], "seen, for the following reasons"], "The first one is that the letters have a", 0),  # a short last line
    ([*LEFT[:3], "seen. A sentence ends in the last line.7"], "The first column goes on at the top of a", 0),  # a footnote
    (LEFT, "2. The first column goes on at the top o", 0),
    (LEFT, "The first column goes on at the top of a", 12),  # an indented paragraph
    (LEFT, "The first column goes on at the top of a", -12),  # a reference
    (["4 The Gutter"], "Our columns are wide enough for a line o", 0),
])
def test_other_paragraphs_stay_apart(tmp_path, left, first, shift):
    page = page_of(tmp_path, (LEFT[:3] + ["seen. The next paragraph is a second one."], 40, 100), (left, 40, 170),
                   ([first], 322 + shift, 100), (RIGHT, 322, 112))
    assert [len(p.lstrip("\ue000")) for p in paragraphs(page)][1:] == [len(" ".join(left)), len(" ".join([first, *RIGHT]))]


def test_a_formula_between_the_parts_keeps_them_apart(tmp_path):
    page = page_of(tmp_path, (LEFT, 40, 100), (["x = a + b            (1)"], 100, 160), (RIGHT, 40, 190))
    assert paragraphs(page)[0] == " ".join(LEFT) and paragraphs(page)[-1] == " ".join(RIGHT)


def test_the_row_of_a_table_is_no_part_of_a_sentence(tmp_path):
    row = [(["Combined statistic of all"], 40, 180), (["2.20 0.135"], 220, 180)]
    page = page_of(tmp_path, (LEFT, 40, 100), *row, (RIGHT, 310, 100))
    assert paragraphs(page) == [" ".join(LEFT), "Combined statistic of all 2.20 0.135", " ".join(RIGHT)]


def test_the_labels_of_a_figure_that_is_not_recognized(tmp_path):
    labels = [(["0.95"], 320, 60, 7), (["0 0.1 0.2 0.3"], 340, 72, 7), (["Contrast scale"], 340, 82, 7)]
    page = page_of(tmp_path, (LEFT, 40, 100), *labels, (RIGHT, 310, 100))
    assert paragraphs(page)[0] == " ".join(LEFT + RIGHT)


def test_a_small_piece_of_a_formula_is_no_label(tmp_path):
    page = page_of(tmp_path, (LEFT, 40, 100), (["k=1"], 120, 156, 7), (RIGHT, 40, 180))
    assert paragraphs(page) == [" ".join(LEFT), "k=1", " ".join(RIGHT)]


def test_a_gap_alone_is_no_figure(tmp_path):
    page = page_of(tmp_path, (LEFT, 40, 100), (["Our columns are wide enough for one line", *RIGHT], 40, 170))
    assert paragraphs(page) == [" ".join(LEFT), " ".join(["Our columns are wide enough for one line", *RIGHT])]
