"""Recover unmapped PDF glyphs locally; never interpret glyph IDs as Unicode."""
from __future__ import annotations

import io
import math
import os
import re
import subprocess
import tempfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree

import fitz
from PIL import Image, ImageFilter

from services.pdf_paragraphs import _bounds


class TextRecoveryError(RuntimeError):
    def __init__(self, code):
        super().__init__(code)
        self.document_task_error_code = code


def needs_text_recovery(page: fitz.Page) -> bool:
    text = page.get_text("text", flags=fitz.TEXTFLAGS_TEXT & ~fitz.TEXT_CID_FOR_UNKNOWN_UNICODE)
    lines = [line for line in ("".join(line.split()) for line in text.splitlines()) if line]
    if not lines:
        return bool(page.get_images())

    def unread(lines):
        letters = "".join(lines)
        missing = letters.count("\ufffd")
        return missing / len(letters) if missing >= 3 else 0

    # OCR replaces the whole page. The labels of a chart and some signs in formulas do not justify that if the lines
    # of text can be read.
    return unread(lines) >= .5 or unread([line for line in lines if len(line) >= 20] or lines) >= .07 or (
        len("".join(lines)) < 400 and is_stamped_scan(page))


def is_stamped_scan(page: fitz.Page) -> bool:
    """Whether the only text of a scanned page is what an archive has printed in its margin."""
    full, margin = page.rect * page.derotation_matrix, .08
    pictures = sum(abs(fitz.Rect(picture["bbox"]) & full) for picture in page.get_image_info())
    inner = full + (margin * full.width, margin * full.height, -margin * full.width, -margin * full.height)
    texts = [fitz.Rect(block[:4]) for block in page.get_text("blocks", flags=0)]
    return bool(texts) and pictures > .8 * abs(full) and not any(inner.contains((box.tl + box.br) / 2) for box in texts)


def text_layer(raw: dict) -> list[dict]:
    """The text of a page for the viewer, which cannot read it from the file."""
    lines = [[span for span in line["spans"] if span["text"].strip()] for block in raw["blocks"] for line in block.get("lines", [])]
    return [{"text": span["text"], "bbox": list(span["bbox"]), "hasEOL": span is line[-1]} for line in lines for span in line]


def turn_upright(raw: dict, page: fitz.Rect) -> fitz.Matrix | None:
    """Turn what was read on a page that lies on its side or stands on its head, since the rules for columns and
    paragraphs expect lines from left to right. Returns the way from the page to the turned one."""
    directions = Counter()
    for block in raw["blocks"]:
        for line in block["lines"]:
            directions[tuple(map(round, line["dir"]))] += sum(len(span["text"]) for span in line["spans"])
    x, y = directions.most_common(1)[0][0]
    if abs(x) + abs(y) != 1 or x == 1:
        return None
    turn = fitz.Matrix(x, -y, y, x, 0, 0)
    corner = (page * turn).tl
    turn = turn * fitz.Matrix(1, 0, 0, 1, -corner.x, -corner.y)
    raw["blocks"] = turn_boxes(raw["blocks"], turn)
    for block in raw["blocks"]:
        for line in block["lines"]:
            along = fitz.Point(line["dir"]) * turn - fitz.Point(0, 0) * turn
            line["dir"] = tuple(along)
            for span in line["spans"]:
                span["origin"] = tuple(fitz.Point(span["origin"]) * turn)
    return turn


def turn_boxes(value, turn: fitz.Matrix):
    """A copy of blocks with every box in them turned."""
    if isinstance(value, dict):
        return {key: turn_boxes(item, turn) for key, item in value.items()}
    if not isinstance(value, (list, tuple)):
        return value
    if len(value) == 4 and all(isinstance(item, (int, float)) for item in value):
        return list(fitz.Rect(value) * turn)
    return [turn_boxes(item, turn) for item in value]


def _ocr_config() -> tuple[str, list[str]]:
    try:
        result = subprocess.run(["tesseract", "--list-langs"], capture_output=True,
                                text=True, check=True, timeout=15)
        match = re.search(r'"([^"]+)"', result.stdout)
        directory = os.environ.get("TESSDATA_PREFIX") or (match.group(1) if match else "")
        languages = sorted(path.stem for path in Path(directory).glob("*.traineddata")
                           if path.stem not in {"osd", "equ"}) if directory else []
        if not languages:
            raise TextRecoveryError("pdf_ocr_unavailable")
        return directory, languages
    except (OSError, subprocess.SubprocessError) as exc:
        raise TextRecoveryError("pdf_ocr_unavailable") from exc


