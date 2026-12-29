import os
import shutil
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import fitz
import pytest

from services import pdf_text_recovery as recovery
from services.pdf_layout import arrange_again, normalize_document
from services.pdf_parser import _extract_page, extract_pages


def test_cid_values_are_not_treated_as_unicode():
    class Page:
        def get_text(self, mode, *, flags):
            assert not flags & fitz.TEXT_CID_FOR_UNKNOWN_UNICODE
            return "Linux " + "\ufffd" * 20
    assert recovery.needs_text_recovery(Page())


@pytest.mark.parametrize("text", ["", "Greek Ελληνικά", "日本語の正常な文章です。", "العربية", "a" * 1000 + "\ufffd\ufffd\ufffd"])
def test_valid_scripts_and_sparse_missing_symbols_do_not_trigger_ocr(text):
    class Page:
        def get_text(self, mode, **_kwargs):
            return [] if mode == "blocks" else text
        def get_images(self):
            return []
        rect, derotation_matrix = fitz.Rect(0, 0, 595, 842), fitz.Matrix(1, 1)
        def get_image_info(self):
            return []
    assert not recovery.needs_text_recovery(Page())


BODY = "Every line of this paragraph can be read.\n"
UNREAD = "\ufffd" * 25 + " Linux\n"


@pytest.mark.parametrize("text, needed", [
    (BODY * 10 + "\ufffd\ufffd\ufffd\ufffd1\n" * 60, False),  # the labels of a chart
    ("The sum \ufffd of these terms is not \ufffd larger.\n" * 20, False),  # signs of a formula font
    (BODY * 10 + UNREAD * 3, True),
    (BODY + "\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\n" * 30, True),  # narrow columns and a footer
    ("Slide 1\nResults\n" + "\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\n", True),
    ("Figure 1\n\ufffd\ufffd\n", False),
])
def test_ocr_replaces_a_page_only_if_its_running_text_cannot_be_read(text, needed):
    page = SimpleNamespace(get_text=lambda mode, **_kwargs: [] if mode == "blocks" else text, rect=fitz.Rect(0, 0, 595, 842),
                           derotation_matrix=fitz.Matrix(1, 1), get_image_info=lambda: [])
    assert recovery.needs_text_recovery(page) is needed


def _scan(doc, share=1, stamp="Authorized licensed use limited to: Example University. Downloaded on May 05, 2024.", y=830, lines=1):
    page = doc.new_page()
    picture = fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 60, 80))
    picture.clear_with(200)
    page.insert_image(fitz.Rect(0, 0, 595, 842 * share), pixmap=picture, keep_proportion=False)
    for line in range(lines):
        page.insert_text((60, y - 12 * line), stamp, fontsize=7)
    return page


@pytest.mark.parametrize("options, needed", [
    ({}, True),
    ({"y": 20}, True),
    ({"share": .5}, False),  # a photo above the text
    ({"y": 400}, False),  # the title on a cover
    ({"lines": 40}, False),  # the text of the scan, which another program has read
])
def test_a_stamp_in_the_margin_is_not_the_text_of_a_scan(options, needed):
    with fitz.open() as doc:
        assert recovery.needs_text_recovery(_scan(doc, **options)) is needed


def test_a_scan_that_ocr_cannot_read_keeps_its_stamp(monkeypatch):
    def fail(*args):
        raise recovery.TextRecoveryError("pdf_ocr_failed")
    monkeypatch.setattr(recovery, "recover_text", fail)
    with fitz.open() as doc:
        result = _extract_page(_scan(doc), 1)
    assert result["text"].startswith("Authorized licensed use") and not result.get("text_recovery")


