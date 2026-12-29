"""Bold text reaches the translation as **bold**, one pair of marks for all that is printed bold in a row."""

import fitz

from services.pdf_parser import extract_pages, extract_pdf_images


def write(page, x, y, *pieces):
    """Print pieces of (text, size, font) one after the other on a line."""
    for text, size, font in pieces:
        page.insert_text((x, y), text, fontsize=size, fontname=font)
        x += fitz.get_text_length(text, font, size)


def test_a_bold_text_of_several_sizes_and_fonts_is_one(tmp_path):
    path = str(tmp_path / "paper.pdf")
    with fitz.open() as doc:
        page = doc.new_page()
        write(page, 72, 100, ("2 M", 12, "hebo"), ("ETHOD AND DATA", 9, "hebo"))
        write(page, 72, 140, ("We call it the ", 10, "helv"), ("power per mm", 10, "hebo"), ("2", 6, "tibo"), (" **** of a chip.", 10, "helv"))
        page.draw_rect((72, 200, 300, 300))
        write(page, 72, 320, ("Figure 1. The parts and their ", 9, "hebo"), ("names", 9, "tibo"))
        doc.save(path)

    assert extract_pages(path)[0]["text"].split("\n\n")[:2] == [
        "**2 METHOD AND DATA**", "We call it the **power per mm2** **** of a chip."]
    assert extract_pdf_images(path)[0]["caption"] == "**Figure 1. The parts and their names**"
