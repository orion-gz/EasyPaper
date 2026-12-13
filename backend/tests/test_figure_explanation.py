import base64
import time

import fitz
import pytest

import config
import services.llm_client as llm_client
from services.pdf_parser import render_image_crop_bytes


def _tiny_png_b64() -> str:
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 2, 2), False)
    return base64.b64encode(pix.tobytes("png")).decode("ascii")


def test_save_chat_capture_image_unique_within_same_millisecond(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "LIBRARY_DIR", str(tmp_path))
    monkeypatch.setattr(time, "time", lambda: 1700000000.123)
    img_b64 = _tiny_png_b64()
    session_id = llm_client.ephemeral_session_id("doc-1")

    first = llm_client._save_chat_capture_image(session_id, img_b64)
    second = llm_client._save_chat_capture_image(session_id, img_b64)

    assert first != second
    assert (tmp_path / "doc-1" / "ephemeral" / "chat_captures").is_dir()
    with open(first, "rb") as f1, open(second, "rb") as f2:
        assert f1.read() == f2.read()


def test_render_image_crop_bytes_clamps_max_dimension_and_preserves_small_crops(tmp_path):
    pdf_path = tmp_path / "figures.pdf"
    doc = fitz.open()
    page1 = doc.new_page(width=1200, height=1600)
    page1.insert_text((50, 100), "Large figure page")
    page2 = doc.new_page(width=600, height=800)
    page2.insert_text((50, 100), "Small figure page")
    doc.save(str(pdf_path))
    doc.close()

    large_png = render_image_crop_bytes(
        str(pdf_path),
        1,
        {"left": 0, "top": 0, "width": 100, "height": 100},
        zoom=2.0,
        min_output_width=640,
        max_zoom=3.0,
        max_dimension=1024,
    )
    assert large_png is not None
    large_pix = fitz.Pixmap(large_png)
    assert max(large_pix.width, large_pix.height) <= 1024
    assert max(large_pix.width, large_pix.height) >= 1020

    # Small 100x60 pt crop on 600x800 page (width=16.67%, height=7.5%)
    small_png = render_image_crop_bytes(
        str(pdf_path),
        2,
        {"left": 10, "top": 10, "width": 16.67, "height": 7.5},
        zoom=2.0,
        min_output_width=640,
        max_zoom=3.0,
        max_dimension=1024,
    )
    assert small_png is not None
    small_pix = fitz.Pixmap(small_png)
    assert small_pix.width >= 280
    assert max(small_pix.width, small_pix.height) <= 1024


def test_parse_figure_label_accepts_figures_and_tables_rejects_equations():
    from services.figure_explanation import parse_figure_label

    assert parse_figure_label("Figure 1") == ("Figure", "1")
    assert parse_figure_label("Figure S1") == ("Figure", "S1")
    assert parse_figure_label("Figure 2a") == ("Figure", "2a")
    assert parse_figure_label("Table II") == ("Table", "II")
    assert parse_figure_label("  Table 3  ") == ("Table", "3")

    for bad in ("Equation 1", "Eq. 1", "", "Figure ", "Chart 1", "Figure " + "1" * 80):
        with pytest.raises(ValueError):
            parse_figure_label(bad)


