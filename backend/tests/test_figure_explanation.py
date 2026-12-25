import asyncio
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


def test_parse_figure_label_accepts_figures_tables_and_equations_rejects_malformed():
    from services.figure_explanation import parse_figure_label

    assert parse_figure_label("Figure 1") == ("Figure", "1")
    assert parse_figure_label("Figure S1") == ("Figure", "S1")
    assert parse_figure_label("Figure 2a") == ("Figure", "2a")
    assert parse_figure_label("Table II") == ("Table", "II")
    assert parse_figure_label("  Table 3  ") == ("Table", "3")
    assert parse_figure_label("Equation 1") == ("Equation", "1")
    assert parse_figure_label("Equation 2.3") == ("Equation", "2.3")
    assert parse_figure_label("  Equation A1  ") == ("Equation", "A1")

    for bad in ("Equation", "Eq. 1", "", "Figure ", "Chart 1", "Figure " + "1" * 80):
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
    assert test_client.get("/api/library/doc-api/figures/explanation", params={"label": "Equation", "figure_page": 1}).status_code == 422
    assert test_client.post("/api/library/doc-api/figures/explanation", json={"label": "Equation", "figure_page": 1}).status_code == 422
    assert test_client.post("/api/library/doc-api/figures/explanation", json={"label": "Figure 1", "figure_page": 1, "bbox": {"left": 10, "top": 20, "width": 50, "height": 5}}).status_code == 422
    assert test_client.post("/api/library/doc-api/figures/explanation", json={"label": "Equation", "bbox": {"left": 10, "top": 20, "width": 50, "height": 5}}).status_code == 422
    assert test_client.post("/api/library/doc-api/figures/explanation", json={"label": "Figure 1", "figure_page": 1, "target_lang": "invalid"}).status_code == 422

    # Valid named Equation GET is pure cache check
    eq_get = test_client.get("/api/library/doc-api/figures/explanation", params={"label": "Equation 1", "figure_page": 1})
    assert eq_get.status_code == 200
    assert eq_get.json() == {"status": "not_analyzed"}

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


def test_collect_figure_contexts_reads_korean_table_and_equation_references():
    from services.figure_explanation import collect_figure_contexts

    pages = [{"page_num": 1, "text": (
        "표 1은 데이터셋별 정확도를 비교한다.\n\n"
        "표 2와 3에서 학습 시간을 정리하였다.\n\n"
        "세부 설정은 [표 4~6]에 제시하였다.\n\n"
        "손실 함수는 식 (7)과 같이 정의한다.\n\n"
        "발표 8에서는 표 9개를 사용하였고 공식 9도 언급하였다."
    )}]

    def quotes(label):
        return [item["quote"] for item in collect_figure_contexts(pages, label, figure_page=1)]

    assert "표 1은" in quotes("Table 1")[0]
    assert "표 2와 3" in quotes("Table 2")[0]
    assert "표 2와 3" in quotes("Table 3")[0]
    assert "표 4~6" in quotes("Table 5")[0]
    assert "식 (7)" in quotes("Equation 7")[0]
    assert quotes("Table 8") == []
    assert quotes("Table 9") == []
    assert quotes("Equation 9") == []


def test_collect_figure_contexts_reads_chinese_and_japanese_references():
    from services.figure_explanation import collect_figure_contexts

    pages = [{"page_num": 1, "text": "\n\n".join([
        "深度学习发展历史如图１所示。",
        "前向传播公式如式（４）～（６）所示。",
        "由公式(9)可知，结果见表2、3。",
        "図 8（ａ）および 10 に学習曲線を示す。",
        "数式(11)と(12)を用いる。",
        "学習率は 10⁻³ とする（表７）。",
        "本文は代表 1 名が発表 1 件を行い，方式 9 と图20个を比べた。",
    ])}]

    def quotes(label):
        return [item["quote"] for item in collect_figure_contexts(pages, label)]

    assert quotes("Figure 1") == ["深度学习发展历史如图1所示。"]
    assert all("(4)~(6)" in quotes(f"Equation {n}")[0] for n in (4, 5, 6))
    assert len(quotes("Equation 9")) == 1 and "公式(9)" in quotes("Equation 9")[0]
    assert quotes("Table 2") == quotes("Table 3") and len(quotes("Table 3")) == 1
    assert quotes("Figure 8") == quotes("Figure 10") and len(quotes("Figure 10")) == 1
    assert quotes("Equation 11") == quotes("Equation 12") and len(quotes("Equation 12")) == 1
    assert quotes("Table 7") == ["学習率は 10⁻³ とする(表7)。"]
    assert not quotes("Table 1") and not quotes("Figure 20")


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


