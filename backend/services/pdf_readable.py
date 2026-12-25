"""Let MuPDF read the printed letters of a page, as pdf.js does.

LaTeX packages for accessible papers store the source of each formula as the text to copy, which MuPDF spreads over
the letters: "\\m ath c al {G}".

Acrobat Distiller and Ghostscript made pictures of the letters of old LaTeX papers: a font has the size 1 and letters
40 units high. MuPDF compares the gaps between letters with the size, so every piece of a word became a line. The
glyphs are named after their codes. MuPDF took the name "1" for the character number 1, and Ghostscript the name "CR",
which is a "c", for the end of a line.
"""
from __future__ import annotations

import re
import string

import fitz

# A string with a TeX command, index or group. Unicode strings (a byte order mark) are true replacements, like ligatures.
_FORMULA_SOURCE_RE = re.compile(
    rb"/ActualText(?=\s*\((?!\xfe\xff|\\376\\377)(?:(?!BDC).)*?(?:[_^{}]|\\\\[A-Za-z]))", re.S)

_NUMBER = rb"[-+]?(?:\d+\.?\d*|\.\d+)"
_STRING = rb"\((?:[^\\()]|\\.|\((?:[^\\()]|\\.)*\))*\)"
# What depends on the size of a font in the content of a page: "/F1 10 Tf" sets it, q and Q save and restore it,
# and the numbers of "[(W)80(e)]TJ" move a letter by thousandths of it. Strings and pictures are skipped.
_FONT_USE_RE = re.compile(
    rb"(?s)" + _STRING + rb"|\bBI\s.*?\sEI\b|/(?P<font>[^\s/<>\[\](){}%]+)\s+(?P<size>" + _NUMBER + rb")\s+Tf\b"
    rb"|(?<![^\s)\]>])(?P<state>[qQ])(?!\S)|\[(?P<shown>(?:" + _STRING + rb"|[^\[\]()])*)\]\s*TJ\b")
_SHOWN_RE = re.compile(rb"(?s)" + _STRING + rb"|<[^>]*>|(?P<gap>" + _NUMBER + rb")")
_GLYPH_BOX_RE = re.compile(rb"\s+".join([rb"(" + _NUMBER + rb")"] * 4) + rb"\s+d1\b")
# Characters that the text fonts of TeX keep at another place than ASCII.
_TEX_TEXT = {11: "ff", 12: "fi", 13: "fl", 14: "ffi", 15: "ffl", 34: "\u201d", 92: "\u201c", 123: "\u2013", 124: "\u2014"}


def readable(page):
    """Repair the text of a page. This changes the opened document only, not the file."""
    doc, scales, saved = page.parent, _add_sized_fonts(page), [1]

    def sized(match):
        if match["font"]:
            name = match["font"].decode("latin-1")
            saved[-1] = scales.get(name, 1)
            if name in scales:
                return b"/%s-sized %f Tf" % (match["font"], float(match["size"]) * saved[-1])
        elif match["state"] == b"q":
            saved.append(saved[-1])
        elif match["state"] and len(saved) > 1:
            saved.pop()
        elif match["shown"] and saved[-1] != 1:
            return b"[%s]TJ" % _SHOWN_RE.sub(lambda part: b"%f" % (float(part["gap"]) / saved[-1]) if part["gap"] else part[0], match["shown"])
        return match[0]

    for xref in filter(doc.xref_is_stream, page.get_contents()):
        stream = doc.xref_stream(xref)
        printed = _FORMULA_SOURCE_RE.sub(b"/FormulaSource", stream)
        if scales:
            printed = _FONT_USE_RE.sub(sized, printed)
        if printed != stream:
            doc.update_stream(xref, printed)
    return page


