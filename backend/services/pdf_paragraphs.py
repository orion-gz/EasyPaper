"""Paragraphs that MuPDF cuts into several text blocks.

MuPDF starts a block at every line more than 1.4 text heights below the last one, the usual distance in Korean, Chinese
and Japanese papers and in manuscripts. It also starts one at a line that begins further left or right than the last
one, as after the indented first line of a paragraph or the first line of a list item, and at a raised letter. Each
piece became a paragraph of its own, and the sentence across them became two.
"""
from __future__ import annotations

import re
from bisect import bisect_left
from collections import Counter
from itertools import pairwise

CUT_WORD = "\u2060"  # stands behind a line that ends inside a Korean word
_MUPDF_LIMIT = 1.4
_WIDE = "\u2e80-\u303f\u3041-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff60"  # Chinese and Japanese, set without spaces
_RTL_RE = re.compile("[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]")
_WORD_RE = re.compile(r"[\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3]|[^\W\d_]{3,}")
_SENTENCE_END_RE = re.compile(r"[.．。!！?？:：][\"'”’」』)）\]］]*\s*$")
_NOTE_RE = re.compile(r"[^\W\d][.!?][\"'”’)]*\d{1,3}(?:[,–-]\d{1,3})*\s*$")  # the number of a footnote or a reference: "the last column.12"
_BULLET_RE = re.compile(r"\s*(?:[•◦▪‣※❖\uf020-\uf0ff]|\d{1,3}:\s)")  # "12: return x" is a line of an algorithm
_ITEM_RE = re.compile(r"\s*([•◦▪‣※❖·・–-](?=\s*\S)|[\[(（［]\s*(?:\d{1,3}|[A-Za-z]|[ivx]{1,4}|[가-힣]|[^\W\d][^\]］)）]{1,30}\d\d[a-z]?)\s*[\])）］]"
                      r"|(?:\d{1,3}|[a-z])[.)．](?=\s*\D)|(?:\d{1,2}|[A-Z])[.．](?:\d{1,2}[.．]){0,2}\d{1,2}[.．]?(?=\s+\D)|[①-⑳])")
_CONTENTS_RE = re.compile(r"(?:[.．·・…]\s*){4,}[\divxl]*\s*$", re.I)


def flow_text(text):
    """A paragraph on one line. Chinese and Japanese lines go on without a space, a cut word without its hyphen."""
    text = re.sub(rf"\*\*{CUT_WORD}\n\*\*|{CUT_WORD}\n", "", text)
    text = re.sub(r"-\*{0,2}\n\*{0,2}(\w)", r"\1", text)
    text = re.sub(rf"(?<=[{_WIDE}])(\**)\n(\**)(?=[{_WIDE}])", r"\1\2", text)
    return re.sub(r"\s+", " ", text).strip()


def is_spaceless(text):
    """Whether a text is Chinese or Japanese."""
    letters = len(re.findall(f"[{_WIDE}]", text))
    return letters > len(re.findall("[\uac00-\ud7a3]", text)) and 8 * letters > len(text)


def is_close(before, behind):
    """Whether one of the texts ends at a Latin letter or sign and the other one at a Chinese or Japanese character."""
    sides = before[-1:] + behind[:1]
    return bool(re.fullmatch(rf"[{_WIDE}][!-~]|[!-~][{_WIDE}]", sides))


def is_mark(text):
    """Whether a block holds nothing to read: a tick of an axis, the letter of a panel or the number of a line."""
    return bool(re.fullmatch(r"\d{1,5}", text)) or len(text) < 3 and not re.fullmatch(rf"[{_WIDE}\uac00-\ud7a3]{{2}}", text)


def is_open(text):
    """Whether running text stops in the middle of a sentence."""
    return is_words(text) and not _SENTENCE_END_RE.search(text.rstrip("*")) and not _NOTE_RE.search(text)


def starts_anew(text):
    """Whether a paragraph begins like a heading, an item of a list or a caption."""
    return text.startswith("**") or not is_words(text) or bool(_BULLET_RE.match(text) or _marker({"text": text}))


def on_one_row(line, other):
    a, b = line["bbox"], other["bbox"]
    return min(a[3], b[3]) - max(a[1], b[1]) > .5 * min(a[3] - a[1], b[3] - b[1])