def test_collect_figure_contexts_matches_variants_skips_bibliography_and_caption():
    from services.figure_explanation import collect_figure_contexts

    caption = "Figure 2: Latency across batch sizes for model A and model B."
    pages = [
        {
            "page_num": 1,
            "text": (
                "Intro mentions Figs. 1 and 2 as our main benchmarks.\n\n"
                "Another note covers Figures 1–3 in detail across datasets."
            ),
        },
        {
            "page_num": 3,
            "text": (
                caption + "\n\n"
                "As shown in Fig. 2, model A reduces latency by 40% at batch size 32.\n\n"
                "Table II summarizes accuracy across all splits, while Fig. S1 shows ablations."
            ),
        },
        {
            "page_num": 5,
            "text": (
                "Later discussion refers back to Figure 2 for deployment costs.\n\n"
                "References\n"
                "[1] Smith. Revisiting Fig. 2 in neural benchmarks. 2024."
            ),
        },
    ]

    fig2 = collect_figure_contexts(pages, "Figure 2", caption=caption, figure_page=3, limit=3)
    assert len(fig2) == 3
    assert fig2[0]["page_num"] == 3  # figure_page prioritized first
    assert all("Revisiting Fig. 2" not in item["quote"] for item in fig2)
    assert all(item["quote"] != caption for item in fig2)
    assert all(len(item["quote"]) <= 500 for item in fig2)

    table2 = collect_figure_contexts(pages, "Table II", figure_page=3, limit=3)
    assert len(table2) == 1
    assert "Table II summarizes accuracy" in table2[0]["quote"]

    fig_s1 = collect_figure_contexts(pages, "Figure S1", figure_page=3, limit=3)
    assert len(fig_s1) == 1
    assert "Fig. S1 shows ablations" in fig_s1[0]["quote"]


def _make_sample_pdf(tmp_path):
    pdf_path = tmp_path / "sample.pdf"
    doc = fitz.open()
    for idx in range(3):
        p = doc.new_page(width=600, height=800)
        p.insert_text((50, 100), f"Page {idx + 1} references Fig. 1.")
    doc.save(str(pdf_path))
    doc.close()
    return str(pdf_path)


@pytest.mark.asyncio
async def test_generate_uses_ephemeral_session_figure_group_and_effort_policy(isolated_dirs, tmp_path, monkeypatch):
    from services.figure_explanation import request_explanation

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document("doc-fig", "testuser", "paper.pdf", pdf_path, 3, {"title": "Test Paper"})
    doc = isolated_dirs["db"].db_get_document("doc-fig")
    region = {"page": 2, "left": 10, "top": 20, "width": 70, "height": 40, "label": "Figure 1", "caption": "Figure 1: Overview."}

    captured = []

    async def fake_stream_chat(system_prompt, history_messages, **kwargs):
        captured.append({"system_prompt": system_prompt, "history_messages": history_messages, **kwargs})
        yield "핵심 구조 요약입니다.\n- 입력을 인코더로 처리합니다."

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: [region])
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 2, "text": "As shown in Fig. 1, the encoder runs first."}])
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    monkeypatch.setattr("config.get_figure_model", lambda: "gpt-4o-mini")

    result = await request_explanation(doc, "Figure 1", "ko", figure_page=2)
    assert result["status"] == "complete"
    assert result["label"] == "Figure 1"
    assert result["page"] == 2
    assert "핵심 구조 요약" in result["explanation"]
    assert len(captured) == 1
    assert llm_client.is_ephemeral_session(captured[0]["session_id"]) is True
    assert captured[0]["config_group"] == "figure"
    assert captured[0]["usage_label"] == "figure_explanation"
    assert captured[0]["page_image_b64"]
    assert captured[0]["effort_override"] == "low"

    # Explicit model|effort should NOT be overridden with default "low"
    monkeypatch.setattr("config.get_figure_provider", lambda: "claude_code")
    monkeypatch.setattr("config.get_figure_model", lambda: "sonnet|high")
    result2 = await request_explanation(doc, "Figure 1", "ko", figure_page=2)
    assert result2["status"] == "complete"
    assert len(captured) == 2
    assert captured[1]["effort_override"] is None


