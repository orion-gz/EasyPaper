"""Marker and MinerU find figure, table and equation boxes; the PDF text says which is which."""
import fitz
import pytest

from services.pdf_parser import (
    _find_page_captions, _label_engine_regions, _marker_page_regions, _match_label_from_caption_text,
    _mineru_page_regions, relabel_saved_regions,
)

W, H = 612, 792


def region(x0, y0, x1, y1, label=None, equation=False, page=1):
    return dict(page=page, left=x0 / W * 100, top=y0 / H * 100, width=(x1 - x0) / W * 100,
                height=(y1 - y0) / H * 100, label=label, caption=label and f"{label}: from the engine", _equation=equation)


def box(item):
    left, top = item["left"] * W / 100, item["top"] * H / 100
    return [round(v) for v in (left, top, left + item["width"] * W / 100, top + item["height"] * H / 100)]


def pdf(tmp_path, *pages):
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        for lines in pages:
            page = doc.new_page(width=W, height=H)
            for x, y, text in lines:
                page.insert_text((x, y), text, fontsize=9)
        doc.save(path)
    return str(path)


def labels(regions):
    return {item["label"]: box(item) for item in regions}


def test_panels_above_one_caption_become_one_figure(tmp_path):
    """MinerU returns every panel as its own image and names only the last one."""
    path = pdf(tmp_path, [
        (90, 195, "(a) History of results"), (285, 195, "(b) A small network"),
        (68, 214, "Figure 2: (a) History of results. (b) A small network. (c) Updates. (d) Weights of the network."),
    ])
    regions = _label_engine_regions(path, [
        region(74, 78, 260, 179), region(282, 72, 363, 183), region(385, 78, 540, 185, "Figure 2")])

    assert [item["label"] for item in regions] == ["Figure 2"]
    assert regions[0]["caption"] == "Figure 2: from the engine"
    x0, y0, x1, y1 = box(regions[0])
    assert (x0, y0, x1) == (74, 72, 540)
    assert 197 <= y1 <= 205  # the panel titles belong to the figure, its caption does not


def test_rows_of_panels_join_the_figure_but_never_across_a_caption(tmp_path):
    path = pdf(tmp_path, [
        (100, 295, "Figure 6: Two rows of panels with one caption that spans the whole width of the figure"),
        (100, 700, "Some text far below"),
    ])
    regions = _label_engine_regions(path, [
        region(100, 80, 200, 170), region(300, 80, 400, 170),
        region(90, 185, 210, 280), region(290, 185, 410, 280, "Figure 6"),
        region(100, 310, 400, 400),  # below the caption: another picture
    ])
    assert labels(regions) == {"Figure 6": [90, 80, 410, 280], None: [100, 310, 400, 400]}


def test_figures_side_by_side_keep_their_own_captions(tmp_path):
    path = pdf(tmp_path, [(60, 200, "Figure 3: The left figure"), (330, 200, "Figure 4: The right figure")])
    regions = _label_engine_regions(path, [region(60, 80, 280, 185, "Figure 3"), region(330, 80, 550, 185)])
    assert labels(regions) == {"Figure 3": [60, 80, 280, 185], "Figure 4": [330, 80, 550, 185]}


def test_shifted_engine_captions_are_corrected(tmp_path):
    """Marker pairs a body with the caption of the next table when captions stand above."""
    path = pdf(tmp_path, [
        (320, 80, "Table 4. First scores"), (320, 180, "Table 5. Second scores"), (320, 280, "Table 6. Third scores")])
    regions = _label_engine_regions(path, [
        region(320, 90, 550, 160, "Table 4"), region(320, 190, 550, 260, "Table 6"),
        region(320, 290, 550, 360)])
    assert labels(regions) == {
        "Table 4": [320, 90, 550, 160], "Table 5": [320, 190, 550, 260], "Table 6": [320, 290, 550, 360]}
    assert {item["label"]: item["caption"] for item in regions}["Table 5"] == "Table 5. Second scores"


def test_engine_label_stays_when_the_pdf_has_no_readable_caption(tmp_path):
    path = pdf(tmp_path, [])
    regions = _label_engine_regions(path, [region(60, 80, 280, 185, "Figure 3"), region(330, 80, 550, 185)])
    assert labels(regions) == {"Figure 3": [60, 80, 280, 185], None: [330, 80, 550, 185]}


