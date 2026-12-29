"""Conservative, parser-independent reading order and source provenance.

Coordinates are unrotated PyMuPDF points, relative to the visible page top left.
Never manufacture a source position when exact normalized text cannot be found.
"""
from __future__ import annotations

import copy
import difflib
import hashlib
import itertools
import json
import math
import re
import unicodedata
from collections import Counter

from services.pdf_korean import read_text, word_ends
from services.pdf_paragraphs import CUT_WORD, _quantile, flow_text, is_mark, is_open, is_words, join_lines, line_break, starts_anew
from services.pdf_readable import name_characters, readable

RULE_VERSION = "2"
DIRECTIONS = {"ltr", "rtl", "vertical-rl", "vertical-lr"}
SEPARATE = {"figure", "table", "equation", "caption", "footnote", "header", "footer", "page_number", "label"}


_ASCII_FORMS = {code: unicodedata.normalize("NFKC", chr(code)).upper() for code in range(0x2160, 0x2180)}
_ASCII_FORMS |= {0xFF01 + i: 0x21 + i for i in range(94)}


def ascii_forms(text):
    """Write the full-width characters of Chinese and Japanese papers, "表１", as "表1", and the single-character
    Roman numerals of Korean theses, "표 Ⅳ-1", as "표 IV-1"."""
    return text.translate(_ASCII_FORMS)


def normalized(text):
    chars, offsets = [], []
    for i, char in enumerate(text):
        for c in unicodedata.normalize("NFKC", char).casefold():
            if c.isalnum() or unicodedata.category(c).startswith("M"):
                chars.append(c)
                offsets.append(i)
    return "".join(chars), offsets


def valid_bbox(box):
    return (isinstance(box, (list, tuple)) and len(box) == 4
            and all(isinstance(v, (int, float)) and math.isfinite(v) for v in box)
            and box[2] > box[0] and box[3] > box[1])


def _oversized(span):
    """TeX's symbol fonts declare up to three lines below the baseline for every glyph."""
    return span.get("ascender", 0) - span.get("descender", 0) > 1.5


def _glyph_key(font, origin):
    return font, round(origin[0], 1), round(origin[1], 1)


def _drawn_heights(page):
    """Top and bottom of the drawn shape of each glyph in an oversized font."""
    if hasattr(page, "_drawn_heights"):
        return page._drawn_heights
    import fitz
    mupdf = fitz.mupdf
    files = {}
    for xref, _, _, name, *_ in page.get_fonts(full=True):
        files.setdefault(name.split("+")[-1], set()).add(xref)
    fonts, shapes, heights = {}, {}, {}
    for span in page.get_texttrace():
        name, size = span["font"], span["size"]
        if not _oversized(span):
            continue
        if name not in fonts:
            fonts[name] = None
            try:
                # Two subsets of a font (one from an embedded figure) number their glyphs differently.
                data = page.parent.extract_font(min(files[name]))[3] if len(files.get(name, ())) == 1 else None
                fonts[name] = fitz.Font(fontbuffer=data) if data else None
            except Exception:
                pass  # a font file MuPDF cannot open on its own
        if fonts[name] is None:
            continue
        for _, glyph, origin, _ in span["chars"]:
            if (name, glyph) not in shapes:
                path = mupdf.fz_outline_glyph(fonts[name].this, glyph, mupdf.FzMatrix(1, 0, 0, 1, 0, 0))
                shapes[name, glyph] = path.m_internal and mupdf.ll_fz_bound_path(
                    path.m_internal, None, mupdf.ll_fz_make_matrix(1, 0, 0, 1, 0, 0))
            shape = shapes[name, glyph]
            # A minus sign or a dot keeps the height of a normal line.
            if shape and shape.y1 - shape.y0 >= .5:
                heights[_glyph_key(name, origin)] = origin[1] - shape.y1 * size, origin[1] - shape.y0 * size
    page._drawn_heights = heights
    return heights


def printed_height(span, origin, heights):
    """Top and bottom of a glyph in an oversized font."""
    base, size = origin[1], span["size"]
    return heights.get(_glyph_key(span["font"], origin), (base - .75 * size, base + .25 * size))


def native_blocks(page, raw=None, formulas=()):
    raw = raw or read_text(page, "rawdict", flags=0)
    if formulas:
        from services.pdf_parser import _formulas_apart
        raw["blocks"] = _formulas_apart(raw["blocks"], formulas)
    raw["blocks"] = join_lines(raw["blocks"])
    # Some producers put multiple columns into one PDF text block. Separate
    # disconnected horizontal line intervals before assigning stable IDs.
    expanded = []
    for block in raw.get("blocks", []):
        lines = block.get("lines", [])
        if not lines:
            continue
        if block.get("role") == "equation":
            expanded.append(block)
            continue
        components = []
        for line in sorted(lines, key=lambda item: item["bbox"][0]):
            if components and line["bbox"][0] <= max(l["bbox"][2] for l in components[-1]) + 3:
                components[-1].append(line)
            else:
                components.append([line])
        for group in components:
            # The lines of one column keep their order, as in the text of the page.
            expanded.append({**block, "lines": lines if len(components) == 1 else
                             sorted(group, key=lambda line: (line["bbox"][1], line["bbox"][0])),
                             "bbox": [min(l["bbox"][0] for l in group), min(l["bbox"][1] for l in group),
                                      max(l["bbox"][2] for l in group), max(l["bbox"][3] for l in group)]})
    raw["blocks"] = expanded
    result, heights = [], None
    for block in raw.get("blocks", []):
        if not block.get("lines"):
            continue
        text, chars, lines = "", [], []
        for index, line in enumerate(block["lines"]):
            start = len(text)
            for span in line.get("spans", []):
                oversized = _oversized(span) and line.get("dir", [1, 0])[0] > .99
                if oversized and heights is None:
                    heights = _drawn_heights(page) if page else {}
                # OCR DICT output supplies span geometry only. Keep the complete
                # span box; do not interpolate fictional glyph positions.
                for char in span.get("chars", [{"c": span.get("text", ""), "bbox": span["bbox"]}]):
                    value, box = char["c"], list(char["bbox"])
                    if oversized and "origin" in char:
                        box[1], box[3] = printed_height(span, char["origin"], heights)
                    # A ligature glyph ("fi") yields a zero-width trailing letter; the
                    # letter is drawn by the preceding glyph, so it shares that box.
                    if not valid_bbox(box) and text and chars and chars[-1]:
                        box = chars[-1]
                    chars.extend([box] * len(value))
                    text += value
            lines.append({"start": start, "end": len(text), "bbox": list(line["bbox"]),
                          "wmode": line.get("wmode", 0), "dir": line.get("dir", [1, 0]),
                          "font_size": max((span.get("size", 0) for span in line.get("spans", [])), default=0)})
            space = line_break(line, block["lines"][index + 1]) if index + 1 < len(block["lines"]) else "\n"
            text += space
            chars.extend([None] * len(space))
        result.append({"text": text.rstrip(), "bbox": list(block["bbox"]),
                       "source_chars": chars[:len(text.rstrip())], "lines": lines})
    return result


def _turned(block):
    return any(abs(line.get("dir", [1, 0])[1]) > .5 or line.get("wmode") == 1 for line in block.get("lines", []))


def _direction(block):
    explicit = block.get("writing_direction")
    if explicit in DIRECTIONS:
        return explicit, False
    lines = block.get("lines", [])
    if any(line.get("wmode") == 1 for line in lines):
        # PDF wmode specifies vertical glyph advance, not column progression.
        return "vertical-rl", True
    if _turned(block):
        return "ltr", True
    classes = [unicodedata.bidirectional(c) for c in block.get("text", "")]
    rtl, ltr = sum(c in {"R", "AL"} for c in classes), classes.count("L")
    return ("rtl" if rtl > ltr else "ltr"), bool(rtl and ltr and min(rtl, ltr) / max(rtl, ltr) > .4)


# A page number at either end of a line, also behind the number of its chapter ("2-21"), but not a section such as "3.1".
_END_NUMBER_RE = (r"^[\s|·•\[-]*(?:\d{{1,4}}[:\-–])?({0})(?![.,]?\d)"
                  r"|(?<!\d)(?<!\d[.,])(?:\d{{1,4}}[:\-–])?({0})[\s|·•\]-]*$")


