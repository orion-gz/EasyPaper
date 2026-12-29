"""A caption names the figure or table it stands at, on whichever side a paper prints its captions."""

import fitz
import pytest

from services.pdf_parser import extract_pdf_images


@pytest.fixture
def paper(tmp_path):
    with fitz.open() as doc:
        def regions():
            """The upper and lower edge of each region, by page and label."""
            path = str(tmp_path / "paper.pdf")
            doc.save(path)
            return {(r["page"], r["label"]): (round(r["top"] * 8.42), round((r["top"] + r["height"]) * 8.42))
                    for r in extract_pdf_images(path, "pymupdf")}

        yield lambda: doc.new_page(width=595, height=842), regions


def write(page, y, text, x=60):
    page.insert_text((x, y), text, fontsize=9, fontname="tiro")


def box(page, top, bottom, left=56, right=390):
    """A tinted box with a drawing in it."""
    page.draw_rect((left, top, right, bottom), color=None, fill=(.9, .95, 1))
    page.draw_line((left + 20, bottom - 20), (right - 20, top + 40))


def table(page, top):
    for y in range(top, top + 91, 15):
        page.draw_line((60, y), (300, y))
    for x in (60, 180, 300):
        page.draw_line((x, top), (x, top + 90))


def test_captions_inside_the_boxes_of_their_figures(paper):
    new_page, regions = paper
    page = new_page()
    box(page, 54, 244)
    write(page, 63, "Figure 1. The parts of the machine")
    box(page, 255, 432)
    write(page, 264, "Figure 2. The machine at work")
    page = new_page()
    box(page, 54, 300)
    write(page, 63, "Figure 3. The machine at rest")

    assert regions() == {(1, "Figure 1"): (66, 252), (1, "Figure 2"): (267, 440), (2, "Figure 3"): (66, 308)}


def test_a_box_can_reach_over_the_caption_of_the_figure_above(paper):
    new_page, regions = paper
    page = new_page()
    box(page, 60, 190)
    box(page, 202, 330)
    write(page, 211, "Figure 1. The parts of the machine")
    write(page, 350, "Figure 2. The machine at work")

    assert regions() == {(1, "Figure 1"): (52, 198), (1, "Figure 2"): (194, 338)}


@pytest.mark.parametrize("baseline, edges", [(96, (99, 198)), (199, (92, 190))])
def test_the_margin_of_a_region_ends_at_its_caption(paper, baseline, edges):
    new_page, regions = paper
    page = new_page()
    table(page, 100)
    write(page, baseline, "Table 1. The parts of the machine")

    assert regions() == {(1, "Table 1"): edges}


def test_a_single_caption_on_the_other_side(paper):
    new_page, regions = paper
    page = new_page()
    for number, top in ((1, 100), (2, 300)):
        write(page, top - 10, f"Table {number}. Results")
        table(page, top)
    page = new_page()
    table(page, 100)
    write(page, 205, "Table 3. More results")

    assert set(regions()) == {(1, "Table 1"), (1, "Table 2"), (2, "Table 3")}


def test_the_note_above_a_caption_belongs_to_the_table(paper):
    new_page, regions = paper
    page = new_page()
    table(page, 100)
    write(page, 200, "* Measured twice.")
    write(page, 220, "Table 1. Results")

    top, bottom = regions()[1, "Table 1"]
    assert bottom > 200


def test_a_caption_far_from_a_table_does_not_name_it(paper):
    new_page, regions = paper
    page = new_page()
    table(page, 100)
    write(page, 260, "Table 1. Results")

    assert set(regions()) == {(1, None)}