@pytest.mark.asyncio
async def test_cache_shared_across_citing_pages_and_isolated_by_lang_model_and_revision(isolated_dirs, tmp_path, monkeypatch):
    from services.figure_explanation import request_explanation

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document("doc-cache", "testuser", "paper.pdf", pdf_path, 3, {"title": "Cache Paper"})
    doc = isolated_dirs["db"].db_get_document("doc-cache")
    region = {"page": 3, "left": 10, "top": 10, "width": 60, "height": 30, "label": "Figure 1", "caption": "Figure 1: Curve."}

    calls = []
    fail_next = False

    async def fake_stream_chat(*_a, **_k):
        calls.append(True)
        if fail_next:
            raise RuntimeError("transient outage")
        yield f"Explanation #{len(calls)}"

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: [region])
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 1, "text": "See Fig. 1."}])
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "gemini")
    monkeypatch.setattr("config.get_figure_model", lambda: "gemini-2.5-flash")

    first = await request_explanation(doc, "Figure 1", "ko", figure_page=3)
    second = await request_explanation(doc, "Figure 1", "ko", figure_page=3)
    assert first["explanation"] == "Explanation #1"
    assert second["explanation"] == "Explanation #1"
    assert len(calls) == 1

    # Different language -> cache miss
    en_res = await request_explanation(doc, "Figure 1", "en", figure_page=3)
    assert en_res["explanation"] == "Explanation #2"
    assert len(calls) == 2

    # Different model -> cache miss
    monkeypatch.setattr("config.get_figure_model", lambda: "gemini-2.5-pro")
    other_model = await request_explanation(doc, "Figure 1", "ko", figure_page=3)
    assert other_model["explanation"] == "Explanation #3"
    assert len(calls) == 3

    # Failed force regeneration preserves existing cached result
    monkeypatch.setattr("config.get_figure_model", lambda: "gemini-2.5-flash")
    fail_next = True
    with pytest.raises(RuntimeError):
        await request_explanation(doc, "Figure 1", "ko", figure_page=3, force=True)
    fail_next = False
    preserved = await request_explanation(doc, "Figure 1", "ko", figure_page=3)
    assert preserved["explanation"] == "Explanation #1"


@pytest.mark.asyncio
async def test_concurrent_requests_coalesce_single_llm_call(isolated_dirs, tmp_path, monkeypatch):
    import asyncio
    from services.figure_explanation import request_explanation

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document("doc-coal", "testuser", "paper.pdf", pdf_path, 3, {"title": "Coalesce"})
    doc = isolated_dirs["db"].db_get_document("doc-coal")
    region = {"page": 2, "left": 10, "top": 10, "width": 50, "height": 30, "label": "Table 1", "caption": "Table 1: Scores."}

    gate = asyncio.Event()
    calls = 0

    async def fake_stream_chat(*_a, **_k):
        nonlocal calls
        calls += 1
        await gate.wait()
        yield "Coalesced table summary"

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: [region])
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 2, "text": "Table 1 reports scores."}])
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    monkeypatch.setattr("config.get_figure_model", lambda: "gpt-4o-mini")

    t1 = asyncio.create_task(request_explanation(doc, "Table 1", "ko", figure_page=2))
    t2 = asyncio.create_task(request_explanation(doc, "Table 1", "ko", figure_page=2))
    await asyncio.sleep(0.02)
    gate.set()
    r1, r2 = await asyncio.gather(t1, t2)
    assert calls == 1
    assert r1["explanation"] == "Coalesced table summary"
    assert r2["explanation"] == "Coalesced table summary"