def line_break(line, other):
    """What stands between two lines of a block. Cells of one table row are lines too and keep a space between them."""
    a, b = line["bbox"], other["bbox"]
    if on_one_row(line, other) and b[0] - a[2] > .5 * (a[3] - a[1]):
        return " \n"
    before, behind = line_text(line).strip(), line_text(other).strip()
    touching = abs(b[0] - a[2]) + abs(a[1] - b[1]) + abs(a[3] - b[3]) < .1 * (a[3] - a[1])
    if touching and before[-1:].isdigit() and behind[:1].isdigit() or is_close(before, behind) and is_spaceless(before + behind):
        return f"{CUT_WORD}\n"
    word_ends = line.get("word_ends")
    full = b[2] - a[2] < 2 * (a[3] - a[1])  # there was no room for the rest of a word
    return f"{CUT_WORD}\n" if word_ends and full and not word_ends(line_text(line), line_text(other)) else "\n"


def join_lines(blocks):
    """Make one block of the lines of each paragraph."""
    blocks = [part for block in _notes_apart(blocks) for part in _captions_apart(block)]
    units = [_rows(block, at) for at, block in enumerate(blocks)
             if block.get("lines") and not block.get("role") and all(line["dir"][0] > .99 for line in block["lines"])]
    units = sorted((rows for rows in units if rows), key=lambda rows: rows[0]["base"])
    if all(row["code"] for rows in units for row in rows):  # a typewriter or OCR wrote the page
        for row in (row for rows in units for row in rows):
            row["code"] = False
    units = _finish_rows(units)
    pairs = [pair for rows in units for pair in pairwise(rows)]
    step = _regular_distance(pairs + [(units[i][-1], units[j][0]) for i, j in _next_units(units, 3).items()])
    below = _next_units(units, step)
    ends = Counter(2 * round(row["box"][2] / 2) for rows in units for row in rows if _width(row) >= 14 * row["size"])
    edges = [x for x, count in ends.items() if count >= max(3, .1 * sum(ends.values()))]
    result = {(at, 0): block for at, block in enumerate(blocks)}
    for head in set(range(len(units))) - set(below.values()):
        chain = [head]
        while chain[-1] in below:
            chain.append(below[chain[-1]])
        paragraphs = _paragraphs([units[i] for i in chain], edges, step)
        for order, rows in enumerate(paragraphs):
            block = blocks[rows[0]["blocks"][0]]
            # Links are often printed after the rest of their row. A formula and a note in the margin keep their order.
            lines = [line for row in rows for line in (sorted(row["lines"], key=lambda line: line["bbox"][0])
                                                       if row["level"] and (len(rows) == 1 or not _is_apart(row)) else row["lines"])]
            if len(lines) == len(block["lines"]) and all(a is b for a, b in zip(lines, block["lines"])):
                continue
            for at in {at for row in rows for at in row["blocks"]}:
                result.pop((at, 0), None)
            result[min(row["blocks"][0] for row in rows), order + 1] = {**block, "lines": lines, "bbox": _bounds(lines)}
    return [result[key] for key in sorted(result)]


def _bounds(lines):
    return [*(min(line["bbox"][i] for line in lines) for i in (0, 1)), *(max(line["bbox"][i] for line in lines) for i in (2, 3))]


def _text(span):
    return span.get("text") or "".join(c["c"] for c in span.get("chars", ()))


def line_text(line):
    return "".join(map(_text, line["spans"]))


def _captions_apart(block):
    """MuPDF makes one block of the captions of two figures that stand side by side on one line."""
    lines = block.get("lines") or []
    kinds = [_marker({"text": line_text(line)}) for line in lines] if len(lines) > 1 else []
    cuts = [at for at, kind in enumerate(kinds) if kind in ("Figure", "Table")]
    if len(cuts) < 2 or cuts[0]:
        return [block]
    return [{**block, "lines": lines[a:b], "bbox": _bounds(lines[a:b])} for a, b in pairwise([*cuts, len(lines)])]


