"""marker/mineru 엔진의 블록 -> 텍스트/오버레이 변환 로직 단위 테스트.

marker(PyTorch 기반 레이아웃 모델)와 mineru(별도 전용 venv에서만 동작)는
무거운 모델을 실제로 구동해야 해서 일반 테스트 스위트에서 돌리기 부적합하다.
대신 두 엔진이 만들어내는 산출물의 스키마(JSONBlockOutput 트리 / content_list
dict)를 그대로 흉내 낸 가짜 데이터로, 그 산출물을 우리 텍스트/오버레이
포맷으로 변환하는 순수 로직(_marker_page_text, _marker_page_regions,
_mineru_item_text, _mineru_page_regions)만 검증한다.
"""
from services.pdf_parser import (
    _marker_page_text,
    _marker_page_regions,
    _mineru_item_text,
    _mineru_page_regions,
)


class FakeMarkerBlock:
    """marker JSONRenderer가 만드는 JSONBlockOutput을 흉내 낸 더미 객체.
    실제 pydantic 모델과 달리 속성 접근(block_type/html/bbox/children)만
    필요하므로 이 정도로 충분하다."""

    def __init__(self, block_type, html="", bbox=None, children=None):
        self.block_type = block_type
        self.html = html
        self.bbox = bbox
        self.children = children


def test_marker_page_text_puts_figure_captions_after_the_body():
    page = FakeMarkerBlock(
        "Page",
        bbox=[0, 0, 1000, 1300],
        children=[
            FakeMarkerBlock("Text", html="<p>Introduction paragraph.</p>"),
            FakeMarkerBlock("FigureGroup", bbox=[100, 400, 600, 800], children=[
                FakeMarkerBlock("Figure", bbox=[100, 400, 600, 750]),
                FakeMarkerBlock("Caption", html="<p><strong>Figure 1.</strong> A test figure.</p>"),
            ]),
            FakeMarkerBlock("Text", html="<p>Conclusion paragraph.</p>"),
        ],
    )

    text = _marker_page_text(page)

    # MinerU 경로와 같다: 캡션은 번역·채팅에 필요하지만 본문 문단 사이에 끼지 않는다.
    assert text == "Introduction paragraph.\n\nConclusion paragraph.\n\n**Figure 1.** A test figure."


def test_marker_page_regions_detects_labeled_figure_group():
    page = FakeMarkerBlock(
        "Page",
        bbox=[0, 0, 1000, 1300],
        children=[
            FakeMarkerBlock("FigureGroup", bbox=[100, 400, 600, 800], children=[
                FakeMarkerBlock("Figure", bbox=[100, 400, 600, 750]),
                FakeMarkerBlock("Caption", html="<p>Figure 1: A test figure.</p>"),
            ]),
        ],
    )

    regions = _marker_page_regions(page)

    assert len(regions) == 1
    r = regions[0]
    assert r["label"] == "Figure 1"
    assert "A test figure" in r["caption"]
    # bbox [100,400,600,800] / page [0,0,1000,1300] -> left=10%, top≈30.8%
    assert abs(r["left"] - 10.0) < 0.01
    assert abs(r["width"] - 50.0) < 0.01


def test_marker_page_regions_numbers_equation():
    page = FakeMarkerBlock(
        "Page",
        bbox=[0, 0, 1000, 1300],
        children=[
            FakeMarkerBlock("Equation", html="<p>E = mc^2 (3)</p>", bbox=[100, 100, 400, 150]),
        ],
    )

    regions = _marker_page_regions(page)

    assert len(regions) == 1
    assert regions[0]["label"] == "Equation 3"


def test_mineru_item_text_uses_captions_not_raw_body():
    text_item = {"type": "text", "text": "Body paragraph."}
    image_item = {"type": "image", "image_caption": ["Figure 2: an image."], "img_path": "x.png"}
    table_item = {"type": "table", "table_caption": ["Table 1: a table."], "table_body": "<table></table>"}
    equation_item = {"type": "equation", "text": "y = mx + b (5)"}

    assert _mineru_item_text(text_item) == "Body paragraph."
    assert _mineru_item_text(image_item) == "Figure 2: an image."
    assert _mineru_item_text(table_item) == "Table 1: a table."
    assert _mineru_item_text(equation_item) == "y = mx + b (5)"