_SCRIPT_LANGUAGES = {
    "Japanese": {"jpn", "jpn_vert"}, "Korean": {"kor", "kor_vert"},
    "Han": {"chi_sim", "chi_tra", "jpn"},
    "Arabic": {"ara", "fas", "urd"}, "Hebrew": {"heb"},
    "Cyrillic": {"rus", "ukr", "bul", "srp"}, "Greek": {"ell"},
    "Devanagari": {"hin", "mar", "nep"}, "Bengali": {"ben"}, "Thai": {"tha"},
    "Latin": {"eng", "deu", "fra", "spa", "por", "ita", "nld", "pol", "ces",
              "slk", "hrv", "slv", "swe", "dan", "nor", "fin", "est", "lav",
              "lit", "tur", "ind", "vie", "swa"},
}


def recover_text(page: fitz.Page, context: dict) -> dict:
    """Return OCR blocks in the same unrotated point coordinates as get_text."""
    if "config" not in context:
        context["config"] = _ocr_config()
    directory, installed = context["config"]
    picture = _picture(page)
    language = os.environ.get("EASYPAPER_OCR_LANGUAGES", "").strip()
    if not language:
        def languages(scripts):
            wanted = set().union(*(_SCRIPT_LANGUAGES.get(script, ()) for script in scripts))
            return [lang for lang in installed if lang in wanted]

        if not languages(_SCRIPT_LANGUAGES):
            raise TextRecoveryError("pdf_ocr_language_missing")
        if "script" not in context:
            context["script"] = _usual_script(page.parent, directory)
        # Fonts may cover several scripts. Detect each page independently so a
        # multilingual document can reuse one font without reusing the wrong model.
        usual, own = context["script"], _script(picture, directory)
        # English is read along anyway, so an English page in a paper of another script needs nothing more.
        selected = own == "Latin" and languages([usual]) or languages(
            {usual, own} & _SCRIPT_LANGUAGES.keys() or _SCRIPT_LANGUAGES)
        if not selected:
            raise TextRecoveryError("pdf_ocr_language_missing")
        if "eng" in installed and "eng" not in selected:
            selected.append("eng")
        language = "+".join(selected)
    if not set(language.split("+")).issubset(installed):
        raise TextRecoveryError("pdf_ocr_language_missing")
    try:
        blocks = _read_page(page, picture, language, directory)
    except Exception as exc:
        raise TextRecoveryError("pdf_ocr_failed") from exc
    if not blocks:
        raise TextRecoveryError("pdf_ocr_failed")
    return {"blocks": blocks}


_DPI = 200
_XHTML = "{http://www.w3.org/1999/xhtml}"


def _picture(page: fitz.Page) -> bytes:
    return page.get_pixmap(dpi=_DPI).tobytes("png")


def _script(picture: bytes, directory: str) -> str | None:
    """The script that Tesseract takes a page for."""
    try:
        output = subprocess.run(["tesseract", "stdin", "stdout", "--psm", "0", "--tessdata-dir", directory],
                                input=picture, capture_output=True, timeout=30,
                                env={**os.environ, "OMP_THREAD_LIMIT": "1"}).stdout.decode()
    except (OSError, subprocess.SubprocessError):
        return None
    script = re.search(r"^Script: (.+)$", output, re.MULTILINE)
    return script and script[1]


