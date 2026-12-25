"""Fonts that tell a code of their own for each letter: the equation font of Hangul (HWP) and the Symbol font of Windows.
The fonts of TeX for sums and tall brackets, which tell nothing."""

import fitz
import pytest

from services.pdf_korean import read_text
from services.pdf_paragraphs import line_text
from services.pdf_parser import extract_pages
from services.pdf_readable import readable
from tests.test_fonts_without_characters import document, lines


def paper(tmp_path, family, table, *contents):
    path = str(tmp_path / "paper.pdf")
    with document(*contents, family=family, table=table) as doc:
        doc.save(path)
    return path


def text_of(path):
    return [page["text"] for page in extract_pages(path, "pymupdf")]


# "A = successor(x) − 10", as the glyph numbers 1, 2, ...
HWP = [0xe000, 0xe047, *(0xe0e5 + ord(char) - ord("a") for char in "successor"), 0xe044, 0xe0fc, 0xe045, 0xe046, 0xe034, 0xe03d]


@pytest.mark.parametrize("table", [
    f"{len(HWP)} beginbfchar " + " ".join(f"<{at:04x}> <{code:04x}>" for at, code in enumerate(HWP, 1)) + " endbfchar",
    f"1 beginbfrange <0001> <{len(HWP):04x}> [{' '.join(f'<{code:04X}>' for code in HWP)}] endbfrange",
], ids=["one by one", "a list"])
def test_letters_of_hwp_equations(tmp_path, table):
    path = paper(tmp_path, "HyhwpEQ", table, lines(range(1, len(HWP) + 1)))
    assert text_of(path) == ["A=successor(x)−10"]


def test_a_range_of_codes(tmp_path):
    """1 to 9 stand before 0, and the brackets behind them."""
    path = paper(tmp_path, "HyhwpEQ", "1 beginbfrange <0001> <0109> <e000> endbfrange", lines([0x35, 0x3e, 0x45, 0x9e, 0x46, 0x5d]))
    assert text_of(path) == ["10(α)√"]


def test_letters_of_the_symbol_font(tmp_path):
    table = "2 beginbfchar <0001> <0033> <0002> <D835DC65> endbfchar 1 beginbfrange <0003> <00e2> <f020> endbfrange"
    path = paper(tmp_path, "SymbolMT", table, lines([1, 0x97, 1, 0x0e, 0x44, 0x94, 2]))
    assert text_of(path) == ["3×3+α±\U0001d465"]


def test_the_viewer_gets_the_letters_too(tmp_path):
    path = paper(tmp_path, "HyhwpEQ", "1 beginbfrange <0001> <0109> <e000> endbfrange", lines([0xe6, 0xe7]), "")
    page, empty = extract_pages(path, "pymupdf")
    assert [span["text"] for span in page["text_layer"]] == ["ab"]


def test_codes_of_other_fonts_stay(tmp_path):
    path = paper(tmp_path, "Logos", "2 beginbfrange <0001> <0109> <e000> <0200> <0219> <0061> endbfrange", lines([0x200, 0x201, 0xe6]))
    page, = extract_pages(path, "pymupdf")
    assert page["text"] == "ab\ue0e5" and "text_layer" not in page


def test_the_middle_of_a_high_bracket(tmp_path):
    """Hangul stretches this letter over the whole bracket. It is drawn in the top tenth of its box, which reaches far below."""
    text = "BT /F1 12 Tf 1 0 0 20 100 500 Tm <007e> Tj ET " + lines([0x200, 0x201], y=400)
    with document(text, family="HyhwpEQ", table="2 beginbfrange <0001> <0109> <e000> <0200> <0219> <ac00> endbfrange") as doc:
        heights = {line_text(line): line["bbox"][3] - line["bbox"][1]
                   for block in read_text(readable(doc[0]))["blocks"] for line in block["lines"]}
    assert heights["⎜"] == pytest.approx(20 / 10 * heights["가각"])


@pytest.mark.parametrize("family, codes, table, expected", [
    ("CMEX10", "X12\x5a", None, "∑⎞⎡∫"),
    ("ABCDEF+CMEX9", "P@", b"1 beginbfchar <40> <f8ed> endbfchar", "∑⎝"),  # Adobe's code for the lower end of a bracket
    ("txexs", "X\xaf", b"1 beginbfchar <af> <222b> endbfchar", "∑∫"),  # what the file tells stays
    ("bbding", "!%", b"", "✓✗"),
    ("Dingbats", "37", None, "✓✗"),
    ("Helvetica", "X12", None, "X12"),
])
def test_signs_of_fonts_that_do_not_tell_their_characters(family, codes, table, expected):
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_font("F0", fontbuffer=fitz.Font("helv").buffer, set_simple=True)
        page.insert_text((60, 100), codes, fontname="F0")
        [font] = [font[0] for font in page.get_fonts()]
        doc.xref_set_key(font, "BaseFont", f"/{family}")
        doc.xref_set_key(font, "Encoding", "null")
        if table is not None:
            number = doc.get_new_xref()
            doc.update_object(number, "<<>>")
            doc.update_stream(number, b"begincmap 1 begincodespacerange <00> <ff> endcodespacerange " + table + b" endcmap")
            doc.xref_set_key(font, "ToUnicode", f"{number} 0 R")
        assert "".join(readable(page).get_text().split()) == expected