@pytest.mark.parametrize("engine", ["marker", "mineru"])
def test_the_letters_of_a_scan_have_places_when_a_model_has_read_it(tmp_path, monkeypatch, engine):
    words = "The filters of the second layer combine the signals of all channels."
    with fitz.open() as doc:
        _scan(doc, stamp="")
        doc.save(tmp_path / "scan.pdf")
    line = {"spans": [{"text": words, "bbox": (60, 90, 360, 102), "origin": (60, 100), "size": 10, "font": "", "flags": 0, "color": 0}],
            "wmode": 0, "dir": (1, 0), "bbox": (60, 90, 360, 102)}
    monkeypatch.setattr(recovery, "recover_text", lambda page, context: {"blocks": [{"type": 0, "bbox": line["bbox"], "lines": [line]}]})
    pages = [{"page_num": 1, "parser_engine": engine, "text": words, "blocks": [{"text": words, "type": 0, "bbox": [60, 90, 360, 102]}]}]
    [page] = normalize_document(pages, str(tmp_path / "scan.pdf"))
    assert page["text"] == words and page["blocks"][0]["mapping_status"] == "exact"
    assert page["text_recovery"] == "ocr" and [span["text"] for span in page["text_layer"]] == [words]
    [page] = arrange_again(pages, str(tmp_path / "scan.pdf"))  # when a paper is opened
    assert page["text"] == words and not page.get("text_recovery")


def test_missing_ocr_never_sends_corrupted_text_to_translation(monkeypatch):
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((72, 72), "Wrong glyph IDs")
        monkeypatch.setattr(recovery, "needs_text_recovery", lambda page: True)
        def fail(*args):
            raise recovery.TextRecoveryError("pdf_ocr_unavailable")
        monkeypatch.setattr(recovery, "recover_text", fail)
        result = _extract_page(page, 1)
    assert result["text"] == ""
    assert result["text_layer"] == []
    assert result["text_recovery_error"] == "pdf_ocr_unavailable"


def test_recovered_text_and_viewer_coordinates_share_one_source(monkeypatch):
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((72, 72), "Recovered text")
        raw = page.get_text("dict")
        monkeypatch.setattr(recovery, "needs_text_recovery", lambda page: True)
        monkeypatch.setattr(recovery, "recover_text", lambda *_args: raw)
        result = _extract_page(page, 1)
    assert "Recovered text" in result["text"]
    assert result["text_recovery"] == "ocr"
    assert result["text_layer"][0]["bbox"] == list(raw["blocks"][0]["lines"][0]["spans"][0]["bbox"])


def _line(top, *words, more=""):
    """A line of 30 pixels as Tesseract describes it. Words are (text, left, right) and their confidence if it is low."""
    spans = "".join(f"<span class='ocrx_word' title='bbox {left} {top} {right} {top + 30}; x_wconf {(*rest, 95)[0]}'>{text}</span>"
                    for text, left, right, *rest in words)
    return (f"<span class='ocr_line' title='bbox {words[0][1]} {top} {words[-1][2]} {top + 30}; "
            f"{more or 'baseline 0 -6; '}x_size 30; x_descenders 6; x_ascenders 6'>{spans}</span>")


def _fake_tesseract(monkeypatch, paragraphs, text="", scripts=("Latin", "Latin")):
    """Stands in for the program: names the script of a page, then leaves its result in the files asked for."""
    calls, scripts = [], iter(scripts)
    hocr = ("<html xmlns='http://www.w3.org/1999/xhtml'><body><div class='ocr_page'><div class='ocr_carea'>"
            + "".join(f"<p class='ocr_par'>{''.join(lines)}</p>" for lines in paragraphs) + "</div></div></body></html>")

    def run(command, **options):
        calls.append((command, options["input"]))
        if command[command.index("--psm") + 1] == "0":
            script = next(scripts)
            return SimpleNamespace(stdout=f"Script: {script}\n".encode() if script else b"")
        Path(command[2] + ".hocr").write_text(hocr, encoding="utf-8")
        Path(command[2] + ".txt").write_text(text, encoding="utf-8")

    monkeypatch.delenv("EASYPAPER_OCR_LANGUAGES", raising=False)
    monkeypatch.setattr(recovery, "_ocr_config", lambda: ("/models", ["deu", "eng", "jpn", "kor", "rus"]))
    monkeypatch.setattr(recovery.subprocess, "run", run)
    return calls