def _notes_apart(blocks):
    """MuPDF makes one block of a paragraph and the terms that a textbook prints beside it in the margin."""
    flat = [block for block in blocks if block.get("lines") and not block.get("role") and all(line["dir"][0] > .99 for line in block["lines"])]
    size = {id(line): max(span["size"] for span in line["spans"]) for block in flat for line in block["lines"]}
    texts = [[line for line in block["lines"] if line["bbox"][2] - line["bbox"][0] >= 14 * size[id(line)] and is_words(line_text(line))] for block in flat]
    if not any(texts):
        return blocks
    left, _, right, _ = _bounds([line for lines in texts for line in lines])
    outside = [[line for line in block["lines"] if line["bbox"][2] < left - .5 * size[id(line)] or line["bbox"][0] > right + .5 * size[id(line)]]
               for block in flat]
    # In a table or a list of terms, most texts have one on the left of their first line.
    listed = [any(on_one_row(lines[0], line) for beside in outside for line in beside if line["bbox"][0] < left) for lines in texts if len(lines) > 1]
    if 2 * sum(listed) >= len(listed):
        return blocks
    notes = {}
    for block, lines, beside in zip(flat, texts, outside):
        words = " ".join(map(line_text, beside))
        if _WORD_RE.search(words) and not _marker({"text": words}) and (
                len(beside) == len(block["lines"]) or lines and any(on_one_row(line, beside[0]) for line in block["lines"] if line not in beside)):
            notes[id(block)] = beside
    result = []
    for block in blocks:
        beside = notes.get(id(block), [])
        rest = [line for line in block.get("lines") or [] if not any(line is note for note in beside)]
        if rest or not beside:
            result.append({**block, "lines": rest, "bbox": _bounds(rest)} if beside else block)
        parts = []
        for line in beside:
            if not parts or line["bbox"][1] - parts[-1][-1]["bbox"][3] > .5 * size[id(line)]:
                parts.append([])
            parts[-1].append(line)
        result += [{**block, "lines": part, "bbox": _bounds(part), "role": "footnote"} for part in parts]
    return result


def texts_in_boxes(blocks, regions, page_width):
    """Which blocks inside drawn regions are text to read: captions, and what stands in a frame or on a tinted ground.

    `regions` maps the number of such a block to its region. The labels of a drawing are short, narrower than the
    drawing or smaller than the text of the page. The rows of a table consist of several narrow pieces."""
    rows = {at: _rows(block, at) if block.get("lines") else [] for at, block in enumerate(blocks)}
    size = _quantile([(row["size"], row["count"]) for own in rows.values() for row in own], .5) or 0

    def is_paragraph(at):
        width = regions[at][2] - regions[at][0]
        return len(rows[at]) > 1 and width > .3 * page_width and any(
            max(right - left for left, right, _ in row["pieces"]) > .6 * width and row["size"] > .7 * size
            and (len(row["text"].split()) > 4 or len(_WORD_RE.findall(row["text"])) > 11) for row in rows[at])

    paragraphs = {at for at in regions if is_paragraph(at)}
    kept = paragraphs | {at for at in regions if rows[at] and _marker(rows[at][0]) in ("Figure", "Table")}
    for region in {tuple(regions[at]) for at in paragraphs}:
        inside = [at for at in regions if tuple(regions[at]) == region]
        letters = Counter()
        for at in inside:
            letters[at in paragraphs] += sum(row["count"] for row in rows[at])
        if letters[True] > letters[False]:  # a box of text, not a drawing with a paragraph in it: headings and short items too
            edges = [blocks[at]["bbox"][0] for at in inside if at in paragraphs]
            kept.update(at for at in inside if rows[at] and any(abs(blocks[at]["bbox"][0] - x) < 3 for x in edges))
    return kept


