"""The labels around a drawing belong to the figure: to its region, and not to the text of the page."""

import fitz
import pytest

from services.pdf_paragraphs import join_caption_columns
from services.pdf_parser import extract_pages, extract_pdf_images

ABOVE = "The upper paragraph has two rows of running text that tell the reader what the next figure shows, as papers do."
BELOW = "The lower paragraph goes on with the text of the paper, and it has as many words as the other one above the figure."


@pytest.fixture
def paper(tmp_path):
    with fitz.open() as doc:
        def read():
            """The boxes of the regions on the first page without their margin, by label, and the text of the page."""
            path = str(tmp_path / "paper.pdf")
            doc.save(path)
            found = {}
            for r in extract_pdf_images(path, "pymupdf", page_numbers=[1]):
                left, top = r["left"] * 5.95, r["top"] * 8.42
                found[r["label"]] = fitz.Rect(left + 8, top + 8, left + r["width"] * 5.95 - 8, top + r["height"] * 8.42 - 8)
            return found, extract_pages(path, "pymupdf")[0]["text"]

        yield doc.new_page(width=595, height=842), read


def write(page, x, y, text, size=7, font="helv", **options):
    """Print a label, and return the box of its letters."""
    page.insert_text((x, y), text, fontsize=size, fontname=font, **options)
    width = fitz.get_text_length(text, font, size)
    return fitz.Rect(x - .7 * size, y - width, x, y) if options.get("rotate") == 90 else fitz.Rect(x, y - .7 * size, x + width, y)


def holds(region, box):
    return (region + (-.5, -.5, .5, .5)).contains(box)


def paragraph(page, y, text, left=60, right=535):
    """Rows of running text from this base line on."""
    row = ""
    for word in [*text.split(), None]:
        if word is None or fitz.get_text_length(f"{row} {word}", "tiro", 10) > right - left:
            write(page, left, y, row, 10, "tiro")
            y, row = y + 12, word
        else:
            row = f"{row} {word}".strip()


def chart(page, left=150, top=200, right=400, bottom=320):
    page.draw_line((left, top), (left, bottom))
    page.draw_line((left, bottom), (right, bottom))
    page.draw_polyline([(left + 5, bottom - 5), ((left + right) / 2, top + 30), (right - 5, top + 5)])
    return fitz.Rect(left, top, right, bottom)


def picture(page, *box):
    page.insert_image(box, pixmap=fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 4, 4), False), keep_proportion=False)
    return fitz.Rect(box)


def caption(page, y, text="Figure 1: Accuracy of the model.", x=60):
    write(page, x, y, text, 9, "tiro")


