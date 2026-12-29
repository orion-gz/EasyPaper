"""Visible drawings and pictures of a page, its tables, and a per-document cache of their bboxes.

``Page.find_tables()`` is the most expensive per-page step of PDF parsing and
both layout normalization and figure/table extraction need it. Compute it once
per page and share the result between them.
"""
from __future__ import annotations

import itertools
import os
import threading
from collections import OrderedDict
from functools import lru_cache

import fitz
import pymupdf.table

_MAX_DOCS = 4
_cache: "OrderedDict[str, dict[int, list[list[float]]]]" = OrderedDict()
_lock = threading.Lock()
_finder_lock = threading.Lock()  # page.find_tables() keeps the characters and lines of its page in global variables.


class _FinderTools:
    """find_tables() makes all text boxes of the process lower while it runs, also those that another thread reads
    meanwhile, and they stay so if it fails or runs in two threads. Here it cannot; _grids() looks for text itself."""
    set_small_glyph_heights = staticmethod(lambda on=None: False)
    _insert_contents = staticmethod(fitz.TOOLS._insert_contents)


pymupdf.table.TOOLS = _FinderTools


@lru_cache(maxsize=32)
def _fingerprint(path: str, mtime_ns: int, size: int) -> str:
    from services.pdf_diagnostics import pdf_fingerprint
    return pdf_fingerprint(path)


def visible_drawings(page) -> tuple[list[dict], bool]:
    """The drawings of a page cut to their clip path, and whether that hid a part of one.

    A chart that shows 80 to 100 % draws its bars from zero, far across the text below it, and a
    hatched bar has lines that are longer than the bar.
    """
    clips, drawings, hidden = [], [], False
    try:
        found = page.get_drawings(extended=True)
    except Exception:  # A page with a broken drawing still has its text.
        return [], False
    for d in found:
        while clips and clips[-1]["level"] >= d["level"]:
            clips.pop()
        if d["type"] == "clip":
            clips.append(d)
        elif d["type"] != "group":
            if clips:
                r, clip = d["rect"], clips[-1]["scissor"]
                box = fitz.Rect(max(r.x0, clip.x0), max(r.y0, clip.y0), min(r.x1, clip.x1), min(r.y1, clip.y1))
                if max(abs(a - b) for a, b in zip(r, box)) > 1:
                    hidden = True
                    if box.x0 > box.x1 or box.y0 > box.y1:
                        continue
                    d["rect"], d["items"] = box, [("re", box, 1)]
            drawings.append(d)
    return drawings, hidden


class _PictureDevice(fitz.mupdf.FzDevice2):
    """Takes the box of every picture and colour gradient, cut to the clip path in force."""

    def __init__(self, page_box):
        super().__init__()
        self.page_box, self.boxes = page_box, []
        self.use_virtual_fill_image()
        self.use_virtual_fill_image_mask()
        self.use_virtual_fill_shade()

    def _add(self, box):
        clip = fitz.mupdf.ll_fz_device_current_scissor(self.m_internal)
        seen = [max(box.x0, clip.x0, self.page_box.x0), max(box.y0, clip.y0, self.page_box.y0),
                min(box.x1, clip.x1, self.page_box.x1), min(box.y1, clip.y1, self.page_box.y1)]
        if seen[0] < seen[2] and seen[1] < seen[3]:
            self.boxes.append(seen)

    def fill_image(self, _context, _image, matrix, *_):
        self._add(fitz.mupdf.ll_fz_transform_rect(fitz.mupdf.fz_unit_rect, matrix))

    def fill_shade(self, _context, shade, matrix, *_):
        self._add(fitz.mupdf.ll_fz_bound_shade(shade, matrix))

    fill_image_mask = fill_image


