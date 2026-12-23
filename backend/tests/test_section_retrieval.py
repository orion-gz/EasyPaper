"""Retrieval puts the whole section a question names first."""
from services.context_retrieval import (_chunk_evidence, chunk_pages, page_coverage, retrieve_context, section_chunks)
from services.document_outline import document_outline, sections_in_question

FILL = "Plain filler text about nothing in particular, long enough to be a paragraph. " * 12
PAGES = [{"page_num": number, "text": text} for number, text in enumerate((
    f"1 Introduction\n\n{FILL}",
    f"2 Method\n\n{FILL}\n\n2.1 Data\n\n{FILL}",
    f"End of the data part. {FILL}\n\n2.2 Design\n\nFirst design paragraph. {FILL}",
    f"Second design page. {FILL}\n\n{FILL}\n\n{FILL}",
    f"Third design page. {FILL}\n\n2.3 Training\n\nTraining paragraph. {FILL}",
    f"3 Results\n\n{FILL}",
), 1)]


def _ask(question, current_page=3, **kwargs):
    return retrieve_context("doc", PAGES, question, current_page=current_page,
                            sections=sections_in_question(question, document_outline(PAGES)), **kwargs)


def _text(result, page):
    return " ".join(item["quote"] for item in result.evidence if item["page_num"] == page)


def test_the_whole_section_is_supplied(isolated_dirs):
    result = _ask("section 2.2에 대해 설명해줘")
    assert {3, 4, 5} <= result.evidence_pages and not result.omitted_pages
    assert _text(result, 4).count("Plain filler") == PAGES[3]["text"].count("Plain filler")
    assert "Third design page." in _text(result, 5)
    assert "2.2 Design" in result.evidence[0]["quote"]  # the section leads


def test_the_section_is_supplied_when_another_page_is_on_screen(isolated_dirs):
    result = _ask("2.2절 설명해줘", current_page=1)
    assert {1, 3, 4, 5} <= result.evidence_pages


def test_pages_that_do_not_fit_are_reported(isolated_dirs):
    result = _ask("section 2.2 설명", budget=3000)
    assert result.omitted_pages and result.omitted_pages <= {3, 4, 5}
    assert len(result.text) <= 3000


def test_other_questions_are_answered_as_before(isolated_dirs):
    question = "Which training paragraph is there?"
    assert _ask(question) == retrieve_context("doc", PAGES, question, current_page=3)


def test_section_chunks_stop_at_the_next_heading():
    pages = [{"page_num": 1, "text": f"1 One\n\n{FILL * 2}\n\n2 Two\n\n{FILL * 2}\n\n3 Three\n\n{FILL * 2}"}]
    section = next(s for s in document_outline(pages) if s.number == "1")
    chunks = chunk_pages(pages)
    assert 0 < len(section_chunks(pages, chunks, section)) < len(chunks)


def test_page_coverage_tells_whole_pages_from_parts():
    chunks = chunk_pages(PAGES)
    ids = [_chunk_evidence("doc", 1, c, PAGES[c["page_num"] - 1])["evidence_id"]
           for c in chunks if c["page_num"] == 4 or c["page_num"] == 5 and c["ordinal"] == 0]
    assert page_coverage("doc", PAGES, 1, ids) == ([4], [5])