def _end_numbers(text):
    return {int(first or last) for first, last in re.findall(_END_NUMBER_RE.format(r"\d{1,4}"), text)}


def _without_number(text, number):
    """The letters of a line, without the page number."""
    if number is not None:
        text = re.sub(_END_NUMBER_RE.format(number), "", text, count=1)
    return re.sub(r"[\W_]+", "", text).casefold()


def _edge_rows(page):
    """The three outermost rows of text at the top of a page and the three at its bottom, each from the edge inwards.

    A row is (height in steps of 4 pt from that edge, inner end, texts that are printed apart from each other)."""
    height = (page.rect * page.derotation_matrix).height
    lines = sorted((sum(line["bbox"][1::2]) / 2, line["bbox"], text)
                   for block in page.get_text("dict", flags=0)["blocks"] for line in block["lines"] if line["dir"][0] > .99
                   for text in [unicodedata.normalize("NFKC", "".join(span["text"] for span in line["spans"]))]
                   if re.search(r"[^\W_]", text))
    rows = []
    for middle, box, text in lines:
        if not rows or middle - rows[-1][0] > 3:
            rows.append((middle, []))
        rows[-1][1].append((box, text))

    def texts(row):
        result, right = [], -math.inf
        for box, text in sorted(row, key=lambda part: part[0][0]):
            if -1 < box[0] - right < 3:  # a number of which each digit is a line of its own
                result[-1] += text
            else:
                result.append(text)
            right = box[2]
        return result

    return ([(round(middle / 4), max(box[3] for box, _ in row), texts(row)) for middle, row in rows[:3]],
            [(round((middle - height) / 4), min(box[1] for box, _ in row), texts(row)) for middle, row in rows[:-4:-1]])


def _running_heads(doc, pages):
    """For each page its printed number, the end of its running head and the start of its running foot.

    A running head stands at the same height on several pages. It repeats its text or holds the page
    number, which grows with the pages. At the height of body text most lines do neither."""
    rows = {page["page_num"]: _edge_rows(readable(doc[page["page_num"] - 1])) for page in pages}
    texts = [(n, height, text) for n, sides in rows.items() for side in sides for height, _, row in side for text in row]

    def count(cells):
        """How often a value is found at a height, give or take a step."""
        found = Counter(cells)
        return lambda value, height: sum(found[value, height + step] for step in (-1, 0, 1))

    ahead = {n: set() for n in rows}
    for n, height, text in texts:
        ahead[n].update((number - n, height) for number in _end_numbers(text) if number)

    def printed_number(n):
        """How far the numbers are ahead of the pages shows on the pages around, best on the nearest."""
        around = [m for m in range(n - 5, n + 6) if m in ahead]
        pages_ahead = count(cell for m in around for cell in ahead[m])
        _, _, offset = min(((abs(m - n), -pages_ahead(*cell), cell[0]) for m in around for cell in ahead[m]
                            if pages_ahead(*cell) >= max(2, len(around) * .3)), default=(0, 0, -n))
        return max(n + offset, 0) or None

    numbers = {n: printed_number(n) for n in rows}
    pages_with = count((text, height) for _, height, text in {(n, height, _without_number(text, numbers[n])) for n, height, text in texts})

    def repeats(n, height, text):
        letters = _without_number(text, numbers[n])
        return numbers[n] in _end_numbers(text) or len(letters) > 1 and pages_with(letters, height) > 1

    printed = count((None, height) for _, height, _ in texts)
    repeated = count((None, height) for n, height, text in texts if repeats(n, height, text))

    def is_head(n, height, row):
        if repeated(None, height) * 2 <= printed(None, height):
            return False
        # Several slides in a row can have the same title.
        slide = doc[n - 1].rect.width > doc[n - 1].rect.height
        return any(numbers[n] in _end_numbers(text) for text in row) or not (slide and height > 0) and all(repeats(n, height, text) for text in row)

    def ends(n, side):
        return [inner for _, inner, _ in itertools.takewhile(lambda row: is_head(n, row[0], row[2]), side)]

    return {n: (numbers[n], max([-math.inf, *ends(n, head)]), min([math.inf, *ends(n, foot)])) for n, (head, foot) in rows.items()}


def _edge_role(block, height, number, head, foot):
    """The role of a block that is a part of the running head or foot, or nothing but the page number."""
    box, text = block.get("bbox"), unicodedata.normalize("NFKC", block.get("text", ""))
    if not valid_bbox(box) or not text.strip():
        return None
    if number in _end_numbers(text) and not _without_number(text, number) and (box[3] < height * .2 or box[1] > height * .8):
        return "page_number"
    return "header" if box[3] <= head + 1 else "footer" if box[1] >= foot - 1 else None


def _role(block, height, edges=(None, -math.inf, math.inf)):
    from services.pdf_parser import _match_label_from_caption_text
    role = block.get("role") or "body"
    if role in ("body", "title", "footnote"):
        role = _edge_role(block, height, *edges) or role
    if role not in ("body", "title"):
        return role
    text = block.get("text", "").strip()
    # "Table 1 shows ..." and "표 1은 ..." are sentences, not captions.
    if _match_label_from_caption_text(text)[0]:
        return "caption"
    box = block.get("bbox")
    if edges[0] is None and valid_bbox(box) and (box[1] < height * .06 or box[3] > height * .94):
        if re.fullmatch(r"\d{1,5}", text):
            return "page_number"
    return role


def _stands_apart(block):
    """Whether a block is read after the body text. A formula belongs to the sentences around it."""
    return block.get("role") in SEPARATE and not (block["role"] == "equation" and block.get("text", "").strip())


def _gaps(blocks, axis):
    intervals = sorted((b["bbox"][axis], b["bbox"][axis + 2]) for b in blocks)
    end, gaps = intervals[0][1], []
    for start, stop in intervals[1:]:
        if start - end > 3:
            gaps.append((end, start))
        end = max(end, stop)
    return gaps


def _order(blocks, direction, region="r0"):
    """Recursive whitespace cuts: gutters before rows; spanning headings split bands."""
    if len(blocks) < 2:
        for b in blocks:
            b["region_id"] = region
        return blocks, False
    left = min(b["bbox"][0] for b in blocks)
    right = max(b["bbox"][2] for b in blocks)
    spanning = sorted([b for b in blocks if b.get("role") == "title" or b["bbox"][2] - b["bbox"][0] >= (right - left) * .8],
                      key=lambda b: b["bbox"][1])
    narrow = [b for b in blocks if b not in spanning]
    if spanning and narrow and _gaps(narrow, 0):
        ordered, pending, conflict = [], list(blocks), False
        for separator in spanning:
            before = [b for b in pending if b["bbox"][3] <= separator["bbox"][1]]
            overlapping = [b for b in pending if b is not separator and b not in before
                           and b["bbox"][1] < separator["bbox"][3]]
            if overlapping:
                return blocks, True
            part, uncertain = _order(before, direction, f"{region}.band{len(ordered)}") if before else ([], False)
            separator["region_id"] = f"{region}.separator{len(ordered)}"
            ordered.extend(part + [separator])
            conflict |= uncertain
            pending = [b for b in pending if b not in before and b is not separator]
        part, uncertain = _order(pending, direction, f"{region}.tail") if pending else ([], False)
        return ordered + part, conflict or uncertain
    for axis in (0, 1):
        gaps = _gaps(blocks, axis)
        if not gaps:
            continue
        # A horizontal split is a band boundary. Use the first one so a full
        # width heading does not force subsequent columns into row-major order.
        gap = max(gaps, key=lambda g: g[1] - g[0]) if axis == 0 else gaps[0]
        cut = sum(gap) / 2
        groups = [[b for b in blocks if b["bbox"][axis] < cut],
                  [b for b in blocks if b["bbox"][axis] >= cut]]
        if axis == 0 and _gaps(blocks, 1) and any(
                all(b.get("role") == "equation" for b in formulas) and all(len(b.get("lines", ())) == 1 for b in words)
                for words, formulas in (groups, groups[::-1])):
            continue  # "yields" at the margin between two displayed formulas is no column of its own
        if axis == 0 and direction in {"rtl", "vertical-rl"}:
            groups.reverse()
        ordered, conflict = [], False
        for index, group in enumerate(groups):
            part, uncertain = _order(group, direction, f"{region}.{index}")
            ordered.extend(part)
            conflict |= uncertain
        return ordered, conflict
    for b in blocks:
        b["region_id"] = region
    # Overlapping boxes can be a table, an article beside a sidebar, or a
    # diagram. Their relative order needs semantic evidence.
    return sorted(blocks, key=lambda b: (b["bbox"][1], b["bbox"][0])), True


