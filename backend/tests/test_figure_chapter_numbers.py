"""Chapter-qualified captions must not collide with integer figure labels."""
import fitz
import pytest

from services.pdf_parser import _CAPTION_RE, extract_pdf_images


@pytest.mark.parametrize('text,number', [
    ('Figure 4.18: Example', '4.18'),
    ('Fig. 4.18. Example', '4.18'),
    ('Table 12.3.10 Example', '12.3.10'),
    ('Figure 4. Example', '4'),
    ('TABLE III: Example', 'III'),
])
def test_caption_preserves_full_number(text, number):
    assert _CAPTION_RE.match(text).group(2) == number


def test_body_reference_is_not_truncated_into_caption():
    assert _CAPTION_RE.match('Figure 4.18 shows the result') is None


def test_extracted_figures_have_distinct_chapter_labels(tmp_path):
    path = tmp_path / 'chapter-figures.pdf'
    with fitz.open() as doc:
        for number in ('4', '4.1', '4.18', 'S1', 'A.1', '2(a)'):
            page = doc.new_page()
            page.draw_rect(fitz.Rect(80, 150, 500, 400), color=(0, 0, 0), width=1.5)
            page.draw_line(fitz.Point(100, 350), fitz.Point(480, 200), color=(0, 0, 0))
            page.insert_text((80, 430), f'Figure {number}: Example diagram', fontsize=10)
        doc.save(path)
    images = extract_pdf_images(str(path), engine='pymupdf')
    labels = {image.get('label'): image['page'] for image in images}
    assert labels['Figure 4'] == 1
    assert labels['Figure 4.1'] == 2
    assert labels['Figure 4.18'] == 3
    assert labels['Figure S1'] == 4
    assert labels['Figure A.1'] == 5
    assert labels['Figure 2'] == 6


@pytest.mark.parametrize('text,label', [
    ('FIGURE 4.18: Example', 'Figure 4.18'),
    ('fig.\u00a04.18: Example', 'Figure 4.18'),
    ('Figure S1: Example', 'Figure S1'),
    ('Fig. s1a: Example', 'Figure S1'),
    ('Figure A.1: Example', 'Figure A.1'),
    ('Figure A1: Example', 'Figure A1'),
    ('Figure 2a: Example', 'Figure 2'),
    ('Figure 2(a): Example', 'Figure 2'),
    ('Figure 2 (a): Example', 'Figure 2'),
    ('Figure 2(a—c): Example', 'Figure 2'),
    ('fig. iv: Example', 'Figure IV'),
    ('Tab. A.2: Example', 'Table A.2'),
])
def test_caption_variants_use_reference_labels(text, label):
    from services.pdf_parser import _match_label_from_caption_text
    assert _match_label_from_caption_text(text)[0] == label


@pytest.mark.parametrize('text', [
    'Figure IVX: Example', 'Figure Introduction', 'Figure 2nd: Example',
    'Figure 4.18th: Example', 'Tablet A.1', 'Fig. S1st: Example',
    'Figure S1 shows the result',
])
def test_caption_does_not_accept_partial_identifiers(text):
    from services.pdf_parser import _match_label_from_caption_text
    assert _match_label_from_caption_text(text)[0] is None


def test_unlabelled_engine_figures_recover_adjacent_textbook_captions(tmp_path):
    from services.pdf_parser import _label_engine_regions

    path = tmp_path / "chapter.pdf"
    regions = []
    with fitz.open() as doc:
        for page_num, label in enumerate(("Figure 1.1", "Figure 1.2"), 1):
            page = doc.new_page(width=500, height=500)
            page.insert_htmlbox(fitz.Rect(40, 169, 400, 210), label + "  ♦  Textbook diagram")
            regions.append(dict(page=page_num, left=5, top=10, width=70, height=24,
                                label=None, caption=None, _equation=False))
        doc.save(path)
    assert [r["label"] for r in _label_engine_regions(path, regions)] == [
        "Figure 1.1", "Figure 1.2"]


@pytest.mark.parametrize("caption,label", [
    ("Fig 1-2: Diagram", "Figure 1-2"),
    ("Fig. 1‑2(a): Panel", "Figure 1-2"),
    ("Fig. 1–2: Diagram", "Figure 1-2"),
    ("Fig. A−2: Appendix", "Figure A-2"),
    ("그림 1．2 ♦ 구성도", "Figure 1.2"),
    ("그림 1_2: 구성도", "Figure 1_2"),
    ("Fig 1:2: Diagram", "Figure 1:2"),
    ("Fig 1-2nd", None),
])
def test_textbook_caption_notation(caption, label):
    from services.pdf_parser import _match_label_from_caption_text
    assert _match_label_from_caption_text(caption)[0] == label