def test_mineru_page_regions_normalizes_bbox_and_matches_caption():
    content_list = (
        {
            "type": "image",
            "page_idx": 0,
            "bbox": [100, 200, 600, 700],
            "image_caption": ["Figure 3: normalized bbox test."],
        },
        {
            "type": "text",
            "page_idx": 0,
            "text": "irrelevant text block",
        },
    )

    regions_by_page = _mineru_page_regions(content_list)

    assert list(regions_by_page.keys()) == [0]
    regions = regions_by_page[0]
    assert len(regions) == 1
    r = regions[0]
    # bbox 0-1000 정규화 -> 퍼센트는 /10
    assert r["label"] == "Figure 3"


def test_find_cross_page_split_with_comma_boundary():
    """리뷰어 재현 사례: 쉼표가 포함된 다음 페이지 첫 문단이 올바르게 경계에서 분할되는지 검증."""
    from services.pdf_parser import _find_cross_page_split

    current = "We measured the response under several controlled conditions."
    following = "The results, however, indicate a significant change in behavior."

    split_res = _find_cross_page_split(current + " " + following, current, following)
    assert split_res is not None
    part_curr, part_next = split_res
    assert part_curr == current
    assert part_next == following


def test_find_cross_page_split_repeating_words():
    """'the'나 공통 어휘가 앞뒤 문단 모두에 반복 등장할 때 앞쪽 단어로 오분할되지 않는지 검증."""
    from services.pdf_parser import _find_cross_page_split

    current = "The model achieves significant gains across all evaluation benchmarks in the test set."
    following = "The model parameters were optimized using the standard Adam optimizer with decay."

    split_res = _find_cross_page_split(current + " " + following, current, following)
    assert split_res is not None
    part_curr, part_next = split_res
    assert part_curr == current
    assert part_next == following


def test_find_cross_page_split_hyphen_newline():
    """하이픈 줄바꿈(예: experi-\\n mental)이 포함된 경우에도 원문 오프셋 대응을 유지하는지 검증."""
    from services.pdf_parser import _find_cross_page_split

    current = "We measured the response under several experi-\nmental conditions."
    following = "The results, however, indicate a significant change in behavior."

    split_res = _find_cross_page_split(current + " " + following, current, following)
    assert split_res is not None
    part_curr, part_next = split_res
    assert part_curr == current
    assert part_next == following


def test_find_cross_page_split_normal_paragraph_no_split():
    """현재 페이지에만 완전히 속한 일반 문단은 분할하지 않고 None을 반환해야 함."""
    from services.pdf_parser import _find_cross_page_split

    current = "We measured the response under several controlled conditions and verified accuracy."
    following = "A completely different section begins on the next page discussing future work."

    split_res = _find_cross_page_split(current, current, following)
    assert split_res is None


def test_sanitize_mineru_pages_idempotent(monkeypatch):
    """sanitize_mineru_pages()를 2회 이상 반복 적용해도 결과가 동일하게 유지되는지(멱등성) 검증."""
    import fitz
    import os
    from services.pdf_parser import sanitize_mineru_pages

    p0_text = "We measured the response under several controlled conditions."
    p1_text = "The results, however, indicate a significant change in behavior."

    class FakePage:
        def __init__(self, text):
            self.text = text
        def get_text(self):
            return self.text

    class FakeDoc:
        def __init__(self, pages):
            self.pages = [FakePage(t) for t in pages]
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def __len__(self):
            return len(self.pages)
        def __getitem__(self, i):
            return self.pages[i]

    monkeypatch.setattr(fitz, "open", lambda path: FakeDoc([p0_text, p1_text]))
    monkeypatch.setattr(os.path, "exists", lambda path: True)

    initial_pages = [
        {
            "page_idx": 0,
            "blocks": [
                {"type": 0, "text": f"{p0_text} {p1_text}", "bbox": [0, 0, 1000, 1000]}
            ],
            "text": f"{p0_text} {p1_text}"
        },
        {
            "page_idx": 1,
            "blocks": [],
            "text": ""
        }
    ]

    import copy
    first_pass = sanitize_mineru_pages(copy.deepcopy(initial_pages), "dummy.pdf")
    assert len(first_pass[0]["blocks"]) == 1
    assert first_pass[0]["blocks"][0]["text"] == p0_text
    assert len(first_pass[1]["blocks"]) == 1
    assert first_pass[1]["blocks"][0]["text"] == p1_text

    second_pass = sanitize_mineru_pages(copy.deepcopy(first_pass), "dummy.pdf")
    assert len(second_pass[0]["blocks"]) == 1
    assert second_pass[0]["blocks"][0]["text"] == p0_text
    assert len(second_pass[1]["blocks"]) == 1
    assert second_pass[1]["blocks"][0]["text"] == p1_text



