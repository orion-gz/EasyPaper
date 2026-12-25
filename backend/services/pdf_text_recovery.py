"""Recover unmapped PDF glyphs locally; never interpret glyph IDs as Unicode."""
from __future__ import annotations

import io
import math
import os
import re
import subprocess
import tempfile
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
    visible = "".join(text.split())
    if not visible:
        return bool(page.get_images())
    # A few missing symbols do not justify replacing otherwise usable text.
    return visible.count("\ufffd") >= 3 and visible.count("\ufffd") / len(visible) >= 0.02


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
    override = os.environ.get("EASYPAPER_OCR_LANGUAGES", "").strip()
    # Fonts may cover several scripts. Detect each page independently so a
    # multilingual document can reuse one font without reusing the wrong model.
    language = override
    if not language:
        supported = set().union(*_SCRIPT_LANGUAGES.values())
        selected = [lang for lang in installed if lang in supported]
        if not selected:
            raise TextRecoveryError("pdf_ocr_language_missing")
        try:
            pixmap = page.get_pixmap(dpi=120)
            result = subprocess.run(
                ["tesseract", "stdin", "stdout", "--psm", "0", "--tessdata-dir", directory],
                input=pixmap.tobytes("png"), capture_output=True, timeout=30,
                env={**os.environ, "OMP_THREAD_LIMIT": "1"},
            )
            script = re.search(r"^Script: (.+)$", result.stdout.decode(), re.MULTILINE)
            if script and script.group(1) in _SCRIPT_LANGUAGES:
                selected = [lang for lang in installed if lang in _SCRIPT_LANGUAGES[script.group(1)]]
                if not selected:
                    raise TextRecoveryError("pdf_ocr_language_missing")
                if "eng" in installed and "eng" not in selected:
                    selected.append("eng")
        except (OSError, subprocess.SubprocessError):
            pass
        language = "+".join(selected)
    if not set(language.split("+")).issubset(installed):
        raise TextRecoveryError("pdf_ocr_language_missing")
    try:
        blocks = _read_page(page, language, directory)
    except Exception as exc:
        raise TextRecoveryError("pdf_ocr_failed") from exc
    if not blocks:
        raise TextRecoveryError("pdf_ocr_failed")
    return {"blocks": blocks}


_DPI = 200
_XHTML = "{http://www.w3.org/1999/xhtml}"


def _read_page(page: fitz.Page, language: str, directory: str) -> list[dict]:
    """The paragraphs that the tesseract program finds on a page, as get_text("dict") gives blocks.

    PyMuPDF has Tesseract built in, but holds the interpreter while it reads, which stops the server for seconds, and
    takes the page for one block of text, which mixes the lines of two columns.
    """
    picture = page.get_pixmap(dpi=_DPI).tobytes("png")
    if "kor" in language.split("+"):
        # The parts of a Hangul syllable do not touch. The layout analysis takes them for specks and loses whole lines.
        with io.BytesIO() as wider:
            Image.open(io.BytesIO(picture)).filter(ImageFilter.MinFilter(3)).save(wider, "png")
            picture = wider.getvalue()
    with tempfile.TemporaryDirectory(prefix="easypaper-ocr-") as folder:
        output = os.path.join(folder, "page")
        subprocess.run(["tesseract", "stdin", output, "-l", language, "--tessdata-dir", directory, "--dpi", str(_DPI),
                        "--psm", "3", "-c", "tessedit_create_hocr=1", "-c", "tessedit_create_txt=1"],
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