def test_collect_figure_contexts_matches_equation_citations_and_surrounding_text(tmp_path):
    from services.figure_explanation import collect_equation_surrounding_context, collect_figure_contexts

    pages = [
        {
            "page_num": 2,
            "text": (
                "Substituting into Eq. (3) yields the closed-form gradient.\n\n"
                "Equations (1)-(3) jointly define the optimization objective.\n\n"
                "See Eq. (3a) for the scalar boundary case.\n\n"
                "식 (3)은 정규화 항의 가중치를 조절한다."
            ),
        },
    ]
    eq3 = collect_figure_contexts(pages, "Equation 3", figure_page=2, limit=4)
    assert len(eq3) == 4
    assert any("Eq. (3)" in item["quote"] for item in eq3)
    assert any("Equations (1)-(3)" in item["quote"] for item in eq3)
    assert any("Eq. (3a)" in item["quote"] for item in eq3)
    assert any("식 (3)" in item["quote"] for item in eq3)

    # Real 2-column PDF surrounding text extraction
    pdf_path = tmp_path / "eq_layout.pdf"
    pdf = fitz.open()
    page = pdf.new_page(width=600, height=800)
    page.insert_text((40, 120), "We define the scaled attention score before the formula:")
    page.insert_text((60, 180), "A(Q, K) = softmax(Q K^T / sqrt(d_k))   (3)")
    page.insert_text((40, 230), "where d_k denotes the key dimension and Q is the query matrix.")
    page.insert_text((340, 180), "Right column unrelated discussion about unrelated datasets.")
    pdf.save(str(pdf_path))
    pdf.close()

    # Equation sits around y=165..190 in left column (x=40..280)
    before, after = collect_equation_surrounding_context(
        str(pdf_path),
        1,
        {"left": 6, "top": 20.5, "width": 40, "height": 3.5},
    )
    assert "scaled attention score" in before
    assert "d_k denotes the key dimension" in after
    assert "Right column unrelated" not in before
    assert "Right column unrelated" not in after

    # 1-column PDF with a short centered equation inside [45%, 55%] must NOT drop short left-aligned prose ("where:")
    pdf_1col = tmp_path / "eq_1col.pdf"
    p1 = fitz.open()
    pg1 = p1.new_page(width=600, height=800)
    pg1.insert_text((60, 120), "Intro:")
    pg1.insert_text((280, 180), "a = b")
    pg1.insert_text((60, 220), "where:")
    pg1.insert_text((60, 245), "a is the input scale factor.")
    p1.save(str(pdf_1col))
    p1.close()

    before_1col, after_1col = collect_equation_surrounding_context(
        str(pdf_1col),
        1,
        {"left": 46, "top": 21, "width": 8, "height": 3},
    )
    assert "Intro:" in before_1col
    assert "where:" in after_1col
    assert "input scale factor" in after_1col