@pytest.mark.parametrize("caption,label", [
    ("표 1. 데이터셋별 정확도", "Table 1"),
    ("표 1.데이터셋별 정확도", "Table 1"),   # MinerU drops the space
    ("표\u00a01 데이터셋별 정확도", "Table 1"),
    ("표 1 실험 결과", "Table 1"),
    ("표 2-1 이미지 분류 성능", "Table 2-1"),
    ("그림 3 제안하는 시스템 구조", "Figure 3"),
    ("[표 1] 실험 결과", "Table 1"),
    ("<표 2-1> 변수의 정의", "Table 2-1"),
    ("〈그림 3〉 연구 모형", "Figure 3"),
    ("【표 4】", "Table 4"),
    ("<표 5>실험 결과", "Table 5"),
    ("<표 Ⅳ-1> 연구대상자의 일반적 특성", "Table IV-1"),
    ("<표 IV-1> 연구대상자의 일반적 특성", "Table IV-1"),
    ("[그림 Ⅱ-3] 연구 모형", "Figure II-3"),
    ("그림 ⅱ-3. 연구 모형", "Figure II-3"),
    ("표 Ⅳ. 실험 결과", "Table IV"),
    ("Table Ⅲ.2: Results", "Table III.2"),
])
def test_korean_captions_are_labelled(caption, label):
    from services.pdf_parser import _match_label_from_caption_text
    assert _match_label_from_caption_text(caption)[0] == label


@pytest.mark.parametrize("text", [
    "표 1은 데이터셋별 정확도를 보여준다.",
    "표 1 은 데이터셋별 정확도를 보여준다.",
    "표 3개를 비교하였다.",
    "표 1 및 표 2에서 보듯이",
    "표 1 참조).",
    "그림 2에서 보듯이 성능이 향상되었다.",
    "그림 2.1에서 보듯이 성능이 향상되었다.",
    "[그림 1]과 같이 구성하였다.",
    "<표 1>에서는 결과를 비교하였다.",
    "<표 1>, <표 2>에 제시하였다.",
    "표본 1 집단",
    "표 Ⅳ-1은 연구대상자의 특성을 보여준다.",
    "<표 Ⅳ-1>과 같이 구성하였다.",
])
def test_korean_body_sentences_are_not_captions(text):
    from services.pdf_parser import _match_label_from_caption_text
    assert _match_label_from_caption_text(text)[0] is None


@pytest.mark.parametrize("caption,label", [
    ("図2: Fタームの付与根拠箇所の例", "Figure 2"),
    ("図１：提案手法の構成", "Figure 1"),
    ("図 1 提案手法の構成", "Figure 1"),
    ("図 2-1　システムの概要", "Figure 2-1"),
    ("表3", "Table 3"),
    ("表１　実験結果", "Table 1"),
    ("图１　深度学习发展历史", "Figure 1"),
    ("图 3 卷积与池化操作示意图", "Figure 3"),
    ("圖 4. 系統架構", "Figure 4"),
    ("表 2 比较结果", "Table 2"),
    ("图 5 中国人口分布", "Figure 5"),
    ("Ｆｉｇ．３　Ｔｈｅｉｌｌｕｓｔｒａｔｉｏｎ", "Figure 3"),
    ("Ｔａｂｌｅ　２　Ｒｅｓｕｌｔｓ", "Table 2"),
    ("［図1］ 提案手法", "Figure 1"),
    ("(그림1) Image generators with CIPS", "Figure 1"),
    ("(표 2) 실험 결과", "Table 2"),
    ("（图１）系统结构", "Figure 1"),
    ("（表２）　実験結果", "Table 2"),
])
def test_chinese_japanese_and_bracketed_captions_are_labelled(caption, label):
    from services.pdf_parser import _match_label_from_caption_text
    assert _match_label_from_caption_text(caption)[0] == label