def _languages(calls):
    return [command[command.index("-l") + 1] for command, _ in calls if "-l" in command]


def _texts(raw):
    return [["".join(span["text"] for span in line["spans"]) for line in block["lines"]] for block in raw["blocks"]]


@pytest.mark.parametrize("pages, own, languages", [
    (["Japanese"] * 4 + ["Korean"], ["Japanese", "Korean"], ["jpn+eng", "jpn+kor+eng"]),
    # The abstract and the references of a Korean paper are in English, but Korean stands on the same pages.
    (["Latin", "Korean", "Latin", None, "Korean"], ["Korean", "Latin"], ["kor+eng", "kor+eng"]),
    # A page of few letters is taken for any script or for none.
    (["Latin", "Cyrillic", None, "Latin", None], [None, "Cyrillic"], ["deu+eng", "deu+eng+rus"]),
    (["Thai"] * 5, ["Latin", "Korean"], ["deu+eng", "kor+eng"]),
    (["Runic"] * 5, ["Latin", None], ["deu+eng", "deu+eng+jpn+kor+rus"]),
])
def test_pages_are_read_in_the_scripts_of_the_document_and_their_own(monkeypatch, pages, own, languages):
    calls = _fake_tesseract(monkeypatch, [[_line(200, ("Recovered", 200, 330))]], scripts=[*pages, *own])
    with fitz.open() as doc:
        for _ in range(12):
            doc.new_page()
        context = {}
        recovery.recover_text(doc[7], context)
        recovery.recover_text(doc[8], context)
    assert _languages(calls) == languages


def test_the_script_is_looked_for_in_the_picture_that_is_read(monkeypatch):
    """In a coarser one Latin letters were taken for Cyrillic."""
    calls = _fake_tesseract(monkeypatch, [[_line(200, ("Recovered", 200, 330))]])
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((72, 72), "Recovered")
        recovery.recover_text(page, {})
    assert len({picture for _, picture in calls}) == 1


def test_a_script_without_its_model_is_reported(monkeypatch):
    calls = _fake_tesseract(monkeypatch, [], scripts=["Thai", "Thai"])
    with fitz.open() as doc, pytest.raises(recovery.TextRecoveryError, match="pdf_ocr_language_missing"):
        recovery.recover_text(doc.new_page(), {})
    assert _languages(calls) == []


def test_ocr_gives_paragraphs_lines_and_words(monkeypatch):
    _fake_tesseract(monkeypatch, [[_line(200, ("Deep", 200, 270), ("learning", 280, 400)), _line(240, ("works.", 200, 290))],
                                  [_line(200, ("AT&amp;T", 900, 990)), _line(240, ("a", 900, 920), ("slope", 930, 1010), more="baseline .1 -8; ")]])
    with fitz.open() as doc:
        raw = recovery.recover_text(doc.new_page(), {})
    assert _texts(raw) == [["Deep learning", "works."], ["AT&T", "a slope"]]
    word, scale = raw["blocks"][0]["lines"][0]["spans"][1], 72 / 200
    assert word["origin"] == pytest.approx((280 * scale, 224 * scale))
    assert (word["bbox"][0], word["bbox"][2]) == pytest.approx((280 * scale, 400 * scale))
    assert word["bbox"][1] < 201 * scale and word["bbox"][3] > 229 * scale
    assert raw["blocks"][1]["bbox"][0] == pytest.approx(900 * scale)
    assert raw["blocks"][1]["lines"][1]["spans"][1]["origin"][1] == pytest.approx((270 - 8 + .1 * 30) * scale)


