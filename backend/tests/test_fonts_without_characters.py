"""PDF files that macOS saved again.

It writes the fonts of Chinese, Japanese and Korean papers without the table that tells which character a letter is.
The letters keep the numbers of the character collection that Adobe made for the language.
"""
import fitz
import pytest

from services.pdf_parser import extract_pages
from services.pdf_readable import readable
from services.pdf_text_recovery import TextRecoveryError

TEXTS = {
    "Japan1": "この章では、ファイルの一覧を表示するコマンドについて説明します。オプションを付けてコマンドを実行した場合、情報が長い形式で"
              "出力されます。結果の見方は次の節で取り上げますが、まずは実際に手を動かして、その動作を確かめてください。",
    "GB1": "本章说明如何用命令列出文件。如果在命令后面加上选项，输出的信息就会更多。下一节会介绍怎样看这些结果，不过大家可以先自己动手，"
           "看看它是怎么工作的。这个系统中的每一个文件都有它的主人，也有一组可以使用它的人。知道这些以后，你就能自己决定谁可以打开它。",
    "CNS1": "本章說明如何用命令列出檔案。如果在命令後面加上選項，輸出的資訊就會更多。下一節會介紹怎樣看這些結果，不過大家可以先自己動手，"
            "看看它是怎麼工作的。這個系統中的每一個檔案都有它的主人，也有一組可以使用它的人。知道這些以後，你就能自己決定誰可以打開它。",
    "Korea1": "이장에서는파일의목록을보여주는명령을설명한다명령에옵션을붙여실행하면정보가더긴형식으로나온다결과를읽는방법은다음절에서"
              "다루지만먼저직접실행하여그동작을확인하기바란다이시스템의모든파일에는주인이있고그것을쓸수있는사람들의모임도있다",
}


@pytest.fixture(autouse=True)
def no_help(monkeypatch):
    def fail(*_args):
        raise TextRecoveryError("pdf_ocr_unavailable")
    monkeypatch.setattr("services.pdf_text_recovery.recover_text", fail)
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


def codes(text, collection="Japan1"):
    characters = fitz.mupdf.pdf_load_system_cmap(f"Adobe-{collection}-UCS2")
    numbers = {chr(max(fitz.mupdf.pdf_lookup_cmap(characters, code), 0)): code for code in range(20000, 0, -1)}
    return [numbers[char] for char in text]


def lines(numbers, y=100, font="F1", length=30):
    """Rows of letters with these numbers."""
    return "".join(f"BT /{font} 12 Tf 1 0 0 1 72 {792 - y - 18 * at} Tm <{''.join(f'{n:04x}' for n in numbers[start:start + length])}> Tj ET\n"
                   for at, start in enumerate(range(0, len(numbers), length)))


def document(*pages, ordering="Identity", table="", family="font"):
    """The fonts F1 and F2 have these entries in their table of characters."""
    doc = fitz.open()
    fonts = {}
    for name in ("F1", "F2"):
        characters, parts, fonts[name] = (doc.get_new_xref() for _ in range(3))
        doc.update_object(characters, "<<>>")
        doc.update_stream(characters, f"begincmap 1 begincodespacerange <0000><ffff> endcodespacerange {table} endcmap".encode())
        doc.update_object(parts, f"""<</Type/Font/Subtype/CIDFontType2/BaseFont/ABCDEF+{family}{name}/DW 1000
            /CIDSystemInfo<</Registry(Adobe)/Ordering({ordering})/Supplement 0>>
            /FontDescriptor<</Type/FontDescriptor/FontName/ABCDEF+{family}{name}/Flags 4/FontBBox[0 -120 1000 880]/Ascent 880/Descent -120>>>>""")
        doc.update_object(fonts[name], f"""<</Type/Font/Subtype/Type0/BaseFont/ABCDEF+{family}{name}/Encoding/Identity-H
            /DescendantFonts[{parts} 0 R]/ToUnicode {f'{characters} 0 R' if table is not None else 'null'}>>""")
    for content in pages:
        page, stream = doc.new_page(width=612, height=792), doc.get_new_xref()
        doc.update_object(stream, "<<>>")
        doc.update_stream(stream, content.encode())
        doc.xref_set_key(page.xref, "Resources", f"<</Font<</F1 {fonts['F1']} 0 R/F2 {fonts['F2']} 0 R>>>>")
        doc.xref_set_key(page.xref, "Contents", f"{stream} 0 R")
    return doc


def saved(tmp_path, *pages, **fonts):
    with document(*pages, **fonts) as doc:
        doc.save(tmp_path / "paper.pdf")
    return str(tmp_path / "paper.pdf")


def parsed(tmp_path, *pages, **fonts):
    return extract_pages(saved(tmp_path, *pages, **fonts), "pymupdf")


def letters(text):
    return "".join(text.split())