def visible_pictures(page) -> list[list[float]]:
    """The boxes of the pictures on a page, unrotated like those of get_image_info(), but only as large as a
    clip path shows them. A cropped picture and an enlarged detail are whole pictures behind a clip path."""
    rotation = page.rotation
    page.set_rotation(0)
    try:
        device = _PictureDevice(page.rect)
        fitz.mupdf.fz_run_page(fitz.mupdf.FzPage(page.this), device, fitz.mupdf.FzMatrix(), fitz.mupdf.FzCookie())
        fitz.mupdf.fz_close_device(device)
    finally:
        page.set_rotation(rotation)
    return device.boxes


def _share(a, b) -> float:
    """The part of box a that lies in box b."""
    width, height = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    return max(width, 0) * max(height, 0) / max((a[2] - a[0]) * (a[3] - a[1]), 1)


def _grids(page) -> list[list[float]]:
    """The boxes of the tables with lines around their cells. A chart without text in it is none."""
    words = page.get_text("words")
    with _finder_lock:
        boxes = [list(t.bbox) for t in page.find_tables().tables]
    # The box of a word above a chart reaches into the chart, its letters do not.
    return [b for b in boxes if any(b[0] < x1 and x0 < b[2] and b[1] < y1 - .2 * (y1 - y0) and y0 + .2 * (y1 - y0) < b[3]
                                    for x0, y0, x1, y1, *_ in words)]


def find_table_boxes(page) -> list[list[float]]:
    boxes = _grids(page)
    drawings, hidden = visible_drawings(page) if boxes else ([], False)
    if not hidden:
        return boxes
    # find_tables() also reads what a clip path hides. A second look at the visible drawings makes such a
    # table smaller or drops it. It finds no new ones, because the edge of a clip path is no line of a table.
    page.get_drawings = lambda: drawings
    try:
        visible = _grids(page)
    finally:
        del page.get_drawings
    found = []
    for box in boxes:
        near = [v for v in visible if _share(v, box) > .5 or _share(box, v) > .5]
        found += [box] if any(_share(box, v) > .9 for v in near) else [v for v in near if v not in found]
    return found


def _union(boxes) -> list[float]:
    return [*(min(b[i] for b in boxes) for i in (0, 1)), *(max(b[i] for b in boxes) for i in (2, 3))]


def _rules(boxes, axis) -> list[list[float]]:
    """The level (axis 0) or upright (axis 1) rules among some boxes. A rule can have a piece for each cell."""
    across, rows, rules = 1 - axis, [], []
    pieces = [b for b in boxes if b[across + 2] - b[across] < 3 and b[axis + 2] - b[axis] > 5]
    for piece in sorted(pieces, key=lambda b: b[across]):
        if not rows or piece[across] - rows[-1][-1][across] > 1.5:
            rows.append([])
        rows[-1].append(piece)
    for row in rows:
        rule = None
        for piece in sorted(row, key=lambda b: b[axis]):
            if rule and piece[axis] - rule[axis + 2] < 1.5:
                rule[:] = _union([rule, piece])
            else:
                rule = list(piece)
                rules.append(rule)
    return rules


def _open_rows(rule, captions, lines) -> list[float]:
    """The box of a table whose only rule is the one below its head: from its caption to the last of its rows."""
    above = [caption["bbox"][3] for caption in captions if caption["label"].startswith("Table")
             and 0 < rule[1] - caption["bbox"][3] < 80 and caption["bbox"][0] < rule[2] and caption["bbox"][2] > rule[0]]
    if not above:
        return rule
    across = [line for line in lines if line[0] < rule[2] and line[2] > rule[0]]
    rows, bottom = [], rule[3]
    for line in sorted((line for line in across if line[1] + line[3] > 2 * rule[3]), key=lambda line: line[1] + line[3]):
        if rows and (line[1] + line[3]) / 2 < bottom:
            rows[-1].append(line)
        elif line[1] - bottom < 2 * (line[3] - line[1]):
            rows.append([line])
        else:
            break
        bottom = max(bottom, line[3])
    cells = list(itertools.takewhile(lambda row: len(row) > 1 and all(
        rule[0] - 5 < line[0] and line[2] < rule[2] + 5 for line in row), rows))
    head = [line for line in across if max(above) < (line[1] + line[3]) / 2 < rule[1]]
    return _union([rule, *head, *itertools.chain(*cells)]) if len(cells) > 1 else rule