@pytest.mark.asyncio
async def test_provisional_cache_serves_until_precise_then_invalidates(isolated_dirs, tmp_path, monkeypatch):
    from services.figure_explanation import get_cached_explanation, request_explanation
    import services.image_window as image_window

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document(
        "doc-prov", "testuser", "paper.pdf", pdf_path, 3, {"title": "Marker Paper"},
        parser_engine="marker",
    )
    doc = isolated_dirs["db"].db_get_document("doc-prov")
    region = {"page": 2, "left": 10, "top": 10, "width": 50, "height": 30, "label": "Figure 1", "caption": "Figure 1."}

    precise_done = False
    llm_calls = 0
    window_calls = 0

    def fake_load_window(doc_id, d, path, page, single=False):
        nonlocal window_calls
        window_calls += 1
        return {"start": page, "end": page, "images": [region], "provisional": not precise_done}

    async def fake_stream_chat(*_a, **_k):
        nonlocal llm_calls
        llm_calls += 1
        yield f"Version {llm_calls}"

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: None)
    monkeypatch.setattr(image_window, "load_image_window", fake_load_window)
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 2, "text": "See Fig. 1."}])
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "gemini")
    monkeypatch.setattr("config.get_figure_model", lambda: "gemini-2.5-flash")
    monkeypatch.setattr(image_window, "CACHE_DIR", str(tmp_path))

    first = await request_explanation(doc, "Figure 1", "ko", figure_page=2)
    assert first["provisional"] is True
    assert first["explanation"] == "Version 1"

    # While precise file does not exist, GET returns the provisional cached result without calling load_image_window
    before_window_calls = window_calls
    cached = get_cached_explanation(doc, "Figure 1", 2, "ko")
    assert cached["status"] == "complete"
    assert cached["provisional"] is True
    assert window_calls == before_window_calls

    # Precise extraction completes on disk
    precise_done = True
    identity = image_window._cache_identity("doc-prov", doc, pdf_path)
    precise_file = image_window._page_cache_path(tmp_path, "doc-prov", identity, 2)
    precise_file.write_text("[]", encoding="utf-8")

    # GET detects precise file on disk and reports not_analyzed without spawning extraction
    assert get_cached_explanation(doc, "Figure 1", 2, "ko") == {"status": "not_analyzed"}
    assert window_calls == before_window_calls

    # POST regenerates with precise crop and marks provisional=False
    second = await request_explanation(doc, "Figure 1", "ko", figure_page=2)
    assert second["provisional"] is False
    assert second["explanation"] == "Version 2"
    assert llm_calls == 2


@pytest.mark.asyncio
async def test_lab_cli_provider_fails_fast_with_422_and_vision_error_classified(isolated_dirs, tmp_path, monkeypatch):
    from fastapi import HTTPException
    from services.figure_explanation import request_explanation

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document("doc-err", "testuser", "paper.pdf", pdf_path, 3, {"title": "Err Paper"})
    doc = isolated_dirs["db"].db_get_document("doc-err")
    region = {"page": 1, "left": 10, "top": 10, "width": 50, "height": 30, "label": "Figure 1", "caption": "Figure 1."}

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: [region])
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 1, "text": "Fig. 1."}])

    # Lab Mode + CLI provider -> fast-fail 422 without calling stream_chat
    stream_called = False

    async def fake_stream(*_a, **_k):
        nonlocal stream_called
        stream_called = True
        yield "nope"

    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream)
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    monkeypatch.setattr("config.get_figure_provider", lambda: "claude_code")
    monkeypatch.setattr("config.get_figure_model", lambda: "sonnet")

    with pytest.raises(HTTPException) as exc_lab:
        await request_explanation(doc, "Figure 1", "ko", figure_page=1)
    assert exc_lab.value.status_code == 422
    assert exc_lab.value.detail["code"] == "lab_cli_image_unsupported"
    assert stream_called is False

    # Text-only model rejecting images -> 502 vision_unsupported
    async def fake_vision_fail(*_a, **_k):
        if False:
            yield ""
        raise RuntimeError("Ollama model llama3.1:8b does not support image input")

    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr("config.get_figure_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_figure_model", lambda: "llama3.1:8b")
    monkeypatch.setattr("services.llm_client.stream_chat", fake_vision_fail)

    with pytest.raises(HTTPException) as exc_vis:
        await request_explanation(doc, "Figure 1", "ko", figure_page=1)
    assert exc_vis.value.status_code == 502
    assert exc_vis.value.detail["code"] == "vision_unsupported"


