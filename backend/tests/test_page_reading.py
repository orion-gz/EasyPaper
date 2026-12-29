"""The model asks for pages with one line; the reader answers it and hides it."""
import asyncio

from services.context_retrieval import _chunk_evidence, chunk_pages
from services.llm_client import AnswerRestart
from services.page_reading import PageReader, PagesRequested, reading_prompt, strip_requests

FILL = "Body text of the page, long enough to matter. " * 20
PAGES = [{"page_num": n, "text": f"Page {n} says value {n * 11}. {FILL}"} for n in range(1, 11)]


def _evidence(*numbers):
    return [_chunk_evidence("doc", 1, c, PAGES[c["page_num"] - 1]) for c in chunk_pages(PAGES) if c["page_num"] in numbers]


def _run(outputs, pages=PAGES, **kwargs):
    """Each output is the token list of one model call. Returns (items, calls, reader)."""
    calls = []
    questions = _run.questions = []
    reader = PageReader("doc", pages, 1, kwargs.pop("evidence", _evidence(5)), **kwargs)

    def ask(header, evidence, messages):
        questions.append([m["content"] for m in messages])
        calls.append((header, sorted({item["page_num"] for item in evidence})))

        async def stream():
            for token in outputs[len(calls) - 1]:
                yield token
        return stream()

    async def collect():
        return [item async for item in reader.answer([{"role": "assistant", "content": "Earlier."}, {"role": "user", "content": "And the next?"}], ask)]
    return asyncio.run(collect()), calls, reader


def _shown(items):
    text = ""
    for item in items:
        if isinstance(item, PagesRequested):
            continue
        text = str(item) if isinstance(item, AnswerRestart) else text + item
    return text


def test_requested_pages_are_added_and_the_question_is_asked_again():
    items, calls, reader = _run([["<<<RE", "AD:6, 8", "-9>>>"], ["The ", "answer."]])
    assert items == [PagesRequested([6, 8, 9]), "The ", "answer."]
    assert [pages for _, pages in calls] == [[5], [5, 6, 8, 9]]
    assert "Pages you have in full: 5." in calls[0][0] and "<<<READ:" in calls[0][0]
    assert "Pages you have in full: 5, 6, 8, 9." in calls[1][0]
    assert sorted({item["page_num"] for item in reader.evidence}) == [5, 6, 8, 9]


def test_the_repeated_question_is_marked_as_the_same_one():
    # A resumed CLI session holds the question twice, and "explain the next section" would move on by one more.
    _run([["<<<READ:6>>>"], ["<<<READ:7>>>"], ["Done"]])
    first, *repeats = _run.questions
    assert first == ["Earlier.", "And the next?"] and len(repeats) == 2
    for (earlier, question), pages in zip(repeats, ("pages 6 for", "pages 6, 7 for")):
        assert earlier == "Earlier." and question.count("not a new question") == 1
        assert pages in question and question.endswith("\n\nAnd the next?")
    _run([["<<<READ:99>>>"], ["Done"]])
    assert "cannot be added" in _run.questions[1][1]


def test_an_answer_without_a_request_streams_as_it_comes():
    items, calls, _ = _run([["Less ", "<b", " than"]])
    assert items == ["Less ", "<b", " than"] and len(calls) == 1
    assert _run([["<", "div> is a tag"]])[0] == ["<div> is a tag"]  # only a possible request is held back


def test_a_restart_during_a_request_shows_nothing_of_it():
    items, _, _ = _run([["<<<READ:", AnswerRestart("<<<READ:7"), ">>>"], ["Done"]])
    assert items == [PagesRequested([7]), "Done"]
    items, _, _ = _run([["Draft", AnswerRestart(""), "<<<READ:7>>>"], ["Done"]])
    assert _shown(items) == "Done" and PagesRequested([7]) in items
    items, _, _ = _run([["Draft", AnswerRestart("Final"), " text"]])
    assert _shown(items) == "Final text"


def test_a_short_remark_before_the_request_is_taken_back():
    items, calls, _ = _run([["I need page 6 first.\n", "<<<READ:6>>>"], ["Done"]])
    assert _shown(items) == "Done" and len(calls) == 2


