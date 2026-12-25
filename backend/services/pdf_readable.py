"""Let MuPDF read the printed letters of a page, as pdf.js does.

LaTeX packages for accessible papers store the source of each formula as the text to copy, which MuPDF spreads over
the letters: "\\m ath c al {G}".

Acrobat Distiller and Ghostscript made pictures of the letters of old LaTeX papers: a font has the size 1 and letters
40 units high. MuPDF compares the gaps between letters with the size, so every piece of a word became a line. The
glyphs are named after their codes. MuPDF took the name "1" for the character number 1, and Ghostscript the name "CR",
which is a "c", for the end of a line.

macOS empties the table that tells the characters of a Chinese, Japanese or Korean font when it saves a file again.

The fonts of TeX for sums, integrals and tall brackets seldom tell their characters. MuPDF read none of them, or "X" for a sum.

The equation font of Hangul (HWP), the Symbol font of Windows and the Latin fonts of Founder, which Chinese journals are
set with, tell private codes instead of characters.
"""
from __future__ import annotations

import re
import string
from collections import Counter, defaultdict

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

_NAMED_RE = re.compile(rb"beginbf(?:char|range)\s*<")  # a table that tells at least one character
_LATIN = 230  # The collections of Adobe begin with the Latin letters.
# About a third of a text consists of these characters.
_FREQUENT = {
    "Japan1": "のにはをたがでてとしいるなす、。",
    "GB1": "的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多"
           "经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日，。、",
    "CNS1": "的一是不了在人有我他這個們中來上大為和國地到以說時要就出會可也你對生能而子那得於著下自之年過發後作裡用道行所然家種事成方多"
            "經麼去法學如都同現當沒動面起看定天分還進好小部其些主樣理心她本前開但因只從想實日，。、",
    "Korea1": "이다는을의에가한고하지로은를사기도어대자서인나아일리시수해제",
}

# {a part of the name of a font: {private code: character}}. The bar of a fraction or a root is no character.
_PRIVATE_CODES = {name: {first + at: char for first, chars in parts.items() for at, char in enumerate(chars)} for name, parts in {
    "hwpeq": {
        0xe000: string.ascii_uppercase + string.ascii_lowercase + "1234567890", 0xe043: "*()−=+[]{}|;:", 0xe052: ",./<>", 0xe05b: "∫√",
        0xe063: "ˆ", 0xe067: "∑∏", 0xe06d: " →", 0xe078: "⎧⎨⎩⎪⎛⎜⎝⎞⎟⎠", 0xe085: "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρστυφχψω",
        0xe0e5: string.ascii_lowercase, 0xe100: "⎡|⎤⎣⎦⎥"},
    "symbol": {
        0xf020: " !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_", 0xf061: "αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼",
        0xf0a0: "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…", 0xf0bf: "↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪",
        0xf0f1: "〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭"},
    **dict.fromkeys(("e-bz", "e-bx", "e-hz", "e-fz"), {0xe011: "-", 0xe539: "Ł", 0xe545: "á"}), "o3-pk": {0xe5f8: "®"},
}.items()}


# The same for fonts of signs whose codes mean the same in every file. TeX has each bracket and each sum in several sizes.
_TEX_SIGNS = {
    0x00: "()[]⌊⌋⌈⌉{}⟨⟩|‖/\\", 0x10: "()()[]⌊⌋⌈⌉{}⟨⟩/\\", 0x20: "()[]⌊⌋⌈⌉{}⟨⟩/\\/\\", 0x30: "⎛⎞⎡⎤⎣⎦⎢⎥⎧⎫⎩⎭⎨⎬⎪⏐⎝⎠⎜⎟⟨⟩⊔⊔∮∮⊙⊙⊕⊕⊗⊗",
    0x50: "∑∏∫⋃⋂⨄⋀⋁∑∏∫⋃⋂⨄⋀⋁∐∐ˆˆˆ˜˜˜[]⌊⌋⌈⌉{}√√√√√⎸⎾‖↑↓⏞⏞⏟⏟⇑⇓"}
_SIGN_CODES = {name: {first + at: char for first, chars in parts.items() for at, char in enumerate(chars)} for name, parts in {
    "cmex": _TEX_SIGNS, "blex": _TEX_SIGNS, "txex": _TEX_SIGNS, "bbding": {0x21: "✓✓✗✗✗"},
    "dingbats": {0x33: "✓✔✕✖✗✘", 0xac: "①②③④⑤⑥⑦⑧⑨⑩❶❷❸❹❺❻❼❽❾❿"}}.items()}


def readable(page):
    """Repair the text of a page. This changes the opened document only, not the file."""
    name_characters(page)
    _name_signs(page)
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


