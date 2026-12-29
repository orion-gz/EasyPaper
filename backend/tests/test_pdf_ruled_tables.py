"""Tables between level rules: their region, and their cells in the text of a page."""

import fitz
import pytest

from services.pdf_parser import extract_pages, extract_pdf_images
from services.pdf_tables import ruled_tables

BODY = "The quick brown fox jumps over the lazy dog and then it runs back into the wood"


@pytest.fixture
def new_page(tmp_path):
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)

        def regions():
            """{label: [left, top, right, bottom]} without the margin that a region gets where no caption is in the way."""
            path = tmp_path / "page.pdf"
            doc.save(path)
            found = {}
            for r in extract_pdf_images(str(path), "pymupdf"):
                left, top = r["left"] * 5.95, r["top"] * 8.42
                found.setdefault(r["label"], []).append(
                    [round(v) for v in (left + 8, top + 8, left + r["width"] * 5.95 - 8, top + r["height"] * 8.42 - 8)])
            return {label: boxes[0] if len(boxes) == 1 else boxes for label, boxes in found.items()}

        yield page, regions


def rules(page, left, right, *heights, width=.5):
    for y in heights:
        page.draw_line((left, y), (right, y), width=width)


def rows(page, first, last, columns=(60, 200, 320), step=12):
    """Rows of cells, their base lines from first to last."""
    for n, y in enumerate(range(first, last + 1, step)):
        for x in columns:
            page.insert_text((x, y), f"cell {n}", fontsize=7)


def test_groups_of_rows_between_double_rules_are_one_table(new_page):
    """The rules under the head and around the names of the groups are close, those around the rows far apart."""
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Models of three kinds.", fontsize=9)
    rules(page, 50, 500, 100, 112, 124, 264, 276, 400)
    rows(page, 109, 393)
    assert regions() == {"Table 1": [50, 100, 500, 400]}


def test_a_rule_can_have_a_piece_for_each_cell(new_page):
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Results.", fontsize=9)
    page.draw_rect((50, 99.8, 500, 100.2), color=None, fill=(0, 0, 0))
    # The pieces are not quite level, and one was drawn twice.
    for left, right, y in ((50, 122, 239), (120, 260, 239.3), (120, 260, 239.7), (260, 380, 239), (379, 500, 239.3)):
        page.draw_rect((left, y, right, y + .4), color=None, fill=(0, 0, 0))
    rows(page, 112, 232)
    assert regions() == {"Table 1": [50, 100, 500, 240]}


def test_a_rule_can_be_a_thin_picture(new_page):
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Results.", fontsize=9)
    for y in (100, 114, 180):
        page.insert_image((50, y, 400, y + .5), pixmap=fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 1, 1), False), keep_proportion=False)
    rows(page, 110, 170)
    assert regions() == {"Table 1": [50, 100, 400, 180]}


def test_an_upright_rule_shows_how_high_a_table_with_one_level_rule_is(new_page):
    page, regions = new_page
    rules(page, 50, 400, 112)
    for y in range(100, 220, 12):  # one piece for each row; none touches the level rule
        page.draw_line((120, y + .2), (120, y + 11.8), width=.5)
    rows(page, 109, 217, columns=(60, 130, 250))
    page.insert_text((50, 240), "Table 1: The rows have no rules.", fontsize=9)
    assert regions() == {"Table 1": [50, 100, 400, 220]}


def test_a_table_with_one_rule_goes_from_its_head_to_its_last_row(new_page):
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Only the head has a rule.", fontsize=9)
    rows(page, 120, 120)
    rules(page, 50, 400, 126)
    rows(page, 138, 162)
    rows(page, 186, 186)  # a group of its own
    rows(page, 230, 242)  # something else
    [box] = regions().values()
    assert box[0] == 50 and 110 <= box[1] <= 115 and box[2] == 400 and 186 <= box[3] <= 190


@pytest.mark.parametrize("caption, columns, last", [
    ("Table 1: The next lines are no cells.", (60,), 162),
    ("Table 1: One row is no table.", (60, 200, 320), 138),
    ("Table 1: These rows reach over the rule.", (60, 200, 395), 162),
    ("Figure 1: A figure above some rows.", (60, 200, 320), 162)])
