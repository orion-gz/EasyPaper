"""Section boundaries read from the parsed text, and the sections a question names."""
import json

import pytest

from services.document_outline import document_outline, format_outline, sections_in_question

BODY = "\n\n" + "This paragraph explains the idea in enough words to be real body text of the page. " * 3


def _pages(*texts):
    return [{"page_num": number, "text": text} for number, text in enumerate(texts, 1)]


def _ranges(sections):
    return {s.number: (s.start_page, s.end_page) for s in sections}


PAPER = _pages(
    "1 Introduction" + BODY,
    "2 Method" + BODY + "\n\n**2.1** **Data**" + BODY,
    "2.2 Model design" + BODY + "\n\n2.2.1 Encoder" + BODY,
    "Running text of the encoder." + BODY + "\n\n1. Collect the data" + "\n2. Clean it\n3. Project the matrix\n" + BODY,
    "Last part of the model section." + BODY + "\n\n2.3 Training" + BODY,
    "3 Results" + BODY + "\n\n3.1 Accuracy" + BODY,
    "References\n[1] A paper.\n\nA Proofs" + BODY + "\n\nA.1 Lemma" + BODY,
)


def test_a_section_runs_until_its_next_sibling():
    ranges = _ranges(document_outline(PAPER))
    assert ranges["2.2"] == (3, 5)      # a numbered list on page 4 does not end it
    assert ranges["2.2.1"] == (3, 5)
    assert ranges["2"] == (2, 5)        # page 6 opens with section 3
    assert ranges["3"] == (6, 6)
    assert ranges["A"] == (7, 7) and ranges["A.1"] == (7, 7)
    assert list(ranges) == ["1", "2", "2.1", "2.2", "2.2.1", "2.3", "3", "3.1", "A", "A.1"]


def test_positions_point_at_the_headings():
    section = next(s for s in document_outline(PAPER) if s.number == "2.2")
    assert PAPER[2]["text"][section.start:].startswith("2.2 Model design")
    assert PAPER[4]["text"][section.end:].startswith("2.3 Training")
    assert section.title == "Model design"


def test_a_contents_page_is_not_the_body():
    contents = "Contents\n1 Introduction 2\n2 Method 3\n2.1 Data 3\n2.2 Model design 4\n3 Results 6"
    pages = _pages(contents, *[p["text"] for p in PAPER])
    ranges = _ranges(document_outline(pages))
    assert ranges["2.2"] == (4, 6) and ranges["2"] == (3, 6)


def test_ieee_numbers():
    pages = _pages(
        "I. INTRODUCTION" + BODY, "II. METHODS" + BODY + "\n\nA. Overview" + BODY,
        "B. Preprocessing" + BODY, "Still preprocessing." + BODY + "\n\nC. Network" + BODY,
        "III. RESULTS" + BODY + "\n\nA. Datasets" + BODY, "REFERENCES\nA. Smith, Paper.",
    )
    ranges = _ranges(document_outline(pages))
    assert ranges["II-B"] == (3, 4) and ranges["III-A"] == (5, 5) and ranges["II"] == (2, 4)


def test_table_and_axis_numbers_are_not_sections():
    pages = _pages("1 Introduction" + BODY + "\n\n37.6 Goose\n12.5 Baseline\n0.4 0.6 0.8", "2 Method" + BODY)
    assert set(_ranges(document_outline(pages))) == {"1", "2"}


def test_a_missing_next_heading_ends_at_the_next_later_one():
    pages = _pages("3 Method" + BODY + "\n\n3.1 First" + BODY, "3.2 Second" + BODY, "4.1 Setup" + BODY, "4.2 Main" + BODY)
    assert _ranges(document_outline(pages))["3.2"] == (2, 2)


def test_running_headers_and_split_headings():
    pages = _pages("50 A. Author et al.\n1 Introduction" + BODY, "2 Method" + BODY + "\n\n1 Density in a figure",
                   "52 A. Author et al.\n3 Results" + BODY + "\n\n3.1 Speed" + BODY + "\n\n3.2\nMemory use" + BODY,
                   "54 A. Author et al.\nReferences\n[1] X.\n\nA Vaswani. Attention is all you need.\n\nA\nProofs" + BODY)
    sections = document_outline(pages)
    assert _ranges(sections) == {"1": (1, 1), "2": (2, 2), "3": (3, 3), "3.1": (3, 3), "3.2": (3, 3), "A": (4, 4)}
    assert sections[-1].title == "Proofs" and sections[-2].title == "Memory use"


def test_contents_lines_with_dot_leaders():
    dots = " " + "." * 250 + " 48"
    contents = "\n".join(line + dots for line in ("1. Introduction", "2. Method", "2.1. Data", "2.2. Model", "3. Summary"))
    pages = _pages(contents, "1. Introduction" + BODY, "2. Method" + BODY + "\n\n2.1. Data" + BODY, "2.2. Model" + BODY,
                   "3. Summary" + BODY)
    assert _ranges(document_outline(pages)) == {"1": (2, 2), "2": (3, 4), "2.1": (3, 3), "2.2": (4, 4), "3": (5, 5)}


