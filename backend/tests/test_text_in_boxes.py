"""Papers print abstracts, notes and captions in frames and on tinted grounds. That is text, unlike the labels of a drawing."""
import fitz
import pytest

from services.pdf_parser import _extract_page

BODY = ["This page has some text around the drawing, which is as large as the text of", "the box. It tells the parser how large the letters of the page are, and goes on", "for a few lines, so that no other size is more frequent on the page than this."]
NOTE = ["The reactivation of activity that was present during the encoding of an event", "is assumed to be essential for remembering it. We review what is known about", "it in awake and in sleeping humans, and close with open questions."]
GROUND, BLACK = (.88, .86, .81), (0, 0, 0)


def page_text(draw):
    """What the parser reads on a page with three lines of text above whatever `draw` adds to it."""
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((60, 80), BODY, fontsize=10)
        draw(page)
        return _extract_page(doc.reload_page(page), 1)["text"]


def tinted(page, box):
    page.draw_rect(box, color=None, fill=GROUND)


def framed(page, box):
    x0, y0, x1, y1 = box
    for rule in ((x0, y0, x1, y0 + .5), (x0, y1 - .5, x1, y1), (x0, y0, x0 + .5, y1), (x1 - .5, y0, x1, y1)):
        page.draw_rect(rule, color=None, fill=BLACK)


@pytest.mark.parametrize("box", [tinted, framed])
def test_the_paragraph_of_a_box_is_text(box):
    def draw(page):
        box(page, (50, 200, 550, 290))
        page.insert_text((60, 220), "Box 1. Memory in sleep", fontsize=11)
        page.insert_text((60, 240), NOTE, fontsize=9)
    text = page_text(draw)
    assert " ".join(NOTE) in text and "Box 1. Memory in sleep" in text


def test_a_caption_on_the_ground_of_its_chart_is_text_and_the_labels_are_not():
    def draw(page):
        tinted(page, (50, 200, 350, 400))
        page.insert_text((55, 212), "Figure 4. Wasted instructions of a processor.", fontsize=7.5)
        for n in range(6):
            page.draw_rect((80 + 40 * n, 380 - 20 * n, 100 + 40 * n, 380), color=None, fill=BLACK)
            page.insert_text((80 + 40 * n, 392), f"run {n}", fontsize=7)
    text = page_text(draw)
    assert "Figure 4. Wasted instructions of a processor." in text and "run" not in text


def test_the_labels_of_a_diagram_are_no_text():
    def draw(page):
        for n, label in enumerate((["Encoder with", "attention"], ["Decoder with", "attention"])):
            page.draw_rect((100 + 200 * n, 200, 200 + 200 * n, 260), color=BLACK, fill=GROUND)
            page.insert_text((110 + 200 * n, 225), label, fontsize=10)
        page.draw_line((200, 230), (300, 230), color=BLACK, width=2)
        page.draw_rect((200, 229, 300, 231), color=None, fill=BLACK)
        page.insert_text((100, 280), ["one prompt with a primer and", "all of its contrastive pairs"], fontsize=10)
        page.draw_rect((90, 255, 420, 300), color=BLACK)
    assert page_text(draw) == " ".join(BODY)


def test_small_print_in_a_drawing_is_no_text():
    def draw(page):
        tinted(page, (50, 200, 300, 290))
        page.insert_text((60, 220), NOTE, fontsize=6)
    assert page_text(draw) == " ".join(BODY)


def test_the_rows_of_a_tinted_table_are_no_text():
    def draw(page):
        tinted(page, (50, 200, 550, 290))
        for row, cells in enumerate((["Clock rate of the machine", "1.3 MHz", "1.6 MHz", "2 MHz", "5 MHz"], ["Performance", "10,200", "40,000", "133,000", "563,000"])):
            for n, cell in enumerate(cells):
                page.insert_text(((60, 220, 310, 400, 480)[n], 220 + 12 * row), cell, fontsize=10)
    assert page_text(draw) == " ".join(BODY)
