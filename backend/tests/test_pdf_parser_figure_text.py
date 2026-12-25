"""services/pdf_parser.py의 extract_pages() 테스트 - 벡터 그래픽으로 그려진
그림(matplotlib 등) 내부의 텍스트(축 라벨/범례 등)가 번역 대상 본문에
섞여 들어가지 않는지 확인."""

import fitz

from services.pdf_parser import extract_pages, extract_pdf_images, get_pdf_metadata
from services.pdf_tables import find_table_boxes, visible_pictures


def test_text_inside_vector_diagram_is_excluded_from_translation_text(tmp_path):
    """벡터 사각형(차트 프레임) 안에 삽입된 축 라벨 텍스트는 본문에서 제외되어야
    하고, 그림 밖의 일반 본문 문단과 캡션은 그대로 남아야 한다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)

    body_text = "This paper proposes a novel method for evaluating model performance across benchmarks."
    page.insert_text((50, 60), body_text, fontsize=11)

    # 벡터 그래픽으로 그려진 차트 프레임 (테두리 있는 사각형 - 흰 배경 채우기가
    # 아니므로 배경 필터에 걸리지 않음)
    chart_rect = fitz.Rect(80, 150, 500, 400)
    page.draw_rect(chart_rect, color=(0, 0, 0), width=1.5)
    page.draw_line(fitz.Point(100, 350), fitz.Point(480, 200), color=(0, 0, 0), width=1)

    axis_label = "Accuracy (%)"
    page.insert_text((90, 380), axis_label, fontsize=8)
    legend_label = "Ours vs. Baseline"
    page.insert_text((350, 170), legend_label, fontsize=8)

    caption_text = "Figure 1: Accuracy comparison between our method and the baseline across settings."
    page.insert_text((50, 430), caption_text, fontsize=9)

    path = tmp_path / "diagram_with_labels.pdf"
    doc.save(str(path))
    doc.close()

    pages = extract_pages(str(path))
    assert len(pages) == 1
    page_text = pages[0]["text"]

    assert body_text in page_text
    assert "Figure 1" in page_text
    assert axis_label not in page_text, f"차트 내부 축 라벨이 본문에 섞여 들어감: {page_text!r}"
    assert legend_label not in page_text, f"차트 내부 범례 텍스트가 본문에 섞여 들어감: {page_text!r}"


def test_normal_page_without_diagrams_is_unaffected(tmp_path):
    """벡터 그림이 전혀 없는 페이지는 필터링 로직의 영향을 받지 않고 모든
    본문 텍스트가 그대로 추출되어야 한다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)

    paragraph_1 = "Introduction. This section describes the motivation behind our approach."
    paragraph_2 = "Related Work. Prior methods have explored similar directions in the literature."
    page.insert_text((50, 60), paragraph_1, fontsize=11)
    page.insert_text((50, 100), paragraph_2, fontsize=11)

    path = tmp_path / "plain_text.pdf"
    doc.save(str(path))
    doc.close()

    pages = extract_pages(str(path))
    page_text = pages[0]["text"]

    assert paragraph_1 in page_text
    assert paragraph_2 in page_text


def draw(page, content):
    """Add raw drawing operators to a page. Their y axis points up."""
    page.clean_contents()
    [xref] = page.get_contents()
    page.parent.update_stream(xref, page.parent.xref_stream(xref) + b"\n" + content.encode())


def test_a_chart_ends_where_its_drawings_are_cut_off(tmp_path):
    """Plotting programs draw a bar from the zero line of the axis even if that lies far below the part of
    the page they show, and cut it off with a clip path. What is cut off covers no text."""
    path = tmp_path / "clipped.pdf"
    below = "The text below the chart is no part of it, however long the bars above it are drawn."
    beside = "Neither is this text at its left side."
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_text((320, 180), "Accuracy", fontsize=8)
        page.insert_text((320, 270), "Figure 1: Accuracy of both methods.", fontsize=9)
        page.insert_text((60, 420), below, fontsize=11)
        page.insert_text((60, 180), beside, fontsize=11)
        # Axes of 220 x 100 pt with two bars, one that begins 300 pt below them and one that is not shown,
        # and a line that runs on to the left. The rectangle after Q has no clip any more.
        draw(page, """q 310 592 220 100 re W n 0.2 0.3 0.8 rg 330 290 60 380 re f 330 180 60 100 re f
            0 0 0 RG 40 600 m 520 680 l S 310 592 220 100 re S Q 0.9 0.3 0.2 rg 480 582 20 40 re f""")
        doc.save(path)
    [page] = extract_pages(str(path), "pymupdf")
    assert "Accuracy\n" not in page["text"] and below in page["text"] and beside in page["text"]
    [figure] = extract_pdf_images(str(path))
    box = [round(figure[k] * size / 100) for k, size in (("left", 595), ("top", 842), ("width", 595), ("height", 842))]
    assert figure["label"] == "Figure 1" and box == [302, 142, 236, 118]


