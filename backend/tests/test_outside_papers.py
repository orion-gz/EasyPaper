import asyncio
from services import outside_papers as op


async def _tokens(*parts):
    for part in parts:
        yield part


def _run(tokens):
    tail = []

    async def collect():
        return "".join([t async for t in op.until_marker(tokens, tail)])
    return asyncio.run(collect()), "".join(tail)


def test_until_marker_hides_a_marker_split_across_tokens():
    shown, tail = _run(_tokens("Read these.\n<<<PA", "PERS>>>\n- Attention Is All You Need (2017)\n"))
    assert shown == "Read these.\n" and "Attention Is All You Need" in tail


def test_until_marker_passes_everything_without_a_marker():
    shown, tail = _run(_tokens("No outside ", "papers <<< here"))
    assert shown == "No outside papers <<< here" and tail == ""


def test_parse_paper_lines_strips_bullets_and_caps_at_eight():
    lines = op.parse_paper_lines("\n".join(f"{i}. **Paper {i}** (2020)" for i in range(1, 12)))
    assert lines[0] == "Paper 1 (2020)" and len(lines) == 8
    assert op.parse_paper_lines("- A (2019)\n\n• B (2018)\n* C") == ["A (2019)", "B (2018)", "C"]


def test_outside_papers_note_marks_unresolved_titles(monkeypatch):
    async def resolve(title):
        if title.startswith("Found"):
            return {"title": "Found Paper", "url": "https://doi.org/10.1/x", "year": 2019}
        raise RuntimeError("openalex down")
    monkeypatch.setattr(op, "resolve_reference", resolve)
    monkeypatch.setattr(op, "_is_plausible_match", lambda q, r: True)
    note = asyncio.run(op.outside_papers_note(["Found Paper (2019)", "Ghost Paper"], ["My Own Paper"], ui_locale="ko"))
    assert "[Found Paper](https://doi.org/10.1/x) (2019)" in note and "Ghost Paper — OpenAlex에서 찾지 못함" in note


def test_outside_papers_note_english_wording(monkeypatch):
    async def resolve(title):
        return None
    monkeypatch.setattr(op, "resolve_reference", resolve)
    note = asyncio.run(op.outside_papers_note(["Ghost Paper"], [], ui_locale="en"))
    assert note == ("\n\n**Papers outside your library (checked on OpenAlex)**\n"
                    "- Ghost Paper — not found on OpenAlex")


def test_outside_papers_note_skips_library_titles_and_empty(monkeypatch):
    assert asyncio.run(op.outside_papers_note(["My Own Paper (2020)"], ["My Own Paper"], ui_locale="en")) == ""


def test_until_marker_forgets_an_answer_that_the_model_starts_again():
    from services.llm_client import AnswerRestart
    tail = []

    async def tokens():
        for token in ["Old text ", op.PAPERS_MARKER, "\n- Old Paper", AnswerRestart("New "), "text ", op.PAPERS_MARKER, "\n- New Paper"]:
            yield token

    async def run():
        shown = ""
        async for token in op.until_marker(tokens(), tail):
            shown = token if isinstance(token, AnswerRestart) else shown + token
        return shown

    assert asyncio.run(run()) == "New text "
    assert op.parse_paper_lines("".join(tail)) == ["New Paper"]