def _error_code(resp):
    body = resp.json()
    if isinstance(body, dict):
        if "code" in body:
            return body["code"]
        detail = body.get("detail")
        if isinstance(detail, dict):
            return detail.get("code")
    return None


def test_figure_explanation_api_ownership_validation_and_get_pure_cache(test_client, isolated_dirs, tmp_path, monkeypatch):
    from unittest.mock import AsyncMock, MagicMock, patch

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document("doc-api", "testuser", "paper.pdf", pdf_path, 3, {"title": "API Paper"})
    isolated_dirs["db"].db_save_document("doc-other", "otheruser", "paper.pdf", pdf_path, 3, {"title": "Other"})

    assert test_client.get("/api/library/doc-other/figures/explanation", params={"label": "Figure 1", "figure_page": 1}).status_code == 404
    assert test_client.post("/api/library/doc-other/figures/explanation", json={"label": "Figure 1", "figure_page": 1}).status_code == 404

    # Validation errors -> 422
    assert test_client.get("/api/library/doc-api/figures/explanation", params={"label": "Figure 1"}).status_code == 422
    assert test_client.get("/api/library/doc-api/figures/explanation", params={"label": "Equation 1", "figure_page": 1}).status_code == 422
    assert test_client.post("/api/library/doc-api/figures/explanation", json={"label": "Equation 2", "figure_page": 1}).status_code == 422
    assert test_client.post("/api/library/doc-api/figures/explanation", json={"label": "Figure 1", "figure_page": 1, "target_lang": "invalid"}).status_code == 422

    # Pure GET cache check never invokes LLM or layout extraction
    with patch("services.figure_explanation.generate_explanation", new=AsyncMock()) as gen, \
         patch("services.image_window.load_image_window", new=MagicMock()) as load_win:
        resp = test_client.get("/api/library/doc-api/figures/explanation", params={"label": "Figure 1", "figure_page": 1, "target_lang": "ko"})
        assert resp.status_code == 200
        assert resp.json() == {"status": "not_analyzed"}
        gen.assert_not_called()
        load_win.assert_not_called()


def test_figure_explanation_api_post_caches_forces_and_maps_errors(test_client, isolated_dirs, tmp_path, monkeypatch):
    import asyncio
    from fastapi import HTTPException
    from unittest.mock import AsyncMock, patch

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document("doc-api2", "testuser", "paper.pdf", pdf_path, 3, {"title": "API Paper 2"})
    region = {"page": 2, "left": 10, "top": 10, "width": 50, "height": 30, "label": "Figure 1", "caption": "Figure 1."}

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: [region])
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 2, "text": "See Fig. 1."}])
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    monkeypatch.setattr("config.get_figure_model", lambda: "gpt-4o-mini")

    calls = 0

    async def fake_stream_chat(*_a, **_k):
        nonlocal calls
        calls += 1
        yield f"API explanation #{calls}"

    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)

    url = "/api/library/doc-api2/figures/explanation"
    post1 = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko"})
    assert post1.status_code == 200, post1.text
    assert post1.json()["status"] == "complete"
    assert post1.json()["explanation"] == "API explanation #1"

    get1 = test_client.get(url, params={"label": "Figure 1", "figure_page": 2, "target_lang": "ko"})
    assert get1.status_code == 200
    assert get1.json()["explanation"] == "API explanation #1"

    post2 = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko"})
    assert post2.status_code == 200
    assert calls == 1

    post_force = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko", "force": True})
    assert post_force.status_code == 200
    assert post_force.json()["explanation"] == "API explanation #2"
    assert calls == 2

    # local_only policy -> 409 external_processing_blocked
    isolated_dirs["db"].db_update_processing_policy("doc-api2", "local_only")
    blocked = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko", "force": True})
    assert blocked.status_code == 409
    assert _error_code(blocked) == "external_processing_blocked"
    isolated_dirs["db"].db_update_processing_policy("doc-api2", "inherit")

    # Lab CLI -> 422 lab_cli_image_unsupported
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    monkeypatch.setattr("services.lab.selection", lambda: {"provider": "claude_code", "model": "sonnet"})
    monkeypatch.setattr("config.get_figure_provider", lambda: "claude_code")
    lab_err = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko", "force": True})
    assert lab_err.status_code == 422
    assert _error_code(lab_err) == "lab_cli_image_unsupported"
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})
    monkeypatch.setattr("services.lab.selection", lambda: None)
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")

    # Timeout -> 504
    with patch("services.figure_explanation.request_explanation", new=AsyncMock(side_effect=asyncio.TimeoutError())):
        timeout_resp = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko", "force": True})
        assert timeout_resp.status_code == 504

    # vision_unsupported -> 502 with structured code
    vis_exc = HTTPException(status_code=502, detail={"code": "vision_unsupported", "params": {}, "fallback": "no vision"})
    with patch("services.figure_explanation.request_explanation", new=AsyncMock(side_effect=vis_exc)):
        vis_resp = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko", "force": True})
        assert vis_resp.status_code == 502
        assert _error_code(vis_resp) == "vision_unsupported"

    # Unexpected exception -> 502
    with patch("services.figure_explanation.request_explanation", new=AsyncMock(side_effect=RuntimeError("boom"))):
        err_resp = test_client.post(url, json={"label": "Figure 1", "figure_page": 2, "target_lang": "ko", "force": True})
        assert err_resp.status_code == 502