def test_a_figure_has_its_ticks_axis_titles_and_legend(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    chart(page)
    labels = [write(page, 136, y, text) for y, text in ((320, "0.0"), (260, "0.5"), (205, "1.0"))]
    labels += [write(page, x, 330, text) for x, text in ((150, "0"), (270, "50"), (390, "100"))]
    labels.append(write(page, 130, 285, "Accuracy (%)", rotate=90))
    labels.append(write(page, 250, 341, "Training steps"))
    for y, name in ((212, "Ours"), (224, "Baseline"), (236, "Pass@k (%)")):
        page.draw_line((408, y - 2), (420, y - 2))
        labels.append(write(page, 425, y, name))
    caption(page, 365)
    paragraph(page, 400, BELOW)
    regions, text = read()
    assert list(regions) == ["Figure 1"]
    assert all(holds(regions["Figure 1"], box) for box in labels)
    assert sorted(text.replace("\n", " ").split("  ")) == ["Figure 1: Accuracy of the model.", BELOW, ABOVE]


@pytest.mark.parametrize("distance, font, belongs", [(10, "cour", True), (25, "cour", False), (25, "helv", True), (40, "helv", False)])
def test_labels_in_a_font_of_the_figure_can_stand_further_away(paper, distance, font, belongs):
    page, read = paper
    paragraph(page, 100, ABOVE)
    axes = chart(page)
    write(page, 200, 240, "peak")  # in the drawing
    label = write(page, axes.x1 + distance, 270, "Ours", font=font)
    caption(page, 345)
    regions, text = read()
    assert holds(regions["Figure 1"], label) is belongs
    assert ("Ours" in text) is not belongs


@pytest.mark.parametrize("text, size, font", [
    ("4 Results", 13, "hebo"),  # a heading
    ("and that is all.", 10, "tiro"),  # the last row of a paragraph
    ("This sentence in small letters has more words than any label.", 7, "helv"),
    ("Code: https://example.org/code", 7, "helv"),
    ("someone@example.org", 7, "helv"),
])
def test_text_beside_a_figure_is_no_label(paper, text, size, font):
    page, read = paper
    paragraph(page, 100, ABOVE)
    axes = chart(page)
    write(page, 160, axes.y0 - 8, text, size, font)
    caption(page, 345)
    paragraph(page, 380, BELOW)
    regions, found = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2
    assert text in found


def test_a_running_head_is_no_label(paper):
    page, read = paper
    for number in (1, 2, 3):
        write(page, 200, 60, "Labels of Figures", font="heit")
        write(page, 400, 60, str(number), font="heit")
        paragraph(page, 380, BELOW)
        if number < 3:
            page = page.parent.new_page(width=595, height=842)
    page = page.parent[0]
    axes = chart(page, top=68, bottom=200)
    caption(page, 225)
    regions, _ = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2


def test_a_label_belongs_to_the_nearest_of_two_figures(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    first, second = chart(page, 80, 200, 250, 320), chart(page, 300, 200, 470, 320)
    label = write(page, 262, 250, "time (ms)")
    caption(page, 345, "Figure 1: The first one.", 80)
    caption(page, 345, "Figure 2: The other one.", 300)
    regions, _ = read()
    assert holds(regions["Figure 2"], label)
    assert not regions["Figure 1"].intersects(label) and not regions["Figure 1"].intersects(regions["Figure 2"])


def test_a_figure_does_not_reach_into_a_table(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    chart(page, 80, 230, 290, 320)
    write(page, 100, 250, "peak")
    for y in (220, 232, 300):
        page.draw_line((300, y), (500, y))
    for y in range(229, 300, 12):
        for x in (302, 400):
            write(page, x, y, "0.5 ms")
    caption(page, 345, "Figure 1: The chart.", 80)
    caption(page, 212, "Table 1: The numbers.", 300)
    regions, _ = read()
    assert regions["Figure 1"].x1 < 295
    assert abs(regions["Table 1"] - (300, 220, 500, 300)) < 3


def test_a_label_behind_a_row_of_text_is_out_of_reach(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    axes = chart(page)
    write(page, 200, 250, "peak")
    write(page, 160, 188, "the last words of a sentence.", 10, "tiro")
    write(page, 160, 176, "Ours")
    caption(page, 345)
    regions, text = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2
    assert "Ours" in text


def test_the_scale_of_a_heat_map_leads_to_its_labels(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    picture(page, 150, 200, 350, 320)
    picture(page, 360, 200, 368, 320)
    labels = [write(page, 374, y, text) for y, text in ((205, "1.0"), (320, "0.0"))]
    caption(page, 345)
    regions, _ = read()
    assert all(holds(regions["Figure 1"], box) for box in labels)


def test_a_long_rule_near_a_picture_is_no_part_of_it(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    picture(page, 150, 200, 350, 320)
    page.draw_line((60, 190), (535, 190))
    caption(page, 345)
    regions, _ = read()
    assert abs(regions["Figure 1"] - (150, 200, 350, 320)) < 3


@pytest.mark.parametrize("rows", [
    ("Notes in small letters", "that go on for so many words that nobody takes them for a label."),
    ("Notes in small letters that go on for so many words that", "nobody takes them for a label."),
])
def test_a_paragraph_of_which_one_row_looks_like_a_label_stays_in_the_text(paper, rows):
    page, read = paper
    paragraph(page, 100, ABOVE)
    axes = chart(page)
    for y, row in zip((182, 190), rows):
        write(page, 150, y, row, font="tiit")
    caption(page, 345)
    regions, text = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2
    assert all(row in text for row in rows)


def test_a_short_row_of_korean_text_is_no_label(paper):
    page, read = paper
    for y, row in ((100, "이 논문은 그림이 많은 문서에서 글자를 읽는 새로운 방법을 제안하고 실험으로 확인한다"), (188, "그림을 본다")):
        page.insert_text((60, y), row, fontsize=10, fontname="korea")
    axes = chart(page, 60)
    caption(page, 345)
    regions, text = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2
    assert "그림을 본다" in text


def test_a_row_of_labels_across_two_charts_leaves_the_text(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    chart(page, 80, 200, 250, 320), chart(page, 300, 200, 470, 320)
    for x, name in ((90, "Ours"), (180, "Small"), (262, "Large"), (330, "Tiny"), (420, "Huge")):
        write(page, x, 310, name)
    caption(page, 345)
    _, text = read()
    assert sorted(text.replace("\n", " ").split("  ")) == ["Figure 1: Accuracy of the model.", ABOVE]


@pytest.mark.parametrize("text, size, y", [
    ("A Long Title of a Paper", 17, 201),  # it touches the figure
    ("Jane Doe, University of Somewhere", 12, 196),
    ("4 Results", 13, 182),
])
def test_larger_text_in_the_font_of_a_figure_is_no_label(paper, text, size, y):
    page, read = paper
    paragraph(page, 400, BELOW)
    axes = chart(page)
    write(page, 200, 240, "peak", 8)
    write(page, 160, y, text, size, "hebo")
    caption(page, 345)
    regions, found = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2
    assert text in found


def test_a_figure_does_not_reach_across_a_heading(paper):
    page, read = paper
    paragraph(page, 400, BELOW)
    axes = chart(page)
    write(page, 200, 240, "peak")
    write(page, 160, 192, "4 Results", 13, "hebo")
    write(page, 160, 179, "Ours")
    caption(page, 345)
    regions, _ = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2


@pytest.mark.parametrize("size, font", [(14, "helv"), (10, "tiro")])  # the second one like the text
def test_the_letter_of_a_panel_belongs_to_the_figure(paper, size, font):
    page, read = paper
    paragraph(page, 400, BELOW)
    chart(page)
    letter = write(page, 136, 196, "A", size, font)
    caption(page, 345)
    regions, _ = read()
    assert holds(regions["Figure 1"], letter)


def test_a_note_in_small_letters_of_the_text_is_no_label(paper):
    page, read = paper
    paragraph(page, 400, BELOW)
    axes = chart(page)
    write(page, 160, 182, "Time: seconds of the whole run.", 7, "tiro")
    write(page, 160, 191, "Ours: with both.", 7, "tiro")
    caption(page, 345)
    regions, text = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2
    assert "Time: seconds of the whole run." in text and "Ours: with both." in text


@pytest.mark.parametrize("text, size, font, rotate", [
    ("0.5", 10, "tiro", 0),
    ("Loss", 7, "tiro", 0),
    ("Loss", 10, "tiro", 90),
    ("Accuracy of all six models across subjects", 7, "helv", 0),
])
def test_a_label_differs_from_the_text_in_one_thing(paper, text, size, font, rotate):
    page, read = paper
    paragraph(page, 400, BELOW)
    chart(page)
    label = write(page, 143 if rotate else 160, 300 if rotate else 194, text, size, font, rotate=rotate)
    caption(page, 345)
    regions, found = read()
    assert holds(regions["Figure 1"], label)
    assert text not in found


def test_a_label_leads_to_the_next_in_its_font(paper):
    page, read = paper
    paragraph(page, 400, BELOW)
    axes = picture(page, 150, 200, 350, 320)
    labels = [write(page, axes.x1 + 10, 250, "Ours"), write(page, axes.x1 + 50, 270, "Baseline")]
    caption(page, 345)
    regions, _ = read()
    assert all(holds(regions["Figure 1"], box) for box in labels)


def test_a_numbered_formula_beside_a_figure_stays_in_the_text(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    axes = chart(page)
    write(page, 200, 240, "peak", 10, "heit")
    write(page, 200, 188, "y = a + b", 10, "heit")
    write(page, 520, 188, "(1)", 10, "tiro")
    caption(page, 345)
    regions, text = read()
    assert abs(regions["Figure 1"].y0 - axes.y0) < 2
    assert "y = a + b" in text


def test_the_text_in_the_box_of_a_figure_stays_in_the_text(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    page.draw_rect((100, 200, 300, 300))
    for y, row in ((220, "You are a helpful reader of papers."), (232, "Answer in one word: yes or no."), (244, "Do not guess.")):
        write(page, 110, y, row, 8, "cour")
    write(page, 110, 192, "Prompt", 8, "cour")
    caption(page, 325)
    _, text = read()
    assert "You are a helpful reader of papers." in text and "Do not guess." in text


def test_long_labels_in_small_letters_of_the_text_belong_to_the_figure(paper):
    page, read = paper
    paragraph(page, 400, BELOW)
    chart(page)
    labels = [write(page, 140, 320, "Mean accuracy over all of the seeds (%)", 7, "tiro", rotate=90),
              write(page, 160, 196, "0 100 200 300 400 500 600", 7, "tiro")]
    caption(page, 345)
    regions, text = read()
    assert all(holds(regions["Figure 1"], box) for box in labels)
    assert "300" not in text


def test_a_figure_far_above_its_caption_is_found_through_its_labels(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    axes, others = chart(page), chart(page, 408, 200, 485, 300)
    for y in (330, 342, 354, 366):
        write(page, 160, y, "Ours")
    caption(page, 385)
    regions, text = read()
    assert list(regions) == ["Figure 1"]
    assert holds(regions["Figure 1"], axes) and holds(regions["Figure 1"], others)
    assert "Ours" not in text


def test_a_row_of_many_labels_is_no_running_text(paper):
    page, read = paper
    paragraph(page, 400, BELOW)
    chart(page)
    row = "   ".join(f"Filter {n} of 4" for n in (1, 2, 3, 4))
    label = write(page, 160, 196, row)
    names = write(page, 160, 186, "First      Second")
    caption(page, 345)
    regions, text = read()
    assert holds(regions["Figure 1"], label) and holds(regions["Figure 1"], names)
    assert "Filter" not in text


def test_labels_printed_on_a_picture_leave_the_text(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    picture(page, 150, 200, 400, 320)
    for n, y in enumerate(range(220, 300, 16)):
        write(page, 170, y, f"Dataset {n}")
    caption(page, 340)
    paragraph(page, 400, BELOW)
    _, text = read()
    assert "Dataset" not in text and "Figure 1: Accuracy" in text


def test_the_lines_of_an_algorithm_between_rules_stay_in_the_text(paper):
    page, read = paper
    paragraph(page, 100, ABOVE)
    for y in (200, 214, 290):
        page.draw_line((60, y), (400, y), width=.5)
    for y, row in ((210, "Algorithm 1 The search"), (230, "1: for x in X do"), (244, "2: y = f(x)"), (258, "3: end for"), (272, "4: return y")):
        write(page, 64, y, row, 8, "cour")
    caption(page, 310, "Figure 1: The algorithm.")
    _, text = read()
    assert "1: for x in X do" in text and "3: end for" in text


HALVES = ("Figure 1: The caption of a wide figure is set in two columns below it, and its text goes on at the top of the",
          "right one with the same letters as in the left one. Only its last row can be shorter than the others are.")


@pytest.mark.parametrize("font, above, extra, joined", [
    ("tiro", None, "", True),
    ("helv", None, "", False),  # body text beside the caption of a narrow figure
    ("tiro", "A paragraph in small letters goes on here", "", False),
    ("tiro", None, " And this column goes on below the caption, as text does." * 3, False),
    ("tiro", None, "Figure 2: ", False)])
def test_a_caption_can_be_set_in_two_columns(paper, font, above, extra, joined):
    page, read = paper
    picture(page, 60, 200, 535, 320)

    def column(x, y, text, size, font="tiro"):
        page.insert_textbox((x, y, x + 225, y + 200), text, fontsize=size, fontname=font, lineheight=1.2)
    if above:
        write(page, 310, 330, above, 7, "tiro")
    column(60, 332, HALVES[0], 7)
    column(310, 332, extra + HALVES[1] if extra.endswith(": ") else HALVES[1] + extra, 7, font)
    column(60, 420, ABOVE, 10)
    column(310, 420, BELOW, 10)
    _, text = read()
    assert (" ".join(HALVES) in text) is joined
    assert (HALVES[0] + " " in text) is joined


@pytest.mark.parametrize("left, right, lower, count", [
    (HALVES[0], HALVES[1], 0, 1),
    (HALVES[0], "A note beside the second row", 8.8, 2)])
def test_what_stands_beside_a_caption_can_be_something_else(left, right, lower, count):
    blocks = []
    for x, y, text in ((60, 332, left), (310, 332 + lower, right)):
        with fitz.open() as doc:  # each on a page of its own, since MuPDF likes to make one block of them
            page = doc.new_page()
            page.insert_textbox((x, y, x + 225, 400), text, fontsize=7, fontname="tiro", lineheight=1.2)
            blocks += page.get_text("dict")["blocks"]
    assert len(blocks) == 2 and len(join_caption_columns(blocks)) == count
