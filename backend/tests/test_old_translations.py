"""A stored translation finds its sentences again after the paper was analysed anew."""
import json

import fitz
import pytest

from services.pdf_layout import attach_source_mappings
from services.pdf_parser import extract_pages

FIRST = "The colors of the points are blended from the front to the back of the scene."
SECOND = "Every point adds its color with a weight that falls with the distance."
THIRD = "The gradient of the loss moves the points of the scene to better places."


@pytest.fixture(autouse=True)
def no_external_analysis(monkeypatch):
    monkeypatch.setattr("config.get_analysis_provider", lambda: "unsupported")


def page_of(tmp_path, *paragraphs):
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        for i, text in enumerate(paragraphs):
            page.insert_text((60, 100 + 40 * i), text, fontsize=10)
        doc.save(path)
    page = extract_pages(str(path), "pymupdf")[0]
    assert page["text"] == "\n\n".join(paragraphs)
    return page


def found(page, *sources):
    """The text under the boxes of each sentence of an old translation."""
    result = []
    for sentence in attach_source_mappings([{"src": source} for source in sources], page):
        mapping = sentence["source_mapping"]
        assert (mapping["status"] == "exact") == bool(mapping["segments"])
        a, b = mapping.get("text_range", (0, 0))
        result.append(page["text"][a:b])
    return result


def test_a_sentence_further_down_does_not_hide_the_ones_behind_it(tmp_path):
    page = page_of(tmp_path, FIRST, SECOND, "Table 4")
    assert found(page, "Table 4", FIRST, SECOND) == ["Table 4", FIRST, SECOND]


def test_paragraphs_in_another_order(tmp_path):
    page = page_of(tmp_path, THIRD, FIRST, SECOND)
    assert found(page, FIRST, SECOND, THIRD) == [FIRST, SECOND, THIRD]


@pytest.mark.parametrize("old, new", [
    ("The colors are blended with the weight  of each point of the scene.", "The colors are blended with the weight w of each point of the scene."),
    ("Here  is the weight of a point in front of the other points.", "Here w is the weight of a point in front of the other points."),
    ("The points in front of the others have the weight  as well.", "The points in front of the others have the weight w as well."),
])
def test_a_letter_that_was_missing_before(tmp_path, old, new):
    page = page_of(tmp_path, FIRST, new, SECOND)
    assert found(page, FIRST, old, SECOND) == [FIRST, new, SECOND]


def test_both_halves_of_a_sentence_that_was_cut(tmp_path):
    page = page_of(tmp_path, SECOND, FIRST)
    assert found(page, FIRST[:40], FIRST[40:]) == [FIRST[:40], FIRST[40:]]


def test_equal_labels_have_their_own_places(tmp_path):
    page = page_of(tmp_path, "Input", FIRST, "Input", SECOND, "Input")
    places = [s["source_mapping"]["text_range"] for s in attach_source_mappings([{"src": s} for s in (FIRST, "Input", "Input", "Input")], page)]
    assert len({tuple(place) for place in places}) == 4


def test_a_number_is_no_part_of_another_one(tmp_path):
    page = page_of(tmp_path, FIRST, "Seen in 2019 papers.", SECOND, "19 papers.", THIRD)
    assert found(page, FIRST, "19 papers.", THIRD) == [FIRST, "19 papers.", THIRD]


def test_a_label_that_is_no_text_of_the_page_now(tmp_path):
    path = tmp_path / "paper.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        for text, y in ((FIRST, 100), ("12", 140), (SECOND, 180)):
            page.insert_text((60, y), text, fontsize=10)
        doc.save(path)
    page = extract_pages(str(path), "pymupdf")[0]
    assert page["text"] == f"{FIRST}\n\n{SECOND}"
    tick = attach_source_mappings([{"src": FIRST}, {"src": "12"}, {"src": SECOND}], page)[1]["source_mapping"]
    assert tick["status"] == "exact" and 125 < tick["segments"][0]["rects"][0][1] < 140


def test_what_is_not_printed_has_no_place(tmp_path):
    page = page_of(tmp_path, FIRST, SECOND)
    assert found(page, "Nobody has written this into the paper.", "The colors of the points were chosen by hand in all of our experiments.") == ["", ""]


@pytest.mark.parametrize("url", ["/api/library/doc/translation/1", "/api/jobs/doc/page/1", "/api/translate/doc/1"])
def test_the_reader_gets_the_places_of_the_new_analysis(isolated_dirs, test_client, monkeypatch, tmp_path, url):
    from routers.upload import sessions
    page = page_of(tmp_path, FIRST, SECOND)
    stored = [{"src": FIRST, "trans": "하나."}, {"src": SECOND, "trans": "둘.", "source_mapping": {
        "status": "exact", "layout_revision": "old", "coordinate_space": "unrotated-top-left", "segments": [{"rects": [[1, 1, 2, 2]]}]}}]
    isolated_dirs["db"].db_save_document("doc", "testuser", "paper.pdf", "/x", 1, {})
    from services.document_policy import translation_cache_candidates
    suffix = translation_cache_candidates("research", "research_paper", "ko", "academic", False, True, False, "en")[0]
    payload = json.dumps({"translation": "하나. 둘.", "sentences": stored})
    isolated_dirs["db"].db_save_translation("doc", 1, payload, suffix)

    def answer():
        response = test_client.get(url + "?target_lang=ko&source_lang=en&style=academic&ignore_math=false&ignore_table=true&ignore_refs=false")
        assert response.status_code == 200, response.text
        if "event-stream" in response.headers["content-type"]:
            return json.loads(response.text.strip().split("\n\n")[-1].removeprefix("data: "))["sentences"]
        return response.json()["sentences"]

    session = {"username": "testuser", "pages": [page], "total_pages": 1, "metadata": {}, "filename": "paper.pdf", "pdf_path": "/x",
               "document_mode": "research", "document_type": "research_paper", "detected_source_language": "en"}
    monkeypatch.setitem(sessions, "doc", session)
    mappings = [s["source_mapping"] for s in answer()]
    assert {m["layout_revision"] for m in mappings} == {page["layout"]["layout_revision"]}
    assert [page["text"][slice(*m["text_range"])] for m in mappings] == [FIRST, SECOND]
    assert isolated_dirs["db"].db_get_translation("doc", 1, suffix) == payload