def test_equation_explanation_api_named_and_unnumbered_bbox(test_client, isolated_dirs, tmp_path, monkeypatch):
    pdf_path = tmp_path / "eq_api.pdf"
    pdf = fitz.open()
    page = pdf.new_page(width=600, height=800)
    page.insert_text((40, 100), "The loss is defined using temperature tau:")
    page.insert_text((60, 160), "L = -log exp(s / tau)   (3)")
    page.insert_text((40, 210), "where tau > 0 controls sharpness and s is cosine similarity.")
    pdf.save(str(pdf_path))
    pdf.close()

    isolated_dirs["db"].db_save_document("doc-eq", "testuser", "eq.pdf", str(pdf_path), 1, {"title": "Eq Paper"})
    eq_region = {"page": 1, "left": 8, "top": 18, "width": 45, "height": 4, "label": "Equation 3", "caption": None}

    captured = []

    async def fake_stream_chat(system_prompt, history_messages, **kwargs):
        captured.append({"system_prompt": system_prompt, "user_prompt": history_messages[0]["content"], **kwargs})
        yield "유사도 $s$를 온도 $\\tau$로 스케일링한 손실입니다.\n- $s$: 코사인 유사도\n- $\\tau$: 분포의 날카로움 조절"

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: str(pdf_path))
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: [eq_region])
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [{"page_num": 1, "text": "As in Eq. (3), temperature sharpens logits."}])
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    monkeypatch.setattr("config.get_figure_model", lambda: "gpt-4o-mini")

    url = "/api/library/doc-eq/figures/explanation"

    # 1. Named Equation 3
    post_named = test_client.post(url, json={"label": "Equation 3", "figure_page": 1, "target_lang": "ko"})
    assert post_named.status_code == 200, post_named.text
    body_named = post_named.json()
    assert body_named["status"] == "complete"
    assert body_named["kind"] == "Equation"
    assert body_named["label"] == "Equation 3"
    assert "tau" in captured[0]["user_prompt"]
    assert "mathematical equations" in captured[0]["system_prompt"]
    assert "KaTeX-compatible LaTeX" in captured[0]["system_prompt"]
    assert "Never wrap LaTeX math in backticks" in captured[0]["system_prompt"]

    # Cache hit via GET
    get_named = test_client.get(url, params={"label": "Equation 3", "figure_page": 1, "target_lang": "ko"})
    assert get_named.status_code == 200
    assert get_named.json()["explanation"] == body_named["explanation"]
    assert len(captured) == 1

    # 2. Unnumbered Equation via validated bbox
    bbox = {"left": 8.0, "top": 18.0, "width": 45.0, "height": 4.0}
    get_miss = test_client.get(url, params={"label": "Equation", "figure_page": 1, "target_lang": "ko", **bbox})
    assert get_miss.status_code == 200
    assert get_miss.json() == {"status": "not_analyzed"}

    post_unnum = test_client.post(url, json={"label": "Equation", "figure_page": 1, "target_lang": "ko", "bbox": bbox})
    assert post_unnum.status_code == 200, post_unnum.text
    assert post_unnum.json()["status"] == "complete"
    assert post_unnum.json()["kind"] == "Equation"
    assert post_unnum.json()["label"] == "Equation"
    assert len(captured) == 2

    # Slight 0.1% rounding difference still hits quantized cache!
    bbox_near = {"left": 8.1, "top": 18.1, "width": 45.0, "height": 4.0}
    get_hit = test_client.get(url, params={"label": "Equation", "figure_page": 1, "target_lang": "ko", **bbox_near})
    assert get_hit.status_code == 200
    assert get_hit.json()["status"] == "complete"
    assert len(captured) == 2

    # Partial bbox query params -> 422
    assert test_client.get(url, params={"label": "Equation", "figure_page": 1, "left": 10}).status_code == 422
    # Taller than the page -> 422
    assert test_client.post(url, json={"label": "Equation", "figure_page": 1, "bbox": {"left": 5, "top": 5, "width": 50, "height": 170}}).status_code == 422
    # A derivation can fill most of a page.
    tall = test_client.post(url, json={"label": "Equation", "figure_page": 1, "target_lang": "ko", "bbox": {"left": 5, "top": 5, "width": 50, "height": 88}})
    assert tall.status_code == 200, tall.text
    # Out-of-range page -> 404 without invoking LLM
    calls_before = len(captured)
    assert test_client.post(url, json={"label": "Equation", "figure_page": 99, "bbox": bbox}).status_code == 404
    assert len(captured) == calls_before


def test_unnumbered_equation_explanation_is_found_after_its_box_moved(test_client, isolated_dirs, tmp_path, monkeypatch):
    pdf_path = _make_sample_pdf(tmp_path)
    isolated_dirs["db"].db_save_document("doc-moved", "testuser", "eq.pdf", pdf_path, 3, {"title": "Eq Paper"})
    calls = 0

    async def fake_stream_chat(*_args, **_kwargs):
        nonlocal calls
        calls += 1
        yield f"explanation {calls}"

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: pdf_path)
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    monkeypatch.setattr("config.get_figure_model", lambda: "gpt-4o-mini")
    url = "/api/library/doc-moved/figures/explanation"
    saved_box = {"left": 20.0, "top": 30.0, "width": 40.0, "height": 6.0}

    def post(box, **extra):
        response = test_client.post(url, json={"label": "Equation", "figure_page": 1, "target_lang": "ko", "bbox": box, **extra})
        assert response.status_code == 200, response.text
        return response.json()["explanation"]

    def get(box, **extra):
        response = test_client.get(url, params={"label": "Equation", "figure_page": 1, "target_lang": "ko", **box, **extra})
        assert response.status_code == 200, response.text
        return response.json().get("explanation")

    assert post(saved_box) == "explanation 1"

    # Another browser or version draws the box a rounding step off on every side.
    shifted = {"left": 19.6, "top": 30.4, "width": 40.6, "height": 6.4}
    # The box now reaches to the equation number at the text margin.
    with_number = {**saved_box, "width": 68.0}
    for box in (shifted, with_number):
        assert get(box) == "explanation 1"
        assert post(box) == "explanation 1"
    assert calls == 1

    # Other formulas, and a formula the saved box covered one row of, keep their own explanation.
    for box in (
        {**saved_box, "top": 32.0},
        {**saved_box, "left": 24.0},
        {**saved_box, "height": 14.0},
    ):
        assert get(box) is None
    assert get(saved_box, figure_page=2) is None
    assert get(saved_box, target_lang="ja") is None

    # A new explanation for the moved box wins there; the old box keeps the old one.
    assert post(shifted, force=True) == "explanation 2"
    assert get(shifted) == "explanation 2"
    assert get(saved_box) == "explanation 1"