def test_words_that_are_single_letters_take_their_spaces_from_the_plain_text(monkeypatch):
    _fake_tesseract(monkeypatch, [[_line(200, ("생", 200, 228), ("성", 232, 260), ("자", 264, 292), ("모델", 300, 356), ("GAN", 364, 420))]],
                    "생성자 모델 GAN\n", ["Korean"] * 2)
    with fitz.open() as doc:
        raw = recovery.recover_text(doc.new_page(), {})
    assert _texts(raw) == [["생성자 모델 GAN"]]


def test_cells_of_a_row_are_lines_of_their_own_as_in_native_text(monkeypatch):
    _fake_tesseract(monkeypatch, [[_line(200, ("Model", 200, 280), ("A", 290, 305), ("0.91", 500, 560))]])
    with fitz.open() as doc:
        raw = recovery.recover_text(doc.new_page(), {})
    assert _texts(raw) == [["Model A", "0.91"]]


def test_what_ocr_makes_of_drawings_and_formulas_is_left_out(monkeypatch):
    _fake_tesseract(monkeypatch, [[_line(200, ("A", 200, 220, 5), ("clear", 230, 300), ("sentenee", 310, 420, 30))],
                                  [_line(400, ("a|", 200, 230, 12), ("—e", 240, 280, 60))]])
    with fitz.open() as doc:
        raw = recovery.recover_text(doc.new_page(), {})
    assert _texts(raw) == [["A clear sentenee"]]


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_ocr_boxes_stand_where_native_text_would(monkeypatch, rotation):
    """Text upright for the reader of a turned page, once printed and once read by OCR."""
    with fitz.open() as doc:
        page = doc.new_page()
        page.set_rotation(rotation)
        page.insert_text(fitz.Point(72, 100) * page.derotation_matrix, "Upright", fontsize=11, rotate=rotation)
        native = page.get_text("dict")["blocks"][0]["lines"][0]
        left, right = 200, 200 + round(fitz.get_text_length("Upright", fontsize=11) / .36)
        _fake_tesseract(monkeypatch, [[_line(254, ("Upright", left, right))]])
        line = recovery.recover_text(page, {})["blocks"][0]["lines"][0]
    assert line["dir"] == pytest.approx(native["dir"], abs=.01)
    assert line["spans"][0]["origin"] == pytest.approx(native["spans"][0]["origin"], abs=.5)
    assert line["bbox"] == pytest.approx(native["bbox"], abs=3)


def test_turned_text_on_a_scan_keeps_its_direction(monkeypatch):
    _fake_tesseract(monkeypatch, [[_line(200, ("Accuracy", 100, 130), more="textangle 90; ")]])
    with fitz.open() as doc:
        line = recovery.recover_text(doc.new_page(), {})["blocks"][0]["lines"][0]
    assert line["dir"] == pytest.approx((0, -1), abs=.01)
    assert line["bbox"] == pytest.approx([36, 72, 46.8, 82.8])


def test_the_parts_of_hangul_syllables_are_joined_for_the_layout_analysis(monkeypatch):
    dark = {}
    for script in ("Korean", "Japanese"):
        calls = _fake_tesseract(monkeypatch, [[_line(200, ("I", 200, 210))]], scripts=[script] * 2)
        with fitz.open() as doc:
            page = doc.new_page()
            page.insert_text((72, 72), "I I I I I I", fontsize=10)
            recovery.recover_text(page, {})
        dark[script] = sum(value < 128 for value in fitz.Pixmap(calls[-1][1]).samples)
    assert dark["Korean"] > 1.5 * dark["Japanese"]


@pytest.mark.parametrize("result", [[], recovery.subprocess.CalledProcessError(1, "tesseract"),
                                    recovery.subprocess.TimeoutExpired("tesseract", 1)])
