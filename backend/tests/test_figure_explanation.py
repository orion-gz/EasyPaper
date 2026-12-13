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