def test_the_edge_of_a_clip_path_is_no_line_of_a_table():
    """The pages of a printed book have a frame and backgrounds that go on beyond the edge where they are cut."""
    frame = "q 0 0 595 842 re W n 0.9 g -9 632 640 219 re f -9 -9 60 860 re f -20 -20 635 882 re S Q "
    with fitz.open() as doc:
        for table in ("", "100 500 300 120 re S 100 560 m 400 560 l S 250 500 m 250 620 l S"):
            page = doc.new_page(width=595, height=842)
            for n, text in enumerate(("Method", "Accuracy", "Ours", "0.71")):
                page.insert_text((120 + 150 * (n % 2), 260 + 60 * (n // 2)), text, fontsize=10)
            draw(page, frame + table)
        found = [[[round(v) for v in box] for box in find_table_boxes(page)] for page in doc]
    assert found == [[], [[100, 222, 400, 342]]]


def test_small_panels_belong_to_the_figure_whose_caption_names_them(tmp_path):
    """A row of charts can be lower than the size from which a group of drawings is taken for a figure by itself."""
    path = tmp_path / "panels.pdf"
    note = "A box around a note is no figure."
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        for x in (100, 180, 260):
            for y in (100, 180):
                page.draw_rect((x, y, x + 57, y + 50))
                page.draw_line((x, y + 40), (x + 57, y + 10))
        page.insert_text((100, 260), "Figure 1: Loss of six models.", fontsize=9)
        page.draw_rect((100, 500, 400, 540))
        page.insert_text((110, 525), note, fontsize=11)
        doc.save(path)
    [figure] = extract_pdf_images(str(path))
    box = [round(figure[k] * size / 100) for k, size in (("left", 595), ("top", 842), ("width", 595), ("height", 842))]
    assert figure["label"] == "Figure 1" and box == [92, 92, 233, 146]
    [page] = extract_pages(str(path), "pymupdf")
    assert note in page["text"]


def test_shaded_cells_of_a_table_are_no_panel_of_the_figure_below_it(tmp_path):
    path = tmp_path / "shaded.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_text((100, 90), "Table 1: Results.", fontsize=9)
        for y in (100, 115, 200):
            page.draw_line((100, y), (400, y))
        page.draw_rect((150, 160, 350, 195), color=(1, .8, .6), fill=(1, .8, .6))
        page.draw_rect((100, 220, 400, 330))
        page.insert_text((100, 350), "Figure 1: Example.", fontsize=9)
        doc.save(path)
    regions = {r["label"]: [round(r["top"] * 8.42), round((r["top"] + r["height"]) * 8.42)]
               for r in extract_pdf_images(str(path))}
    assert regions == {"Table 1": [92, 208], "Figure 1": [212, 338]}


def test_a_picture_is_as_large_as_its_clip_path_shows_it(tmp_path):
    """An enlarged detail is often the whole picture drawn once more, cut off around the detail."""
    path = tmp_path / "detail.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_image((60, 60, 260, 260), pixmap=fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 9, 9), False))
        [(*_, name, _, _)] = page.get_images(full=True)
        page.insert_text((60, 280), "Figure 1: The whole picture.", fontsize=9)
        page.insert_text((320, 220), "Figure 2: A detail of it.", fontsize=9)
        # The second picture is 400 pt wide and shows 100 x 80 pt of it, the third one shows nothing.
        draw(page, f"""q 320 642 100 80 re W n q 400 0 0 400 180 400 cm /{name} Do Q Q
            q 60 60 100 100 re W n q 90 0 0 90 400 300 cm /{name} Do Q Q""")
        doc.save(path)
    regions = {r["label"]: [round(r[k] * size / 100) for k, size in (("left", 595), ("top", 842), ("width", 595), ("height", 842))]
               for r in extract_pdf_images(str(path))}
    assert regions == {"Figure 1": [52, 52, 216, 216], "Figure 2": [312, 112, 116, 96]}


def test_every_kind_of_picture_ends_at_the_page_and_at_its_clip_path():
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_text((60, 60), "Text")
        mask = "BI /W 8 /H 1 /IM true /BPC 1 ID U EI"
        draw(page, f"""q 100 700 80 50 re W n /S sh Q
            q 200 0 0 200 495 600 cm {mask} Q
            q 100 500 60 40 re W n 300 0 0 300 100 400 cm {mask} Q
            q 50 0 0 50 100 -80 cm {mask} Q""")
        doc.xref_set_key(page.xref, "Resources/Shading/S", "<</ShadingType 2 /ColorSpace /DeviceGray"
                         " /Coords [0 0 595 0] /Function <</FunctionType 2 /Domain [0 1] /N 1 /C0 [0] /C1 [1]>>>>")
        expected = [[100, 92, 180, 142], [495, 42, 595, 242], [100, 302, 160, 342]]
        assert [[round(v) for v in box] for box in visible_pictures(page)] == expected
        page.set_rotation(90)
        assert [[round(v) for v in box] for box in visible_pictures(page)] == expected and page.rotation == 90


def test_pictures_are_not_decoded_to_read_the_text_around_them(tmp_path, monkeypatch):
    """With the text of a page PyMuPDF returns the bytes of its pictures, which takes minutes if they are large."""
    path, get_text, kinds = str(tmp_path / "picture.pdf"), fitz.Page.get_text, set()
    with fitz.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_text((60, 60), "A Paper with a Large Picture", fontsize=18)
        page.insert_image((60, 100, 260, 300), pixmap=fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 9, 9), False))
        page.insert_text((60, 320), "Figure 1: The picture.", fontsize=9)
        doc.save(path)

    def noted(page, *args, **options):
        found = get_text(page, *args, **options)
        if isinstance(found, dict):
            kinds.update(block["type"] for block in found["blocks"])
        return found

    monkeypatch.setattr(fitz.Page, "get_text", noted)
    assert get_pdf_metadata(path)["title"] == "A Paper with a Large Picture"
    assert "Figure 1" in extract_pages(path, "pymupdf")[0]["text"]
    assert extract_pdf_images(path)[0]["label"] == "Figure 1"
    assert kinds == {0}