def test_a_page_that_ocr_cannot_read_is_reported(monkeypatch, result):
    _fake_tesseract(monkeypatch, result if result == [] else [])
    if result:
        run = recovery.subprocess.run
        monkeypatch.setattr(recovery.subprocess, "run", lambda command, **options: (
            run(command, **options) if "0" in command else (_ for _ in ()).throw(result)))
    with fitz.open() as doc, pytest.raises(recovery.TextRecoveryError, match="pdf_ocr_failed"):
        recovery.recover_text(doc.new_page(), {})


@pytest.mark.skipif(not shutil.which("tesseract"), reason="needs the tesseract program")
def test_a_scan_is_read_column_by_column_while_the_server_goes_on(monkeypatch):
    monkeypatch.delenv("EASYPAPER_OCR_LANGUAGES", raising=False)
    left = "The first column tells how the samples were taken from the river and how long they were kept in the dark. " * 6
    right = "Another column reports what the instruments measured after the third week of the long experiment. " * 6
    with fitz.open() as printed, fitz.open() as scanned:
        page = printed.new_page()
        page.insert_textbox((60, 80, 290, 700), left, fontsize=10, fontname="tiro")
        page.insert_textbox((315, 86, 545, 700), right, fontsize=10, fontname="tiro")
        scan = scanned.new_page()
        scan.insert_image(scan.rect, pixmap=page.get_pixmap(dpi=200))
        beats, done = [time.monotonic()], threading.Event()

        def beat():
            while not done.wait(.01):
                beats.append(time.monotonic())

        other = threading.Thread(target=beat)
        other.start()
        try:
            result = _extract_page(scan, 1)
        finally:
            done.set()
            other.join()
    assert result["text_recovery"] == "ocr"
    assert " ".join(result["text"].split()) == f"{left}{right}".strip()
    assert max(b - a for a, b in zip(beats, beats[1:])) < .5 * (beats[-1] - beats[0])


@pytest.mark.skipif(not shutil.which("tesseract"), reason="needs the tesseract program")
@pytest.mark.parametrize("turn, corner", [(90, (0, 1)), (180, (1, 1)), (270, (1, 0))])
def test_a_page_that_was_scanned_on_its_side_is_read(tmp_path, monkeypatch, turn, corner):
    monkeypatch.setenv("EASYPAPER_OCR_LANGUAGES", "eng")
    if not Path(recovery._ocr_config()[0], "osd.traineddata").exists():
        pytest.skip("needs the model that tells the direction of a page")
    text = "The first column tells how the samples were taken from the river and how long they were kept in the dark. " * 12
    with fitz.open() as printed, fitz.open() as scanned:
        page = printed.new_page()
        page.insert_textbox((60, 80, 535, 760), text, fontsize=12, fontname="tiro")
        scan = scanned.new_page() if turn == 180 else scanned.new_page(width=842, height=595)
        scan.insert_image(scan.rect, pixmap=page.get_pixmap(dpi=200), rotate=turn)
        scanned.save(tmp_path / "scan.pdf")
    [page] = extract_pages(str(tmp_path / "scan.pdf"), "pymupdf")
    assert " ".join(page["text"].split()) == text.strip() and not page["layout"]["reasons"]
    size = (595, 842) if turn == 180 else (842, 595)
    assert (page["layout"]["width"], page["layout"]["height"]) == size
    x0, y0, x1, y1 = page["blocks"][0]["source_chars"][0]
    # The first word stands 60 pt from the left and 80 pt from the top of the printed page.
    assert all(abs(side * full - middle) < 120 for side, full, middle in zip(corner, size, ((x0 + x1) / 2, (y0 + y1) / 2)))


def test_recovery_endpoint_is_owned(test_client, monkeypatch):
    from routers import upload
    monkeypatch.setitem(upload.sessions, "recovery-doc", {
        "username": "testuser", "pages": [{"page_num": 1, "text_recovery": "ocr",
        "text_layer": [{"text": "日本語", "bbox": [10, 20, 50, 30]}]}],
    })
    response = test_client.get("/api/pdf-text/recovery-doc/1")
    assert response.status_code == 200
    assert response.json()["spans"][0]["text"] == "日本語"
    assert test_client.get("/api/pdf-text/recovery-doc/2").status_code == 404
    upload.sessions["recovery-doc"]["username"] = "someone-else"
    assert test_client.get("/api/pdf-text/recovery-doc/1").status_code in {403, 404}