def test_marker_three_columns_sorted_across_nested_groups():
    def paragraph(x, y, label):
        return FakeMarkerBlock('Text', html=f'<p><b>{label}</b> ' + 'body text ' * 30 + '</p>',
                               bbox=[x, y, x + 163, y + 80])

    page = FakeMarkerBlock('Page', bbox=[0, 0, 585, 783], children=[
        paragraph(388, 50, 'RIGHT'),
        FakeMarkerBlock('TextGroup', children=[
            paragraph(42, 65, 'LEFT'), paragraph(215, 55, 'MIDDLE'),
        ]),
        paragraph(42, 160, 'LEFT_END'),
    ])
    text = _marker_page_text(page)
    labels = ['**LEFT**', '**LEFT_END**', '**MIDDLE**', '**RIGHT**']
    positions = [text.index(label) for label in labels]
    assert positions == sorted(positions)
    assert text.count('body text') == 120


def test_marker_missing_coordinates_preserves_model_order_and_all_text():
    page = FakeMarkerBlock('Page', bbox=[0, 0, 585, 783], children=[
        FakeMarkerBlock('Text', html='<p>First</p>'),
        FakeMarkerBlock('Text', html='<p>Second</p>', bbox=[42, 60, 205, 140]),
    ])
    assert _marker_page_text(page) == 'First\n\nSecond'


def test_strict_mineru_regions_do_not_silently_fall_back(monkeypatch):
    import pytest
    from services import pdf_parser

    def fail(_path):
        raise ImportError("missing parser dependency")

    monkeypatch.setattr(pdf_parser, "_run_mineru", fail)
    with pytest.raises(RuntimeError, match="missing parser dependency"):
        pdf_parser.extract_pdf_images("unused.pdf", engine="mineru")


def test_strict_marker_regions_do_not_silently_fall_back(monkeypatch):
    import sys
    import types
    import pytest
    from services import pdf_parser

    renderer = types.ModuleType("marker.renderers.json")
    renderer.JSONRenderer = object
    monkeypatch.setitem(sys.modules, "marker.renderers.json", renderer)

    def fail(_path):
        raise ImportError("missing parser dependency")

    monkeypatch.setattr(pdf_parser, "_build_marker_document", fail)
    with pytest.raises(RuntimeError, match="missing parser dependency"):
        pdf_parser.extract_pdf_images("unused.pdf", engine="marker")


def test_build_marker_document_falls_back_to_disable_ocr_when_llama_server_missing(monkeypatch):
    import sys
    import types
    from services import pdf_parser

    pdf_parser.clear_parser_memory_cache()
    monkeypatch.setattr(pdf_parser, "_get_marker_artifacts", lambda: {"dummy": True})
    monkeypatch.setattr(pdf_parser, "_marker_ocr_backend_unavailable", lambda: False)

    calls = []

    class FakePdfConverter:
        def __init__(self, artifact_dict, config=None):
            self.artifact_dict = artifact_dict
            self.config = config or {}
            calls.append(dict(self.config))

        def build_document(self, path):
            if not self.config.get("disable_ocr"):
                raise RuntimeError("llama-server binary not found. Install with brew install llama.cpp")
            return {"doc": path, "disable_ocr": True}

    mod = types.ModuleType("marker.converters.pdf")
    mod.PdfConverter = FakePdfConverter
    monkeypatch.setitem(sys.modules, "marker.converters.pdf", mod)

    doc, conv = pdf_parser._build_marker_document("sample.pdf")
    assert doc == {"doc": "sample.pdf", "disable_ocr": True}
    # Marker's text checks send a page to OCR. Without OCR they would only empty the page,
    # for example one with many math letters, which pdftext returns as U+FFFD.
    assert conv.config == {"disable_ocr": True, "ocr_invalid_chars": (), "ocr_space_threshold": 1,
                           "ocr_newline_threshold": 1, "ocr_alphanum_threshold": 0}
    assert calls == [{}, conv.config]
    pdf_parser.clear_parser_memory_cache()

    # The same settings apply when the missing OCR backend is known beforehand.
    monkeypatch.setattr(pdf_parser, "_marker_ocr_backend_unavailable", lambda: True)
    assert pdf_parser._build_marker_document("sample.pdf")[1].config == conv.config
    pdf_parser.clear_parser_memory_cache()



