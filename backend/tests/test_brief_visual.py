"""services/brief_visual.py: the at-a-glance picture of the Brief."""
import asyncio
import json
from contextlib import contextmanager
from unittest.mock import patch

import pytest

from services import brief_visual
from services.briefing_policy import OMITTED, paper_body, select_briefing_excerpts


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
    source = paper_body(pages, 8000)
    assert len(source) <= 8000
    head, tail = source.split(OMITTED)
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


def test_instruction_carries_thesis_first_design_principles_and_viz_helpers():
    text = brief_visual.build_instruction("ko")
    assert "THESIS-FIRST VISUAL DESIGN PRINCIPLES" in text
    assert "window.easypaper.viz.setupCanvas" in text
    assert "window.easypaper.viz.animateSvgFlow" in text
    assert "window.easypaper.viz.theme()" in text
    assert ".ep-segmented" in text and ".ep-select" in text and ".ep-input" in text and ".ep-check" in text
    assert ".ep-table" in text and ".ep-bar" in text
    assert "Prefer HTML boxes laid out with CSS grid or flex" not in text
    assert "Animate with CSS only" not in text


def test_diverse_io_components_without_form_validate_cleanly_in_brief():
    io_visual = '''<visual title="Sparse vs Dense Routing Comparison" height="400">
<div class="ep-stack">
  <div class="ep-toolbar">
    <div class="ep-segmented" role="group">
      <button type="button" class="ep-btn is-active" data-mode="proposed">Proposed</button>
      <button type="button" class="ep-btn" data-mode="baseline">Baseline</button>
    </div>
    <select id="ds" class="ep-select"><option value="a">Dataset A</option><option value="b">Dataset B</option></select>
    <label class="ep-check"><input id="ablate" type="checkbox"><span>Ablate gate</span></label>
    <input id="tok" class="ep-input" type="text" value="alpha beta" aria-label="Sample input">
  </div>
  <div class="ep-stage"><canvas id="io-cv" style="width:100%;height:160px"></canvas></div>
  <div class="ep-grid">
    <div class="ep-kpi"><span class="ep-kpi-label">Accuracy</span><output id="acc" class="ep-kpi-value">94.2%</output></div>
    <div class="ep-card"><div class="ep-bar"><div class="ep-bar-fill" style="width:72%"></div></div></div>
  </div>
  <table class="ep-table"><thead><tr><th>Variant</th><th>FLOPs</th></tr></thead><tbody><tr><td>Sparse</td><td>1.2G</td></tr></tbody></table>
  <button type="button" class="ep-cite" data-ep-page="4">p. 4</button>
</div>
<script>
const out = document.getElementById('acc');
document.getElementById('ds').addEventListener('change', (e) => { out.textContent = e.target.value === 'a' ? '94.2%' : '91.8%'; });
</script>
</visual>'''
    surface = brief_visual.validate_visual(io_visual, "doc", 12)
    root = brief_visual._root(surface)
    assert root["type"] == "SandboxVisual"
    assert "<select" in root["html"] and "<table" in root["html"] and "<output" in root["html"]


def test_thesis_first_canvas_visual_with_static_framing_validates_cleanly():
    thesis_visual = '''<visual title="EEGNet: Temporal + Spatial Collapse" height="380">
<div class="ep-stack">
  <div class="ep-card"><p>Prior 2D CNNs overfit small EEG datasets; depthwise spatial filtering cuts parameters 85x.</p>
  <button type="button" class="ep-cite" data-ep-page="3">p. 3</button></div>
  <div class="ep-stage"><canvas id="cv" style="width:100%;height:200px"></canvas></div>
  <div class="ep-card">$$\\text{Params} = F_1 \\cdot K + F_1 \\cdot D \\cdot C$$</div>
</div>
<script>
const c = window.easypaper.viz.setupCanvas(document.getElementById('cv'));
c.startLoop((ctx, { width, height, theme }) => {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(10, 10, width - 20, height - 20);
});
</script>
</visual>'''
    surface = brief_visual.validate_visual(thesis_visual, "doc", 12)
    root = brief_visual._root(surface)
    assert root["type"] == "SandboxVisual"
    assert "<canvas" in root["html"]
    assert "setupCanvas" in root["js"]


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