def _listed_as_printed(blocks, direction):
    """Whether the parser lists the paragraphs as they are read, down one column and then down the next one.

    A label between two columns or a piece of a formula closes the gaps that `_order` cuts at. Such pieces tell nothing
    about the paragraphs, whose own places leave no doubt unless one of them is printed across another one."""
    letters = [len(normalized(b.get("text", ""))[0]) for b in blocks]
    boxes = [b["bbox"] for b, count in zip(blocks, letters) if count >= min(100, max(letters) * .1)]
    if direction not in ("ltr", "rtl") or len(boxes) > 300:  # more pieces than any page has paragraphs
        return False
    below, above = [[] for _ in boxes], [0] * len(boxes)
    for (i, a), (j, b) in itertools.permutations(enumerate(boxes), 2):
        if min(a[2], b[2]) - max(a[0], b[0]) <= .2 * min(a[2] - a[0], b[2] - b[0]):
            continue
        if min(a[3], b[3]) - max(a[1], b[1]) > .5 * min(a[3] - a[1], b[3] - b[1]):
            return False
        if a[1] + a[3] < b[1] + b[3]:
            below[i].append(j)
            above[j] += 1
    unread = set(range(len(boxes)))
    for i in range(len(boxes)):
        if i != min((j for j in unread if not above[j]), key=lambda j: (
                -boxes[j][2] if direction == "rtl" else boxes[j][0], boxes[j][1])):
            return False
        unread.remove(i)
        for j in below[i]:
            above[j] -= 1
    return True


def _match_geometry(block, streams):
    target, offsets = normalized(block.get("text", ""))
    if not target:
        return False
    box, candidates = block.get("bbox"), []
    for source, (value, owner, raw) in streams:
        start = value.find(target)
        while start >= 0:
            placed = dict(zip(offsets, owner[start:start + len(target)]))
            distance = 0
            if valid_bbox(box) and not _overlap(box, source["bbox"]):
                # A caption is printed beside the parser's box of its figure. Short text is too common to go by.
                printed = _union([raw[r][1] for r in placed.values()])
                distance = max(box[0] - printed[2], printed[0] - box[2], box[1] - printed[3], printed[1] - box[3], 1)
            if not distance or len(target) >= 12:
                candidates.append((distance, source, placed, raw))
            start = value.find(target, start + 1)
    # Restrict repeated phrases by the parser's actual source rectangle.
    nearest = min((c[0] for c in candidates), default=0)
    candidates = [c for c in candidates if c[0] == nearest]
    if len(candidates) != 1:
        return False
    _, source, placed, raw = candidates[0]
    chars = _fill_gaps(block["text"], placed, raw)
    block["source_chars"] = chars
    block["lines"] = source["lines"]
    if source.get("role") and block.get("role", "body") == "body":
        block["role"] = source["role"]
    if source.get("group_id"):
        block.setdefault("group_id", source["group_id"])
    block["source_bbox"] = source["bbox"]
    if not valid_bbox(box):
        # The source block may also hold neighbouring paragraphs; use only matched glyphs.
        block["bbox"] = _union([chars[i] for i in offsets])
    return True


def _overlap(a, b):
    return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])


def _union(boxes):
    return [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]


# Parser text without a one-to-one glyph: LaTeX (MinerU), HTML scripts, and control or
# replacement characters a parser emits for glyphs it could not decode (MinerU "\x0f" for ϵ).
_MATH = re.compile(r"\$\$.*?\$\$|\$[^$]+\$|<(su[bp])>.*?</\1>|[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]", re.S)


# LaTeX that prints no glyph of its own.
_NO_GLYPH = re.compile(r"</?su[bp]>|\\(?:left|right|math[a-z]+|boldsymbol|operatorname|text[a-z]*|[dt]?frac"
                       r"|q?quad|tag|begin|end)\b|[\s{}$^_&\ue000]")


# MinerU's number of a displayed formula.
EQUATION_TAG_RE = re.compile(r"\\tag\s*\*?\s*\{([^{}]*)\}")


def _same_row(box, other):
    shared = min(box[3], other[3]) - max(box[1], other[1])
    return shared > .3 * min(box[3] - box[1], other[3] - other[1])


def _reads_after(box, other, sign=1):
    """Whether `box` is right of `other` on its row or on a lower row (sign -1: left of or above it)."""
    axis = 0 if _same_row(box, other) else 1
    return sign * (box[axis] + box[axis + 2] - other[axis] - other[axis + 2]) >= 0