def test_bookmarks_are_used_without_numbered_headings(tmp_path):
    import fitz
    path = tmp_path / "book.pdf"
    with fitz.open() as pdf:
        for _ in range(5):
            pdf.new_page()
        pdf.set_toc([[1, "Results", 1], [2, "Brain age prediction", 2], [2, "Survival", 4], [1, "Methods", 5]])
        pdf.save(path)
    pages = _pages(*["Plain text without headings." + BODY] * 5)
    sections = document_outline(pages, str(path))
    assert [(s.title, s.start_page, s.end_page) for s in sections] == [
        ("Results", 1, 5), ("Brain age prediction", 2, 4), ("Survival", 4, 5), ("Methods", 5, 5)]


def test_web_article_contents(tmp_path):
    manifest = tmp_path / "article.json"
    manifest.write_text(json.dumps({"toc": [
        {"title": "Guide", "level": 0, "group": True}, {"title": "Install steps", "level": 1, "index": 1},
        {"title": "Usage notes", "level": 1, "index": 3}]}), encoding="utf-8")
    sections = document_outline(_pages("a" + BODY, "b" + BODY, "c" + BODY), str(manifest), "html_article")
    assert [(s.title, s.start_page, s.end_page) for s in sections] == [("Install steps", 1, 3), ("Usage notes", 3, 3)]


def test_no_structure_gives_an_empty_outline():
    assert document_outline(_pages("Plain text." + BODY), "/missing.pdf") == []
    assert document_outline([]) == []


def test_the_outline_drops_the_deepest_level_first():
    text = format_outline(document_outline(PAPER))
    assert "2.2 Model design (p.3-5)" in text and "2.1 Data (p.2)" in text
    short = format_outline(document_outline(PAPER), limit=150)
    assert "2.2.1" not in short and "2 Method" in short and len(short) <= 150


@pytest.mark.parametrize("question, numbers", [
    ("section 2.2에 대해 설명해줘", ["2.2"]),
    ("2.2절 설명해줘", ["2.2"]),
    ("§2.2를 요약해줘", ["2.2"]),
    ("Explain Sec. 2.2.1 please", ["2.2.1"]),
    ("2.2와 3.1 비교해줘", ["2.2", "3.1"]),
    ("第2.2節を説明して", ["2.2"]),
    ("section 3 설명", ["3"]),
    ("section 1 and 3", ["1", "3"]),
    ("부록 A.1 설명", ["A.1"]),
    ("Appendix A", ["A"]),
    ("Explain 2.2 in detail", ["2.2"]),
    ("Model design 부분이 이해가 안 돼", ["2.2"]),
    ("encoder 절 설명해줘", ["2.2.1"]),
])
def test_sections_a_question_names(question, numbers):
    assert [s.number for s in sections_in_question(question, document_outline(PAPER))] == numbers


@pytest.mark.parametrize("question", [
    "Table 2.2 설명해줘", "그림 2.2가 뭐야?", "Figure 3.1과 Eq. (2.1) 설명", "정확도가 2.2%나 올랐어?", "GPT-3.1보다 좋아?",
    "3.1배 빨라?", "버전 2.2에서 바뀐 점", "p. 3 설명", "3페이지 설명해줘", "Llama 3.1은 뭐야?", "3명이 평가했어?", "A 방법이 좋아?",
    "introduction이 뭐야", "9.9절 설명", "2장 요약해줘", "",
])
def test_numbers_that_are_not_sections(question):
    assert sections_in_question(question, document_outline(PAPER)) == []


def test_ieee_sections_in_a_question():
    pages = _pages("I. INTRODUCTION" + BODY, "II. METHODS" + BODY + "\n\nA. Overview" + BODY, "B. Preprocessing" + BODY,
                   "III. RESULTS" + BODY)
    outline = document_outline(pages)
    assert [s.number for s in sections_in_question("II-B 설명해줘", outline)] == ["II-B"]
    assert [s.number for s in sections_in_question("Section II.B", outline)] == ["II-B"]
    assert [s.number for s in sections_in_question("section III 요약", outline)] == ["III"]
    assert sections_in_question("I think this is wrong", outline) == []


@pytest.mark.parametrize("question, page, numbers", [
    ("이 섹션 설명해줘", 4, ["2.2.1"]),
    ("현재 절을 요약해줘", 2, ["2.1"]),
    ("Explain this section", 3, ["2.2.1"]),
    ("이 섹션이 3.1과 어떻게 달라?", 4, ["3.1"]),  # a named section is clearer than the page
    ("이 절차를 설명해줘", 4, []),
    ("이 섹션 설명해줘", None, []),
    ("この節を説明して", 5, ["2.2.1", "2.3"]),
])
def test_this_section_is_the_one_on_the_page(question, page, numbers):
    assert [s.number for s in sections_in_question(question, document_outline(PAPER), page)] == numbers