def test_one_rule_below_a_caption_can_be_something_else(new_page, caption, columns, last):
    page, regions = new_page
    page.insert_text((50, 88), caption, fontsize=9)
    rows(page, 120, 120)
    rules(page, 50, 400, 126)
    rows(page, 138, last, columns)
    assert regions() == {}


def test_one_rule_far_below_a_caption_is_not_its_table(new_page):
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Its table is on the next page.", fontsize=9)
    rows(page, 200, 200)
    rules(page, 50, 400, 206)
    rows(page, 218, 242)
    assert regions() == {}


def test_a_caption_can_stand_a_few_lines_above_its_table(new_page, tmp_path):
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Results.", fontsize=9)
    rules(page, 50, 400, 132, 146, 210)
    rows(page, 142, 202)
    assert regions() == {"Table 1": [50, 132, 400, 210]}
    [page] = extract_pages(str(tmp_path / "page.pdf"), "pymupdf")
    assert {b["role"] for b in page["blocks"] if "cell" in b["text"]} == {"table"}


def test_a_table_at_the_top_of_a_page_begins_with_its_own_rule(new_page):
    page, regions = new_page
    rules(page, 50, 500, 54, 68, 160)
    rows(page, 63, 150)
    page.insert_text((50, 180), "Table 1: Results.", fontsize=9)
    assert regions() == {"Table 1": [50, 54, 500, 160]}


def test_the_rule_of_a_running_head_is_no_part_of_the_table_below_it(new_page):
    page, regions = new_page
    page.insert_text((50, 45), "A Paper about Tables", fontsize=8)
    rules(page, 50, 500, 50, 72, 86, 160)
    rows(page, 82, 150)
    page.insert_text((50, 180), "Table 1: Results.", fontsize=9)
    assert regions() == {"Table 1": [50, 72, 500, 160]}


def test_a_reference_in_a_cell_does_not_cut_a_table(new_page):
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Where to find what.", fontsize=9)
    rules(page, 50, 500, 100, 114, 300)
    rows(page, 110, 290, columns=(60, 200))
    page.insert_text((400, 206), "Table 9", fontsize=7)
    assert regions()["Table 1"] == [50, 100, 500, 300]


def test_two_tables_with_a_caption_between_them_stay_apart(new_page):
    page, regions = new_page
    page.insert_text((50, 88), "Table 1: Results.", fontsize=9)
    rules(page, 50, 500, 100, 114, 160, 200, 214, 280)
    rows(page, 110, 154)
    page.insert_text((50, 188), "Table 2: More results.", fontsize=9)
    rows(page, 210, 270)
    assert regions() == {"Table 1": [50, 100, 500, 160], "Table 2": [50, 200, 500, 280]}


@pytest.mark.parametrize("columns", [1, 2])
def test_body_text_between_two_boxes_of_the_same_width_keeps_them_apart(new_page, columns):
    page, regions = new_page
    rules(page, 50, 400, 100, 114, 160, 400, 414, 460)
    rows(page, 110, 154)
    rows(page, 410, 454)
    # Justified lines, in one column or in two
    for y in range(180, 390, 12):
        for left in (50, 230)[:columns]:
            width = 350 if columns == 1 else 170
            text = BODY if columns == 1 else BODY[:38]
            page.insert_text((left, y), text, fontsize=10 * width / fitz.get_text_length(text, fontsize=10))
    assert regions() == {None: [[50, 100, 400, 160], [50, 400, 400, 460]]}


def level(left, right, *heights):
    return [(left, y, right, y + .5) for y in heights]


@pytest.mark.parametrize("boxes", [
    [(50, 100, 400, 105), (50, 200, 400, 205)],  # bars
    level(50, 120, 100, 200),  # short ones
    level(50, 400, 100) + level(50, 250, 200),  # of different length
    level(50, 120, 100, 200) + level(300, 370, 100, 200),  # pieces with a gap between them
    level(50, 400, 100, 110),  # with room for one line of text
    level(50, 400, 780, 800),  # above the running foot
])
def test_other_level_rules_are_no_table(boxes):
    assert ruled_tables(boxes, [], [], 842) == []


