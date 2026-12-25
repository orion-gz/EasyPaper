"""Two papers can be read at the same time, although page.find_tables() works with global variables."""

import threading

import fitz
import pytest

from services.pdf_tables import find_table_boxes


@pytest.fixture
def pages():
    """Two pages with a table of 2 x 2 cells each."""
    with fitz.open() as doc:
        for left, top in ((100, 100), (50, 300)):
            page = doc.new_page(width=595, height=842)
            for n in range(3):
                page.draw_line((left, top + 20 * n), (left + 200, top + 20 * n))
                page.draw_line((left + 100 * n, top), (left + 100 * n, top + 40))
            for n in range(4):
                page.insert_text((left + 10 + 100 * (n % 2), top + 14 + 20 * (n // 2)), f"cell {n}", fontsize=9)
        yield doc[0], doc[1]


def boxes(page):
    return [[round(v) for v in box] for box in find_table_boxes(page)]


def text_boxes(page):
    return [line["bbox"] for block in page.get_text("dict")["blocks"] for line in block.get("lines", [])]


def test_text_read_while_tables_are_searched_keeps_its_size(pages):
    page, other = pages
    before, meanwhile, get_drawings = text_boxes(other), [], page.get_drawings

    def read_other_page(*args, **options):
        meanwhile.append(text_boxes(other))
        return get_drawings(*args, **options)

    page.get_drawings = read_other_page
    assert boxes(page) == [[100, 100, 300, 140]]
    assert meanwhile and all(found == before for found in meanwhile)


def test_text_keeps_its_size_after_a_search_that_failed(pages):
    page, other = pages
    before = text_boxes(other)

    def broken(*_, **__):
        raise ValueError("bad path")

    page.get_drawings = broken
    with pytest.raises(ValueError):
        find_table_boxes(page)
    assert text_boxes(other) == before


def test_tables_of_two_pages_searched_at_the_same_time_do_not_mix(pages):
    page, other = pages
    started, go_on, get_drawings, found = threading.Event(), threading.Event(), page.get_drawings, {}

    def wait(*args, **options):
        started.set()
        go_on.wait(10)
        return get_drawings(*args, **options)

    page.get_drawings = wait
    first = threading.Thread(target=lambda: found.update(first=boxes(page)))
    second = threading.Thread(target=lambda: found.update(second=boxes(other)))
    first.start()
    assert started.wait(10)
    second.start()
    second.join(.5)
    go_on.set()
    first.join(10)
    second.join(10)
    assert found == {"first": [[100, 100, 300, 140]], "second": [[50, 300, 250, 340]]}


def test_a_word_above_a_grid_is_no_text_in_it():
    """Its box is higher than its letters and reaches into the chart below it."""
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.draw_rect((100, 100, 300, 140))
        page.draw_line((200, 100), (200, 140))
        page.draw_line((100, 120), (300, 120))
        page.insert_text((150, 97.5), "Accuracy", fontsize=10)
        assert text_boxes(page)[0][3] > 100 and boxes(page) == []
