"""Pages on which small pieces, turned labels or lost glyphs say nothing about the order of the paragraphs."""
import fitz
import pytest

from services.pdf_layout import normalize_page
from services.pdf_parser import _extract_page, extract_pages


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


def block(text, box, turned=False, **more):
    lines = [{"dir": [0, -1] if turned else [1, 0], "wmode": 0}]
    return {"text": text, "bbox": box, "source_chars": [box] * len(text), "lines": lines, **more}


def paragraph(name, box):
    return block(f"{name} paragraph." + " Its words fill a few lines of the column." * 3, box)


FIRST, SECOND = paragraph("First", [40, 80, 290, 300]), paragraph("Second", [40, 320, 290, 600])
THIRD, FOURTH = paragraph("Third", [310, 80, 560, 400]), paragraph("Fourth", [310, 410, 560, 600])
PIECE = block("0.5", [280, 290, 320, 420])  # reaches across the gutter and beside both gaps between the paragraphs


def normalize(blocks, resolve=None):
    page = {"page_num": 1, "text": "\n\n".join(b["text"] for b in blocks), "blocks": blocks}
    return normalize_page(page, [], 600, 800, "rev", resolve)


def texts(page):
    return [b["text"] for b in page["blocks"]]


def test_a_small_piece_between_the_columns_does_not_unsettle_the_order():
    blocks = [FIRST, SECOND, PIECE, THIRD, FOURTH]
    page = normalize(blocks, resolve=pytest.fail)
    assert page["layout"]["method"] == "rules" and page["layout"]["reasons"] == []
    assert texts(page) == [b["text"] for b in blocks]


def test_a_caption_leaves_the_paragraphs_around_the_piece():
    caption = block("Figure 1: A plot.", [40, 302, 270, 318])
    page = normalize([FIRST, caption, SECOND, PIECE, THIRD, FOURTH])
    assert texts(page) == [b["text"] for b in (FIRST, SECOND, PIECE, THIRD, FOURTH, caption)]
    assert page["text"].endswith(caption["text"])


def test_columns_from_right_to_left():
    blocks = [{**b, "writing_direction": "rtl"} for b in (THIRD, FOURTH, PIECE, FIRST, SECOND)]
    assert normalize(blocks)["layout"]["reasons"] == []


@pytest.mark.parametrize("blocks", [[FIRST, THIRD, PIECE, SECOND, FOURTH], [SECOND, FIRST, PIECE, THIRD, FOURTH],
                                    [THIRD, FOURTH, PIECE, FIRST, SECOND]])
def test_paragraphs_that_are_listed_in_another_order_stay_in_doubt(blocks):
    page = normalize(blocks)
    assert page["layout"]["reasons"] == ["region_conflict"]
    assert page["text"] == page["original_text"]


def test_paragraphs_printed_across_each_other_stay_in_doubt():
    page = normalize([FIRST, paragraph("Another", [60, 100, 300, 280]), SECOND])
    assert page["layout"]["reasons"] == ["region_conflict"]


def test_a_turned_label_is_read_after_the_text():
    label = block("Accuracy (%)", [300, 300, 308, 360], turned=True)
    page = normalize([FIRST, SECOND, label, THIRD, FOURTH], resolve=pytest.fail)
    assert page["layout"]["method"] == "rules" and page["layout"]["reasons"] == []
    assert texts(page) == [b["text"] for b in (FIRST, SECOND, THIRD, FOURTH, label)]


def test_a_page_of_turned_text_stays_in_doubt():
    table = block("Method A 0.71 0.74 0.80 Method B 0.69 0.73 0.79", [100, 80, 500, 700], turned=True)
    page = normalize([block("12 A. Writer", [40, 30, 120, 40]), table])
    assert page["layout"]["reasons"] == ["ambiguous_direction"]
    assert page["layout"]["method"] == "parser_fallback"


def test_text_without_glyphs_is_read_where_it_stands():
    blocks = [{key: b[key] for key in ("text", "bbox")} for b in (THIRD, FIRST, SECOND)]
    page = normalize(blocks)
    assert texts(page) == [b["text"] for b in (FIRST, SECOND, THIRD)]
    assert page["layout"]["method"] == "rules" and page["layout"]["reasons"] == ["source_mapping_failed"]
    assert not page["reading_order_suspicious"]


def test_many_small_labels_do_not_make_the_text_a_title(tmp_path):
    path = tmp_path / "labels.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((60, 100), ["The size of the text is the size of most letters on the page, not", "the size of most lines: a plot can hold more labels than a page has", "lines, and all of them are small."], fontsize=10)
        for n in range(40):
            page.insert_text((60 + 50 * (n % 8), 300 + 30 * (n // 8)), str(n), fontsize=6)
        page.insert_text((60, 60), "A Large Heading", fontsize=16)
        doc.save(path)
    page = extract_pages(str(path), "pymupdf")[0]
    roles = {b["text"][:8]: b["role"] for b in page["blocks"]}
    assert roles["The size"] == "body" and roles["A Large "] == "title"


def test_a_row_of_a_table_stays_one_paragraph(tmp_path):
    path = tmp_path / "rows.pdf"
    rows = [("Method", "Accuracy", "Time"), ("Ours without labels", "0.71", "12"), ("Theirs", "0.64", "30")]
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((60, 60), "The table compares both methods on the same data.", fontsize=10)
        for n, row in enumerate(rows):  # one text object, as LaTeX writes a row
            text = "BT /helv 10 Tf " + " ".join(f"1 0 0 1 {x} {800 - 100 - 30 * n} Tm ({cell}) Tj" for x, cell in zip((60, 200, 300), row)) + " ET"
            page.insert_font("helv")
            doc.update_stream(page.get_contents()[-1], doc.xref_stream(page.get_contents()[-1]) + b"\n" + text.encode())
        doc.save(path)
    page = extract_pages(str(path), "pymupdf")[0]
    assert page["layout"]["method"] == "rules"
    assert page["text"].split("\n\n")[1:] == [" ".join(row) for row in rows]


def test_ticks_and_panel_letters_are_no_text():
    marks = [block("12", [60, 640, 70, 650]), block("b", [60, 660, 70, 670]), block("1.", [60, 680, 70, 690])]
    page = normalize([FIRST, *marks, block("摘要", [60, 700, 80, 710])])
    assert page["text"] == FIRST["text"] + "\n\n摘要"
    assert all("text_range" not in b for b in page["blocks"] if b["text"] in ("12", "b", "1."))


def test_a_heading_of_two_letters_is_text():
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        for text, y, font in [("서론", 60, "korea"), ("要旨", 100, "japan"), ("ab", 140, "helv"), ("12", 180, "helv")]:
            page.insert_text((60, y), text, fontsize=12, fontname=font)
        assert _extract_page(doc.reload_page(page), 1)["text"] == "서론\n\n要旨"