def test_a_picture_never_sizes_itself_by_the_height_of_its_own_frame():
    raw = GOOD.replace(".new {", ".wrap { min-height: 100vh; height: calc(100dvh - 2px); } .new {").replace(
        '<div class="ep-card">', '<div class="ep-card" style="min-height:90.5vh">')
    root = brief_visual._root(brief_visual.validate_visual(raw, "doc", 3))
    assert "vh" not in root["css"] + root["html"]
    assert ".wrap { min-height: auto;" in root["css"] and 'style="min-height:auto"' in root["html"]


def test_text_that_only_a_script_would_draw_does_not_count():
    raw = '<visual title="x"><div id="root"></div><script>const label = "The encoder feeds the decoder in this long text";</script></visual>'
    with pytest.raises(ValueError, match="text"):
        brief_visual.validate_visual(raw, "doc", 12)


# ── running and storing ───────────────────────────────────────────────────

PAPER = _pages("Problem and idea.", "How it works.", "What came out.")
BAD = GOOD.replace("The encoder", "The object location")


class Model:
    """Stands in for the provider at the stream boundary."""

    def __init__(self, *answers, before=None):
        self.answers, self.before, self.calls = list(answers), before, []

    async def stream(self, system, messages, **options):
        self.calls.append({"system": system, "request": messages[-1]["content"], **options})
        if self.before:
            await self.before()
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        yield answer


@contextmanager
def running(model, pages=PAPER):
    with patch("services.library.get_pdf_path", return_value="/fake.pdf"), \
         patch("services.reparse.load_document_pages", return_value=pages), \
         patch("services.llm_client.stream_chat", new=model.stream):
        yield


@pytest.fixture
def doc(isolated_dirs):
    brief_visual._failed.clear()

    def save(doc_id="doc-1", username="testuser", **fields):
        isolated_dirs["db"].db_save_document(doc_id, username, "paper.pdf", "/x/paper.pdf", 3, {"title": "Paper"}, **fields)
        return isolated_dirs["db"].db_get_document(doc_id)
    return save


async def finish():
    while brief_visual._running:
        await asyncio.gather(*brief_visual._running.values(), return_exceptions=True)
        await asyncio.sleep(0)


def html_of(state):
    return next(item for item in state["visual"]["components"] if item["type"] == "SandboxVisual")["html"]


@pytest.mark.asyncio
async def test_a_picture_is_generated_once_and_stored(doc):
    paper, model = doc(), Model(GOOD)
    with running(model):
        assert brief_visual.get_state(paper, "ko") == {"status": "none", "visual": None}
        assert brief_visual.start(paper, "ko")["status"] == "pending"
        # Closing and reopening the Brief joins the run that is already going.
        assert brief_visual.start(paper, "ko")["status"] == "pending"
        await finish()
        state = brief_visual.start(paper, "ko")
    assert state["status"] == "ready" and "The encoder feeds the decoder" in html_of(state)
    [call] = model.calls
    assert (call["config_group"], call["usage_label"]) == ("analysis", "brief_visual")
    assert "--- Page 2 ---\nHow it works." in call["request"] and "Korean" in call["system"]
    assert brief_visual.get_state(paper, "en")["status"] == "none"


@pytest.mark.asyncio
async def test_a_rejected_picture_is_repaired_once_with_the_reason(doc):
    paper, model = doc(), Model(BAD, GOOD)
    with running(model):
        brief_visual.start(paper, "ko")
        await finish()
        assert brief_visual.get_state(paper, "ko")["status"] == "ready"
    assert len(model.calls) == 2
    repair = model.calls[1]["request"]
    assert "location" in repair.split("\n")[0] and "--- Page 1 ---" in repair