def test_mineru_cross_page_spillover_has_no_invented_box(monkeypatch):
    from services import pdf_parser
    current = "The model reads the full sequence and the information carried"
    following = "by the hidden states is quickly lost after a few time steps of processing."
    monkeypatch.setattr(pdf_parser, "_find_cross_page_split", lambda *args: (current, following))
    monkeypatch.setattr(pdf_parser.os.path, "exists", lambda path: True)

    class FakeDoc:
        def __enter__(self): return self
        def __exit__(self, *args): return False
        def __len__(self): return 2
        def __getitem__(self, index): return type("P", (), {"get_text": lambda self: "text"})()
    monkeypatch.setattr(pdf_parser.fitz, "open", lambda path: FakeDoc())
    items = [{"type": "text", "page_idx": 0, "bbox": [50, 800, 480, 900], "text": f"{current} {following}"}]
    pages = pdf_parser._build_mineru_pages(items, 2, pdf_path="doc.pdf")
    spill = pages[1]["blocks"][0]
    assert spill["text"] == following
    assert spill["bbox"] is None
    assert pdf_parser.sanitize_mineru_pages(pages, "doc.pdf")[1]["blocks"][0]["text"] == following


def test_find_cross_page_split_after_a_figure_drawn_first_on_the_next_page():
    """다음 페이지가 긴 그림 캡션부터 그려져 이어지는 문단이 앞 200단어 밖에 있어도 분할한다."""
    from services.pdf_parser import _find_cross_page_split

    current = "Specifically, we evaluated several configurations of the embedding hierarchy in turn."
    following = "Each configuration utilized only one type of embedding at a time during the evaluation."
    caption = " ".join(f"caption{i} word" for i in range(150))
    split_res = _find_cross_page_split(current + " " + following, current, caption + " " + following)
    assert split_res == (current, following)
    # A paragraph that ends on its own page is never split by a far-away shared phrase.
    shared = "of the embedding hierarchy in turn and"
    assert _find_cross_page_split(current, current, caption + " " + shared) is None


def test_marker_layout_blocks_translate_figure_captions():
    from services.pdf_parser import _marker_layout_blocks
    page = FakeMarkerBlock("Page", bbox=[0, 0, 1000, 1000], children=[
        FakeMarkerBlock("FigureGroup", bbox=[100, 400, 600, 800], children=[
            FakeMarkerBlock("Figure", bbox=[100, 400, 600, 750]),
            FakeMarkerBlock("Caption", html="<p>Figure 1. A test figure.</p>", bbox=[100, 760, 600, 800]),
        ]),
    ])
    assert [(b["role"], b["include_in_translation"]) for b in _marker_layout_blocks(page)] == [
        ("figure", False), ("caption", True)]


def test_marker_keeps_the_rows_of_a_table_without_cells():
    from services.pdf_parser import _marker_layout_blocks
    # A table whose cells Marker cannot tell apart has its text in the lines below it only.
    rows = [FakeMarkerBlock("Line", "<p>Method PSNR FPS</p>", bbox=[10, 10, 90, 20]), FakeMarkerBlock("Line", "<p>Ours 27.2 134</p>", bbox=[10, 20, 90, 30])]
    cells = FakeMarkerBlock("Table", "<table><tr><td>Mic</td><td>33.3</td></tr></table>", bbox=[10, 40, 90, 50], children=[FakeMarkerBlock("TableCell", "<td>Mic</td>")])
    page = FakeMarkerBlock("Page", bbox=[0, 0, 100, 100], children=[FakeMarkerBlock("Table", "<p></p>", bbox=[10, 10, 90, 30], children=rows), cells])
    assert [(b["role"], b["text"]) for b in _marker_layout_blocks(page)] == [("table", "Method PSNR FPS\n\nOurs 27.2 134"), ("table", "Mic 33.3")]