def _usual_script(document: fitz.Document, directory: str) -> str | None:
    """The script of a document, looking at five pages."""
    pages = sorted({len(document) * part // 5 for part in range(5)})
    found = Counter(_script(_picture(document[at]), directory) for at in pages)
    del found[None]
    # Papers in any script have pages in English, such as their references. English papers have none in another script.
    others = {script: count for script, count in found.items() if script != "Latin" and 3 * count >= len(pages)}
    return max(others or found, key=found.get, default=None)


def _read_page(page: fitz.Page, picture: bytes, language: str, directory: str) -> list[dict]:
    """The paragraphs that the tesseract program finds on a page, as get_text("dict") gives blocks.

    PyMuPDF has Tesseract built in, but holds the interpreter while it reads, which stops the server for seconds, and
    takes the page for one block of text, which mixes the lines of two columns.
    """
    if "kor" in language.split("+"):
        # The parts of a Hangul syllable do not touch. The layout analysis takes them for specks and loses whole lines.
        with io.BytesIO() as wider:
            Image.open(io.BytesIO(picture)).filter(ImageFilter.MinFilter(3)).save(wider, "png")
            picture = wider.getvalue()
    with tempfile.TemporaryDirectory(prefix="easypaper-ocr-") as folder:
        output = os.path.join(folder, "page")
        subprocess.run(["tesseract", "stdin", output, "-l", language, "--tessdata-dir", directory, "--dpi", str(_DPI),
                        "--psm", "1" if Path(directory, "osd.traineddata").exists() else "3",  # 1 turns a page that lies on its side
                        "-c", "tessedit_create_hocr=1", "-c", "tessedit_create_txt=1"],
                       input=picture, capture_output=True, check=True, timeout=600,
                       env={**os.environ, "OMP_THREAD_LIMIT": "1"})
        paragraphs = list(ElementTree.parse(output + ".hocr").iter(f"{_XHTML}p"))
        plain = Path(output + ".txt").read_text(encoding="utf-8")
    # In hOCR every letter of Korean, Chinese and Japanese can be a word. Only the plain text tells their spaces.
    spaced = {"".join(line.split()): line.strip() for line in plain.splitlines()}
    to_points = fitz.Matrix(72 / _DPI, 72 / _DPI) * page.derotation_matrix
    blocks = []
    for paragraph in paragraphs:
        words = _words(paragraph)
        # Drawings and formulas give words too, but Tesseract is not sure of them.
        if sum(word["x_wconf"][0] * len(text) for word, text in words) >= 45 * sum(len(text) for _, text in words) > 0:
            lines = [piece for line in paragraph for piece in _line_pieces(line, spaced, to_points)]
            blocks.append({"type": 0, "bbox": _bounds(lines), "lines": lines})
    return blocks


def _measures(element) -> dict[str, list[float]]:
    """The numbers in the title of an hOCR element, such as "bbox 10 20 30 40; x_wconf 95"."""
    return {name: [float(number) for number in numbers.split()]
            for name, numbers in re.findall(r"(\w+)((?: -?[\d.]+)+)", element.get("title", ""))}


def _words(element) -> list[tuple[dict, str]]:
    words = [(_measures(word), "".join(word.itertext()).strip())
             for word in element.iter(f"{_XHTML}span") if word.get("class") == "ocrx_word"]
    return [(word, text) for word, text in words if text]


def _line_pieces(element, spaced: dict[str, str], to_points: fitz.Matrix) -> list[dict]:
    """A line with a span for each word, cut at wide gaps like the lines of native text."""
    words, line = _words(element), _measures(element)
    if not words:
        return []
    left, top, _, bottom = line["bbox"]
    size, angle = line.get("x_size", [bottom - top])[0], math.radians(line.get("textangle", [0])[0])
    slope, base = line.get("baseline", (0, 0))
    texts = [text for _, text in words]
    rest = spaced.get("".join(texts)) or " ".join(texts)
    pieces, end = [], None
    for word, text in words:
        x0, y0, x1, y1 = word["bbox"]
        foot = y1
        if not angle:  # words are as high as their letters, but native text is as high as its font
            foot = bottom + base + slope * (x0 - left)
            y0, y1 = foot - .9 * size, foot + .2 * size
        if end is None or not angle and x0 - end > 1.2 * size:
            pieces.append([])
        end = x1
        rest = rest[len(text):]
        pieces[-1].append({"text": text + " " * rest[:1].isspace(), "bbox": tuple(fitz.Rect(x0, y0, x1, y1) * to_points),
                           "origin": tuple(fitz.Point(x0, foot) * to_points), "size": size * 72 / _DPI,
                           "font": "", "flags": 0, "color": 0})
        rest = rest.lstrip()
    for spans in pieces:
        spans[-1]["text"] = spans[-1]["text"].rstrip()
    along = fitz.Point(math.cos(angle), -math.sin(angle)) * to_points - fitz.Point(0, 0) * to_points
    direction = tuple(along.unit)
    return [{"spans": spans, "wmode": 0, "dir": direction, "bbox": _bounds(spans)} for spans in pieces]