def test_collect_explainable_targets_filters_deduplicates_and_orders():
    from services.figure_explanation import _collect_explainable_targets

    images = [
        {"page": 2, "top": 50, "left": 10, "label": "Table 1"},
        {"page": 1, "top": 40, "left": 5, "label": "Figure 1"},
        {"page": 1, "top": 40, "left": 5, "label": "Figure  1"},
        {"page": 1, "top": 10, "left": 5, "label": "Equation 1"},
        {"page": 1, "top": 60, "left": 5, "label": "Equation"},
        {"page": 2, "top": 20, "left": 5, "label": "NotALabel"},
        {"page": 0, "top": 10, "left": 5, "label": "Figure 2"},
    ]
    assert _collect_explainable_targets(images) == [
        ("Equation 1", 1),
        ("Figure 1", 1),
        ("Table 1", 2),
    ]


def test_background_figure_explanation_job_pregenerates_skips_cached_and_aborts_on_non_retryable(
    isolated_dirs, tmp_path, monkeypatch,
):
    from services import figure_explanation
    from services.document_tasks import get_task

    pdf_path = tmp_path / "batch.pdf"
    pdf = fitz.open()
    pdf.new_page().insert_text((40, 80), "Figure 1 and Equation 1 appear here.")
    pdf.new_page().insert_text((40, 80), "Table 1 appears here.")
    pdf.save(str(pdf_path))
    pdf.close()

    isolated_dirs["db"].db_save_document("doc-batch", "testuser", "batch.pdf", str(pdf_path), 2, {"title": "Batch"})
    regions = [
        {"page": 1, "left": 10, "top": 15, "width": 40, "height": 20, "label": "Figure 1", "caption": "Fig 1"},
        {"page": 1, "left": 10, "top": 45, "width": 40, "height": 5, "label": "Equation 1", "caption": None},
        {"page": 2, "left": 10, "top": 20, "width": 50, "height": 20, "label": "Table 1", "caption": "Tab 1"},
    ]

    llm_calls = []

    async def fake_stream_chat(system_prompt, history_messages, **kwargs):
        llm_calls.append(history_messages[0]["content"])
        yield f"Auto explanation #{len(llm_calls)}"

    monkeypatch.setattr("services.library.get_pdf_path", lambda _doc_id: str(pdf_path))
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: regions)
    monkeypatch.setattr("services.reparse.load_document_pages", lambda *_a, **_k: [
        {"page_num": 1, "text": "Figure 1 and Eq. (1)."},
        {"page_num": 2, "text": "Table 1 results."},
    ])
    monkeypatch.setattr("services.llm_client.stream_chat", fake_stream_chat)
    monkeypatch.setattr("config.get_figure_provider", lambda: "openai")
    monkeypatch.setattr("config.get_figure_model", lambda: "gpt-4o-mini")

    async def _run_batch():
        task = figure_explanation.start_figure_explanation_job("doc-batch", "ko")
        assert task is not None
        assert task["kind"] == "figure_explanations"
        worker = figure_explanation._batch_tasks.get("doc-batch")
        if worker is not None:
            await worker
        return task["id"]

    task_id = asyncio.run(_run_batch())
    done = get_task(task_id)
    assert done["status"] == "succeeded"
    assert done["completed_pages"] == [1, 2]
    assert len(llm_calls) == 3

    doc = isolated_dirs["db"].db_get_document("doc-batch")
    for label, page in (("Figure 1", 1), ("Equation 1", 1), ("Table 1", 2)):
        cached = figure_explanation.get_cached_explanation(doc, label, page, "ko")
        assert cached["status"] == "complete"
    assert isolated_dirs["db"].db_has_page_insight("doc-batch", "figure_explanation", page_num=0) is True

    # Running again skips all cached targets without calling LLM
    task_id_2 = asyncio.run(_run_batch())
    assert get_task(task_id_2)["status"] == "succeeded"
    assert len(llm_calls) == 3

    # Non-retryable vision_unsupported error aborts remaining pages early
    isolated_dirs["db"].db_save_document("doc-novision", "testuser", "nv.pdf", str(pdf_path), 2, {"title": "NV"})

    async def fail_vision(*_a, **_k):
        raise RuntimeError("This model does not support vision image input")
        yield ""

    monkeypatch.setattr("services.llm_client.stream_chat", fail_vision)

    async def _run_fail():
        task = figure_explanation.start_figure_explanation_job("doc-novision", "ko")
        worker = figure_explanation._batch_tasks.get("doc-novision")
        if worker is not None:
            await worker
        return task["id"]

    failed_id = asyncio.run(_run_fail())
    failed = get_task(failed_id)
    assert failed["status"] == "failed"
    assert failed["last_error_code"] == "vision_unsupported"

    # Empty images list skips task creation altogether
    isolated_dirs["db"].db_save_document("doc-empty", "testuser", "empty.pdf", str(pdf_path), 1, {"title": "Empty"})
    monkeypatch.setattr("services.cache.get_cached_images", lambda *_a, **_k: [])
    assert figure_explanation.start_figure_explanation_job("doc-empty", "ko") is None