def test_collect_figure_contexts_handles_chapter_dotted_dashed_subfig_korean_and_rejects_roman_false_positives():
    from services.figure_explanation import collect_figure_contexts

    pages = [
        {
            "page_num": 1,
            "text": (
                "See Figure 4.18 for the full transformer stack.\n\n"
                "As shown in Fig. 1-2, throughput peaks at batch size 64.\n\n"
                "Figs. 1–3 compare all baseline architectures.\n\n"
                "Tab. A.2 lists every training hyperparameter.\n\n"
                "Fig. 2a highlights attention heads in layer 6.\n\n"
                "그림 1.2는 전체 파이프라인 구조를 요약한다.\n\n"
                "In Fig. i.e., an unrelated Latin abbreviation appears here.\n\n"
                "Table c. lowercase letter should not trigger a Roman numeral match."
            ),
        },
    ]

    fig418 = collect_figure_contexts(pages, "Figure 4.18", figure_page=1)
    assert len(fig418) == 1
    assert "4.18" in fig418[0]["quote"]

    # Figure 4 must NOT be polluted by Figure 4.18
    fig4 = collect_figure_contexts(pages, "Figure 4", figure_page=1)
    assert fig4 == []

    # Singular Fig. 1-2 matches Figure 1-2; plural Figs. 1–3 matches Figure 2
    fig1_2 = collect_figure_contexts(pages, "Figure 1-2", figure_page=1)
    assert len(fig1_2) == 1
    assert "Fig. 1-2" in fig1_2[0]["quote"]

    # Figure 2 matches both plural range Figs. 1–3 and subfigure Fig. 2a
    fig2 = collect_figure_contexts(pages, "Figure 2", figure_page=1)
    quotes2 = [item["quote"] for item in fig2]
    assert any("Figs. 1–3" in q for q in quotes2)
    assert any("Fig. 2a" in q for q in quotes2)

    # Appendix table Tab. A.2
    tab_a2 = collect_figure_contexts(pages, "Table A.2", figure_page=1)
    assert len(tab_a2) == 1
    assert "Tab. A.2" in tab_a2[0]["quote"]

    # Korean 그림 1.2
    fig12 = collect_figure_contexts(pages, "Figure 1.2", figure_page=1)
    assert len(fig12) == 1
    assert "그림 1.2" in fig12[0]["quote"]

    # Lowercase Latin abbreviations must not match Roman numerals I / C
    assert collect_figure_contexts(pages, "Figure I", figure_page=1) == []
    assert collect_figure_contexts(pages, "Table C", figure_page=1) == []