def test_marker_math_keeps_latex_delimiters():
    from services.pdf_parser import _marker_html_to_text
    assert _marker_html_to_text(
        '<p>a model <math display="inline">q_{\\phi}(z) &lt; 1</math> of <b>x</b></p>'
    ) == "a model $q_{\\phi}(z) < 1$ of **x**"
    assert _marker_html_to_text('<p><math display="block">E = mc^2 \\quad (3)</math></p>') == "$$\nE = mc^2 \\quad (3)\n$$"
    assert _marker_html_to_text("<p>empty <math></math> formula</p>") == "empty formula"


def test_marker_page_regions_numbers_ocr_equation():
    page = FakeMarkerBlock("Page", bbox=[0, 0, 1000, 1300], children=[
        FakeMarkerBlock("Equation", html='<p><math display="block">E = mc^2 \\quad (3)</math></p>', bbox=[100, 100, 400, 150]),
    ])
    assert _marker_page_regions(page)[0]["label"] == "Equation 3"


BROKEN = "\ufffd\ufffd"  # pdftext writes one U+FFFD for each half of a surrogate pair


def test_restore_astral_symbols_from_surrounding_text():
    from services.pdf_parser import _restore_astral_symbols
    source = "We divide their scale by a factor of 𝜙 = 1.6 which we set. A threshold 𝜏pos of 𝑅𝑆 is 𝛼-blended."
    html = (f"<p>divide their scale by a factor of <i>{BROKEN}</i> = 1.6 which</p>"
            f"<p>A threshold {BROKEN}<sub>pos</sub> of {BROKEN}{BROKEN} is {BROKEN} blended</p>")
    assert _restore_astral_symbols(html, source) == (
        "<p>divide their scale by a factor of <i>𝜙</i> = 1.6 which</p>"
        "<p>A threshold 𝜏<sub>pos</sub> of 𝑅𝑆 is 𝛼 blended</p>")


def test_restore_astral_symbols_never_guesses():
    from services.pdf_parser import _restore_astral_symbols
    # Two candidates fit the same context.
    assert _restore_astral_symbols(f"value {BROKEN} here", "value 𝑎 here, value 𝑏 here") == f"value {BROKEN} here"
    # Too little context to tell symbols apart.
    assert _restore_astral_symbols(f"C {BROKEN}", "loss C 𝐼 only") == f"C {BROKEN}"
    # A lone replacement character is not a surrogate pair.
    assert _restore_astral_symbols("value \ufffd here", "value 𝑎 here") == "value \ufffd here"


def _fake_marker(monkeypatch, pages, *, disable_ocr, texts):
    import sys
    import types
    from services import pdf_parser

    renderer = types.ModuleType("marker.renderers.json")
    renderer.JSONRenderer = object
    monkeypatch.setitem(sys.modules, "marker.renderers.json", renderer)
    converter = types.SimpleNamespace(
        config={"disable_ocr": disable_ocr},
        resolve_dependencies=lambda _cls: lambda _doc: types.SimpleNamespace(children=pages))
    monkeypatch.setattr(pdf_parser, "_build_marker_document", lambda _path: (object(), converter))
    monkeypatch.setattr(pdf_parser, "_pdfium_page_texts", lambda _path: texts)


def _pdf(tmp_path, *kinds):
    import fitz
    path = tmp_path / "doc.pdf"
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 20, 20))
    pix.clear_with(255)
    with fitz.open() as doc:
        for kind in kinds:
            page = doc.new_page()
            page.insert_image(page.rect, pixmap=pix) if kind == "scan" else page.insert_text((50, 100), kind)
        doc.save(path)
    return str(path)