def test_parse_job_triggers_figure_explanations_only_when_auto_and_under_page_limit(
    isolated_dirs, tmp_path, monkeypatch,
):
    from services import parse_job
    from services.document_tasks import create_task

    pdf_path = tmp_path / "p.pdf"
    pdf_path.write_bytes(b"%PDF-1.4")

    started = []
    monkeypatch.setattr("services.figure_explanation.start_figure_explanation_job", lambda doc_id, lang: started.append((doc_id, lang)))
    monkeypatch.setattr("routers.primer._ensure_generation_started", lambda *a, **k: None)
    monkeypatch.setattr("services.knowledge_graph.schedule_initial_graph_sync", lambda *a, **k: None)
    monkeypatch.setattr("services.paper2code.start_eligibility_task", lambda *a, **k: None)
    monkeypatch.setattr("services.translation_job.start_job", lambda *a, **k: None)

    def make_doc(doc_id, mode, page_count):
        isolated_dirs["db"].db_save_document(doc_id, "testuser", f"{doc_id}.pdf", str(pdf_path), page_count, {"title": doc_id})
        create_task(doc_id, "parse", {
            "translation_mode": "manual",
            "keyword_mode": "manual",
            "summary_mode": "manual",
            "figure_explanation_mode": mode,
            "target_lang": "ko",
        }, status="succeeded")
        return {
            doc_id: {
                "pdf_path": str(pdf_path),
                "filename": f"{doc_id}.pdf",
                "pages": [{"page_num": i + 1, "text": "x"} for i in range(page_count)],
                "source_language": "en",
                "detected_source_language": "en",
                "preferred_target_language": "ko",
                "metadata": {"title": doc_id},
            }
        }

    parse_job.start_processing_after_classification("doc-manual", make_doc("doc-manual", "manual", 3))
    assert started == []

    parse_job.start_processing_after_classification("doc-long", make_doc("doc-long", "auto", 55))
    assert started == []

    parse_job.start_processing_after_classification("doc-auto", make_doc("doc-auto", "auto", 4))
    assert started == [("doc-auto", "ko")]


def test_images_endpoint_reports_has_figure_explanations(test_client, isolated_dirs, tmp_path, monkeypatch):
    pdf_path = tmp_path / "img_flag.pdf"
    pdf_path.write_bytes(b"%PDF-1.4 fake")
    isolated_dirs["db"].db_save_document("doc-flag", "testuser", "flag.pdf", str(pdf_path), 1, {"title": "Flag"})
    monkeypatch.setattr("routers.library.get_pdf_path", lambda _doc_id: str(pdf_path))
    monkeypatch.setattr("services.pdf_parser.extract_pdf_images", lambda *_a, **_k: [{"page": 1, "label": "Figure 1"}])

    res1 = test_client.get("/api/library/doc-flag/images")
    assert res1.status_code == 200
    assert res1.json()["has_figure_explanations"] is False

    isolated_dirs["db"].db_save_page_insight(
        "doc-flag", 0, "figure_explanation", '{"status": "complete"}', suffix="abc", content_revision=1,
    )
    res2 = test_client.get("/api/library/doc-flag/images")
    assert res2.status_code == 200
    assert res2.json()["has_figure_explanations"] is True