def _fill_gaps(text, placed, raw, math=frozenset(), inside=lambda r: False):
    """One box per character, starting from the characters in `placed`, whose glyph number is known.

    Whatever the parser made of them, the glyphs printed between two placed characters belong to
    the text between them: punctuation, a formula, a letter it misread, or a hyphen it removed at
    a line end. `math` holds the offsets inside formulas. `inside` tells whether a glyph lies in
    the parser box; math drawn elsewhere in the content stream and formulas at either end of the
    block are looked up there. Text that the page does not print keeps None."""
    chars = [None] * len(text)
    for offset, r in placed.items():
        chars[offset] = raw[r][1]
    used, order, own = set(placed.values()), sorted(placed), None
    for left, right in zip([None, *order], [*order, None]):
        gap = list(range(0 if left is None else left + 1, len(text) if right is None else right))
        a, b = placed.get(left), placed.get(right)
        if not gap and (a is None or b is None or b == a + 1):
            continue
        both = a is not None and b is not None

        # The PDF often prints exactly the same characters here, except for spaces at a line break.
        if both:
            found = range(a + 1, b)
        elif a is not None:
            found = range(a + 1, min(len(raw), a + 1 + len(gap)))
        else:
            found = range(max(0, b - len(gap)), b) if b is not None else ()
        if not any(raw[r][0].isspace() for r in found):
            gap = [o for o in gap if not text[o].isspace()]
            if a is not None and b is None:
                found = found[:len(gap)]
            elif b is not None and a is None:
                found = found[len(found) - len(gap):]
        if gap and len(gap) == len(found) and all(text[o] == raw[r][0] for o, r in zip(gap, found)):
            for offset, r in zip(gap, found):
                chars[offset] = raw[r][1]
            used.update(found)
            continue

        def between(numbers):
            before, after = raw[a][1] if a is not None else None, raw[b][1] if b is not None else None
            if both and not _same_row(after, before) and after[1] < before[1]:  # the next column
                return [r for r in numbers if r not in used and (
                    _same_row(raw[r][1], before) and _reads_after(raw[r][1], before)
                    or _same_row(raw[r][1], after) and _reads_after(raw[r][1], after, -1))]
            return [r for r in numbers if r not in used
                    and (before is None or _reads_after(raw[r][1], before))
                    and (after is None or _reads_after(raw[r][1], after, -1))]

        formula, limit = any(o in math for o in gap), 2 * len(gap) + 16
        if own is None and (formula or not both):
            own = [r for r in range(len(raw)) if inside(r)]
        end = a if a is not None else b
        if both:
            found = between(range(a + 1, b)) if a < b <= a + 1 + limit else []
            if not found and formula:
                found = between(own)
        else:
            found = between(own if end is None or inside(end) else
                            [r for r in range(len(raw)) if raw[r][2] == raw[end][2]])
            size = len(re.sub(r"\\[A-Za-z]+", "x", _NO_GLYPH.sub("", "".join(text[o] for o in gap))))
            if end is not None and (not inside(end) or len(found) > 2 * size + 4):
                # Outside the parser box, or if that reaches into another line, only the length
                # of the text tells where the block ends.
                found = [r for r in found if not raw[r][0].isspace()]
                found = found[:size] if b is None else found[len(found) - size:]

        # Equal characters next to a placed one are certain.
        while gap and found and a is not None and gap[0] not in math and text[gap[0]] == raw[found[0]][0]:
            used.add(found[0])
            chars[gap.pop(0)] = raw[found.pop(0)][1]
        while gap and found and b is not None and gap[-1] not in math and text[gap[-1]] == raw[found[-1]][0]:
            used.add(found[-1])
            chars[gap.pop()] = raw[found.pop()][1]

        letters = len(normalized("".join(text[o] for o in gap if o not in math))[0])
        if not gap:
            for r in found if both or len(found) <= 2 else ():
                for offset in (left, right):
                    if offset is not None and _same_row(raw[r][1], chars[offset]):
                        chars[offset] = _union([chars[offset], raw[r][1]])
                        used.add(r)
                        break
        elif found and (formula and letters <= 2 or both and letters <= 3 * len(found) and (formula or len(found) <= limit)):
            for j, offset in enumerate(gap):
                first = j * len(found) // len(gap)
                part = [raw[r][1] for r in found[first:max(first + 1, (j + 1) * len(found) // len(gap))]]
                chars[offset] = _union([box for box in part if _same_row(box, part[0])])
            used.update(found)
        elif not found and end is not None and letters <= 2:
            # The parser invented a symbol or a letter; it shares its neighbour's box.
            for offset in gap:
                chars[offset] = chars[left if left is not None else right]
    return chars


def _glyph_stream(native):
    """Page glyphs in native order as (character, box, block), and the normalized letters that index them."""
    raw, value, owner = [], [], []
    for number, source in enumerate(native):
        index = {}
        for position, (char, box) in enumerate(zip(source["text"], source["source_chars"])):
            if box:
                index[position] = len(raw)
                raw.append((char, box, number))
        letters, positions = normalized(source["text"])
        for letter, position in zip(letters, positions):
            if position in index:
                value.append(letter)
                owner.append(index[position])
    return "".join(value), owner, raw


def _row_stream(native, block):
    """The same for one block, row by row as it is printed. The PDF may hold a table column by column, and the
    tall brackets of a formula before or after everything between them."""
    rows = []
    for item in sorted(_glyph_stream(native)[2], key=lambda item: item[1][1] + item[1][3]):
        box = item[1]
        if _overlap(box, block):
            if rows and _same_row(rows[-1][0][1], box):
                rows[-1].append(item)
            else:
                rows.append([item])
    raw = [item for row in rows for item in sorted(row, key=lambda item: item[1][0])]
    letters = [(letter, index) for index, (char, *_) in enumerate(raw) for letter in normalized(char)[0]]
    return "".join(letter for letter, _ in letters), [index for _, index in letters], raw


def _printed_number(tag, box, raw):
    """The glyphs of the "(1)" that a formula with "\\tag{1}" has beside it, often outside its parser box."""
    number, found = "(" + re.sub(r"[\s()]", "", tag.group(1)) + ")", []
    for match in re.finditer(re.escape(number), "".join(char for char, *_ in raw)):
        first, last = raw[match.start()][1], raw[match.end() - 1][1]
        before = next((raw[r][1] for r in range(match.start() - 1, -1, -1) if not raw[r][0].isspace()), None)
        # In "f(1)" and "as in (1)" something stands close in front of it.
        apart = before is None or not _same_row(before, first) or not -1 <= first[0] - before[2] < (first[3] - first[1]) / 2
        if apart and _same_row(first, box):
            found.append((max(first[0] - box[2], box[0] - last[2], 0), range(*match.span())))
    return min(found, key=lambda item: item[0])[1] if found else ()


def _match_pieces(block, stream):
    """Map parser text that is not a verbatim substring of one PDF text block.

    Literal text must equal the PDF letters. It starts inside the parser box and continues close
    behind the previous piece. Text outside its box, such as a paragraph continuing in the next
    column or a caption beside its figure box, is placed only at a unique occurrence of at least
    12 normalized characters. `_fill_gaps` then gives LaTeX, <sup>/<sub> spans and misread letters
    the real glyphs between their placed neighbours. Text that cannot be placed stays without
    geometry and makes the block unresolved, but the rest keeps its glyphs, so its other sentences
    still map.
    """
    text, box = block.get("text", ""), block.get("bbox")
    value, owner, raw = stream
    tag = EQUATION_TAG_RE.search(text)
    number = _printed_number(tag, box, raw) if tag and valid_bbox(box) else ()
    if number:
        text = text[:tag.start()] + text[tag.end():]

    def inside(r):
        b = raw[r][1]
        x, y = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        return r not in number and valid_bbox(box) and box[0] - 2 <= x <= box[2] + 2 and box[1] - 2 <= y <= box[3] + 2

    def unique(probe, keep, times=1):
        hits, start = [], value.find(probe)
        while start >= 0 and len(hits) <= times:
            if keep(start):
                hits.append(start)
            start = value.find(probe, start + 1)
        return hits[0] if len(hits) in (1, times) else -1

    pieces, last = [], 0
    for match in [*_MATH.finditer(text), None]:
        start, end = (match.start(), match.end()) if match else (len(text), len(text))
        letters, offsets = normalized(text[last:start])
        if letters:
            pieces.append(("text", letters, [last + o for o in offsets]))
        letters, offsets = normalized(text[start:end])
        if letters and pieces and pieces[-1][0] == "math":
            pieces[-1][2].extend(start + o for o in offsets)
        elif letters:
            pieces.append(("math", None, [start + o for o in offsets]))
        last = end
    if not pieces:
        return False
    if any(kind == "math" for kind, _, _ in pieces):
        # One or two letters between formulas ("$x$ d$\epsilon$", "$a$ is $b$") are no
        # anchor: they also occur inside the formulas. Treat them as part of the gap.
        folded = []
        for kind, letters, offsets in pieces:
            if kind == "text" and len(letters) < 3:
                kind, letters = "math", None
            if kind == "math" and folded and folded[-1][0] == "math":
                folded[-1][2].extend(offsets)
            else:
                folded.append((kind, letters, list(offsets)))
        pieces = folded

    glyph, prev, gap = {}, None, 8
    for kind, letters, offsets in pieces:
        if kind == "math":
            gap = len(offsets) + 8
            continue
        i = 0
        while i < len(letters):
            # PDFs may draw math glyphs inside a phrase ("requires <log p> estimation"),
            # so a shorter opening still anchors the literal; the rest resumes below.
            for size in sorted({min(size, len(letters) - i) for size in (24, 12, 6, 3)}, reverse=True):
                probe, p = letters[i:i + size], -1
                if prev is not None and i == 0:
                    p = value.find(probe, prev + 1, prev + 1 + gap + size)
                elif prev is None:
                    # Letters that the text itself repeats open it where they are printed first.
                    p = unique(probe, lambda q: inside(owner[q]), normalized(text)[0].count(probe))
                if p < 0 and size >= 12:
                    p = unique(probe, lambda q: True)
                if p >= 0:
                    break
            if p < 0:
                # Resume at the next letters printed close by, or at the next unique 12-letter
                # run; the skipped letters stay unplaced.
                for j in range(i + 1, len(letters) - 2):
                    if prev is not None and j - i <= 24:
                        probe = letters[j:j + 6]
                        p = value.find(probe, prev + 1, prev + 1 + j - i + gap + len(probe))
                    if p < 0 and len(letters) - j >= 12:
                        p = unique(letters[j:j + 12], lambda q: True)
                    if p >= 0:
                        i = j
                        break
                else:
                    break
            n = 0
            while i + n < len(letters) and p + n < len(value) and letters[i + n] == value[p + n]:
                glyph[offsets[i + n]] = p + n
                n += 1
            i, prev = i + n, p + n - 1
        gap = 8

    math = {offset for match in _MATH.finditer(text) for offset in range(*match.span())}
    chars = _fill_gaps(text, {offset: owner[g] for offset, g in glyph.items()}, raw, math, inside)
    if not any(chars):
        return False
    if number:
        chars[tag.start():tag.start()] = [_union([raw[r][1] for r in number])] * len(tag.group())
    block["source_chars"] = chars
    block["lines"] = []
    block["source_bbox"] = _union([c for c in chars if c])
    if not valid_bbox(box):
        block["bbox"] = block["source_bbox"]
    return all(chars[offset] is not None for offset in normalized(block["text"])[1])


def _match_signs(block, raw):
    """Map a block without any letter, such as "= ×" in a figure, to the same signs printed inside its box."""
    text = block["text"]
    signs, printed = [i for i, char in enumerate(text) if not char.isspace()], [g for g in raw if not g[0].isspace()]
    if normalized(text)[0] or [text[i] for i in signs] != [char for char, *_ in printed]:
        return False
    boxes = dict(zip(signs, (box for _, box, _ in printed)))
    block["source_chars"] = [boxes.get(i) for i in range(len(text))]
    block["lines"] = []
    return True


_WIDE_RE = re.compile("[\u3040-\u30ff\u3400-\u9fff]")
_ACCENT_RE = re.compile("[\xa8\xaf\xb4\xb8\u02b0-\u036f]")  # printed apart from its letter
_WORD_END_RE = re.compile(r"[^\W\u3040-\u30ff\u3400-\u9fff]*[^\w\s(\[{「『（［【〈《“‘]*")


def _narrow(text):
    """Letters and digits in the form a model writes them in, not as wide as a Chinese character."""
    return "".join(unicodedata.normalize("NFKC", c) if c.isalnum() else c for c in text)


def _with_printed_letters(text, printed):
    """The text of a model with the letters it lost or misread, and with the spaces it left out between words."""
    letters, offsets = normalized(text)
    others, places = normalized(printed)
    matcher = difflib.SequenceMatcher(None, letters, others, autojunk=False)
    if matcher.ratio() < .8:
        return text
    edits = []  # [start, end, new text]
    for op, i, j, k, l in matcher.get_opcodes():
        if op == "equal":
            for a, b in zip(range(i + 1, j), range(k + 1, l)):
                pair = text[offsets[a - 1]] + text[offsets[a]]
                space, other = text[offsets[a - 1] + 1:offsets[a]], printed[places[b - 1] + 1:places[b]]
                if not space and other.isspace() and not _WIDE_RE.search(pair):
                    edits.append((offsets[a], offsets[a], " "))
                elif space.isspace() and not other and re.fullmatch("[\uac00-\ud7a3]{2}", pair):
                    edits.append((offsets[a - 1] + 1, offsets[a], ""))  # a word cut by the end of a line
        elif op == "replace":
            edits.append((offsets[i], offsets[j - 1] + 1, printed[places[k]:places[l - 1] + 1]))
        elif op == "insert" and i < len(letters):  # with the spaces and signs around it
            edits.append((offsets[i - 1] + 1 if i else offsets[0], offsets[i], printed[places[k - 1] + 1 if k else 0:places[l]]))
    for start, end, new in reversed(edits):
        if not _ACCENT_RE.search(text[start:end] + new):
            text = text[:start] + new + text[end:]
    return text


def _as_printed(text, chars, native, places):
    """Correct the words a model has read by the letters of the PDF. Formulas and raised marks stay as the model wrote them.

    `places` tells from the box of a glyph which character of which native block it stands for."""
    parts, cursor = [], 0
    for match in [*_MATH.finditer(text), None]:
        runs = []  # [first and last offset, native block, first and last character there]
        for offset in range(cursor, match.start() if match else len(text)):
            place = text[offset].isalnum() and chars[offset] and places.get(tuple(chars[offset]))
            if not place:
                continue
            number, position = place
            follows = runs and number == runs[-1][2] and 0 <= position - runs[-1][4] <= offset - runs[-1][1] + 12
            if normalized(text[offset])[0] not in normalized(native[number]["text"][position])[0]:
                # A misread letter goes on with a word. Alone it could belong to a word that the page prints elsewhere.
                if not follows or (offset, position) != (runs[-1][1] + 1, runs[-1][4] + 1):
                    continue
            if follows:
                runs[-1][1], runs[-1][4] = offset, position
            else:
                runs.append([offset, offset, number, position, position])
        for first, last, number, p, q in runs:
            parts += [text[cursor:first], _with_printed_letters(text[first:last + 1], _narrow(flow_text(native[number]["text"][p:q + 1])))]
            cursor = last + 1
        if not match and runs and not text[cursor:].strip():
            rest = native[number]["text"][q + 1:]
            parts.append(_narrow(_WORD_END_RE.match(rest).group()))
        parts.append(text[cursor:match.end() if match else len(text)])
        cursor = match.end() if match else len(text)
    return "".join(parts)


def _reads_across(native):
    """Whether side by side pieces form one line of text or one table instead of columns."""
    if native[0].get("group_id") and len({b.get("group_id") for b in native}) == 1:
        return True
    stacked = 0
    for source in native:
        boxes = [line["bbox"] for line in source["lines"]]
        stacked += max(b[1] for b in boxes) >= min(b[3] for b in boxes)
    if stacked > 1 or max(b["bbox"][1] for b in native) >= min(b["bbox"][3] for b in native):
        return False
    row = sorted(native, key=lambda b: b["bbox"][0])
    for left, right in zip(row, row[1:]):
        # The number of a heading, an equation, a page or a reference is no column. Other text has
        # to follow closely, or after the space that separates a label ("A.1") from its heading.
        if not any(re.fullmatch(r"\W*\d[\d.]*[a-z]?\W*|\[[^\]]*\]", b["text"]) for b in (left, right)):
            a, b = left["bbox"], right["bbox"]
            height = a[3] - a[1]
            if not stacked and min(abs(a[1] - b[1]), abs(a[3] - b[3])) < .25 * height:
                continue  # the cells of one table row, however far apart
            if b[0] - a[2] > (2 if len(left["text"]) <= 4 else .8) * height:
                return False
    return True


def _split_coarse(blocks, native):
    if len(blocks) != 1 or len(native) < 2:
        return blocks
    if _reads_across(native):  # a heading beside its number, an equation beside its label
        main = max(native, key=lambda b: len(b["text"]))
        return [{**{key: main[key] for key in ("role", "group_id") if main.get(key)}, **blocks[0]}]
    text, _ = normalized(blocks[0].get("text", ""))
    intervals = []
    for source in native:
        value, _ = normalized(source["text"])
        if not value or text.count(value) != 1:
            return blocks
        start = text.index(value)
        intervals.append((start, start + len(value), source))
    intervals.sort(key=lambda item: item[0])
    if intervals[0][0] or intervals[-1][1] != len(text):
        return blocks
    if any(a[1] != b[0] for a, b in zip(intervals, intervals[1:])):
        return blocks
    return [{**copy.deepcopy(source), "type": 0, "coordinate_space": "unrotated-top-left"} for _, _, source in intervals]


def _printed_rows(block):
    """The glyph boxes of each printed row of a paragraph and the usual heights of its letters, one for each font."""
    rows, heights = [], Counter()
    for box in filter(None, block.get("source_chars") or ()):
        height, last = box[3] - box[1], rows and rows[-1][-1]
        if last and not (box[0] < last[0] and box[1] + box[3] > last[1] + last[3] + height):
            rows[-1].append(box)
        else:
            rows.append([box])
        heights[round(height, 1)] += 1
    return rows, [height for height, count in heights.items() if count > .25 * heights.total()]


def _join_parts(blocks):
    """Put the rest of a paragraph behind the part that ends with its column or above a figure.

    Returns the blocks in their new order and the ids of these rests."""
    figures = [b["bbox"] for b in blocks if b["role"] in ("figure", "table", "caption") and valid_bbox(b.get("bbox"))]
    result, rests, columns, part = [], set(), [], None
    for block in blocks:
        rows, heights = _printed_rows(block)
        at, text = len(result), block.get("text", "").strip()
        is_text = bool(heights) and block["writing_direction"] == "ltr" and block["role"] != "equation"
        if part and is_text:
            if max(heights) < .94 * min(part["heights"]) and (is_words(text) or re.fullmatch(r"[\d\s.,%−–-]+", text)
                                                              or any(_overlap(f, block["bbox"]) for f in figures)):
                result.append(block)  # a note, or a label of the figure between the parts
                continue
            height, last, first = max(heights), _union(part["rows"][-1]), _union(rows[0])
            band = [min(last[0], first[0]), last[3], max(last[2], first[2]), first[1]]
            is_apart = first[3] < last[1] or first[0] > last[2] or any(valid_bbox(band) and _overlap(f, band) for f in figures)
            word = len(text.split()[0]) * (first[2] - first[0]) / len(rows[0])
            is_flush = len(rows) > 1 and abs(first[0] - rows[1][0][0]) < .8 * height
            if is_apart and any(.94 < a / b < 1.06 for a in heights for b in part["heights"]) and (
                    re.match(r"\ue000?(?:[a-z]{2}|a\s)", text) and part["room"] < max(1.2 * height, word + .2 * height)
                    or part["room"] < 1.2 * height and is_flush and not starts_anew(text)):
                at = part["at"] + 1
                rests.add(block["id"])
        result.insert(at, block)
        part = None
        if not is_text:
            continue
        height, left, right = max(heights), min(row[0][0] for row in rows), max(row[-1][2] for row in rows)
        if len(rows) > 2 or len(rows) == 2 and abs(rows[0][-1][2] - rows[1][-1][2]) < .5 * height:
            columns.append((left, right, height))
        edge = next((right for x, right, h in reversed(columns) if abs(x - left) < 3 * height and .94 < h / height < 1.06), None)
        cells = any(b[0] - a[2] > 1.5 * height for a, b in itertools.pairwise(rows[-1]))
        if edge and right - left > 12 * height and not cells and is_open(text):
            part = {"at": at, "rows": rows, "heights": heights, "room": edge - rows[-1][-1][2]}
    return result, rests


def _paragraph_starts(text):
    """{paragraph: [where it starts, each time it is written]}"""
    starts = {}
    for match in re.finditer(r"\S(?:(?!\n\n).)*", text, re.S):
        starts.setdefault(match.group().rstrip(), []).append(match.start())
    return starts


def normalize_page(page, native, width, height, revision, resolve=None):
    result = copy.deepcopy(page)
    result.pop("_layout_objects", None)
    edges = result.pop("_edges", (None, -math.inf, math.inf))
    ends = result.pop("_word_ends", None)
    result["original_text"] = page.get("text", "")
    result["original_blocks"] = copy.deepcopy(page.get("blocks", []))
    blocks = []
    for original in copy.deepcopy(page.get("blocks", [])):
        box = original.get("bbox")
        # MinerU coordinates need conversion before any spatial reconciliation.
        if page.get("parser_engine") == "mineru" or original.get("coordinate_space") == "normalized-1000":
            blocks.append(original)
            continue
        candidates = [b for b in native if not valid_bbox(box) or
                      (b["bbox"][0] >= box[0] - 1 and b["bbox"][1] >= box[1] - 1
                       and b["bbox"][2] <= box[2] + 1 and b["bbox"][3] <= box[3] + 1)]
        split = [original] if original.get("role") in ("equation", "caption") else _split_coarse([original], candidates)
        for part in split:
            for key in ("role", "include_in_translation", "is_indented"):
                if key in original:
                    part.setdefault(key, original[key])
        blocks.extend(split)
    blocks.extend(copy.deepcopy(page.get("_layout_objects", [])))
    if not blocks and page.get("text"):
        blocks = [{"text": page["text"], "bbox": None, "type": 0}]
    reasons, turned, stream, places = [], [], None, None
    streams = [(source, _glyph_stream([source])) for source in native]
    for i, block in enumerate(blocks):
        block["id"] = f"p{page['page_num']}-b{i}"
        block["original_index"] = i
        if (page.get("parser_engine") == "mineru" or block.get("coordinate_space") == "normalized-1000") and block.get("coordinate_space") != "unrotated-top-left" and valid_bbox(block.get("bbox")):
            block["parser_bbox"] = block["bbox"]
            block["bbox"] = [block["bbox"][0] * width / 1000, block["bbox"][1] * height / 1000,
                             block["bbox"][2] * width / 1000, block["bbox"][3] * height / 1000]
        if page.get("parser_engine") == "pymupdf" or block.get("coordinate_space") == "unrotated-top-left":
            block["source_text"] = block.get("text", "")
            text = flow_text(block["source_text"])  # as in the text of the page
            if block.get("is_indented"):
                text = "\ue000" + text
            block["text"] = text
            block.pop("source_chars", None)
        mapped = bool(block.get("source_chars")) or _match_geometry(block, streams)
        if not mapped and block.get("text", "").strip():
            stream = stream or _glyph_stream(native)
            mapped = _match_pieces(block, stream)
            if not mapped and valid_bbox(block.get("bbox")):
                by_rows, rows = dict(block), _row_stream(native, block["bbox"])
                mapped = _match_pieces(by_rows, rows) or _match_signs(by_rows, rows[2])
                if mapped or sum(map(bool, by_rows.get("source_chars", ()))) > sum(map(bool, block.get("source_chars", ()))):
                    block.update(by_rows)
        if page.get("parser_engine") in ("marker", "mineru") and page.get("text_recovery") != "ocr" and block.get("source_chars") and block.get("role") not in ("table", "equation"):
            if places is None:
                places = {tuple(box): (number, position) for number, source in enumerate(native)
                          for position, box in enumerate(source["source_chars"]) if box}
            text = _as_printed(block["text"], block["source_chars"], native, places)
            if text != block["text"]:
                paragraph = rf"(?:\A|(?<=\n\n)){re.escape(block['text'].strip())}(?=\n\n|\Z)"
                result["text"] = re.sub(paragraph, lambda _: text.strip(), result.get("text", ""), count=1)
                block["text"] = text
                stream = stream or _glyph_stream(native)
                mapped = _match_geometry(block, streams) or _match_pieces(block, stream)
        block["mapping_status"] = "exact" if mapped else "unresolved"
        block["source_bbox"] = block.get("source_bbox", block.get("bbox"))
        if not mapped and block.get("text", "").strip():
            reasons.append("source_mapping_failed")
        if not valid_bbox(block.get("bbox")):
            reasons.append("missing_coordinates")
        block["role"] = _role(block, height, edges)
        if block["role"] == "page_number" or page.get("parser_engine") != "mineru" and is_mark(block.get("text", "").strip()):
            block.setdefault("include_in_translation", False)
        direction, uncertain = _direction(block)
        block["writing_direction"] = direction
        if uncertain and _turned(block):
            turned.append(block)
        elif uncertain:
            reasons.append("ambiguous_direction")
        block["group_id"] = block.get("group_id", block["id"])
        block["region_id"] = "r0"
    if 2 * sum(len(b["text"]) for b in turned) > sum(len(b.get("text", "")) for b in blocks):
        reasons.append("ambiguous_direction")
    else:  # the labels of an axis, a stamp in the margin
        for block in turned:
            if not _stands_apart(block):
                block["role"] = "label"
    body = [b for b in blocks if not _stands_apart(b)]
    directions = {b["writing_direction"] for b in body if b["role"] != "equation"}
    if len(directions) > 1:
        reasons.append("mixed_directions")
    # MinerU orders blocks with its own layout model. Geometric cuts misread its
    # side-by-side pieces (an equation beside its domain), so its order is kept.
    parser_order = page.get("parser_engine") == "mineru"
    ordered = blocks
    if not parser_order and blocks and all(valid_bbox(b.get("bbox")) for b in blocks):
        direction = next(iter(directions), "ltr")
        ordered, conflict = _order(body, direction) if body else ([], False)
        if conflict and _listed_as_printed(body, direction):
            ordered = body
        elif conflict:
            reasons.append("region_conflict")
        separate = [b for b in blocks if _stands_apart(b)]
        for caption in [b for b in separate if b["role"] == "caption"]:
            objects = [b for b in separate if b["role"] in {"figure", "table", "equation"}
                       and min(b["bbox"][2], caption["bbox"][2]) > max(b["bbox"][0], caption["bbox"][0])]
            if any(b.get("is_layout_object") for b in objects):
                objects = [b for b in objects if b.get("is_layout_object")]
            if objects:
                obj = min(objects, key=lambda b: min(abs(b["bbox"][3] - caption["bbox"][1]), abs(caption["bbox"][3] - b["bbox"][1])))
                caption["object_id"] = obj["id"]
                caption["group_id"] = obj["group_id"]
        rank = {"figure": 0, "table": 0, "equation": 0, "caption": 1, "footnote": 2, "header": 3, "footer": 3, "page_number": 3, "label": 3}
        by_id = {b["id"]: b for b in separate}
        def object_order(block):
            anchor = by_id.get(block.get("object_id"), block)
            return (rank[anchor["role"]], anchor["bbox"][1], anchor["bbox"][0], block["role"] == "caption")
        ordered += sorted(separate, key=object_order)
    if page.get("text_recovery") == "failed":
        reasons.append("ocr_failed")
    method = "parser" if parser_order else "rules"
    if set(reasons) - {"source_mapping_failed"}:
        ordered = blocks  # retain parser order and text on any unresolved page
        method = "parser_fallback"
        if resolve and blocks and not parser_order:
            try:
                answer = resolve(blocks)
                ordered = validate_ai_order(answer, blocks)
                method = "vision"
                reasons = [r for r in reasons if r in {"source_mapping_failed", "missing_coordinates", "ocr_failed"}]
            except Exception:
                reasons.append("vision_failed")
    can_rebuild = method != "parser_fallback"
    rests = set()
    if can_rebuild and not parser_order:
        ordered, rests = _join_parts(ordered)
    parts, cursor = [], 0
    for index, block in enumerate(ordered):
        block["reading_order"] = index
        text = block.get("text", "").strip()
        block["text"] = block.get("text", "")
        if can_rebuild and text and block.get("include_in_translation", True):
            if block["id"] in rests:
                if text[0] == "\ue000":  # no new paragraph
                    block.update(text=text[1:], source_chars=block["source_chars"][1:])
                    text = text[1:]
                cut = CUT_WORD if ends and not ends(previous.get("source_text", parts[-1]), text) else ""
                joint = flow_text(f"{parts[-1][-1]}{cut}\n{text[0]}")  # "a b", "ab" or, for a hyphen, "b"
                parts[-1] = parts[-1][:-1] + joint[:-1]
                cursor += len(joint) - 2
                if len(joint) == 1:
                    previous["text_range"][1] -= 1
            elif parts:
                parts.append("\n\n")
                cursor += 2
            block["text_range"] = [cursor, cursor + len(text)]
            cursor += len(text)
            parts.append(text)
            previous = block
    if can_rebuild:
        result["text"] = "".join(parts)
    if not can_rebuild:
        # The parser wrote its blocks in this order, usually one per paragraph; equal ones go in turn.
        paragraphs, numbers, rest = _paragraph_starts(result["text"]), [], []
        for block in ordered:
            value = block.get("text", "").strip()
            if paragraphs.get(value):
                start = paragraphs[value].pop(0)
                if block["role"] == "page_number":
                    numbers.append((start, start + len(value)))
        for start, end in sorted(numbers, reverse=True):
            result["text"] = f"{result['text'][:start].rstrip()}\n\n{result['text'][end:].lstrip()}".strip()
        paragraphs = _paragraph_starts(result["text"])
        for block in ordered:
            value, number = block.get("text", "").strip(), block["role"] == "page_number"
            if value and (number or block.get("include_in_translation", True)):
                if not number and paragraphs.get(value):
                    start = paragraphs[value].pop(0)
                    block["text_range"] = [start, start + len(value)]
                else:
                    rest.append((block, value))
        taken = [b["text_range"] for b in ordered if b.get("text_range")]
        for block, value in rest:
            # A page number can be a part of the paragraph beside it. One the parser left out can also occur inside a sentence of another block.
            start = result["text"].find(value)
            if result["text"].count(value) == 1 and all(start + len(value) <= a or start >= b for a, b in taken):
                block["text_range"] = [start, start + len(value)]
    result["blocks"] = ordered
    result["word_count"] = len(result.get("text", "").split())
    result["layout"] = {"rule_version": RULE_VERSION, "source_revision": revision,
                        "method": method, "model": getattr(resolve, "model_identity", None), "needs_review": bool(reasons), "reasons": sorted(set(reasons)),
                        "coordinate_space": "unrotated-top-left", "width": width, "height": height}
    result["layout"]["layout_revision"] = hashlib.sha256(json.dumps(
        [revision, RULE_VERSION, result["layout"]["model"], result["text"],
         [(b["id"], b.get("text_range"), b.get("source_chars")) for b in ordered]],
        sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    result["reading_order_suspicious"] = not can_rebuild
    return result


def validate_ai_order(answer, blocks):
    entries = answer.get("blocks") if isinstance(answer, dict) else None
    if not isinstance(entries, list) or len(entries) != len(blocks):
        raise ValueError("incomplete layout")
    ids = [b["id"] for b in blocks]
    seen, result = set(), []
    lookup = {b["id"]: b for b in blocks}
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("invalid block")
        identifier = entry.get("id")
        if not isinstance(identifier, str) or identifier not in ids or identifier in seen:
            raise ValueError("invalid block reference")
        if entry.get("direction") not in DIRECTIONS:
            raise ValueError("invalid direction")
        if not all(isinstance(entry.get(k), str) and 0 < len(entry[k]) <= 100 for k in ("region", "group")):
            raise ValueError("invalid group")
        seen.add(identifier)
        block = copy.deepcopy(lookup[identifier])
        block.update(region_id=entry["region"], group_id=entry["group"], writing_direction=entry["direction"])
        result.append(block)
    # Groups must be contiguous; otherwise unrelated articles could interleave.
    for key in ("region_id", "group_id"):
        closed, last = set(), None
        for block in result:
            value = block[key]
            if value != last:
                if value in closed:
                    raise ValueError("interleaved groups")
                closed.add(value)
                last = value
    separated = False
    for block in result:
        if _stands_apart(block):
            separated = True
        elif separated:
            raise ValueError("object interrupts body")
        if block.get("object_id"):
            obj = next(b for b in result if b["id"] == block["object_id"])
            if obj["group_id"] != block["group_id"]:
                raise ValueError("detached caption")
    return result


def arrange_again(pages, pdf_path):
    """Apply the current rules to the stored result of a model, without OCR, which takes seconds for a page. What it
    read on a page is stored without its places, so such a page stays as it is."""
    raw = [{"page_num": page["page_num"], "parser_engine": page.get("parser_engine"), "text": page.get("original_text", page.get("text", "")),
            "blocks": page.get("original_blocks", page.get("blocks", []))} for page in pages if page.get("text_recovery") in (None, "characters")]
    arranged = {page["page_num"]: page for page in normalize_document(raw, pdf_path, read_scans=False)}
    return [arranged.get(page["page_num"], page) for page in pages]


def normalize_document(pages, pdf_path, *, on_progress=None, read_scans=True):
    import fitz
    from services.pdf_diagnostics import pdf_fingerprint
    from services.pdf_layout_vision import resolver_for_page
    from services.pdf_text_recovery import TextRecoveryError, needs_text_recovery, recover_text, text_layer, turn_boxes
    revision, recovery_context = pdf_fingerprint(pdf_path), {}
    result = []
    total = len(pages)
    with fitz.open(pdf_path) as doc:
        edges = _running_heads(doc, pages)
        for index, page in enumerate(pages, start=1):
            source = doc[page["page_num"] - 1]
            from services.pdf_parser import _TEXT_FLAGS, _find_page_equations, _find_vector_figure_rects, page_tables
            from services.pdf_tables import visible_drawings, visible_pictures
            apart = page.get("_formulas")  # the parser made one block of each
            formulas = _find_page_equations(source) if apart is None else apart
            native = page.get("_layout_native") or native_blocks(source, formulas=apart or ())
            if (read_scans and page.get("parser_engine") in ("marker", "mineru") and page.get("text") and not page.get("text_recovery")
                    and needs_text_recovery(source)):
                try:  # The model tells the text of a scan, but not where each letter stands.
                    raw = recover_text(source, recovery_context)
                    native = native_blocks(source, raw)
                    page = {**page, "text_recovery": "ocr", "text_layer": text_layer(raw)}
                except TextRecoveryError:
                    pass
            # normalize_page deep-copies; a shallow copy is enough here.
            turn = page.get("_turn")  # OCR has read a page that lies on its side
            page = {k: v for k, v in page.items() if k not in ("_layout_native", "_formulas", "_turn")}
            # PyMuPDF boxes are always unrotated, including rotated/cropped PDFs.
            rect = source.rect * source.derotation_matrix
            regions = [(item["bbox"], "equation", f"equation-{index}") for index, item in enumerate(formulas)]
            drawings, _ = visible_drawings(source)
            # Table detection is optional geometric evidence; never drop text.
            regions.extend((box, "table", f"table-{index}") for index, box in enumerate(page_tables(source, pdf_path, drawings)))
            if turn:
                rect, regions = rect * turn, []
            objects = list(regions)
            if not page.get("text_recovery"):
                figures = visible_pictures(source) + _find_vector_figure_rects(source, drawings)
                objects.extend((box, "figure", f"figure-{index}") for index, box in enumerate(figures))
            page["_layout_objects"] = [
                {"bbox": list(box), "text": "", "type": 1, "role": role, "group_id": group,
                 "coordinate_space": "unrotated-top-left", "include_in_translation": False, "is_layout_object": True}
                for box, role, group in objects if valid_bbox(box)
            ]
            for block in native:
                box = block["bbox"]
                area = (box[2] - box[0]) * (box[3] - box[1])
                for region, role, group in regions:
                    overlap = max(0, min(box[2], region[2]) - max(box[0], region[0])) * max(0, min(box[3], region[3]) - max(box[1], region[1]))
                    if area and overlap / area > .8:
                        block.update(role=role, group_id=group)
                        break
            # By letters, since the labels of a plot can be more lines than the text.
            median_size = _quantile([(line["font_size"], line["end"] - line["start"]) for b in native for line in b["lines"]], .5)
            for block in native:
                size = max((line.get("font_size", 0) for line in block.get("lines", [])), default=0)
                if not block.get("role") and median_size:
                    if size > median_size * 1.35:
                        block["role"] = "title"
                    elif size < median_size * .85 and block["bbox"][1] > rect.height * .8:
                        block["role"] = "footnote"
            if not page.get("text_recovery") and name_characters(source):
                page.update(text_recovery="characters", text_layer=text_layer(
                    read_text(source, sort=True, flags=_TEXT_FLAGS & ~fitz.TEXT_CID_FOR_UNKNOWN_UNICODE)))
            page["_edges"] = edges[page["page_num"]]
            if re.search("[\uac00-\ud7a3]", page.get("text", "")):
                page["_word_ends"] = word_ends(doc)
            resolve = None if turn else resolver_for_page(pdf_path, page["page_num"], revision)
            result.append(normalize_page(page, native, rect.width, rect.height, revision, resolve))
            if turn:
                result[-1].update({key: turn_boxes(result[-1][key], ~turn) for key in ("blocks", "original_blocks")})
                result[-1]["layout"].update(width=rect.height if turn.b else rect.width, height=rect.width if turn.b else rect.height)
            if on_progress is not None:
                on_progress("layout", index, total)
    return result


def _sentence_places(targets, text, value, offsets):
    """{index: (start, end)} of the sentences in the normalized text of their page.

    An older analysis of the page may have missed letters or listed the paragraphs in another order."""
    from services.chunker import split_into_sentences
    size = 10  # letters that hardly stand together twice on a page
    places, cursor, grams = {}, 0, {}

    def fits(start, end):
        """A short text must not be a part of a word or of a number."""
        return end - start >= size or all(p in (0, len(value)) or offsets[p] - offsets[p - 1] > 1 for p in (start, end))

    for i, target in enumerate(targets):
        start = cursor
        if not value.startswith(target, start) or not fits(start, start + len(target)):
            start = value.find(target) if len(target) >= size and value.count(target) == 1 else -1
        if target and start >= 0:
            cursor = start + len(target)
            places[i] = start, cursor
    if len(places) == sum(map(bool, targets)):
        return places
    bounds = [0, *itertools.accumulate(len(normalized(s)[0]) for s in split_into_sentences(text)), len(value)]
    for p in range(len(value) - size + 1):
        gram = value[p:p + size]
        grams[gram] = None if gram in grams else p
    for i, target in enumerate(targets):
        if not target or i in places:
            continue
        before = next((places[j][1] for j in range(i - 1, -1, -1) if j in places), 0)
        same = [(m.start(), m.start() + len(target)) for m in re.finditer(f"(?={re.escape(target)})", value)]
        same = [(a, b) for a, b in same if fits(a, b) and not any(a < d and c < b for c, d in places.values())]
        if same:
            places[i] = min(same, key=lambda place: abs(place[0] - before))
            continue
        hits = [(p - at, at, p) for at in range(len(target) - size + 1) if (p := grams.get(target[at:at + size])) is not None]
        shift = sorted(hits)[len(hits) // 2][0] if hits else 0
        hits = [(at, p) for d, at, p in hits if abs(d - shift) < .3 * len(target)]
        if not hits:
            continue
        ends = [*bounds, *itertools.chain(*places.values())]
        start = max(end for end in ends if end <= min(p for _, p in hits))
        end = min(end for end in ends if end >= max(p for _, p in hits) + size)
        if len({n for at, _ in hits for n in range(at, at + size)}) >= max(.3 * len(target), .6 * (end - start)):
            places[i] = start, end
    return places


def attach_source_mappings(sentences, page):
    """Attach exact character ranges and boxes. Legacy pages keep their old schema."""
    if not page.get("layout"):
        return sentences
    text, spans = page.get("text", ""), []
    for block in page.get("blocks", []):
        span = block.get("text_range")
        if not span and (part := block.get("text", "").strip()):
            # An older analysis may have read a label of a figure or a running head as text.
            span = [len(text) + 2, len(text) + 2 + len(part)]
            text += "\n\n" + part
        spans.append(span)
    value, offsets = normalized(text)
    targets = [normalized(sentence.get("src", "")) for sentence in sentences]
    places = _sentence_places([target for target, _ in targets], text, value, offsets)
    for index, sentence in enumerate(sentences):
        source_text = sentence.get("src", "")
        source_offsets = targets[index][1]
        mapping = {"status": "unresolved", "segments": [], "coordinate_space": "unrotated-top-left",
                   "source_revision": page["layout"]["source_revision"]}
        layout_revision = page["layout"].get("layout_revision", page["layout"]["source_revision"])
        mapping["layout_revision"] = layout_revision
        sentence["id"] = f"{layout_revision[:12]}-p{page['page_num']}-s{index}"
        sentence["source_mapping"] = mapping
        if index not in places:
            continue
        start, end = places[index]
        raw_start, raw_end = offsets[start], offsets[end - 1] + 1
        prefix, suffix = source_text[:source_offsets[0]], source_text[source_offsets[-1] + 1:]
        if prefix and raw_start >= len(prefix) and text[raw_start - len(prefix):raw_start] == prefix:
            raw_start -= len(prefix)
        if suffix and text[raw_end:raw_end + len(suffix)] == suffix:
            raw_end += len(suffix)
        segments = []
        covered = ""
        for block, span in zip(page.get("blocks", []), spans):
            if not span:
                continue
            a, b = max(raw_start, span[0]), min(raw_end, span[1])
            if a >= b:
                continue
            local_a, local_b = a - span[0], b - span[0]
            leading = len(block["text"]) - len(block["text"].lstrip())
            chars = block.get("source_chars", [])[local_a + leading:local_b + leading]
            boxes = []
            for box in chars:
                if valid_bbox(box) and box not in boxes:
                    boxes.append(box)
            part = block["text"].strip()[local_a:local_b]
            # Every meaningful character needs evidence, not merely one box.
            indices = normalized(part)[1]
            if any(i >= len(chars) or not valid_bbox(chars[i]) for i in indices):
                boxes = []
            if not boxes:
                break
            covered += normalized(part)[0]
            segments.append({"block_id": block["id"], "char_range": [local_a + leading, local_b + leading],
                             "writing_direction": block.get("writing_direction", "ltr"), "rects": boxes})
        if segments and covered == value[start:end]:
            mapping.update(status="exact", text_range=[raw_start, raw_end], segments=segments)
    return sentences