def _add_sized_fonts(page):
    """Give a page a copy in a usual size of each font that consists of pictures of letters.

    Returns how many times larger the size of each font has to be. The font itself does not change: other pages and
    drawings use it as well."""
    mupdf, scales = fitz.mupdf, {}
    get, put, name_of = mupdf.pdf_dict_gets, mupdf.pdf_dict_puts, mupdf.pdf_to_name

    def unit(font):
        return mupdf.fz_matrix_expansion(mupdf.pdf_to_matrix(get(font, "FontMatrix")))

    fonts = get(mupdf.pdf_dict_get_inheritable(page._pdf_page().obj(), mupdf.PDF_ENUM_NAME_Resources), "Font")
    for name in [name_of(mupdf.pdf_dict_get_key(fonts, i)) for i in range(mupdf.pdf_dict_len(fonts))]:
        font = get(fonts, name)
        if name_of(get(font, "Subtype")) != "Type3":
            continue
        sized = get(font, "Sized")  # by another page
        if not sized.m_internal:
            sized = _sized_font(page, font)
            if not sized:
                continue
            put(font, "Sized", sized)
        put(fonts, name + "-sized", sized)
        scales[name] = unit(font) / unit(sized)
    return scales


def _sized_font(page, font):
    mupdf, doc, pdf = fitz.mupdf, page.parent, page._pdf_page().doc()
    get = mupdf.pdf_dict_gets

    def items(array):
        return [mupdf.pdf_array_get(array, i) for i in range(mupdf.pdf_array_len(array))]

    matrix = mupdf.pdf_to_matrix(get(font, "FontMatrix"))
    widths = dict(enumerate(map(mupdf.pdf_to_real, items(get(font, "Widths"))), mupdf.pdf_to_int(get(font, "FirstChar"))))
    if max(widths.values(), default=0) * mupdf.fz_matrix_expansion(matrix) < 5:
        return None
    # Ghostscript does not write down the box of the font, but each picture has its own.
    glyphs = get(font, "CharProcs")
    pictures = {mupdf.pdf_to_num(mupdf.pdf_dict_get_val(glyphs, i)) for i in range(mupdf.pdf_dict_len(glyphs))} - {0}
    boxes = [tuple(map(float, box)) for xref in filter(doc.xref_is_stream, pictures) for box in _GLYPH_BOX_RE.findall(doc.xref_stream(xref))[:1]]
    x0, y0, x1, y1 = (side(edges) for side, edges in zip((min, min, max, max), zip(*boxes))) if boxes else (0, 0, 0, 0)
    if x0 >= x1 or y0 >= y1:
        return None
    # MuPDF cuts a width off after thousandths of the size: one unit becomes a whole number of them, and a hair more.
    scale = 1000 / max(1, round(1000 / (y1 - y0) / mupdf.fz_matrix_expansion(matrix))) / 1.000001
    sized = mupdf.pdf_copy_dict(font)
    mupdf.pdf_dict_put_matrix(sized, mupdf.PDF_ENUM_NAME_FontMatrix, mupdf.FzMatrix(*(getattr(matrix, value) / scale for value in "abcdef")))
    mupdf.pdf_dict_put_rect(sized, mupdf.PDF_ENUM_NAME_FontBBox, mupdf.FzRect(x0, y0, x1, y1))

    names, code = {}, 0
    for item in items(get(get(font, "Encoding"), "Differences")):
        if mupdf.pdf_is_int(item):
            code = mupdf.pdf_to_int(item)
        else:
            names[code] = mupdf.pdf_to_name(item)
            code += 1
    text = _text_of_codes(names, widths)
    if text:
        lines = "".join(f"<{code:02x}> <{value.encode('utf-16-be').hex()}>\n" for code, value in text.items())
        xref = doc.get_new_xref()
        doc.update_object(xref, "<<>>")
        doc.update_stream(xref, f"begincmap 1 begincodespacerange <00> <ff> endcodespacerange\n{len(text)} beginbfchar\n{lines}endbfchar endcmap".encode())
        mupdf.pdf_dict_puts(sized, "ToUnicode", mupdf.pdf_new_indirect(pdf, xref, 0))
    return mupdf.pdf_add_object(pdf, sized)


def _text_of_codes(names, widths):
    """The text of each glyph, if dvips named all glyphs of a font after their codes."""
    letters = string.digits + string.ascii_uppercase
    if not all(0 <= code < 256 and name in (chr(code), f"n{code:02x}", letters[10 + code // 36] + letters[code % 36]) for code, name in names.items()):
        return {}
    # Neither a typewriter font nor one for formulas, which has no comma and no full stop at their usual places.
    is_text = 0 < widths.get(ord("i"), 0) < widths.get(ord("m"), 0) and names.keys() & {ord(","), ord(".")}
    special = _TEX_TEXT if is_text else {}
    return {code: special.get(code, chr(code)) for code in names if code > 32 or code in special}