def test_figure_captions_printed_above_are_followed(tmp_path):
    path = pdf(tmp_path, [(60, 70, "Figure 1: First"), (60, 210, "Figure 2: Second")])
    regions = _label_engine_regions(path, [region(60, 80, 280, 190, "Figure 1"), region(60, 220, 280, 330, "Figure 2")])
    assert labels(regions) == {"Figure 1": [60, 80, 280, 190], "Figure 2": [60, 220, 280, 330]}


def test_a_sentence_that_starts_with_a_figure_number_is_not_a_caption(tmp_path):
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=W, height=H)
        page.insert_text((60, 200), ["The images of different datasets are shown in",
                                     "Fig. 2(c). A qualitative evaluation follows."], fontsize=9)
        doc.save(path)
    regions = _label_engine_regions(str(path), [region(60, 80, 280, 185)])
    assert labels(regions) == {None: [60, 80, 280, 185]}


@pytest.mark.parametrize("text,label", [
    ("$$\n\\mathcal { F } = x ^ { 2 } .\\tag{2}\n$$", "Equation 2"),
    ("$$\nE = m c ^ { 2 } \\tag { 4.12 }\n$$", "Equation 4.12"),
    ("$$\nE = m c ^ { 2 } \\tag{A.1}\n$$", "Equation A.1"),
    ("$$\nE = m c ^ { 2 } \\tag{3a}\n$$", "Equation 3a"),
    ("$$\nE = m c ^ { 2 } \\tag { 3 . 1 }\n$$", "Equation 3.1"),
    ("E = mc2 (1–9)", "Equation 1-9"),
    ("$$\nE = m c ^ { 2 }\n$$", None),
    ("$$\nE = m c ^ { 2 } \\tag{*}\n$$", None),
])
def test_mineru_equation_number(text, label):
    item = {"type": "equation", "page_idx": 0, "bbox": [426, 421, 568, 450], "text": text}
    assert _mineru_page_regions([item])[0][0]["label"] == label


def test_equation_number_comes_from_the_pdf_when_the_engine_lost_it(tmp_path):
    path = pdf(tmp_path, [(250, 300, "E = m c + b"), (530, 300, "(7)"), (250, 400, "x = y + z")])
    regions = _label_engine_regions(path, [
        region(248, 288, 310, 304, equation=True), region(248, 388, 310, 404, equation=True)])
    assert labels(regions) == {"Equation 7": [248, 288, 310, 304], None: [248, 388, 310, 404]}


def test_a_long_caption_keeps_its_end():
    """One caption in nine of real papers is longer than 600 characters, the longest has 1,420."""
    caption = "Figure 1: " + "One more sentence about this panel. " * 38 + "The end."
    with fitz.open() as doc:
        page = doc.new_page(width=W, height=H)
        page.insert_textbox((60, 200, 550, 500), caption, fontsize=9)
        [found] = _find_page_captions(page)
    assert found["text"].endswith("The end.")
    assert _match_label_from_caption_text(caption)[1].endswith("The end.")


class Block:
    def __init__(self, block_type, bbox=None, html="", children=None):
        self.block_type, self.bbox, self.html, self.children = block_type, bbox, html, children


def test_marker_group_gives_the_picture_not_its_captions():
    page = Block("Page", [0, 0, 1000, 1000], children=[Block("FigureGroup", [50, 200, 950, 600], children=[
        Block("Caption", [50, 200, 950, 230], "<p>Fig. 2. The caption of the previous figure</p>"),
        Block("Figure", [50, 240, 500, 500]),
        Block("Caption", [50, 510, 500, 600], "<p>Fig. 3. The caption of this figure</p>")])])
    assert [(r["left"], r["top"], r["width"], r["height"]) for r in _marker_page_regions(page)] == [(5, 24, 45, 26)]


def saved(*args, **kwargs):
    return {key: value for key, value in region(*args, **kwargs).items() if key != "_equation"}