@pytest.mark.parametrize("collection", TEXTS)
def test_letters_are_read_by_their_numbers(tmp_path, collection):
    page, = parsed(tmp_path, lines(codes(TEXTS[collection], collection)))
    assert letters(page["text"]) == TEXTS[collection]


@pytest.mark.parametrize("title", ["", "操作の基本"], ids=["one font", "two fonts"])
def test_the_viewer_gets_the_letters_too(tmp_path, title):
    text = TEXTS["Japan1"]
    page, = parsed(tmp_path, lines(codes(title), y=60, font="F2") + lines(codes(text)))
    assert page["text_recovery"] == "characters"
    spans = page["text_layer"][bool(title):]
    assert [span["text"] for span in spans] == [text[at:at + 30] for at in range(0, len(text), 30)]
    assert [round(value) for value in spans[0]["bbox"]][::2] == [72, 72 + 30 * 12]
    assert "text_layer" not in parsed(tmp_path, "BT /F3 12 Tf 72 700 Td (Read by pdf.js) Tj ET")[0]


def test_a_title_is_read_like_the_text_after_it(tmp_path):
    """Two fonts, one of them with a few letters only."""
    title, _, _ = parsed(tmp_path, lines(codes("操作の基本"), font="F2"), "", lines(codes(TEXTS["Japan1"])))
    assert title["text"] == "操作の基本"


def test_a_title_is_read_like_the_text_before_it(tmp_path):
    _, title = parsed(tmp_path, lines(codes(TEXTS["Japan1"])), lines(codes("操作の基本"), font="F2"))
    assert title["text"] == "操作の基本"


def test_a_title_far_from_the_text_is_read_like_it(tmp_path):
    *_, title = parsed(tmp_path, lines(codes(TEXTS["Japan1"])), *[""] * 20, lines(codes("操作の基本"), font="F2"))
    assert title["text"] == "操作の基本"


@pytest.mark.parametrize("numbers", [[code + 1 for code in codes(TEXTS["Japan1"] * 3)], codes("の") * 19], ids=["another order", "a few"])
def test_other_letters_are_not_read(tmp_path, numbers):
    page, = parsed(tmp_path, lines(numbers))
    assert page["text_recovery_error"] == "pdf_ocr_unavailable"


def test_the_table_of_a_font_is_believed(tmp_path):
    page, = parsed(tmp_path, lines(codes(TEXTS["Japan1"])), table="1 beginbfrange <0000><ffff><4e00> endbfrange")
    assert letters(page["text"]) == "".join(chr(0x4e00 + code) for code in codes(TEXTS["Japan1"]))


def test_a_collection_that_the_file_tells_needs_no_help(tmp_path):
    """pdf.js reads such letters itself."""
    page, = parsed(tmp_path, lines(codes(TEXTS["Japan1"])), ordering="Japan1", table=None)
    assert letters(page["text"]) == TEXTS["Japan1"] and "text_layer" not in page


def test_a_latin_font_keeps_its_own_numbers(tmp_path):
    """The fonts of Windows number the letter A with 36, the collections with 34."""
    text = TEXTS["Japan1"] * 3
    path = saved(tmp_path, lines(codes(text)) + lines([ord(char) - 29 for char in "Linux"], y=400, font="F2"))
    with fitz.open(path) as doc:
        read = readable(doc[0]).get_text(flags=fitz.TEXTFLAGS_TEXT & ~fitz.TEXT_CID_FOR_UNKNOWN_UNICODE)
    assert letters(read) == text + "\ufffd" * 5
    page, = extract_pages(path, "pymupdf")
    assert letters(page["text"]) == text  # nobody can translate the rest


def test_a_paragraph_is_left_out_only_if_nothing_of_it_can_be_read(tmp_path):
    rows = [*codes("操作の"), 60000], codes("。。。"), [60000, 60001]
    page, = parsed(tmp_path, lines(codes(TEXTS["Japan1"])) + "".join(lines(row, y=400 + 60 * at) for at, row in enumerate(rows)))
    assert page["text"].split("\n\n")[1:] == ["操作の\ufffd", "。。。"]


def test_letters_that_were_read_before_are_read_again():
    with document(lines(codes(TEXTS["Japan1"]))) as doc:
        assert TEXTS["Japan1"][:10] not in doc[0].get_text()
        assert letters(readable(doc[0]).get_text()) == TEXTS["Japan1"]


def test_mineru_gets_the_model_of_the_language(tmp_path):
    from services.reparse import _mineru_language
    assert _mineru_language(saved(tmp_path, lines(codes(TEXTS["Japan1"]))), "auto") == "japan"


def test_a_paper_that_was_never_opened_is_searched_by_its_letters(tmp_path):
    from services.writing_assist import _plain_pages
    page, = _plain_pages(saved(tmp_path, lines(codes(TEXTS["Japan1"]))))
    assert letters(page["text"]) == TEXTS["Japan1"]