def test_collect_figure_contexts_filters_markdown_bold_sentinel_and_single_newline_captions():
    from services.figure_explanation import collect_figure_contexts

    caption = "**Figure 2.** Latency across batch sizes for model A and model B on H100 GPUs."
    # Simulate pdfplumber single-newline output + PyMuPDF indent sentinel without ** markers
    pages = [
        {
            "page_num": 2,
            "text": (
                "Introductory paragraph discussing setup before the chart.\n"
                "\ue000Figure 2. Latency across batch sizes for model A and model B on H100 GPUs.\n"
                "Next unrelated paragraph discussing memory bandwidth in detail."
            ),
        },
        {
            "page_num": 3,
            "text": "As seen in Fig. 2, model A stays below 12ms up to batch size 32.",
        },
    ]

    contexts = collect_figure_contexts(pages, "Figure 2", caption=caption, figure_page=2)
    assert len(contexts) == 1
    assert contexts[0]["page_num"] == 3
    assert "stays below 12ms" in contexts[0]["quote"]


def test_resolve_target_uses_load_document_parse_for_marker_mineru_and_saves_cache_for_pymupdf(isolated_dirs, tmp_path, monkeypatch):
    from services.figure_explanation import _resolve_target
    import services.pdf_parser as pdf_parser

    pdf_path = _make_sample_pdf(tmp_path)
    table_region = {"page": 2, "left": 10, "top": 10, "width": 80, "height": 30, "label": "Table 1", "caption": "Table 1: Metrics."}

    # 1. Marker/MinerU must route through reparse.load_document_parse, NOT in-process extract_pdf_images
    isolated_dirs["db"].db_save_document(
        "doc-marker-tbl", "testuser", "paper.pdf", pdf_path, 3, {"title": "Marker"},
        parser_engine="marker",
    )
    marker_doc = isolated_dirs["db"].db_get_document("doc-marker-tbl")
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: None)
    monkeypatch.setattr(pdf_parser, "extract_pdf_images", lambda *_a, **_k: pytest.fail("must not call in-process extract_pdf_images for marker"))

    parse_calls = []
    def fake_load_document_parse(doc_id, doc, path):
        parse_calls.append((doc_id, doc.get("parser_engine")))
        return {"images": [table_region]}

    monkeypatch.setattr("services.reparse.load_document_parse", fake_load_document_parse)

    region, is_prov = _resolve_target(marker_doc, pdf_path, "Table 1", None)
    assert region["label"] == "Table 1"
    assert is_prov is False
    assert parse_calls == [("doc-marker-tbl", "marker")]

    # 2. PyMuPDF fallback persists extracted images via save_images_cache
    isolated_dirs["db"].db_save_document(
        "doc-pymupdf-tbl", "testuser", "paper.pdf", pdf_path, 3, {"title": "PyMuPDF"},
        parser_engine="pymupdf",
    )
    pymupdf_doc = isolated_dirs["db"].db_get_document("doc-pymupdf-tbl")
    saved_caches = []
    monkeypatch.setattr(pdf_parser, "extract_pdf_images", lambda *_a, **_k: [table_region])
    monkeypatch.setattr("services.cache.save_images_cache", lambda *args, **kwargs: saved_caches.append((args, kwargs)))

    region2, is_prov2 = _resolve_target(pymupdf_doc, pdf_path, "Table 1", None)
    assert region2["label"] == "Table 1"
    assert is_prov2 is False
    assert len(saved_caches) == 1