@pytest.mark.parametrize("source", ["auto", "ja"])
def test_failed_ocr_explains_recovery_instead_of_wrong_language(test_client, monkeypatch, source):
    from routers import upload
    monkeypatch.setitem(upload.sessions, "failed-ocr", {
        "username": "testuser", "detected_source_language": "und", "total_pages": 1,
        "pages": [{"page_num": 1, "text": "", "text_recovery": "failed",
                   "text_recovery_error": "pdf_ocr_unavailable"}],
    })
    response = test_client.get(f"/api/translate/failed-ocr/1?source_lang={source}")
    assert response.status_code == 422
    assert response.json()["code"] == "pdf_ocr_unavailable"


@pytest.mark.parametrize("source", ["auto", "ja"])
def test_recovered_japanese_reaches_translation_with_correct_source(test_client, monkeypatch, source):
    from routers import upload, translate
    text = "Linux の基本ソフトについて学習します。"
    monkeypatch.setitem(upload.sessions, "translated-ocr", {
        "username": "testuser", "detected_source_language": "ja", "total_pages": 1,
        "metadata": {}, "pages": [{"page_num": 1, "text": text, "text_recovery": "ocr"}],
    })
    received = []
    async def stream(value, **kwargs):
        received.append((value, kwargs["source_lang"]))
        yield "[S0] Linux의 기본 소프트웨어를 학습합니다."
    monkeypatch.setattr(translate, "stream_translation", stream)
    monkeypatch.setattr(translate, "get_trans_provider", lambda: "ollama")
    monkeypatch.setattr(translate, "lib_save_translation", lambda *a, **k: None)
    response = test_client.get(f"/api/translate/translated-ocr/1?source_lang={source}&ignore_math=true")
    assert response.status_code == 200
    assert received and received[0][1] == "ja" and text in received[0][0]
    assert '"done": true' in response.text


def test_rebuilt_cache_corrects_old_greek_detection(isolated_dirs, tmp_path, monkeypatch):
    from routers import upload
    monkeypatch.setattr(upload, "sessions", {})
    path = tmp_path / "old-japanese.pdf"
    with fitz.open() as doc:
        doc.new_page()
        doc.save(path)
    isolated_dirs["db"].db_save_document(
        "old-japanese", "testuser", "old-japanese.pdf", str(path), 1, {},
        source_language="ja", detected_source_language="el",
    )
    text = "本研究では、多言語文書の言語を安定して判定する方法を提案しました。" * 8
    monkeypatch.setattr(upload, "extract_pages", lambda *a, **k: [{"page_num": 1, "text": text, "text_recovery": "ocr"}])
    assert upload.ensure_session("old-japanese")
    stored = isolated_dirs["db"].db_get_document("old-japanese")
    assert stored["detected_source_language"] == "ja"
    assert stored["source_language"] == "ja"
    assert upload.sessions["old-japanese"]["detected_source_language"] == "ja"


@pytest.mark.skipif(not os.environ.get("EASYPAPER_TEST_JAPANESE_PDF"), reason="User PDF is not redistributed")
def test_linux_textbook_needs_no_ocr(monkeypatch):
    from services.languages import detect_document_language
    monkeypatch.setattr(recovery, "recover_text", lambda *_args: pytest.fail("OCR was used"))
    with fitz.open(os.environ["EASYPAPER_TEST_JAPANESE_PDF"]) as doc:
        assert recovery.needs_text_recovery(doc[10])
        result = _extract_page(doc[10], 11)
    assert "Linux" in result["text"] and "基本ソフト" in result["text"]
    assert detect_document_language([result])["language"] == "ja"
