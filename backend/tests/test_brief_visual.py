"""services/brief_visual.py: the at-a-glance picture of the Brief."""
import pytest

from services import brief_visual
from services.briefing_policy import select_briefing_excerpts


def _pages(*texts):
    return [{"page_num": number, "text": text} for number, text in enumerate(texts, 1)]


GOOD = '''<visual title="Attention" caption="Made up by the model" height="420">
<style>.new { color: var(--ep-accent); }</style>
<div class="ep-card"><h3>Attention replaces recurrence</h3><p>The encoder feeds the decoder.</p>
<button class="ep-cite" data-ep-page="3">p. 3</button></div>
</visual>'''


# ── source ────────────────────────────────────────────────────────────────

def test_source_marks_pages_and_stops_after_the_page_where_references_start():
    source = brief_visual.build_source(
        _pages("Intro text", "Conclusion text\nReferences\n[1] A. Author. Title. 2020.", "[2] B. Author. Other. 2021."),
        "research_paper")
    assert "--- Page 1 ---\nIntro text" in source
    assert "--- Page 2 ---\nConclusion text" in source
    assert "Page 3" not in source


def test_long_source_keeps_the_start_and_the_end_within_the_budget():
    pages = _pages(*(f"page{number} " + "x" * 2000 for number in range(1, 21)))
    source = brief_visual.build_source(pages, "research_paper", budget=8000)
    assert len(source) <= 8000
    head, tail = source.split(brief_visual.OMITTED)
    assert "page1 " in head and "page20 " not in head and "x" * 1000 in tail
    assert 2.5 < len(head) / len(tail) < 3.5
    # The tail starts in the middle of a page, so its page number has to be repeated.
    assert tail.lstrip().startswith("--- Page ")


def test_documents_of_fifty_pages_use_the_long_document_excerpts():
    pages = _pages(*(f"Chapter text {number}" for number in range(1, 61)))
    assert brief_visual.build_source(pages, "review_survey") == select_briefing_excerpts(pages, "review_survey")[0]


def test_a_document_without_text_has_no_source():
    assert brief_visual.build_source(_pages("", "  \n"), "research_paper") == ""


# ── instruction ───────────────────────────────────────────────────────────

def test_instruction_carries_the_html_rules_of_the_chat_and_the_language():
    text = brief_visual.build_instruction("ko")
    assert "NO external URLs" in text and "var(--ep-accent)" in text and ".ep-cite" in text
    assert "Korean" in text
    assert "ArchitectureDiagram" not in text and "{{" not in text


# ── validation ────────────────────────────────────────────────────────────

def test_a_good_picture_becomes_a_sandbox_surface_without_the_caption_of_the_model():
    surface = brief_visual.validate_visual(GOOD, "doc", 12)
    root = next(item for item in surface["components"] if item["id"] == surface["rootId"])
    assert root["type"] == "SandboxVisual"
    assert "data-ep-page" in root["html"]
    assert not root.get("caption")


@pytest.mark.parametrize("raw, reason", [
    (GOOD.replace("The encoder", "The object location"), "location"),
    (GOOD.replace('data-ep-page="3"', 'data-ep-page="99"'), "99"),
    (GOOD.replace('data-ep-page="3"', "data-ep-page='0'"), "0"),
    (GOOD.replace('data-ep-page="3"', 'data-ep-page="iii"'), "iii"),
    (GOOD.replace("<p>", '<iframe src="x"></iframe><p>'), "iframe"),
    ('<visual title="x"><svg viewBox="0 0 9 9"><rect width="9" height="9"/></svg></visual>', "text"),
    ("Here is a summary of the paper.", "<visual>"),
    (GOOD.replace("The encoder", "x" * 41_000), "too long"),
])
def test_a_rejected_picture_says_why(raw, reason):
    with pytest.raises(ValueError, match=reason):
        brief_visual.validate_visual(raw, "doc", 12)


def test_text_that_only_a_script_would_draw_does_not_count():
    raw = '<visual title="x"><div id="root"></div><script>const label = "The encoder feeds the decoder in this long text";</script></visual>'
    with pytest.raises(ValueError, match="text"):
        brief_visual.validate_visual(raw, "doc", 12)
