"""Picking MinerU's text model for a scan, whose file holds no text to tell its language from."""
import sys
import types

import fitz
import pytest

pytest.importorskip("numpy")

KOREAN = "본 논문은 어텐션 메커니즘을 이용한"
ENGLISH = "This paper proposes a method"


def _scan(path, pages=1):
    with fitz.open() as doc:
        for _ in range(pages):
            doc.new_page()
        doc.save(path)
    return str(path)


@pytest.fixture
def ocr(monkeypatch):
    """MinerU's OCR class, reading each line of the page the way the real models were measured to."""
    state = types.SimpleNamespace(lines=[], loaded=[], broken=set(), pages=0, read=[], sizes=[], vertical=False, photos=0)

    class PytorchPaddleOCR:
        def __init__(self, lang="ch", **_kwargs):
            state.loaded.append(lang)
            if lang in state.broken:
                raise RuntimeError("model could not be downloaded")
            self.lang = lang

        def ocr(self, img, det=True, rec=True):
            if det:
                assert not rec
                state.pages += 1
                state.sizes.append(max(img.shape[:2]))
                if state.pages <= state.photos:
                    return [None]
                if state.vertical:  # columns: tall boxes, whose width says which line it is once turned
                    return [[[[40 * i, 10], [40 * i + 20 + i, 10], [40 * i + 20 + i, 410], [40 * i, 410]]
                             for i in range(len(state.lines))] or None]
                # The height of a line says which one it is once it has been cut out.
                return [[[[10, 40 * i], [410, 40 * i], [410, 40 * i + 20 + i], [10, 40 * i + 20 + i]]
                         for i in range(len(state.lines))] or None]
            state.read += [(self.lang, crop.shape[1] / crop.shape[0]) for crop in img]
            return [[self.read(state.lines[crop.shape[0] - 20]) for crop in img]]

        def read(self, line):
            if isinstance(line, dict):
                return line.get(self.lang, ("", 1.0))
            known = {"ch": "en ja zh fr", "korean": "ko en", "cyrillic": "ru en", "th": "th en"}.get(self.lang, "en")
            language, text = line
            if language in known.split():
                return text, .99
            # Seen in practice: nothing at all with full confidence, or a few wrong letters with little.
            return ("", 1.0) if language in {"ko", "ar"} else ("3uuSAnanwubsenilslun", .4)

    for name in ("mineru", "mineru.model", "mineru.model.ocr"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    monkeypatch.setitem(sys.modules, "mineru.model.ocr.pytorch_paddle",
                        types.SimpleNamespace(PytorchPaddleOCR=PytorchPaddleOCR))
    return state


@pytest.mark.parametrize("lines,expected", [
    ([("en", ENGLISH)] * 8, "en"),
    ([("fr", "Cet article présente une méthode évaluée")] * 8, "latin"),
    ([("ja", "本論文では、注意機構を用いた文書翻訳手法を提案する")] * 8, "japan"),
    ([("zh", "本文提出了一种基于注意力机制的文档翻译方法")] * 8, "ch"),
    ([("ko", KOREAN)] * 8, "korean"),
    ([("ko", KOREAN)] * 3 + [("en", ENGLISH)] * 5, "korean"),   # English abstract and references
    ([("ru", "В статье предлагается метод перевода")] * 8, "cyrillic"),
    ([("th", "บทความนี้นำเสนอวิธีการแปลเอกสาร")] * 8, "th"),
    ([("?", "")] * 8, "en"),                                       # handwriting, noise: no model reads it
    ([], "en"),                                                    # blank pages
])
def test_a_scan_is_read_with_the_model_of_its_own_script(ocr, tmp_path, lines, expected):
    from services.ocr_language import scan_model
    ocr.lines = lines
    assert scan_model(_scan(tmp_path / "scan.pdf")) == expected


# What the models returned for real scans: Korean magazines of 1959, a Russian book of 1928, a Persian one.
@pytest.mark.parametrize("lines,expected", [
    ([{"ch": ("1959", 1.0), "korean": ("1959", .99)}]
     + [{"ch": ("用替立用日明不晉", .40), "korean": ("게합으로시 다어스지지대", .76)},
        {"ch": ("早引明号", .46), "korean": ("박히게 합다계단식 프타", .72)},
        {"ch": ("時川三：胡習そ叫叫子明唱", .42), "korean": ("하에서 부방향의 전류를", .74)}] * 3, "korean"),
    ([{"ch": ("BERT Self-Attention", .7), "korean": ("제안하는 BERT 기반 Self-Attention 구조는", .9)}] * 9, "korean"),
    ([{"ch": ("opumde ACELA", .56), "cyrillic": ("Предметы и карты", .55), "el": ("Πρεμετι ι καρτι", .52)}] * 9, "cyrillic"),
    ([{"ch": ("", 1.0), "arabic": ("دشاب حودقم دوخ هب", .80)}] * 9, "arabic"),
])
def test_an_old_print_is_recognised_by_its_letters(ocr, tmp_path, lines, expected):
    """The right model reads it with little confidence too, but only that model finds letters of its own script."""
    from services.ocr_language import scan_model
    ocr.lines = lines
    assert scan_model(_scan(tmp_path / "scan.pdf")) == expected


@pytest.mark.parametrize("other", [
    {"el": ("τκ λορε", .41)},             # Hindi, read by the Greek model
    {"korean": ("1959 <3 인", .99)},      # one stray letter among figures
    {"korean": ("the 가나 method", .9)},   # mostly another script
])
def test_a_few_stray_letters_are_not_a_script(ocr, tmp_path, other):
    from services.ocr_language import scan_model
    ocr.lines = [{"ch": ("3uuSAnan", .4), **other}] * 8
    assert scan_model(_scan(tmp_path / "scan.pdf")) == "en"


def test_formulas_with_greek_letters_are_not_a_greek_paper(ocr, tmp_path):
    from services.ocr_language import scan_model
    ocr.lines = [("en", ENGLISH)] * 10 + [{"ch": ("aβ+y8=", .6), "el": ("αβ+γδ=ω", .9)}] + [("?", "")]
    assert scan_model(_scan(tmp_path / "scan.pdf")) == "en"


def test_a_large_page_is_not_looked_at_in_full(ocr, tmp_path):
    """A photographed spread can be 4,000 pixels wide, which triples the time for nothing."""
    from services.ocr_language import scan_model
    ocr.lines = [("en", ENGLISH)]
    with fitz.open() as doc:
        doc.new_page(width=1900, height=1240)
        doc.new_page()
        doc.save(tmp_path / "scan.pdf")
    assert scan_model(str(tmp_path / "scan.pdf")) == "en"
    assert ocr.sizes == [2000, 1755]   # A4 stays at 150 dpi


def test_a_readable_scan_loads_no_other_model(ocr, tmp_path):
    from services.ocr_language import scan_model
    ocr.lines = [("en", ENGLISH)] * 11 + [("?", "")]   # one smudged line
    assert scan_model(_scan(tmp_path / "scan.pdf")) == "en"
    assert ocr.loaded == ["ch"]


def test_only_the_start_of_a_few_lines_is_read(ocr, tmp_path):
    """Reading takes time in proportion to the width, and six other models may have to try."""
    from services.ocr_language import scan_model
    ocr.lines = [("?", "")] * 12
    assert scan_model(_scan(tmp_path / "scan.pdf")) == "en"
    assert max(ratio for _, ratio in ocr.read) <= 12
    assert {model: [name for name, _ in ocr.read].count(model) for model in ocr.loaded} == {
        "ch": 12, "korean": 6, "cyrillic": 6, "arabic": 6, "devanagari": 6, "th": 6, "el": 6}


def test_a_model_that_cannot_be_loaded_is_passed_over(ocr, tmp_path):
    from services.ocr_language import scan_model
    ocr.lines = [("ru", "В статье предлагается метод перевода")] * 8
    ocr.broken = {"korean"}
    assert scan_model(_scan(tmp_path / "scan.pdf")) == "cyrillic"
    ocr.broken = {"ch"}
    assert scan_model(_scan(tmp_path / "scan.pdf")) == "en"


def test_a_long_scan_is_sampled(ocr, tmp_path):
    from services.ocr_language import scan_model
    ocr.lines = [("en", ENGLISH)] * 8
    assert scan_model(_scan(tmp_path / "scan.pdf", pages=60)) == "en"
    assert ocr.pages == 3


def test_columns_of_vertical_print_are_turned_and_read(ocr, tmp_path):
    """MinerU reads a vertical line turned on its side, so the columns of a Japanese book tell its language too."""
    from services.ocr_language import scan_model
    ocr.vertical = True
    ocr.lines = [("ja", "本論文では、注意機構を用いた文書翻訳手法を提案する")] * 8
    assert scan_model(_scan(tmp_path / "scan.pdf")) == "japan"
    assert all(ratio > 1 for _, ratio in ocr.read)


def test_pages_of_photographs_are_passed_over_for_more_pages(ocr, tmp_path):
    from services.ocr_language import scan_model
    ocr.photos = 3
    ocr.lines = [("ko", KOREAN)] * 8
    assert scan_model(_scan(tmp_path / "scan.pdf", pages=60)) == "korean"
    assert ocr.pages == 5   # until a page's worth of lines is gathered


def test_a_book_of_nothing_but_photographs_is_not_searched_to_the_end(ocr, tmp_path):
    from services.ocr_language import scan_model
    ocr.photos = 100
    assert scan_model(_scan(tmp_path / "scan.pdf", pages=60)) == "en"
    assert ocr.pages == 9


def test_an_unreadable_file_is_left_to_the_parser_to_report(ocr, tmp_path):
    from services.ocr_language import scan_model
    (tmp_path / "broken.pdf").write_bytes(b"not a pdf")
    assert scan_model(str(tmp_path / "broken.pdf")) == "en"