@pytest.mark.parametrize("lines, captions, beside", [
    # Cells that wrap fill their rows like body text.
    ([(50, y, 400, y + 9) for y in range(102, 190, 11)], [], []),
    # A table with little space between its columns
    ([(x, y, x + 120, y + 9) for y in range(202, 390, 11) for x in (50, 270)], [], []),
    # The caption of a table in the next column
    ([], [{"bbox": (420, 240, 700, 250)}], []),
    # The axes of charts in the next column and below the table
    ([], [], [(420, 90, 420.5, 420), (60, 410, 60.5, 600)]),
])
def test_what_does_not_change_a_table(lines, captions, beside):
    cells = [(60, y, 100, y + 9) for y in range(202, 390, 11)]
    assert ruled_tables(level(50, 400, 100, 200, 400) + beside, captions, lines + cells, 842) == [[50, 100, 400, 400.5]]


def text_around_a_table(new_page, tmp_path, caption):
    """The page and the sentence that goes on below its table."""
    page, _ = new_page
    line = BODY.lower() + " and"
    page.insert_text((50, 60), [line] * 3, fontsize=11)
    page.insert_text((50, 120), caption, fontsize=9)
    rules(page, 50, 500, 130, 144, 220)
    rows(page, 140, 212)
    page.insert_text((50, 250), [line, line[:-4] + "."], fontsize=11)
    page.parent.save(tmp_path / "text.pdf")
    [page] = extract_pages(str(tmp_path / "text.pdf"), "pymupdf")
    return page, " ".join([line] * 5)[:-4] + "."


def test_a_table_between_rules_does_not_interrupt_a_sentence(new_page, tmp_path):
    page, sentence = text_around_a_table(new_page, tmp_path, "Table 1: Results.")
    assert page["text"].startswith(sentence)
    assert {b["role"] for b in page["blocks"] if "cell" in b["text"]} == {"table"}


def test_only_text_between_rules_beside_a_table_caption_is_a_table(new_page, tmp_path):
    """An abstract or a prompt often stands between rules, too."""
    page, _ = new_page
    for text, x, y in (("abstract", 50, 100), ("first", 320, 100), ("second", 50, 300), ("prompt", 50, 500)):
        page.insert_text((x + 10, y + 16), [f"{text} {n}" for n in range(4)], fontsize=9)
        for rule in (y, y + 60):  # thin pictures
            page.insert_image((x, rule, x + 220, rule + .5), pixmap=fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 1, 1), False),
                              keep_proportion=False)
    for caption, x, y in (("Table 1: One.", 320, 95), ("Table 2: Two.", 50, 295), ("Figure 1: A prompt.", 50, 573)):
        page.insert_text((x, y), caption, fontsize=9)
    page.parent.save(tmp_path / "text.pdf")
    [page] = extract_pages(str(tmp_path / "text.pdf"), "pymupdf")
    assert {b["text"].split()[0] for b in page["blocks"] if b["role"] == "table" and b["text"]} == {"first", "second"}


def test_a_table_with_a_frame_around_some_rows_is_one_table(new_page, tmp_path):
    """The frame is a grid of its own, which find_tables() sees."""
    page, _ = new_page
    page.insert_text((50, 88), "Table 1: Results.", fontsize=9)
    rules(page, 50, 500, 100, 250)
    rows(page, 120, 240, step=24)
    rules(page, 50, 500, 158, 182, 206)
    for x in (50, 190, 300, 500):
        page.draw_line((x, 158), (x, 206))
    page.parent.save(tmp_path / "text.pdf")
    [page] = extract_pages(str(tmp_path / "text.pdf"), "pymupdf")
    cells = [b for b in page["blocks"] if "cell" in b["text"]]
    assert len(cells) == 6 and len({b["group_id"] for b in cells}) == 1


def test_a_page_whose_drawings_cannot_be_read_keeps_its_text(new_page, tmp_path, monkeypatch):
    def broken(*_, **__):
        raise ValueError("bad path")

    monkeypatch.setattr(fitz.Page, "get_drawings", broken)
    page, _ = text_around_a_table(new_page, tmp_path, "Table 1: Results.")
    assert "cell 3" in page["text"]