@pytest.mark.parametrize("text", [
    "図1に示すように，提案手法は二つの部分からなる．",
    "図 1 に示す．",
    "図2(a)は誤差の変化を表す．",
    "表3 は，ポジティブとネガティブの文章を表す．",
    "表5 から表9 に，各手法の結果を示す．",
    "表10 に，提案手法の結果を示す．",
    "図1，図2に示す．",
    "图1中的空心圆圈表示深度学习的发展．",
    "图 1 中的空心圆圈",
    "图1所示的结构",
    "图 2 给出了网络的结构．",
    "图 2 展示了网络的结构．",
    "表 2 列出了实验结果．",
    "表 1 和表 2 比较了两种方法．",
    "图 3 为网络结构．",
    "表示1",
    "(그림 1)과 같이 구성하였다.",
    "(그림 1)은 구조를 보여준다.",
    "(그림 1). 따라서 구조가 단순하다.",
    "(그림 1)",
    "(图1)所示的结构",
    "(図1)に示す．",
    "(Figure 1) We show the model.",
])
def test_chinese_and_japanese_body_sentences_are_not_captions(text):
    from services.pdf_parser import _match_label_from_caption_text
    assert _match_label_from_caption_text(text)[0] is None


def test_a_reference_in_brackets_inside_a_paragraph_is_no_caption(tmp_path):
    from services.pdf_parser import _find_page_captions
    path = tmp_path / "brackets.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=500, height=500)
        page.insert_text((60, 100), ["제안하는 방법의 전체 구조는 다음과 같이", "(그림 1) 모델 구조와 학습 과정으로 나뉜다."], fontname="korea", fontsize=10)
        page.insert_text((60, 300), "(그림 2) 모델 구조", fontname="korea", fontsize=10)
        doc.save(path)
    with fitz.open(path) as doc:
        assert [c["label"] for c in _find_page_captions(doc[0])] == ["Figure 2"]


@pytest.mark.parametrize("text,role", [
    ("表1：実験対象のテーマとその統計値", "caption"),
    ("表1 に示すように，複数の技術分野がある．", "body"),
    ("표 1. 데이터셋별 정확도", "caption"),
    ("[표 1] 데이터셋별 정확도", "caption"),
    ("<그림 2-1> 연구 모형", "caption"),
    ("<표 Ⅳ-1> 연구대상자의 특성", "caption"),
    ("표 Ⅳ. 연구대상자의 특성", "caption"),
    ("<표 Ⅳ-1>은 연구대상자의 특성이다.", "body"),
    ("표 Ⅳ는 연구대상자의 특성이다.", "body"),
    ("표 1은 데이터셋별 정확도를 보여준다.", "body"),
    ("그림 2.1에서 보듯이 성능이 향상되었다.", "body"),
    ("[그림 1]과 같이 구성하였다.", "body"),
    ("Figure 2(a) shows linear interpolation plots.", "body"),
    ("Table 8 summarizes the results.", "body"),
    ("Fig. 8 shows the performance of the model.", "body"),
    ("Figure 2: (a) Linear interpolation plots.", "caption"),
    ("Table 8 Summary of the results", "caption"),
    ("TABLE II", "caption"),
    ("FIGURE A.5.16 The ALU control", "caption"),
    ("**Fig. 1:** The method in one picture.", "caption"),
])
def test_reading_order_keeps_sentences_in_the_body(text, role):
    from services.pdf_layout import _role
    assert _role({"text": text, "bbox": [50, 300, 500, 320]}, 800) == role


def test_a_caption_in_large_letters_is_not_a_title():
    from services.pdf_layout import _role
    box = [50, 300, 500, 320]
    assert _role({"text": "Figure 1: The method.", "bbox": box, "role": "title"}, 800) == "caption"
    assert _role({"text": "1. The method", "bbox": box, "role": "title"}, 800) == "title"


def test_a_roman_chapter_label_can_be_explained():
    from services.figure_explanation import parse_figure_label
    assert parse_figure_label("Table IV-1") == ("Table", "IV-1")


def test_body_mentions_of_a_roman_chapter_label_are_found():
    from services.figure_explanation import collect_figure_contexts
    pages = [{"page_num": 1, "text": (
        "<표 Ⅳ-1> 연구대상자의 일반적 특성\n\n연구대상자의 특성은 <표 Ⅳ-1>과 같다.\n\n"
        "그림 ⅱ-3은 연구 모형이다.\n\nTable IV-2 lists the groups.")}]
    def quotes(label, caption=None):
        return [item["quote"] for item in collect_figure_contexts(pages, label, caption=caption, figure_page=1)]
    assert quotes("Table IV-1", "<표 Ⅳ-1> 연구대상자의 일반적 특성") == ["연구대상자의 특성은 <표 IV-1>과 같다."]
    assert quotes("Figure II-3") == ["그림 II-3은 연구 모형이다."]
    assert quotes("Table IV-2") == ["Table IV-2 lists the groups."]
    assert quotes("Table IV") == []