def join_caption_columns(blocks):
    """Make one block of a caption that is set in two columns, as journals like Nature do."""
    rows = {at: _rows(block, at) for at, block in enumerate(blocks)
            if block.get("lines") and all(line["dir"][0] > .99 for line in block["lines"])}
    result, taken = list(blocks), set()
    for at, own in rows.items():
        if not own or _marker(own[0]) not in ("Figure", "Table"):
            continue
        box, em, fonts = blocks[at]["bbox"], own[0]["size"], frozenset().union(*(row["fonts"] for row in own))

        def is_alike(row):
            return abs(row["size"] - em) < .05 * em and row["fonts"] & fonts

        beside = [other for other, others in rows.items() if others and _marker(others[0]) not in ("Figure", "Table")
                  and 0 < blocks[other]["bbox"][0] - box[2] < 6 * em and others[0]["base"] > own[0]["base"] - .2 * em
                  and blocks[other]["bbox"][3] < box[3] + .5 * em
                  and all(map(is_alike, others))]
        beside.sort(key=lambda other: rows[other][0]["base"])
        if not beside or abs(rows[beside[0]][0]["base"] - own[0]["base"]) > .2 * em:
            continue
        left, top, right, _ = blocks[beside[0]]["bbox"]
        # A column of body text goes on above.
        if not any(-1.5 * em < row["box"][3] - top < .5 * em and row["box"][0] < right and row["box"][2] > left and is_alike(row)
                   for others in rows.values() for row in others if row["base"] < own[0]["base"] - .5 * em):
            lines = [line for part in [at, *beside] for line in blocks[part]["lines"]]
            result[at] = {**blocks[at], "lines": lines, "bbox": _bounds(lines), "role": "caption"}
            taken.update(beside)
    return [block for at, block in enumerate(result) if at not in taken]


def prose_rows(blocks):
    """The boxes of the rows of running text on a page."""
    return [row["box"] for at, block in enumerate(blocks) if block.get("lines") for row in _rows(block, at) if _is_prose(row)]


def _quantile(values, share):
    """The number below which this share of the letters lies, of (number, letters) pairs."""
    rest = share * sum(count for _, count in values)
    for number, count in sorted(values):
        rest -= count
        if rest <= 0:
            return number


def _rows(block, at):
    """The printed rows of a block. MuPDF cuts a row into several lines at wide gaps and raised letters."""
    rows = []
    for line in block["lines"]:
        texts = list(map(_text, line["spans"]))
        text = "".join(texts)
        if not text:
            continue
        if _RTL_RE.search(text):
            return []  # the rules look for the end of a paragraph on the right
        # Up to half of a line can be raised citation numbers. OCR gives every word its own size.
        size = _quantile([(span["size"], len(part)) for span, part in zip(line["spans"], texts)], .8)
        base = _quantile([(span["origin"][1], len(part)) for span, part in zip(line["spans"], texts) if span["size"] > .85 * size], .5)
        piece = {"blocks": [at], "lines": [line], "box": list(line["bbox"]), "text": text, "count": len(text), "size": size, "base": base,
                 "pieces": [(line["bbox"][0], line["bbox"][2], text)], "spaced": " " in text.strip(), "level": True,
                 "fonts": {span["font"] for span in line["spans"]},
                 "code": _quantile([(span["flags"] & 8, len(part)) for span, part in zip(line["spans"], texts)], .5)}
        _put(rows, piece)
    return rows


def _on_row(row, piece):
    """Whether a piece is printed on a row, as raised letters and tall brackets are."""
    main, other = sorted((row, piece), key=lambda r: -r["count"])
    top, bottom = other["box"][1], other["box"][3]
    if other["count"] < 3 and bottom - top > 1.5 * main["size"]:  # a bracket: its own baseline is near its top
        return top + .25 * (bottom - top) < main["base"] < bottom
    if other["count"] < 3 and other["size"] < .8 * main["size"]:  # the index below "argmin"
        return abs(main["base"] - other["base"]) < main["size"]
    return abs(main["base"] - other["base"]) < .6 * main["size"]


def _put(rows, piece):
    """Add a piece to the last row if it is printed there. The piece with the most letters tells the size and baseline."""
    if not rows or not _on_row(rows[-1], piece):
        rows.append(piece)
        return
    row = rows[-1]
    a, b = row["box"], piece["box"]
    row["level"] &= piece["level"] and abs(row["base"] - piece["base"]) < .1 * row["size"]
    if piece["count"] > row["count"]:
        row.update({key: piece[key] for key in ("size", "count", "base", "code")})
    row.update(blocks=row["blocks"] + piece["blocks"], lines=row["lines"] + piece["lines"], text=f"{row['text']} {piece['text']}",
               fonts=row["fonts"] | piece["fonts"], pieces=row["pieces"] + piece["pieces"],
               spaced=row["spaced"] or piece["spaced"], box=[min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])])