def test_marker_pages_and_regions_restore_broken_symbols(monkeypatch, tmp_path):
    from services import pdf_parser
    page = FakeMarkerBlock("Page", bbox=[0, 0, 1000, 1000], children=[
        FakeMarkerBlock("Text", html=f"<p>a factor of {BROKEN} was used</p>", bbox=[50, 50, 500, 100]),
        FakeMarkerBlock("FigureGroup", bbox=[100, 400, 600, 800], children=[
            FakeMarkerBlock("Caption", html=f"<p>Figure 1: effect of {BROKEN} on loss</p>", bbox=[100, 760, 600, 800])]),
    ])
    _fake_marker(monkeypatch, [page], disable_ocr=True, texts=["a factor of 𝜙 was used\nFigure 1: effect of 𝜆 on loss"])
    path = _pdf(tmp_path, "a factor")
    result = pdf_parser._extract_pages_marker(path)[0]
    assert result["text"] == "a factor of 𝜙 was used\n\nFigure 1: effect of 𝜆 on loss"
    assert result["blocks"][0]["text"] == "a factor of 𝜙 was used"
    assert pdf_parser._marker_page_regions(pdf_parser._marker_json_pages(path)[0][0])[0]["caption"] == "Figure 1: effect of 𝜆 on loss"


def test_marker_reads_scanned_pages_with_tesseract_when_its_ocr_is_off(monkeypatch, tmp_path):
    from services import pdf_parser
    text = FakeMarkerBlock("Page", bbox=[0, 0, 1000, 1000], children=[
        FakeMarkerBlock("Text", html="<p>Digital page</p>", bbox=[50, 50, 500, 100])])
    scan = FakeMarkerBlock("Page", bbox=[0, 0, 1000, 1000], children=[FakeMarkerBlock("Figure", bbox=[0, 0, 1000, 1000])])
    monkeypatch.setattr(pdf_parser, "_extract_page", lambda _page, num, _context: {
        "page_num": num, "text": "Recovered", "blocks": [], "text_recovery": "ocr"})
    path = _pdf(tmp_path, "Digital page", "scan")

    _fake_marker(monkeypatch, [text, scan], disable_ocr=True, texts=["", ""])
    pages = pdf_parser._extract_pages_marker(path)
    assert [(p["page_num"], p["text"], p["parser_engine"]) for p in pages] == [
        (1, "Digital page", "marker"), (2, "Recovered", "marker")]

    # Marker's own OCR already read the page: keep its answer.
    _fake_marker(monkeypatch, [text, scan], disable_ocr=False, texts=["", ""])
    assert pdf_parser._extract_pages_marker(path)[1]["text"] == ""


def test_mineru_reference_entries_are_kept_as_paragraphs():
    """MinerU는 참고문헌을 "text" 없이 list_items로만 준다."""
    from services.pdf_parser import _build_mineru_pages

    entries = ["Smith, J. (2020). A paper on graphs. Journal of Graphs, 1, 2-3.",
               "Doe, A., and Roe, B. (2021). Another paper. In Proceedings of Things."]
    pages = _build_mineru_pages([
        {"type": "text", "text": "References", "text_level": 1, "bbox": [112, 500, 300, 515], "page_idx": 0},
        {"type": "list", "sub_type": "ref_text", "list_items": entries, "bbox": [112, 525, 880, 540], "page_idx": 0},
    ], 1)

    assert pages[0]["text"] == "\n\n".join(["References", *entries])
    # The item box covers only the first entry; the PDF text layer places the others.
    assert [block["bbox"] for block in pages[0]["blocks"][1:]] == [[112, 525, 880, 540], None]


