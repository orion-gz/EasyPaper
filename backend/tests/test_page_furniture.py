"""Running heads and page numbers are printed on every page and belong to no sentence."""
import fitz
import pytest

from services.pdf_layout import attach_source_mappings
from services.pdf_parser import extract_pages

LEFT = ["The method reads the page from the left to", "the right and from the top to the bottom, so", "that the last line in the first column and the"]
RIGHT = ["first line of the second one are read in one", "go. Nothing that stands at the edge of the page", "may come between them."]
TREES = ["ash", "birch", "cedar", "elm", "fir", "hazel", "larch", "maple"]


def columns(n):
    """The lines of both columns, with a word that no other page prints."""
    return [[f"{TREES[n - 1]} {line}" for line in column] for column in (LEFT, RIGHT)]


def body(n):
    """The sentence that goes on in the second column is read in one go."""
    return " ".join(sum(columns(n), []))


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


def paper(tmp_path, edges, count=3, height=800):
    """Pages with two columns; `edges(n)` gives the (text, x, y, size) of page n that belong to no column."""
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        for n in range(1, count + 1):
            page = doc.new_page(width=600, height=height)
            for x, lines in zip((60, 320), columns(n)):
                page.insert_text((x, 100), lines, fontsize=10)
            for text, x, y, *size in edges(n):
                page.insert_text((x, y), text, fontsize=size[0] if size else 9)
        doc.save(path)
    return extract_pages(str(path), "pymupdf")


def roles(page):
    return {block["text"]: block["role"] for block in page["blocks"] if block["text"]}


def role_of(page, text):
    return next(block["role"] for block in page["blocks"] if text in block["text"])


@pytest.mark.parametrize("form", ["- {} -", "[{}]", "{}", "2-{}", "| {} |"])
def test_the_number_of_the_page_is_known_by_its_growth(tmp_path, form):
    for n, page in enumerate(paper(tmp_path, lambda n: [(form.format(470 + n), 290, 735)]), 1):
        assert roles(page)[form.format(470 + n)] == "page_number"
        assert page["text"] == body(n)


def test_the_numbers_can_start_again(tmp_path):
    numbers = ["i", "ii", "1", "2", "3", "7", "8", "9"]
    for number, page in zip(numbers[2:], paper(tmp_path, lambda n: [(f"[{numbers[n - 1]}]", 290, 735)], 8)[2:]):
        assert roles(page)[f"[{number}]"] == "page_number"


def test_a_running_head_in_two_parts_does_not_come_between_the_columns(tmp_path):
    edges = [("A. Writer et al.", 60, 40), ("Journal of Pages 261 (2025) 125364", 380, 40)]
    for n, page in enumerate(paper(tmp_path, lambda n: edges), 1):
        assert role_of(page, "A. Writer et al.") == role_of(page, "Journal of Pages 261 (2025) 125364") == "header"
        assert page["text"].startswith(body(n))


def test_a_running_head_can_hold_the_page_number(tmp_path):
    heads = {1: "Page 1", 2: "The Reading of Pages | 1:2", 3: "1:3 | Writer and Reader", 4: "A New Chapter | 1:4"}
    for n, page in enumerate(paper(tmp_path, lambda n: [(heads[n], 60, 75)], 4), 1):
        assert roles(page)[heads[n]] == "header"


def test_a_running_head_in_several_pieces(tmp_path):
    for n, page in enumerate(paper(tmp_path, lambda n: [(["A. Writer", "Signs"][n % 2], 400, 60), ("-", 460, 60), (f"1:{n}", 475, 60)], 4), 1):
        assert page["text"].startswith(body(n)) and "header" in roles(page).values()


def test_the_rows_of_a_running_head_can_overlap(tmp_path):
    edges = lambda n: [("Volume 4", 60, 40, 20), ("A. Writer et al.", 300, 41), (str(n), 540, 40, 20)]
    for page in paper(tmp_path, edges):
        assert role_of(page, "Volume 4") == role_of(page, "A. Writer et al.") == "header"


def test_a_page_number_beside_the_text(tmp_path):
    for n, page in enumerate(paper(tmp_path, lambda n: [(str(10 + n), 570, 100)]), 1):
        assert roles(page)[str(10 + n)] == "page_number"
        assert page["text"] == body(n)


def test_the_page_number_leaves_the_text_of_a_page_whose_order_is_unclear(tmp_path):
    edges = lambda n: [("large words\nof a picture", 60, 400, 20), ("small words\nof a picture", 150, 405), ("[2]", 60, 500), (f"[{n}]", 290, 780)]
    for page in paper(tmp_path, edges):
        assert page["layout"]["method"] == "parser_fallback"
        paragraphs = page["text"].split("\n\n")
        assert [text for text in paragraphs if "[" in text] == ["[2]"]
        mappings = [s["source_mapping"] for s in attach_source_mappings([{"src": text} for text in paragraphs], page)]
        assert {mapping["status"] for mapping in mappings} == {"exact"}
        assert mappings[-1]["segments"][0]["rects"][0][3] < 510


def test_other_numbers_at_the_edge_stay_in_the_text(tmp_path):
    notes = {1: "7", 2: "3 apples were counted here", 3: "19 of them"}
    for n, page in enumerate(paper(tmp_path, lambda n: [(notes[n], 60, 700), (str(n), 290, 780)]), 1):
        assert roles(page)[notes[n]] in ("body", "footnote") and roles(page)[str(n)] == "page_number"


def test_the_numbers_of_an_axis_at_the_edge_are_no_page_numbers(tmp_path):
    for n, page in enumerate(paper(tmp_path, lambda n: [(str(n), 540, 35), (str(50 + n * n), 60, 46)]), 1):
        assert roles(page)[str(n)] == "page_number" and roles(page)[str(50 + n * n)] == "body"


def test_a_heading_with_the_number_of_its_page_is_no_running_head(tmp_path):
    headings = {1: "Reading Pages", 2: "2 Related Work", 3: "Our work differs from it"}
    page = paper(tmp_path, lambda n: [(headings[n], 60, 80), (str(n), 290, 780)])[1]
    assert roles(page)["2 Related Work"] == "body"


def test_what_a_few_pages_share_at_the_top_is_no_running_head(tmp_path):
    titles = ["Outline", "Signs", "Letters", "Outline", "Words", "Sentences", "Outline"]
    for title, page in zip(titles, paper(tmp_path, lambda n: [(titles[n - 1], 60, 50)], 7)):
        assert roles(page)[title] == "body"


def test_a_title_that_stays_for_several_slides_is_no_running_head(tmp_path):
    titles = ["Signs", "Signs", "Letters", "Letters", "Words", "Words"]
    for title, page in zip(titles, paper(tmp_path, lambda n: [(titles[n - 1], 60, 50)], 6, height=400)):
        assert roles(page)[title] == "body"


def test_the_letters_of_figure_panels_are_no_running_head(tmp_path):
    for page in paper(tmp_path, lambda n: [("a", 60, 60), ("b", 320, 60)]):
        assert roles(page)["a b"] == "body"