def _marker(row):
    """The kind of marker that a list item or a caption begins with, such as "[0]", "0.0" or "Figure"."""
    from services.pdf_parser import _match_label_from_caption_text
    label, _ = _match_label_from_caption_text(row["text"])
    if label:
        return label.split()[0]
    marker = _ITEM_RE.match(row["text"])
    return marker and re.sub(r"\w[\w\s-]*", "0", marker[1])


def _width(row):
    return row["box"][2] - row["box"][0]


def _is_apart(row):
    """Whether a row holds the cells of a table or a line of code. The words of a line stretched to the margin stand
    apart too, but all by the same distance."""
    (_, end, first), *rest = sorted(row["pieces"])
    gaps = []
    for left, right, _ in rest:
        gaps.append(left - end)
        end = max(end, right)
    if re.fullmatch(r"\s*\W?\w{0,3}\W?\s*", first):  # the marker of a list item
        gaps = gaps[1:]
    stretched = len(gaps) > 1 and max(gaps) - min(gaps) < .3 * row["size"] and not row["spaced"]
    return row["code"] or max(gaps, default=0) > 1.2 * row["size"] and not stretched


def is_words(text, share=.4):
    letters = sum(map(len, _WORD_RE.findall(text)))
    return letters >= 8 and letters > share * len(re.sub(r"[\s*]", "", text))


def _is_prose(row):
    """Whether a row reads as text, not as a formula or the numbers of a table or of a chart."""
    return is_words(row["text"]) and not _is_apart(row)


def _finish_rows(units):
    """Put rows together that a raised letter cut in two."""
    bases = [rows[0]["base"] for rows in units]
    for rows in units:
        at = bisect_left(bases, rows[-1]["base"] - rows[-1]["size"]) if rows else len(units)
        while at < len(units) and bases[at] <= rows[-1]["base"] + rows[-1]["size"]:
            row, others = rows[-1], units[at]
            at += 1
            if (others and others is not rows and _on_row(row, others[0]) and any(map(_is_prose, rows[-2:] + others[:1]))
                    and -.5 * row["size"] < others[0]["box"][0] - row["box"][2] < .7 * row["size"]):
                for piece in others:
                    _put(rows, piece)
                others.clear()
    return [rows for rows in units if rows]


def _distance(row, other):
    return (other["base"] - row["base"]) / row["size"]


def _regular_distance(pairs):
    """The largest distance, in text heights, at which sentences of the page run on from line to line."""
    steps = [(_distance(row, other), other["count"]) for row, other in pairs
             if _width(row) >= 14 * row["size"] and _is_prose(row) and not _SENTENCE_END_RE.search(row["text"])
             and re.match(r"\s*[^\W\dA-Z_]", other["text"])]
    total = sum(count for _, count in steps)
    for step, _ in sorted(steps, reverse=True):
        near = [count for distance, count in steps if .94 * step <= distance <= step]
        if len(near) >= 2 and sum(near) >= .15 * total:
            return step
    return 0


