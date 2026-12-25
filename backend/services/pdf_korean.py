"""Where the words of a Korean text end.

MuPDF makes a space of a wide gap behind Latin letters only. Many Korean papers print gaps and no spaces, so that a
whole line became one word. Korean lines also break inside words: "알고리 / 즘". A paper that prints its spaces prints one
at the end of a line that ends with a word. In the others the letters beside the break tell it, by how often a word ends
between them elsewhere in the paper.
"""
from __future__ import annotations

import re
from collections import defaultdict
from itertools import pairwise

from services.pdf_paragraphs import join_lines, line_text

_HANGUL_RE = re.compile("[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]")
_GAP = .15  # of the letter size, as MuPDF has it for Latin letters. Gaps inside words are below .1, spaces above .2.
_PAGES = 40  # enough letters to learn from


def read_text(page, kind="dict", **options):
    """page.get_text(kind) with the spaces between Korean words. `line["word_ends"]` tells whether a word ends with a line.

    The box of a line leaves out the blanks at its ends: Hangul (HWP) puts the number of a formula in its place with them."""
    raw = page.get_text(kind, **options)
    if any(_HANGUL_RE.search(line_text(line)) for line in _lines(raw)):
        raw = _with_spaces(page.get_text("rawdict", **options))
        for line in _lines(raw):
            line["word_ends"] = word_ends(page.parent)
            for span in line["spans"] if kind == "dict" else ():
                span["text"] = "".join(char["c"] for char in span.pop("chars"))
    return raw


def word_ends(doc):
    """A function that tells from the texts of a line and the next one whether a word ends between them."""
    if not hasattr(doc, "_word_ends"):
        doc._word_ends = _learn(doc)
    return doc._word_ends


def _lines(raw):
    return [line for block in raw["blocks"] for line in block.get("lines", ())]


def _with_spaces(raw):
    for line in _lines(raw):
        last = None
        for span in line["spans"]:
            chars = []
            for char in span["chars"]:
                if char["c"] in "⎜⎟" and "hwpEQ" in span["font"]:  # drawn in the top tenth of its box, which is stretched
                    x0, y0, x1, y1 = char["bbox"]
                    char["bbox"] = x0, y0, x1, y0 + (y1 - y0) / 10
                if (last and not last["c"].isspace() and not char["c"].isspace() and _HANGUL_RE.search(last["c"] + char["c"])
                        and char["bbox"][0] - last["bbox"][2] > _GAP * span["size"]):
                    chars.append({**last, "c": " ", "bbox": (last["bbox"][2], last["bbox"][1], char["bbox"][0], last["bbox"][3])})
                chars.append(char)
                last = char
            span["chars"] = chars
        printed = [char["bbox"] for span in line["spans"] for char in span["chars"] if not char["c"].isspace()]
        if printed:
            line["bbox"] = tuple(edge(box[i] for box in printed) for i, edge in enumerate((min, min, max, max)))
    return raw


def _learn(doc):
    counts, breaks = defaultdict(lambda: [0, 0]), []  # {letters beside a place: [inside a word, at its end]}
    for number in range(0, len(doc), len(doc) // _PAGES + 1):
        raw = doc[number].get_text("rawdict", flags=0)
        if not any(_HANGUL_RE.search(line_text(line)) for line in _lines(raw)):
            continue
        for block in join_lines(_with_spaces(raw)["blocks"]):
            texts = [line_text(line) for line in block.get("lines", ())]
            breaks += [pair for pair in pairwise(texts) if _is_korean(*pair)]
            for text in texts:
                for place in re.finditer(r"(?<=\S)(\s*)(?=\S)", text):
                    before, behind = text[:place.start()], text[place.end():]
                    if _is_korean(before, behind):
                        for letters in ("", *sum(_sides(before, behind), ())):
                            counts[letters][bool(place[1])] += 1
    if sum(a[-1:].isspace() or b[:1].isspace() for a, b in breaks) > .1 * len(breaks):  # the paper prints its spaces
        return lambda a, b: a[-1:].isspace() or b[:1].isspace() or not _is_korean(a, b) or a[-1:] in ".,:;!?"

    inside, at_end = counts[""]
    usual = (at_end + 1) / (inside + 1)

    def chance(before, behind):
        """How many times more often than usual a word ends between these letters."""
        result = 1
        for side in _sides(before, behind):
            odds = usual
            for letters in side:  # what two letters tell counts more than what one tells, unless there are few cases
                inside, at_end = counts.get(letters, (0, 0))
                odds = (at_end + 2 * odds / (1 + odds)) / (inside + 2 / (1 + odds))
            result *= odds / usual
        return result

    # Some papers break their lines between words only.
    chances, share = [chance(a, b) for a, b in breaks], .5
    for _ in range(5):
        share = (sum(share * x / (share * x + 1 - share) for x in chances) + .5) / (len(chances) + 1)
    return lambda a, b: not _is_korean(a, b) or share * chance(a, b) > 1 - share


def _is_korean(before, behind):
    before, behind = before.strip(), behind.strip()
    return bool(before and behind and _HANGUL_RE.search(before[-1] + behind[0]))


def _sides(before, behind):
    """The one and two letters before a place, and those behind it. Latin letters are all alike, and so are digits."""
    a, b = ("".join(c if _HANGUL_RE.match(c) else "a" if c.isalpha() else "0" if c.isdigit() else c for c in part)
            for part in (before.strip()[-2:], behind.strip()[:2]))
    return ((a[-1:], ""), (a, "")), (("", b[:1]), ("", b))