def ruled_tables(boxes, captions, lines, height) -> list[list[float]]:
    """Tables between level rules of the same length, as most papers print them.

    boxes are those of the drawings and pictures of a page, since a rule can be a thin picture. lines are the boxes of
    its lines of text, height is that of the page."""
    upright, families, tables = _rules(boxes, 1), [], []

    def is_table_rule(rule):
        """The rule of a running head or foot stands apart from the text of the page."""
        gaps = [line[1] - rule[3] if rule[1] < 65 else rule[1] - line[3]
                for line in lines if line[0] < rule[2] and line[2] > rule[0]]
        return rule[2] - rule[0] > 80 and (65 <= rule[1] and rule[3] <= height - 65 or any(-3 < gap < 6 for gap in gaps))

    def is_apart(upper, lower):
        """Whether a caption, body text or much empty space stands between two rules."""
        between = [line for line in lines if upper[1] < (line[1] + line[3]) / 2 < lower[3]
                   and line[0] < upper[2] and line[2] > upper[0]]
        for x0, y0, x1, y1 in (caption["bbox"] for caption in captions):
            # Beside "Table 2" in a cell there are other cells.
            if upper[3] < (y0 + y1) / 2 < lower[1] and x0 < upper[2] and x1 > upper[0] and not any(
                    y0 < (line[1] + line[3]) / 2 < y1 and (line[0] > x1 or line[2] < x0) for line in between):
                return True

        def is_full(line):
            """Justified text leaves no gaps in a row, also if it has two columns."""
            row = [other for other in between if abs(other[1] + other[3] - line[1] - line[3]) < 6]
            return sum(min(b[2], upper[2]) - max(b[0], upper[0]) for b in row) > .9 * (upper[2] - upper[0])
        return lower[1] - upper[3] > 100 and sum(map(is_full, between)) >= len(between) / 2

    for rule in sorted(filter(is_table_rule, _rules(boxes, 0)), key=lambda r: r[1]):
        for family in families:
            shared = min(rule[2], family[0][2]) - max(rule[0], family[0][0])
            if shared > .85 * (max(rule[2], family[0][2]) - min(rule[0], family[0][0])):
                family.append(rule)
                break
        else:
            families.append([rule])
    for family in families:
        parts = [family[:1]]
        for rule in family[1:]:
            if is_apart(parts[-1][-1], rule):
                parts.append([])
            parts[-1].append(rule)
        for part in parts:
            box = _union(part)
            # A table can have one rule, below its head. The upright rules that cross it show its rows.
            box = _union([box, *(u for u in upright if box[0] - 2 < u[0] and u[2] < box[2] + 2
                                 and any(u[1] - 2 < rule[1] < u[3] + 2 for rule in part))])
            if box[3] - box[1] < 3:
                box = _open_rows(box, captions, lines)
            if box[3] - box[1] >= 15:
                tables.append(box)
    return tables


def page_table_bboxes(page, pdf_path: str) -> list[list[float]]:
    """Return table bboxes of ``page``; detection failures yield an empty list."""
    stat = os.stat(pdf_path)
    key = _fingerprint(pdf_path, stat.st_mtime_ns, stat.st_size)
    with _lock:
        pages = _cache.setdefault(key, {})
        _cache.move_to_end(key)
        while len(_cache) > _MAX_DOCS:
            _cache.popitem(last=False)
        if page.number in pages:
            return [list(b) for b in pages[page.number]]
    try:
        boxes = find_table_boxes(page)
    except Exception:
        boxes = []
    with _lock:
        pages[page.number] = boxes
    return [list(b) for b in boxes]
