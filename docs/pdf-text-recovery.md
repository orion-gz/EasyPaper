# PDF text recovery

Some PDFs contain visible glyphs but no Unicode mapping. Interpreting their CID
numbers as Unicode can produce plausible Greek, Arabic, or other unrelated text.
EasyPaper checks extraction with `TEXT_CID_FOR_UNKNOWN_UNICODE` disabled. The
original PDF is not modified or uploaded to an OCR service. Translation and the
selectable viewer layer share the recovered text and its page coordinates.

macOS drops the Unicode mapping of Chinese, Japanese and Korean fonts when it saves
a PDF again, but the letters often keep the numbers of Adobe's character collection
for the language (Adobe-Japan1, -GB1, -CNS1 or -Korea1). When the text of such fonts
makes sense in one of these collections, because the characters that every text of
the language repeats make up at least a fifth of it, it is read exactly and at once.

Pages with other substantial unmapped text, and scans, are read by local Tesseract
OCR. A page counts as a scan also if its only text is what an archive has printed in
the margin of the picture. When Marker or MinerU has read a scan, their text is kept
and Tesseract adds the place of each word, which selection and highlights need.

Tesseract runs as a program of its own, so the server keeps answering while a page
is read. Its layout analysis separates columns and paragraphs. With its model `osd`,
which the packages below include, it also reads pages that were scanned on their side
or upside down.

Docker includes Tesseract language models. For native installations:

- Debian/Ubuntu: `sudo apt-get install tesseract-ocr tesseract-ocr-all`
- macOS: `brew install tesseract tesseract-lang`
- Windows: install Tesseract, add its executable directory to PATH, and install
  the source language's traineddata files in its tessdata directory.

`TESSDATA_PREFIX` may point to the tessdata directory. By default, the detected
scripts of the document and of each page select from the installed models, with
English for mixed technical terms. Set
`EASYPAPER_OCR_LANGUAGES=jpn+eng` (or any installed Tesseract language codes) to
override that selection. Restart the backend and reparse documents after changing
models or this setting. Missing models are reported as recovery failures; damaged
glyph IDs are never used as translation input.

OCR is approximate and slower than native extraction. Verify commands, numbers,
and small text against the original page. Normal Unicode PDFs retain native text
and do not need OCR. PDF.js CMaps, fallback fonts, and WASM resources are bundled
locally for development, production, and desktop rendering.

To exercise the original 250-page Japanese textbook without redistributing it:

```sh
EASYPAPER_TEST_JAPANESE_PDF=/path/to/Linux標準教科書_ver3.0.2.pdf \
  python -m pytest backend/tests/test_pdf_text_recovery.py
```