def test_mineru_algorithms_and_object_footnotes_are_kept():
    from services.pdf_parser import _build_mineru_pages

    pages = _build_mineru_pages([
        {"type": "text", "text": "Training follows the steps below.", "bbox": [100, 100, 900, 120], "page_idx": 0},
        {"type": "code", "sub_type": "algorithm", "code_caption": ["Algorithm 1 Training"],
         "code_body": "1: for each batch do", "code_footnote": ["Batches are shuffled."],
         "bbox": [100, 200, 900, 400], "page_idx": 0},
        {"type": "table", "table_caption": ["Table 1: Scores."], "table_body": "<table></table>",
         "table_footnote": ["Best values are bold."], "bbox": [100, 500, 900, 700], "page_idx": 0},
        {"type": "image", "image_caption": ["Figure 1: Overview."], "image_footnote": ["Source: authors."],
         "bbox": [100, 710, 900, 800], "page_idx": 0},
        {"type": "chart", "chart_caption": ["Figure 2: Loss."], "chart_footnote": ["Lower is better."],
         "bbox": [100, 810, 900, 900], "page_idx": 0},
    ], 1)

    assert pages[0]["text"].split("\n\n") == [
        "Training follows the steps below.",
        "Algorithm 1 Training", "1: for each batch do", "Batches are shuffled.",
        "Table 1: Scores.", "Best values are bold.",
        "Figure 1: Overview.", "Source: authors.",
        "Figure 2: Loss.", "Lower is better.",
    ]


def test_mineru_references_with_links_are_not_page_margins(monkeypatch):
    """쪽 맨 위에서 시작하는 짧은 참고문헌은 doi나 URL이 있어도 머리글이 아니다."""
    from services import pdf_parser

    entries = ["[7] OpenAI. GPT-4. https://openai.com/gpt-4, 2023.", "[8] A. Smith. Graphs. doi:10.1000/182, 2020."]
    pages = pdf_parser._build_mineru_pages([
        {"type": "list", "sub_type": "ref_text", "list_items": entries, "bbox": [80, 68, 480, 90], "page_idx": 0},
    ], 1)
    assert pages[0]["text"] == "\n\n".join(entries)

    # Pages saved without a layout go through the margin filter again when they are read.
    class FakeDoc:
        def __enter__(self): return self
        def __exit__(self, *args): return False
        def __len__(self): return 1
        def __getitem__(self, index): return type("P", (), {"get_text": lambda self: "text"})()
    monkeypatch.setattr(pdf_parser.fitz, "open", lambda path: FakeDoc())
    monkeypatch.setattr(pdf_parser.os.path, "exists", lambda path: True)
    assert entries[1] in pdf_parser.sanitize_mineru_pages(pages, "doc.pdf")[0]["text"]


def test_mineru_algorithms_are_read_from_the_pdf(tmp_path):
    """MinerU는 알고리즘의 행과 수식 글자를 잃는다. 원문이 있으면 원문을, 그림이면 제외하고, 스캔이면 OCR을 쓴다."""
    import fitz
    from services.pdf_parser import _build_mineru_pages

    path = str(tmp_path / "algorithms.pdf")
    with fitz.open() as pdf:
        pdf.new_page(width=600, height=800).insert_text(
            (60, 120), ["Algorithm 1 Search", "for each item do", "  score = rate(item)", "end for"])
        drawn = pdf.new_page(width=600, height=800)
        drawn.insert_text((60, 60), "The steps are drawn below.")
        pixels = fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 40, 40), False)
        drawn.insert_image((60, 100, 400, 200), pixmap=pixels)
        pdf.new_page(width=600, height=800).insert_image((0, 0, 600, 800), pixmap=pixels)
        turned = pdf.new_page(width=600, height=800)
        turned.insert_text((60, 120), "Printed sideways")
        turned.set_rotation(90)
        pdf.save(path)

    code = {"type": "code", "sub_type": "code", "code_caption": [], "code_footnote": [], "bbox": [95, 125, 700, 260],
            "code_body": "```csv\nAlgorithm 1 Search\n\ufffd = rate(item)\n```"}
    pages = _build_mineru_pages([
        {**code, "page_idx": 0},
        {"type": "text", "text": "The steps are drawn below.", "bbox": [95, 60, 700, 80], "page_idx": 1},
        {**code, "page_idx": 1},
        {**code, "page_idx": 2},
        {**code, "page_idx": 3},
    ], pdf_path=path)

    assert pages[0]["text"].split("\n") == ["Algorithm 1 Search", "for each item do", "  score = rate(item)", "end for"]
    assert pages[1]["text"] == "The steps are drawn below."
    assert pages[2]["text"] == pages[3]["text"] == "Algorithm 1 Search\n\ufffd = rate(item)"