def test_saved_mineru_regions_get_panels_and_numbers_from_the_saved_pages(tmp_path):
    path = pdf(tmp_path, [(68, 214, "Figure 2: (a) History of results. (b) A small network. (c) Updates of the network.")])
    equation = saved(260, 330, 350, 350)
    pages = [{"page_num": 1, "blocks": [
        {"text": "$$\nE = m c ^ { 2 } .\\tag{2}\n$$", "type": 0, "role": "body", "bbox": [260, 330, 350, 350],
         "parser_bbox": [260 / W * 1000, 330 / H * 1000, 350 / W * 1000, 350 / H * 1000]}]}]
    regions = relabel_saved_regions(path, [saved(74, 78, 260, 199), saved(300, 78, 540, 199, "Figure 2"), equation], pages)
    assert labels(regions) == {"Figure 2": [74, 78, 540, 199], "Equation 2": [260, 330, 350, 350]}
    assert all("_equation" not in item for item in regions)


def test_saved_marker_group_is_reduced_to_its_picture(tmp_path):
    path = pdf(tmp_path, [(60, 200, "Fig. 2. The previous figure"), (60, 330, "Fig. 3. This figure")])
    body = [60 / W * 1000, 210 / H * 1000, 280 / W * 1000, 315 / H * 1000]
    pages = [{"page_num": 1, "blocks": [
        {"text": "", "type": 0, "role": "figure", "parser_bbox": body, "coordinate_space": "normalized-1000"},
        {"text": "", "type": 1, "role": "figure", "bbox": [70, 220, 90, 240], "coordinate_space": "unrotated-top-left"}]}]
    regions = relabel_saved_regions(path, [saved(60, 80, 280, 185), saved(55, 190, 560, 340, "Figure 2")], pages)
    assert labels(regions) == {"Figure 2": [60, 80, 280, 185], "Figure 3": [60, 210, 280, 315]}


def test_a_saved_caption_that_was_cut_off_gets_its_end_from_the_saved_page(tmp_path):
    """Captions used to end after 600 characters."""
    caption = "Figure 2: " + "One more sentence about this panel. " * 20 + "The end."
    path = pdf(tmp_path, [(60, 330, "Figure 2: One more sentence about this panel.")])
    picture = {**saved(60, 210, 280, 315, "Figure 2"), "caption": caption[:600]}
    pages = [{"page_num": 1, "blocks": [
        {"text": caption, "type": 1, "role": "figure", "bbox": [98, 265, 457, 398]}]}]
    [found] = relabel_saved_regions(path, [picture], pages)
    assert found["caption"] == caption


def test_side_panels_join_when_the_caption_is_printed_in_two_columns(tmp_path):
    """The first column of a journal caption does not reach the panels on the right."""
    path = pdf(tmp_path, [(60, 300, "Fig. 5 | A caption in two columns")])
    regions = _label_engine_regions(path, [
        region(60, 80, 200, 290), region(206, 100, 330, 270),  # tight
        region(354, 85, 440, 291),  # a wider gap, but its lower edge is in line with the figure
        region(470, 80, 560, 250)])  # neither: it may belong to another column
    assert labels(regions) == {"Figure 5": [60, 80, 440, 291], None: [470, 80, 560, 250]}


def test_rule_engine_figure_includes_its_panel_titles(tmp_path):
    from services.pdf_parser import extract_pdf_images
    path = tmp_path / "paper.pdf"
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 20, 20))
    pix.clear_with(120)
    with fitz.open() as doc:
        page = doc.new_page(width=W, height=H)
        page.insert_image(fitz.Rect(80, 80, 200, 180), pixmap=pix, keep_proportion=False)
        page.insert_image(fitz.Rect(260, 80, 380, 180), pixmap=pix, keep_proportion=False)
        page.insert_text((90, 199), "(a) Left panel", fontsize=9)
        page.insert_text((270, 199), "(b) Right panel", fontsize=9)
        page.insert_text((80, 216), "Figure 3: Two panels, each of them with a title of its own below it", fontsize=9)
        doc.save(path)
    regions = extract_pdf_images(str(path), "pymupdf")
    assert [item["label"] for item in regions] == ["Figure 3"]
    assert 201 <= box(regions[0])[3] <= 208
