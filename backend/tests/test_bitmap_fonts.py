"""PDF files that Acrobat Distiller or Ghostscript made of old LaTeX papers.

Their fonts are pictures of letters: about 40 dots high at a font size of 1, and each glyph is named after its code.
MuPDF compares the gaps between letters with the size of the font, so every piece of a word became a line, and it
took the name "1" for the character number 1. Ghostscript gives such a font a box without a height. It took the name
"CR", which is a "c", for the end of a line.
"""
import string

import fitz
import pytest

from services.pdf_parser import _extract_paper_title, extract_pages
from services.pdf_readable import readable


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


WIDTHS = {"i": 13, "l": 13, "m": 38, "w": 33, ".": 13, ",": 13}
SENTENCE = ("The evidence does not prove that this is true, but verification", "of one of its consequences does give us more confidence in it.")


def bitmap_font(doc, height=43, widths=WIDTHS, codes=range(128), maker="Distiller"):
    glyph, text, font = doc.get_new_xref(), doc.get_new_xref(), doc.get_new_xref()
    for xref, stream in ((glyph, f"30 0 0 -12 20 {height - 12} d1 0 -12 20 {height} re f"),
                         (text, "begincmap 1 begincodespacerange <00><ff> endcodespacerange 1 beginbfrange <63><63><000d> endbfrange endcmap")):
        doc.update_object(xref, "<<>>")
        doc.update_stream(xref, stream.encode())
    if maker == "Distiller":
        names = [f"/{chr(code) if chr(code).isalnum() or chr(code) == '.' else f'n{code:02x}'}" for code in codes]
        rest = f"/FontBBox[0 -12 20 {height - 12}]"
    else:
        names = [f"/{string.ascii_uppercase[code // 36]}{(string.digits + string.ascii_uppercase)[code % 36]}" for code in codes]
        rest = f"/FontBBox[0 0 1 -1]/ToUnicode {text} 0 R"
    doc.update_object(font, f"""<</Type/Font/Subtype/Type3/FontMatrix[1 0 0 -1 0 0]/FirstChar {codes[0]}/LastChar {codes[-1]}{rest}
        /Widths[{' '.join(str(widths.get(chr(code), 23)) for code in codes)}]/Encoding<</Differences[{codes[0]} {' '.join(names)}]>>
        /CharProcs<<{' '.join(f'{name} {glyph} 0 R' for name in names)}>>>>""")
    return font


def row(text, y, font="T9", x=72, widths=WIDTHS):
    """A row of text in pieces of up to 4 letters. Some follow each other directly, some start with a move."""
    def shown(piece):
        return "(" + "".join(char if char.isalnum() else f"\\{ord(char):03o}" for char in piece) + ")"

    parts, moved = [], 0
    for word in text.split(" "):
        first, second, rest = word[:4], word[4:8], word[8:]
        parts.append(f"{moved} 0 TD[{shown(first)}-1000{shown(second)}]TJ")
        moved = sum(widths.get(char, 23) for char in first + second) + 1
        if rest:
            parts.append(f"{moved} 0 TD{shown(rest)}Tj")
            moved = sum(widths.get(char, 23) for char in rest)
        moved += 16
    return f"BT /{font} 1 Tf 0.24 0 0 -0.24 {x} {792 - y} Tm " + " ".join(parts) + " ET\n"


def paper(tmp_path, *pages, **fonts):
    """A file of these page contents. All pages share the object that lists their fonts."""
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        resources = doc.get_new_xref()
        fonts = {"T9": bitmap_font(doc), **{name: bitmap_font(doc, **options) for name, options in fonts.items()}}
        helvetica = doc.get_new_xref()
        doc.update_object(helvetica, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>")
        names = "".join(f"/{name} {xref} 0 R" for name, xref in {**fonts, "F1": helvetica}.items())
        doc.update_object(resources, f"<</Font<<{names}>>>>")
        for content in pages:
            page, stream = doc.new_page(width=612, height=792), doc.get_new_xref()
            doc.update_object(stream, "<<>>")
            doc.update_stream(stream, content.encode("latin-1"))
            doc.xref_set_key(page.xref, "Resources", f"{resources} 0 R")
            doc.xref_set_key(page.xref, "Contents", f"{stream} 0 R")
        doc.save(path)
    return path


def text_of(path):
    return [page["text"] for page in extract_pages(str(path), "pymupdf")]


@pytest.mark.parametrize("maker", ["Distiller", "Ghostscript"])
def test_the_pieces_of_a_word_are_one_word(tmp_path, maker):
    path = paper(tmp_path, row(SENTENCE[0], 100, "T7") + row(SENTENCE[1], 113, "T7"), T7={"maker": maker})
    page, = extract_pages(str(path), "pymupdf")
    assert page["text"] == " ".join(SENTENCE)
    boxes = [box for block in page["blocks"] for box in block["source_chars"] if box]
    assert len(boxes) > 100
    for line, letters in ((100, boxes[:50]), (113, boxes[-50:])):  # 31 dots above the line and 12 below it
        assert [box[1::2] for box in letters] == [pytest.approx((line - 31 * .24, line + 12 * .24), abs=.2)] * 50


def test_each_page_of_a_file_is_repaired(tmp_path):
    path = paper(tmp_path, row(SENTENCE[0], 100), row(SENTENCE[1], 100))
    assert text_of(path) == list(SENTENCE)


def test_digits_and_ligatures_are_read_as_printed(tmp_path):
    path = paper(tmp_path, row("In 1973 the e\x0bect was \x5ccon\x0crmed\x22 on pages 24{68 of the \x0drst book.", 100))
    assert text_of(path) == ["In 1973 the effect was “confirmed” on pages 24–68 of the flrst book."]


@pytest.mark.parametrize("font", [{"widths": {}}, {"codes": range(47, 128)}])
def test_only_a_text_font_has_the_ligatures_of_a_text_font(tmp_path, font):
    """In a typewriter font and in the fonts of formulas the same codes are other characters."""
    path = paper(tmp_path, row("The set is", 100) + row("{a|b}", 100, "T7", 150, font.get("widths", WIDTHS)), T7=font)
    assert text_of(path) == ["The set is {a|b}"]


def test_the_letters_keep_their_place(tmp_path):
    outlines = "BT /F1 10 Tf 72 600 Td [(In)-600(between)]TJ ET\n"
    path = paper(tmp_path, row(SENTENCE[0], 100) + "[3 2] 0 d q " + outlines + "Q BT 0.24 0 0 -0.24 72 500 Tm [(the)-16000(same)]TJ ET\n"
                 + row(SENTENCE[1], 320, "T7"), T7={"height": 28})

    def places(page):
        return [at for block in page.get_text("rawdict", flags=0)["blocks"] for line in block["lines"]
                for span in line["spans"] for char in span["chars"] if char["c"] != " " for at in char["origin"]]

    with fitz.open(path) as doc:
        before = places(doc[0])
        assert places(readable(doc[0])) == pytest.approx(before, abs=.02)
        assert places(readable(doc[0])) == pytest.approx(before, abs=.02)  # a page is read several times


def test_the_title_is_the_largest_text(tmp_path):
    path = paper(tmp_path, row("Plausible Reasoning", 100, "T3") + row(SENTENCE[0], 150) + row(SENTENCE[1], 163), T3={"height": 72})
    with fitz.open(path) as doc:
        assert _extract_paper_title(doc) == "Plausible Reasoning"
