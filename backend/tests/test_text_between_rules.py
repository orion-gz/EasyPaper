"""Level rules mark off tables, but also titles, abstracts and lists of references. Only the former are regions."""

import fitz
import pytest

from services.pdf_parser import extract_pdf_images

TEXT = "Readers know where the abstract ends because a rule stands above it and another one below it. "
JAPANESE = "この要旨は二本の罫線の間に印刷されているが、図でも表でもないので、読者は普通の文章として読む。"


@pytest.fixture
def new_page(tmp_path):
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)

        def regions():
            doc.save(tmp_path / "page.pdf")
            return [r["label"] for r in extract_pdf_images(str(tmp_path / "page.pdf"), "pymupdf")]

        yield page, regions


def rules(page, *heights, left=60, right=535):
    for y in heights:
        page.draw_line((left, y), (right, y), width=.5)


def write(page, left, right, top, text, size=10, step=12, **font):
    """Fill rows of this width with the text. Returns the height of the last one."""
    metrics, space, row = fitz.Font(font.get("fontname", "helv")), " " if " " in text else "", ""
    for word in [*(text.split() if space else text), None]:
        if word is None or metrics.text_length(row + space + word, size) > right - left:
            page.insert_text((left, top), row, fontsize=size, **font)
            top, row = top + step, word
        else:
            row = row + space + word if row else word
    return top - step


def abstract(page, text=TEXT * 6, **font):
    rules(page, 200, write(page, 60, 535, 215, text, **font) + 8)


def japanese_abstract(page):
    abstract(page, JAPANESE * 4, fontname="japan")


def text_about_algorithms(page):
    abstract(page, "Algorithms of this kind are well known, so the abstract explains them in a few words. " * 5)


def title(page):
    rules(page, 80, 140)
    write(page, 80, 535, 115, "Level Rules do not Make a Table of a Title", size=18)


def two_columns(page):
    rules(page, 200, 290)
    for left in (60, 305):
        write(page, left, left + 230, 215, TEXT * 3)


@pytest.mark.parametrize("draw", [abstract, japanese_abstract, text_about_algorithms, title, two_columns])
def test_text_between_rules_is_no_region(new_page, draw):
    page, regions = new_page
    draw(page)
    assert regions() == []


def table(page):
    rules(page, 200, 214, 300)
    for x, cell in ((60, "Votes for the party"), (320, "0.43 (0.03)")):
        for y in range(210, 300, 12):
            page.insert_text((x, y), cell, fontsize=8)


def table_in_a_column_of_text(page):
    rules(page, 200, 214, 300, right=290)
    for y in range(210, 300, 12):
        page.insert_text((60, y), "0.43 (0.03)", fontsize=8)
    for left, top, times in ((60, 60, 4), (60, 330, 4), (305, 60, 14)):
        write(page, left, left + 230, top, TEXT * times)


def grid_of_sentences(page):
    for y in (200, 260, 320):
        rules(page, y)
        if y < 320:
            for x in (65, 303):
                write(page, x, x + 225, y + 12, TEXT * 2, size=9, step=11)
    for x in (60, 298, 535):
        page.draw_line((x, 200), (x, 320), width=.5)


def frame(page):
    page.draw_rect((60, 200, 535, 300), color=(0, 0, 0))
    write(page, 70, 525, 215, TEXT * 6)


def algorithm(page, name="Algorithm 1", **font):
    page.insert_text((60, 212), f"{name}: ", fontsize=10, **font)
    write(page, 140, 535, 212, TEXT)
    rules(page, 200, 230, write(page, 60, 535, 242, TEXT * 5) + 8)


def japanese_algorithm(page):
    algorithm(page, "アルゴリズム 1", fontname="japan")


def algorithm_and_abstract(page):
    algorithm(page)
    rules(page, 500, write(page, 60, 400, 515, TEXT * 4) + 8, right=400)


@pytest.mark.parametrize("draw", [table, table_in_a_column_of_text, grid_of_sentences, frame, algorithm, japanese_algorithm,
                                  algorithm_and_abstract])
def test_tables_frames_and_algorithms_stay_regions(new_page, draw):
    page, regions = new_page
    draw(page)
    assert regions() == [None]


def test_a_table_of_sentences_is_known_by_its_caption(new_page):
    page, regions = new_page
    abstract(page)
    page.insert_text((60, 190), "Table 1: Answers of the models.", fontsize=9)
    assert regions() == ["Table 1"]
