"""Tests for full-page PDF cover rendering and cover cache invalidation."""

import fitz
from PIL import Image

from services import library as library_service
from services.pdf_parser import render_cover_image


def test_render_cover_image_defaults_to_full_first_page_aspect_ratio(tmp_path):
    pdf_path = tmp_path / "paper.pdf"
    out_path = tmp_path / "cover_page1.jpg"

    doc = fitz.open()
    page = doc.new_page(width=612, height=792)  # US Letter portrait (0.7727)
    page.insert_text((72, 100), "Full Page Cover Test Title", fontsize=18)
    page.insert_text((72, 740), "Bottom Footer Line", fontsize=10)
    doc.save(str(pdf_path))
    doc.close()

    assert render_cover_image(str(pdf_path), str(out_path)) is True
    assert out_path.exists()

    with Image.open(out_path) as img:
        w, h = img.size
        assert h > w, f"Portrait PDF cover must stay portrait, got {w}x{h}"
        ratio = w / h
        expected = 612 / 792
        assert abs(ratio - expected) < 0.02, f"Expected aspect ratio ~{expected:.3f}, got {ratio:.3f}"


def test_get_cover_path_regenerates_full_page_cover_when_only_legacy_cover_exists(tmp_path, monkeypatch):
    doc_id = "doc-legacy-cover"
    doc_dir = tmp_path / doc_id
    doc_dir.mkdir(parents=True)

    pdf_path = doc_dir / "document.pdf"
    doc = fitz.open()
    doc.new_page(width=595, height=842)  # A4 portrait (0.7067)
    doc.save(str(pdf_path))
    doc.close()

    # Legacy 45%-cropped cover.jpg left over from earlier versions
    legacy_cover = doc_dir / "cover.jpg"
    assert render_cover_image(str(pdf_path), str(legacy_cover), top_fraction=0.45) is True

    monkeypatch.setattr(library_service, "LIBRARY_DIR", str(tmp_path))
    resolved = library_service.get_cover_path(doc_id)

    assert resolved is not None
    assert resolved.endswith("cover_page1.jpg")
    with Image.open(resolved) as img:
        w, h = img.size
        assert abs((w / h) - (595 / 842)) < 0.02
