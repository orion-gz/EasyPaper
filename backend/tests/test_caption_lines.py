"""A caption has all of its lines, joined like those of the text."""

import fitz
import pytest

from services.pdf_parser import _find_page_captions, extract_pdf_images


@pytest.mark.parametrize("step", [11, 17])
def test_all_lines_of_a_caption_belong_to_it(tmp_path, step):
    """MuPDF makes a block of every line if they stand far apart."""
    path = str(tmp_path / "paper.pdf")
    with fitz.open() as doc:
        page = doc.new_page()
        page.draw_rect((72, 100, 372, 250), fill=(.9, .95, 1))
        for i, line in enumerate(["Figure 1. The parts of the machine and the way in which they perfor-",
                                  "med in the first test. The second test was made one year later with", "other parts."]):
            page.insert_text((72, 270 + i * step), line, fontsize=9.5, fontname="tiro")
        doc.save(path)

    region, = extract_pdf_images(path)
    assert (region["label"], region["caption"]) == (
        "Figure 1", "Figure 1. The parts of the machine and the way in which they performed in the first test. "
                    "The second test was made one year later with other parts.")


def test_a_reference_at_the_end_of_a_row_is_no_caption():
    """MuPDF makes a line of its own of what stands behind a wide gap."""
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((72, 100), "The three machines.", fontsize=10, fontname="tibo")
        page.insert_text((172, 100), "Table 1", fontsize=10, fontname="tiro")
        page.insert_text((72, 112), "compares the way in which they worked in the same week of the year.", fontsize=10, fontname="tiro")
        page.insert_text((72, 200), "Table 1", fontsize=10, fontname="tibo")
        page.insert_text((130, 200), "The three machines", fontsize=10, fontname="tiro")

        assert [(c["label"], c["text"]) for c in _find_page_captions(page)] == [("Table 1", "**Table 1** The three machines")]
