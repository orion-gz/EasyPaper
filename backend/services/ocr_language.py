"""Which MinerU text model reads a document. MinerU has one for each group of scripts, and does not choose."""
from __future__ import annotations

import logging
import re

logger = logging.getLogger(__name__)

# (model, letters, share of all letters that calls for it). Every model also reads English, so a paper with an
# English abstract and references still needs the model of its main text.
_SCRIPTS = (
    ("korean", "가-힣", .1), ("japan", "ぁ-ヿ", .1), ("ch", "一-鿿", .1), ("cyrillic", "Ѐ-ӿ", .1), ("el", "Ͱ-Ͽ", .1),
    ("arabic", "؀-ۿ", .1), ("devanagari", "ऀ-ॿ", .1), ("th", "฀-๿", .1), ("latin", "À-ÖØ-öø-ɏ", .01),
)
# MinerU's "ch" model reads English, Chinese, Japanese and accented Latin. These cover what it cannot.
_OTHER_MODELS = ("korean", "cyrillic", "arabic", "devanagari", "th", "el")


def text_model(text: str) -> str:
    letters = sum(char.isalpha() for char in text)
    return next((model for model, chars, share in _SCRIPTS
                 if letters >= 40 and len(re.findall(f"[{chars}]", text)) >= letters * share), "en")


def scan_model(pdf_path: str) -> str:
    """Choose from the page images, inside MinerU's own environment. Falls back to English."""
    try:
        return _scan_model(pdf_path)
    except Exception as e:  # a model that cannot be downloaded, an unreadable file: the parse itself reports those
        logger.warning("Could not detect the language of a scan, reading it as English: %s", e)
        return "en"


def _scan_model(pdf_path: str) -> str:
    import fitz
    import numpy
    from mineru.model.ocr.pytorch_paddle import PytorchPaddleOCR

    reader = PytorchPaddleOCR(lang="ch")
    lines = []
    with fitz.open(pdf_path) as doc:
        # The first page can be a cover or an abstract in another language, the last ones are references.
        n = len(doc)
        first = sorted({0, n // 3, n * 2 // 3})
        # Pages of photographs or a cover give next to nothing, so a few more are looked at then.
        more = [i for i in dict.fromkeys((n // 6, n // 2, n * 5 // 6, n - 1, n // 12, n * 7 // 12)) if i not in first]
        for count, index in enumerate(first + more):
            if count >= len(first) and len(lines) >= 12:
                break
            page = doc[index]
            zoom = min(150 / 72, 2000 / max(page.rect.width, page.rect.height))  # a photographed spread can be huge
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), colorspace=fitz.csRGB, alpha=False)
            image = numpy.frombuffer(pix.samples, numpy.uint8).reshape(pix.h, pix.w, 3)[:, :, ::-1].copy()
            crops = []
            for box in reader.ocr(image, rec=False)[0] or []:
                xs, ys = [int(x) for x, _ in box], [int(y) for _, y in box]
                crop = image[max(min(ys), 0):max(ys), max(min(xs), 0):max(xs)]
                if crop.shape[0] >= crop.shape[1] * 1.5:  # a column of vertical print: MinerU reads it turned
                    crop = numpy.rot90(crop)
                if crop.shape[1] > crop.shape[0] > 0:
                    crops.append(crop)
            # The start of a line tells its script, and reading takes time in proportion to the width.
            lines += [crop[:, :crop.shape[0] * 12] for crop in sorted(crops, key=lambda crop: crop.shape[1])[-12:]]
    if not lines:
        return "en"

    def read(model, crops, least):
        """The text of each line, or "" for a line the model cannot read.

        A model given a script it does not know returns wrong letters with a low score, or next to no letters
        for the width of the line with a high one.
        """
        return [text if score >= least and len(re.sub(r"\s", "", text)) * crop.shape[0] >= crop.shape[1] * .5 else ""
                for crop, (text, score) in zip(crops, model.ocr(crops, det=False)[0])]

    # Measured on MinerU 3.4: .93 and up for a script "ch" knows, .87 and below for the lines of another.
    texts = read(reader, lines, .9)
    unread = [crop for crop, text in zip(lines, texts) if not text]
    if len(unread) >= len(lines) * .1:
        sample = unread[::-(-len(unread) // 6)]  # six at most, from all the pages
        for name in _OTHER_MODELS:
            chars = next(chars for model, chars, _ in _SCRIPTS if model == name)
            try:
                # An old print scores .5 to .9 even with the right model. What tells the scripts apart is that a
                # wrong model finds no letters of its own.
                found = read(PytorchPaddleOCR(lang=name), sample, .5)
            except Exception as e:
                logger.warning("MinerU's %s text model is unavailable: %s", name, e)
                continue
            own = [text for text in found
                   if len(re.findall(f"[{chars}]", text)) >= max(2, sum(char.isalpha() for char in text) * .3)]
            # The second half keeps a few formulas from making an English paper Greek.
            if len(own) * 3 >= len(sample) and len(own) * len(unread) >= len(sample) * len(lines) * .1:
                return name
    return text_model("".join(texts))