@pytest.mark.asyncio
async def test_a_failure_waits_for_the_reader_to_retry(doc):
    paper, model = doc(), Model(BAD, BAD, GOOD)
    with running(model):
        brief_visual.start(paper, "ko")
        await finish()
        assert brief_visual.start(paper, "ko") == {"status": "failed", "visual": None}
        assert len(model.calls) == 2
        assert brief_visual.start(paper, "ko", force=True)["status"] == "pending"
        await finish()
        assert brief_visual.get_state(paper, "ko")["status"] == "ready"


@pytest.mark.asyncio
async def test_a_failed_rerun_keeps_the_stored_picture(doc):
    paper, model = doc(), Model(GOOD, RuntimeError("provider down"))
    with running(model):
        brief_visual.start(paper, "ko")
        await finish()
        state = brief_visual.start(paper, "ko", force=True)
        assert state["status"] == "pending" and state["visual"]
        await finish()
        state = brief_visual.get_state(paper, "ko")
    assert state["status"] == "failed" and "The encoder" in html_of(state)


@pytest.mark.asyncio
async def test_a_paper_without_text_fails_without_asking_the_model(doc):
    paper, model = doc(), Model(GOOD)
    with running(model, _pages("", " ")):
        brief_visual.start(paper, "ko")
        await finish()
        assert brief_visual.get_state(paper, "ko")["status"] == "failed"
    assert model.calls == []


@pytest.mark.asyncio
async def test_a_picture_of_a_replaced_document_is_not_stored(doc, isolated_dirs):
    paper = doc()

    async def replace():
        doc(content_revision=2)
    with running(Model(GOOD, before=replace)):
        brief_visual.start(paper, "ko")
        await finish()
    current = isolated_dirs["db"].db_get_document("doc-1")
    assert brief_visual.get_state(current, "ko") == {"status": "none", "visual": None}


def test_a_stored_picture_is_checked_again_when_it_is_read(doc, isolated_dirs):
    """Imported data and library sync bring rows this server never checked."""
    paper = doc()
    surface = brief_visual.validate_visual(GOOD, "doc-1", 3)
    root = surface["components"][0]

    def store(content):
        isolated_dirs["db"].db_save_page_insight("doc-1", 0, brief_visual.KIND, content, suffix="ko")
    store(json.dumps(surface))
    assert brief_visual.get_state(paper, "ko")["status"] == "ready"
    root["html"] += '<iframe src="x"></iframe>'
    store(json.dumps(surface))
    assert brief_visual.get_state(paper, "ko") == {"status": "none", "visual": None}
    for broken in ("not json", "[]", "null", '{"components": [1]}'):
        store(broken)
        assert brief_visual.get_state(paper, "ko")["status"] == "none", broken


@pytest.mark.asyncio
@pytest.mark.parametrize("fields", [{"processing_policy": "local_only"}, {"document_mode": "general"}])
async def test_local_only_and_general_documents_have_no_picture(doc, fields):
    paper, model = doc(**fields), Model(GOOD)
    with running(model):
        assert brief_visual.start(paper, "ko", force=True) == {"status": "unavailable", "visual": None}
        await finish()
        assert brief_visual.get_state(paper, "ko")["status"] == "unavailable"
    assert model.calls == []


# ── API ───────────────────────────────────────────────────────────────────

def test_the_api_reports_with_get_and_starts_with_post(test_client, doc):
    import time
    doc()
    doc("theirs", "someone")
    model, url = Model(GOOD), "/api/library/doc-1/brief-visual"
    with running(model):
        assert test_client.get(url, params={"target_lang": "ko"}).json() == {"status": "none", "visual": None}
        assert model.calls == []
        assert test_client.post(url, json={"target_lang": "ko"}).json()["status"] == "pending"
        for _ in range(100):
            state = test_client.get(url, params={"target_lang": "ko"}).json()
            if state["status"] != "pending":
                break
            time.sleep(0.02)
    assert state["status"] == "ready" and "The encoder" in html_of(state)
    assert test_client.post(url, json={"target_lang": "nonsense"}).status_code == 400
    for theirs in (test_client.get("/api/library/theirs/brief-visual"),
                   test_client.post("/api/library/theirs/brief-visual", json={})):
        assert theirs.status_code in (403, 404)