def name_characters(page):
    """Tell the characters of fonts that do not tell them: letters with private codes, and those that have a number in a
    character collection of Adobe.

    Returns whether the page has such a font. pdf.js cannot read it."""
    mupdf, doc, pdf, fonts = fitz.mupdf, page.parent, page._pdf_page().doc(), _nameless_fonts(page)
    private = _name_private_codes(page)
    if all(collection for _, _, collection in fonts):
        return private or bool(fonts)
    codes, collection = defaultdict(Counter), None
    nearest = sorted(range(len(doc)), key=lambda number: abs(number - page.number))[:20]
    while nearest and not collection and sum(map(Counter.total, codes.values())) < 2000:
        near = doc[nearest.pop(0)]
        around = _nameless_fonts(near)
        collection = next((known for _, _, known in around if known), None)
        names = {name for name, _, known in around if not known}
        for block in near.get_text("dict", flags=fitz.TEXT_CID_FOR_UNKNOWN_UNICODE)["blocks"] if names else ():
            for span in (span for line in block["lines"] for span in line["spans"] if span["font"] in names):
                codes[span["font"]].update(map(ord, span["text"]))
    collection = collection or _collection(sum(codes.values(), Counter()))
    # A Latin font has numbers of its own, which are small.
    own = {name for name, count in codes.items() if sum(n for code, n in count.items() if code > _LATIN) > count.total() / 5}
    for name, font, known in fonts if collection else ():
        if name in own and not known:
            system = mupdf.pdf_new_dict(pdf, 3)
            mupdf.pdf_dict_puts(system, "Registry", mupdf.pdf_new_text_string("Adobe"))
            mupdf.pdf_dict_puts(system, "Ordering", mupdf.pdf_new_text_string(collection))
            mupdf.pdf_dict_puts(system, "Supplement", mupdf.pdf_new_int(0))
            mupdf.pdf_dict_puts(_letters(font), "CIDSystemInfo", system)
            mupdf.pdf_dict_dels(font, "ToUnicode")
            mupdf.pdf_dict_puts(font, "Collection", mupdf.pdf_new_name(collection))
            fitz.TOOLS.store_shrink(100)  # MuPDF keeps the fonts that it has read.
    return private or any(known for _, _, known in _nameless_fonts(page))


def _tell(doc, table, chars, digits=4):
    """Add {letter: character} to a table of characters. An entry replaces an earlier one of the same letter."""
    entries = "".join(f"<{letter:0{digits}x}><{ord(char):04x}>" for letter, char in chars.items())
    doc.update_stream(table, doc.xref_stream(table).replace(b"endcmap", f"{len(chars)} beginbfchar {entries} endbfchar endcmap".encode()))
    fitz.TOOLS.store_shrink(100)  # MuPDF keeps the fonts that it has read.


def _name_signs(page):
    """Tell the characters of the fonts for signs. They have names of their own, which MuPDF does not know."""
    doc = page.parent
    if not hasattr(doc, "_sign_fonts"):
        doc._sign_fonts = set()
    for xref, _, kind, name, *_ in page.get_fonts():
        chars = next((chars for part, chars in _SIGN_CODES.items() if part in name.lower()), None)
        if not chars or kind != "Type1" or xref in doc._sign_fonts:
            continue
        doc._sign_fonts.add(xref)
        kind, table = doc.xref_get_key(xref, "ToUnicode")
        table = int(table.split()[0]) if kind == "xref" else 0
        if not table:
            table = doc.get_new_xref()
            doc.update_object(table, "<<>>")
            doc.update_stream(table, b"begincmap 1 begincodespacerange <00> <ff> endcodespacerange endcmap")
            doc.xref_set_key(xref, "ToUnicode", f"{table} 0 R")
        _tell(doc, table, chars, 2)


def _name_private_codes(page):
    """Returns whether the page has a font with private codes that are known."""
    mupdf, doc, pdf, fonts = fitz.mupdf, page.parent, page._pdf_page().doc(), page.get_fonts()
    if not hasattr(doc, "_private_fonts"):
        doc._private_fonts = {}
    for xref, _, _, name, *_ in fonts:
        chars = next((chars for part, chars in _PRIVATE_CODES.items() if part in name.lower()), None)
        table = mupdf.pdf_dict_gets(mupdf.pdf_new_indirect(pdf, xref, 0), "ToUnicode")
        if chars and xref not in doc._private_fonts and mupdf.pdf_is_stream(table):
            codes, table = mupdf.pdf_load_embedded_cmap(pdf, table), mupdf.pdf_to_num(table)
            found = {letter: chars[code] for letter in range(0x10000) if (code := mupdf.pdf_lookup_cmap(codes, letter)) in chars}
            _tell(doc, table, found)
            doc._private_fonts[xref] = bool(found)
    return any(doc._private_fonts.get(font[0]) for font in fonts)


def _letters(font):
    return fitz.mupdf.pdf_array_get(fitz.mupdf.pdf_dict_gets(font, "DescendantFonts"), 0)


def _nameless_fonts(page):
    """(name, font, collection) of the fonts that number their letters without telling the characters.

    The collection is None until it is found."""
    mupdf, doc, pdf, fonts = fitz.mupdf, page.parent, page._pdf_page().doc(), []
    for xref, _, kind, name, *_ in page.get_fonts():
        if kind != "Type0":
            continue
        font = mupdf.pdf_new_indirect(pdf, xref, 0)
        found, table = (mupdf.pdf_dict_gets(font, key) for key in ("Collection", "ToUnicode"))
        ordering = mupdf.pdf_to_text_string(mupdf.pdf_dict_gets(mupdf.pdf_dict_gets(_letters(font), "CIDSystemInfo"), "Ordering"))
        if mupdf.pdf_is_name(found) or ordering not in _FREQUENT and not (
                mupdf.pdf_is_stream(table) and _NAMED_RE.search(doc.xref_stream(mupdf.pdf_to_num(table)) or b"")):
            fonts.append((re.sub(r"^.{6}\+", "", name), font, mupdf.pdf_to_name(found) or None))
    return fonts


def _collection(codes):
    """The character collection by which letters with these numbers make a text."""
    def frequent(name):
        characters = fitz.mupdf.pdf_load_system_cmap(f"Adobe-{name}-UCS2")
        return sum(n for code, n in codes.items() if chr(max(0, fitz.mupdf.pdf_lookup_cmap(characters, code))) in _FREQUENT[name])

    best = max(_FREQUENT, key=frequent)
    return best if frequent(best) >= max(20, sum(n for code, n in codes.items() if code > _LATIN) / 5) else None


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
