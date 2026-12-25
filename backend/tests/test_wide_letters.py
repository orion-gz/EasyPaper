"""Chinese papers set with Founder software tell wide characters for Latin letters and print gaps instead of spaces."""
import fitz

from services.pdf_layout import normalize_document
from services.pdf_paragraphs import flow_text, is_spaceless, line_break
from services.pdf_parser import extract_pages

FONT, SIZE = fitz.Font("helv"), 10


def paper(path, lines):
    """Print lines of pieces, Latin ones in letters that tell wide characters. A hyphen tells the code of the software."""
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_font("F0", fontbuffer=FONT.buffer, set_simple=True)
        for row, line in enumerate(lines):
            x = 60
            for piece in line:
                if piece.isascii():
                    for word in piece.split(" "):
                        page.insert_text((x, 100 + 14 * row), word, fontname="F0", fontsize=SIZE)
                        x += FONT.text_length(word, SIZE) + .33 * SIZE
                    x -= .33 * SIZE
                else:
                    page.insert_text((x, 100 + 14 * row), piece, fontname="china-s", fontsize=SIZE)
                    x += SIZE * len(piece)
        [font] = [f[0] for f in page.get_fonts() if f[4] == "F0"]
        table = doc.get_new_xref()
        doc.update_object(table, "<<>>")
        doc.update_stream(table, b"begincmap 1 begincodespacerange <00> <ff> endcodespacerange "
                                 b"1 beginbfrange <21> <7e> <ff01> endbfrange 1 beginbfchar <2d> <e011> endbfchar endcmap")
        doc.xref_set_key(font, "ToUnicode", f"{table} 0 R")
        doc.xref_set_key(font, "BaseFont", "/E-BZ-PK74828")
        doc.save(path)
    return str(path)


def read(path):
    pages = normalize_document(extract_pages(path), path)
    return pages[0]


def test_latin_words_are_apart_and_as_wide_as_printed(tmp_path):
    page = read(paper(tmp_path / "a.pdf", [
        ["In recent years, several high-tech companies have increased investment in arti-"],
        ["ficial intelligence. Deep learning is one of the key areas [12] of research."]]))
    assert page["text"] == ("In recent years, several high-tech companies have increased investment in artificial intelligence. "
                            "Deep learning is one of the key areas [12] of research.")
    assert "source_mapping_failed" not in page["layout"]["reasons"]


def test_chinese_sentences_keep_their_signs_and_get_no_spaces(tmp_path):
    page = read(paper(tmp_path / "b.pdf", [
        ["深度学习在", "2006", "年由", "Hinton", "提出（", "deep learning", "），能够学习稀疏表示，并且用于", "3.5", "种任务。"]]))
    assert page["text"] == "深度学习在2006年由Hinton提出（deep learning），能够学习稀疏表示，并且用于3.5种任务。"


def test_signs_and_digits_with_gaps_are_no_words(tmp_path):
    page = read(paper(tmp_path / "e.pdf", [
        ["见文献", "（", "Hinton et al.", "）", "doi:10.1000 /j.cnki", "，共", "1 024", "个样本。"],
        ["见文献", "［", "12", "］", "Learning representations [J", "］", "。"]]))
    assert page["text"] == "见文献（Hinton et al.）doi:10.1000/j.cnki，共1024个样本。见文献［12］Learning representations［J］。"


def test_the_small_gaps_beside_latin_letters_are_no_spaces(tmp_path):
    with fitz.open() as doc:
        page = doc.new_page()
        for x, text in ((60, "提案する"), (102.5, "RNN"), (127, "を用いて"), (169.5, "2"), (178, "つの課題を解く。")):
            page.insert_text((x, 100), text, fontname="helv" if text.isascii() else "japan", fontsize=SIZE)
        page.insert_text((60, 130), "RNN", fontsize=SIZE)
        page.insert_text((89, 130), "再帰型の結合を持つ", fontname="japan", fontsize=SIZE)
        doc.save(tmp_path / "d.pdf")
    assert read(str(tmp_path / "d.pdf"))["text"] == "提案するRNNを用いて2つの課題を解く。\n\nRNN 再帰型の結合を持つ"


def test_wide_letters_of_a_japanese_paper_stay(tmp_path):
    with fitz.open() as doc:
        doc.new_page().insert_text((60, 100), "提案手法ではＦタームを自動的に付与するモデルを用いる。", fontname="japan", fontsize=SIZE)
        doc.save(tmp_path / "c.pdf")
    assert "Ｆターム" in read(str(tmp_path / "c.pdf"))["text"]


def test_the_digits_of_a_page_number_can_be_printed_one_by_one():
    def digit(c, x, top=60):
        return {"bbox": (x, top, x + 5, top + 14), "spans": [{"text": c}]}
    assert flow_text("3" + line_break(digit("3", 100), digit("8", 105)) + "8") == "38"
    assert flow_text("3" + line_break(digit("3", 100), digit("8", 109)) + "8") == "3 8"  # cells of a table
    assert flow_text("3" + line_break(digit("3", 100), digit("8", 105, 56)) + "8") == "3 8"  # a raised number


def test_lines_break_between_latin_and_chinese_without_a_space():
    def joined(before, behind):
        first, second = ({"bbox": (60, y, 300, y + 12), "spans": [{"text": text}]} for y, text in ((100, before), (114, behind)))
        return flow_text(before + line_break(first, second) + behind)
    assert joined("次に提案手法では", "RNN を用いる") == "次に提案手法ではRNN を用いる"
    assert joined("the character that means middle is", "中 in Chinese") == "the character that means middle is 中 in Chinese"


def test_a_few_chinese_characters_do_not_make_a_chinese_paper():
    assert is_spaceless("2006年由Hinton提出")
    assert not is_spaceless("The family name 李 is common in this region of the country.")
    assert not is_spaceless("이 논문은 人工知能 기술의 발전을 다룬다")