@pytest.mark.asyncio
async def test_inflight_isolates_force_and_provisional_to_precise_upgrade(isolated_dirs, tmp_path, monkeypatch):
    import asyncio
    from services.figure_explanation import request_explanation
    import services.image_window as image_window

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document(
        "doc-inflight", "testuser", "paper.pdf", pdf_path, 3, {"title": "Inflight"},
        parser_engine="marker",
    )
    doc = isolated_dirs["db"].db_get_document("doc-inflight")
    region = {"page": 2, "left": 10, "top": 10, "width": 50, "height": 30, "label": "Figure 1", "caption": "Figure 1."}

    provisional_flag = True
    started1 = asyncio.Event()
    started2 = asyncio.Event()
    gate1 = asyncio.Event()
    gate2 = asyncio.Event()
    call_count = 0

    def fake_load_window(doc_id, d, path, page, single=False):
        return {"start": page, "end": page, "images": [region], "provisional": provisional_flag}

    async def fake_stream_chat(*_a, **_k):
        nonlocal call_count
        call_count += 1
        my_call = call_count
        if my_call == 1:
            started1.set()
            await gate1.wait()
        elif my_call == 2:
            started2.set()
            await gate2.wait()
        yield f"Result #{my_call}"

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: None)
    monkeypatch.setattr(image_window, "load_image_window", fake_load_window)
    monkeypatch.setattr(image_window, "CACHE_DIR", str(tmp_path))
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 2, "text": "See Fig. 1."}])
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    monkeypatch.setattr("config.get_figure_model", lambda: "gpt-4o-mini")

    # Start provisional task #1
    t_prov = asyncio.create_task(request_explanation(doc, "Figure 1", "ko", figure_page=2))
    await asyncio.wait_for(started1.wait(), timeout=2)
    assert call_count == 1

    # Precise completes while task #1 is still running -> task #2 must NOT coalesce onto provisional task #1
    provisional_flag = False
    t_precise = asyncio.create_task(request_explanation(doc, "Figure 1", "ko", figure_page=2))
    await asyncio.wait_for(started2.wait(), timeout=2)
    assert call_count == 2

    # Explicit force=True while task #2 is running -> task #3 must NOT coalesce onto task #2
    t_force = asyncio.create_task(request_explanation(doc, "Figure 1", "ko", figure_page=2, force=True))
    r_force = await asyncio.wait_for(t_force, timeout=2)
    assert call_count == 3

    gate1.set()
    gate2.set()
    r_prov, r_precise = await asyncio.gather(t_prov, t_precise)
    assert r_prov["provisional"] is True
    assert r_precise["provisional"] is False
    assert r_precise["explanation"] == "Result #2"
    assert r_force["explanation"] == "Result #3"


def test_resolve_target_marks_provisional_when_resolve_figure_hits_stale_provisional_file(isolated_dirs, tmp_path, monkeypatch):
    import json
    from services.figure_explanation import _resolve_target
    import services.image_window as image_window

    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document(
        "doc-stale-prov", "testuser", "paper.pdf", pdf_path, 3, {"title": "Stale Prov"},
        parser_engine="marker",
    )
    doc = isolated_dirs["db"].db_get_document("doc-stale-prov")
    identity = image_window._cache_identity("doc-stale-prov", doc, pdf_path)

    # Precise cache file exists on disk for page 2, but ONLY contains Table 1 (not Figure 1)
    precise_file = image_window._page_cache_path(tmp_path, "doc-stale-prov", identity, 2)
    precise_file.write_text(json.dumps([{"page": 2, "label": "Table 1", "left": 0, "top": 0, "width": 50, "height": 20}]), encoding="utf-8")

    stale_fig = {"page": 2, "label": "Figure 1", "left": 10, "top": 10, "width": 40, "height": 30}
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: None)
    monkeypatch.setattr(image_window, "CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(image_window, "resolve_figure", lambda *_a, **_k: stale_fig)

    region, is_prov = _resolve_target(doc, pdf_path, "Figure 1", None)
    assert region["label"] == "Figure 1"
    assert is_prov is True