def test_the_blocks_that_go_with_an_answer_are_no_answer():
    items, calls, _ = _run([["<<<READ:6>>>\n<<<SQ>>>\n", "SQ1: What does page six add to the method, and why there? " * 5], ["Done"]])
    assert _shown(items) == "Done" and len(calls) == 2


def test_a_request_after_a_real_answer_is_not_followed():
    answer = "A complete explanation of the section. " * 12
    items, calls, _ = _run([[answer, "\n<<<READ:6>>>"]])
    assert len(calls) == 1 and strip_requests(_shown(items)).strip() == answer.strip()


def test_two_requests_at_most():
    items, calls, _ = _run([["<<<READ:6>>>"], ["<<<READ:7>>>"], ["Done"]])
    assert len(calls) == 3 and _shown(items) == "Done"
    assert "<<<READ:" in calls[1][0]
    assert "<<<READ:" not in calls[2][0] and "No more pages" in calls[2][0]
    items, calls, _ = _run([["<<<READ:6>>>"], ["<<<READ:7>>>"], ["<<<READ:8>>>"]])
    assert len(calls) == 3 and strip_requests(_shown(items)) == ""


def test_pages_that_cannot_be_added_lead_to_the_last_call():
    items, calls, _ = _run([["<<<READ:5, 99>>>"], ["Done"]])
    assert items == ["Done"] and "No more pages" in calls[1][0]
    items, calls, _ = _run([["<<<READ:all>>>"], ["Done"]])
    assert items == ["Done"] and len(calls) == 2


def test_the_text_added_on_request_is_limited():
    pages = [{"page_num": n, "text": f"Page {n}. " + "x" * 1500 + "\n\n" + "y" * 1500} for n in range(1, 41)]
    items, calls, reader = _run([["<<<READ:1-40>>>"], ["Done"]], pages=pages, evidence=[])
    added = sum(len(item["quote"]) for item in reader.evidence)
    assert 30_000 < added <= 40_000
    assert items[0].pages[0] == 1 and len(items[0].pages) < 40
    assert "did not fit" in calls[1][0] and "40" in calls[1][0]


def test_pages_of_earlier_turns_and_omitted_pages_are_named():
    ids = [item["evidence_id"] for item in _evidence(2)]
    _, calls, _ = _run([["Done"]], earlier=ids, omitted=[7])
    assert "Pages you have in full: 2, 5." in calls[0][0] and "did not fit: 7." in calls[0][0]


def test_a_page_of_an_earlier_turn_can_be_asked_for_again():
    ids = [item["evidence_id"] for item in _evidence(2)]
    items, calls, _ = _run([["<<<READ:2>>>"], ["Done"]], earlier=ids)
    assert items[0] == PagesRequested([2]) and calls[1][1] == [2, 5]


def test_without_requests_the_line_is_never_offered():
    _, calls, _ = _run([["Done"]], can_request=False, omitted=[6])
    assert "<<<READ:" not in calls[0][0] and "say so" in calls[0][0]
    _, calls, _ = _run([["Done"]], evidence=_evidence(*range(1, 11)))
    assert "<<<READ:" not in calls[0][0]


def test_a_complete_section_is_named():
    from services.document_outline import Section
    whole, cut = Section("2.2", "Design", 2, 4, 0, 5, 9), Section("3", "Results", 1, 6, 0, 8, 9)
    _, calls, _ = _run([["Done"]], sections=[whole, cut], omitted=[7])
    assert "whole text of: 2.2 Design." in calls[0][0] and "3 Results" not in calls[0][0]


def test_markers_are_stripped_from_text():
    assert strip_requests("One.\n<<<READ:6, 8-9>>>\nTwo.") == "One.\nTwo."
    assert strip_requests("One. <<<READ:6") == "One. "
    assert strip_requests("a <<<SKILL:x>>> b") == "a <<<SKILL:x>>> b"


def test_the_prompt_has_the_outline_and_the_rule():
    from services.document_outline import document_outline
    pages = [{"page_num": 1, "text": f"1 One\n\n{FILL}\n\n2 Two\n\n{FILL}"}]
    text = reading_prompt(document_outline(pages), 12)
    assert "12 pages" in text and "2 Two (p.1)" in text and "<<<READ:6, 8-9>>>" in text
    assert "12 pages" in reading_prompt([], 12)
