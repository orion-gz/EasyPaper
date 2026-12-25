"""The words of Korean papers: many print no space, only a gap, and lines break inside words."""

import fitz
import pytest

from services.pdf_layout import normalize_document
from services.pdf_paragraphs import CUT_WORD, flow_text
from services.pdf_parser import _find_page_captions, extract_pages

SENTENCES = [
    "딥러닝 알고리즘은 많은 자료를 학습하여 영상을 분류한다.",
    "제안한 알고리즘은 기존 방법보다 적은 자료를 이용하여 영상을 학습한다.",
    "이 논문에서 제안한 방법은 영상을 이용하여 자료를 분류한다.",
    "기존 방법은 많은 영상을 학습하여 자료를 분류하는 알고리즘을 이용한다.",
    "실험에서 제안한 방법은 기존 알고리즘보다 정확하게 영상을 분류한다.",
]
FONT, SIZE = fitz.Font("korea"), 10


def lines_of(text, letters):
    """Break a text after a number of letters, as Korean papers do. A space stays at the end of its line."""
    lines = []
    while text:
        end = letters + 1 if text[letters:letters + 1] == " " else letters
        lines.append(text[:end])
        text = text[end:]
    return lines


def write(page, x, y, line, spaces):
    """Print a line of Korean with its spaces or, as many papers do, with gaps only."""
    writer = fitz.TextWriter(page.rect)
    for word in [line] if spaces else line.split(" "):
        if word:
            writer.append((x, y), word, FONT, SIZE)
        x += FONT.text_length(word, SIZE) + .3 * SIZE
    writer.write_text(page)


def paper(path, paragraphs, spaces, letters=30, columns=1, below=100):
    with fitz.open() as doc:
        page, x, y = doc.new_page(), 72, below
        for paragraph in paragraphs:
            for line in lines_of(paragraph, letters):
                if y > 760:
                    page, x, y = (page, x + 250, below) if columns > 1 and x == 72 else (doc.new_page(), 72, below)
                write(page, x, y, line, spaces)
                y += 1.7 * SIZE
            y += 2 * SIZE
        doc.save(path)
    return path


@pytest.mark.parametrize("spaces", [True, False])
def test_words_stay_whole_and_apart(tmp_path, spaces):
    paragraphs = [" ".join(SENTENCES[i:] + SENTENCES[:i]) for i in range(5)]
    path = paper(str(tmp_path / "paper.pdf"), paragraphs, spaces)
    page, = normalize_document(extract_pages(path), path)
    assert page["text"].split("\n\n") == paragraphs
    assert "source_mapping_failed" not in page["layout"]["reasons"]


def text_of(tmp_path, lines, spaces, others=()):
    """The text that is read from these lines, on the first page of a paper with other paragraphs behind it."""
    path = str(tmp_path / "paper.pdf")
    with fitz.open() as doc:
        page = doc.new_page()
        for i, line in enumerate(lines):
            write(page, 72, 100 + 13 * i, line, spaces)
        if others:
            with fitz.open(paper(str(tmp_path / "others.pdf"), others, spaces)) as other:
                doc.insert_pdf(other)
        doc.save(path)
    return extract_pages(path)[0]["text"]


def test_printed_spaces_tell_more_than_the_letters(tmp_path):
    """A comma often ends a line without its space."""
    lines = ["모은 자료를 표를 써서 보이고 방법을 자료와 비교하고,", "그 다음에 모은 사진을 표와 자료를 같이 써서 이를 마을", "회관 벽에 붙인 다음 그 앞에서 본 사람들이 고른 까닭을 ",
             "적어 보았다."]
    assert text_of(tmp_path, lines, True) == "".join(lines).replace("비교하고,", "비교하고, ")


@pytest.mark.parametrize("lines", [
    ["마지막으로 새로운 자료를 모으고 다른 알고리", "즘을 찾는다."],
    ["이 은행 자료와 그 은행 자료를 새 은행 사람이 모아 여러 은", "행 자료를 만든다."],  # "은" ends most words, but not as their first letter
])
def test_the_letters_beside_a_line_break_tell_a_cut_word(tmp_path, lines):
    paragraphs = [" ".join(SENTENCES[i:] + SENTENCES[:i]) for i in range(5)]
    assert text_of(tmp_path, lines, False, paragraphs) == "".join(lines)


def test_a_heading_ends_with_a_word(tmp_path):
    """Its line is short. "방법은" is a word everywhere else."""
    lines = ["3.1 기존 방법", "은행 자료를 새 은행 사람이 모아 여러 은행 자료를 만든다."]
    paragraphs = [" ".join(SENTENCES[i:] + SENTENCES[:i]) for i in range(5)]
    assert text_of(tmp_path, lines, False, paragraphs) == " ".join(lines)


def test_lines_that_end_with_words_only_stay_apart(tmp_path):
    """"실험" has a particle everywhere else, but no line of this paper ends inside a word."""
    lines = []
    for word in " ".join(SENTENCES * 3).split():
        if lines and len(lines[-1]) + len(word) < 30:
            lines[-1] += " " + word
        else:
            lines.append(word)
    lines += ["마지막으로 다른 여러 실험", "탐구를 찾는다."]
    assert text_of(tmp_path, lines, False) == " ".join(lines)


@pytest.mark.parametrize("spaces", [True, False])
def test_a_word_cut_by_the_end_of_a_column_is_one(tmp_path, spaces):
    paragraph = " ".join(SENTENCES * 4)
    path = paper(str(tmp_path / "paper.pdf"), [paragraph], spaces, letters=19, columns=2, below=400)
    page, = normalize_document(extract_pages(path), path)
    assert page["text"] == paragraph


@pytest.mark.parametrize("spaces", [True, False])
def test_a_caption_keeps_its_words(tmp_path, spaces):
    caption = "그림 1. " + SENTENCES[1]
    path = paper(str(tmp_path / "paper.pdf"), [" ".join(SENTENCES), caption], spaces)
    with fitz.open(path) as doc:
        assert [found["text"] for found in _find_page_captions(doc[0])] == [caption]


@pytest.mark.parametrize("text,flowing", [
    (f"이 **알고리**{CUT_WORD}\n**즘**을 쓴다.", "이 **알고리즘**을 쓴다."),
    (f"이 **알고리즘**{CUT_WORD}\n을 쓴다.", "이 **알고리즘**을 쓴다."),
])
def test_bold_words_cut_by_the_margin(text, flowing):
    assert flow_text(text) == flowing
