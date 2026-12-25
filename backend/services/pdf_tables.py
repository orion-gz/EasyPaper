"""Visible drawings and pictures of a page, its tables, and a per-document cache of their bboxes.

``Page.find_tables()`` is the most expensive per-page step of PDF parsing and
both layout normalization and figure/table extraction need it. Compute it once
per page and share the result between them.
"""
from __future__ import annotations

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
    for d in page.get_drawings(extended=True):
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
