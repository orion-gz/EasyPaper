"""The labels around a figure: the ticks and titles of its axes, a legend, the names of its rows.

Drawings and pictures end where their lines and pixels end. The region of a chart would cut through its labels, and in
the text of the page they would stand between the sentences. Labels differ from the text by font, size or direction.
"""
from __future__ import annotations

import math
import re
from collections import Counter

from services.pdf_paragraphs import _WIDE, _quantile

_NUMBER_RE = re.compile(r"[A-Za-z]|[\d.,:%\s\-−–+×·eEkKMB$€/()°]*\d[\d.,:%\s\-−–+×·eEkKMB$€/()°]*")  # "0.5", "1e-3", "10k", "$4.19", or the letter of a panel
_ADDRESS_RE = re.compile(r"https?:|www\.|\S@[^\W\d]\S*\.\w")  # not "Pass@k" or "mAP@0.5"
_REACH, _REACH_OF_OWN_FONT, _REACH_OF_LINES = 14, 30, 3  # in pt


def _family(font):
    """One name for "NimbusRomNo9L-Medi" and "NimbusRomNo9L-Regu", and one for "CMR10" and "CMBX12"."""
    return re.match(r"(?:CM|SF|LM|EC)(?=[A-Z\d])|[^-,+]{0,8}", font)[0]


def _length(text):
    """The number of words up to a wide gap, two letters of Chinese, Japanese or Korean counting as one."""
    return max(max(len(part.split()), len(re.findall(rf"[{_WIDE}\uac00-\ud7a3]", part)) / 2) for part in re.split(r"\s{3,}", text))


def surroundings(blocks, apart, head=-math.inf, foot=math.inf):
    """The lines of a page that can be labels, as (box, families of its fonts that the text does not use, size, whether
    it is larger than the text), and the boxes of all others, into which no figure reaches: running text, addresses,
    what stands in the boxes `apart` (captions and formulas) or beyond the running head or foot."""
    rows = []
    for at, block in enumerate(blocks):
        for line in block.get("lines", []):
            text = "".join(span["text"] for span in line["spans"]).strip()
            if text:
                rows.append((line["bbox"], text, frozenset(_family(span["font"]) for span in line["spans"]),
                             max(span["size"] for span in line["spans"]), abs(line["dir"][0]) < .5,
                             any(_inside(line["bbox"], box) for box in apart), at))
    prose = [row for row in rows if _length(row[1]) >= 8 and not row[4] and not row[5]]
    size = _quantile([(height, len(text)) for _, text, _, height, *_ in prose], .5) or math.inf
    letters = Counter()
    for _, text, fonts, *_ in prose:
        letters.update(dict.fromkeys(fonts, len(text)))
    body = {font for font, count in letters.items() if count > .1 * sum(len(row[1]) for row in prose)}
    # A note in small letters is known by its long rows, and with it its last row, which can be as short as a label.
    notes = {(at, fonts) for _, text, fonts, _, _, is_apart, at in rows
             if not is_apart and not _NUMBER_RE.fullmatch(text) and _length(text) > (9 if fonts - body else 4)}
    labels, walls = [], []
    for box, text, fonts, height, turned, is_apart, at in rows:
        is_text = not turned and (fonts <= body and height > .9 * size and not _NUMBER_RE.fullmatch(text) or (at, fonts) in notes)
        if is_text or is_apart or _ADDRESS_RE.search(text) or box[3] <= head + 1 or box[1] >= foot - 1:
            walls.append(box)
        else:
            is_large = height > (1.5 if turned else 1.15) * size and any(len(word) > 2 for word in text.split())
            labels.append((box, fonts - body, height, is_large))
    return labels, walls


def _inside(box, other, slack=1):
    return (box[0] >= other[0] - slack and box[1] >= other[1] - slack
            and box[2] <= other[2] + slack and box[3] <= other[3] + slack)


def _meets(a, b):
    return a[0] < b[2] - 1 and b[0] < a[2] - 1 and a[1] < b[3] - 1 and b[1] < a[3] - 1


def _gap(a, b):
    """How far two boxes are apart, across or down, whichever is more."""
    return max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3], 0)


def with_labels(figures, labels, walls, pieces):
    """The regions of the figures of a page with the labels around them, and the pieces that are drawn there: the strokes
    of a legend, the scale of a heat map. The nearest one comes first, so that a label between two figures goes to its
    own, and leads to the next. `pieces` are (box, whether it is a picture)."""
    rects = [list(box) for box in figures]
    fonts = [{} for _ in rects]

    def note_fonts(i, label):
        """A label in a font of the figure and of about the same size belongs to it, a heading in this font does not."""
        for font in label[1]:
            fonts[i][font] = max(fonts[i].get(font, 0), label[2])

    for i, rect in enumerate(rects):
        for label in labels:
            if _inside(label[0], rect):
                note_fonts(i, label)
    parts = [(*label[:3], -1 if label[3] else _REACH) for label in labels] + [
        (box, (), 0, _REACH if is_picture or max(box[2] - box[0], box[3] - box[1]) <= 30 else _REACH_OF_LINES)
        for box, is_picture in pieces]

    def reach(i, part):
        return _REACH_OF_OWN_FONT if any(part[2] <= 1.25 * fonts[i].get(font, 0) for font in part[1]) else part[3]

    large = [[part for part in parts if part[3] < 0 and not _meets(rect, part[0])] for rect in rects]
    around = [[wall for wall in walls if not _meets(rect, wall)] for rect in rects]
    others = [[j for j, other in enumerate(rects) if j != i and not _meets(rect, other)] for i, rect in enumerate(rects)]
    left = {(i, j) for i, rect in enumerate(rects) for j, part in enumerate(parts) if not _inside(part[0], rect, 0)}
    while True:
        near = [(gap, i, j) for i, j in left if (gap := _gap(rects[i], parts[j][0])) <= reach(i, parts[j])]
        if not near:
            return rects
        _, i, j = min(near)
        left.discard((i, j))
        box, rect = parts[j][0], rects[i]
        grown = [min(rect[0], box[0]), min(rect[1], box[1]), max(rect[2], box[2]), max(rect[3], box[3])]
        if not (any(_meets(grown, wall) for wall in around[i]) or any(_meets(grown, rects[k]) for k in others[i])
                or any(part is not parts[j] and reach(i, part) < 0 and _meets(grown, part[0]) for part in large[i])):
            rects[i] = grown
            note_fonts(i, parts[j])