def _next_units(units, step):
    """The unit that goes on below each one at the line distance of its text."""
    below, taken = {}, set()
    for i, rows in enumerate(units):
        row = rows[-1]
        for j in range(i + 1, len(units)):
            other = units[j][0]
            if other["base"] > row["base"] + 3 * row["size"]:
                break
            shared = min(row["box"][2], other["box"][2]) - max(row["box"][0], other["box"][0])
            if other["base"] <= row["base"] + .5 * row["size"] or shared <= .5 * min(_width(row), _width(other)):
                continue
            inner = sorted(_distance(a, b) for lines in (rows, units[j]) for a, b in pairwise(lines))
            regular = inner[len(inner) // 2] if inner else step or 1.2
            limit = 1.15 if _SENTENCE_END_RE.search(row["text"]) else 1.35
            if (j not in taken and abs(row["size"] - other["size"]) <= .15 * row["size"] and not _is_apart(row) and not _is_apart(other)
                    and is_words(row["text"], .25) and _distance(row, other) <= limit * regular):  # a line of names or years has few letters
                below[i] = j
                taken.add(j)
            break
    return below


def _paragraphs(chain, edges, step):
    """The rows of each paragraph in blocks that follow each other at the line distance."""
    rows = [row for unit in chain for row in unit]
    em = rows[0]["size"]
    lefts, right = [row["box"][0] for row in rows], max(row["box"][2] for row in rows)
    if right - min(lefts) < 14 * em:
        return chain
    if len(rows) < 4:  # too few to show where their column ends
        right = max([right, *(edge for edge in edges if edge - right < 10 * em)])
    full = sum(right - row["box"][2] <= .5 * em for row in rows)
    justified = full >= .5 * len(rows)
    margins = _margins(rows)
    ends = [_has_room(row, other, right, justified) and all(abs(row["box"][2] - x) > .5 * em for x in margins) for row, other in pairwise(rows)]
    starts = {id(unit[0]) for unit in chain}
    result = [rows[:1]]
    for i, other in enumerate(rows[1:]):
        row = rows[i]
        if id(other) not in starts:  # MuPDF put these lines together
            if _distance(row, other) < max(_MUPDF_LIMIT, .9 * step):
                result[-1].append(other)
                continue
            if right - row["box"][2] < 6 * em and not _SENTENCE_END_RE.search(row["text"]):
                ends[i] = False  # lines of different length, not the last one of a paragraph
        is_first = len(result[-1]) == 1 or ends[i - 1]
        flows = full > 2 or any(sum(near) <= .5 * len(near) for near in (ends, ends[max(0, i - 2):i + 3]))  # not a list of short lines
        if not ends[i] and (flows or is_first and _marker(row)) and _goes_on(result[-1], other, is_first, lefts, margins):
            result[-1].append(other)
        else:
            result.append([other])
    return result


def _has_room(row, other, right, justified):
    """Whether the first word of the next line had fitted on this one, so the line was ended on purpose."""
    word = re.match(r"\s*(\S*)", other["text"])[1]
    room = 2 * row["size"]
    if not justified and not re.match(f"[{_WIDE}]", word):
        room = max(room, _width(other) * len(word) / len(other["text"]) + .5 * row["size"])
    return right - row["box"][2] > room


def _margins(rows):
    """Where three rows in succession end. Beside a figure the rows are shorter, and one row can be too long."""
    ends = [row["box"][2] for row in rows]
    return [b for a, b, c in zip(ends, ends[1:], ends[2:]) if max(a, b, c) - min(a, b, c) <= .5 * rows[0]["size"]]


def _goes_on(rows, other, is_first, lefts, margins):
    """Whether `other` goes on with the paragraph `rows` that ends in a full line. `lefts` tells where the lines begin,
    `margins` where the full ones end."""
    row, marker = rows[-1], _marker(other)
    em, ended = row["size"], _SENTENCE_END_RE.search(row["text"])
    # A sentence can begin with a citation like "[1]", so only the items of a list tell that it is a marker.
    outside = other["box"][0] < row["box"][0] - .6 * em
    if marker and (marker == _marker(rows[0]) or ended and (marker[0] not in "[［" or outside)):
        return False
    if _CONTENTS_RE.search(row["text"]) or _BULLET_RE.match(other["text"]):
        return False
    is_open = not ended and (re.search(r"[,，、]\s*$", row["text"]) or re.match(r"\s*[a-z]{2}", other["text"]))
    if not row["fonts"] & other["fonts"] and not is_open:
        return False  # a heading
    shift, far = other["box"][0] - row["box"][0], other["box"][2] - row["box"][2]
    centred = abs(shift + far) < .25 * em
    if abs(shift) <= .6 * em or centred and is_open or abs(shift + far) < 1.3 * em and _marker(rows[0]) in ("Figure", "Table"):
        return True
    if min(shift * far, abs(shift) - 2.5 * em, abs(far) - 2.5 * em) > 0 and any(abs(other["box"][2] - x) <= .5 * em for x in margins):
        return False  # a caption over two columns and the column below it
    here, there = (sum(abs(left - r["box"][0]) <= .6 * em for left in lefts) for r in (row, other))
    # The lines begin elsewhere beside a figure. An indented line begins a paragraph, or it goes on with a hanging one.
    if not ended and (min(here, there) > 1 if abs(shift) > 2.5 * em else there > here and not _marker(rows[0])):
        return True
    if not is_first or abs(shift) > 6 * em:
        return False
    # Only the first line of a paragraph starts elsewhere than the others: indented, or with the others hanging.
    if is_open or _marker(row) or not centred and (shift < 0 or not ended):
        return True
    return there >= here and (there > 1 or not centred)
