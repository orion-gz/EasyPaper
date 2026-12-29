"""Papers analysed by an older version get the current rules when they are opened, without a new translation."""
import json
from pathlib import Path

import pytest
from test_pdf_reparse import _make_document

TEXT = "Original document text for parser diagnostics."


def _store(path, pages, engine, version, schema):
    """What an older version of the app left in the cache."""
    from services import cache
    cache.save_pages_cache("reparse-doc", str(path), pages, engine, version)
    stored = Path(cache._pages_cache_path("reparse-doc"))
    stored.write_text(json.dumps({**json.loads(stored.read_text()), "cache_schema_version": schema}))


def test_a_paper_without_a_layout_gets_one_and_its_translation_finds_its_places(isolated_dirs):
    from routers.upload import ensure_session, sessions
    from services import library
    path = _make_document(isolated_dirs)
    _store(path, [{"page_num": 1, "text": "Orig inal text", "blocks": [], "parser_engine": "pymupdf"}], "pymupdf", "test-old", 3)
    library.save_translation("reparse-doc", 1, json.dumps({"translation": "번역", "sentences": [{"src": TEXT, "trans": "번역"}]}), "ko")
    try:
        assert ensure_session("reparse-doc")
        assert sessions["reparse-doc"]["pages"][0]["text"] == TEXT
        saved = library.get_translation_full("reparse-doc", 1, "ko")
        [sentence] = library.place_sentences("reparse-doc", 1, saved["sentences"])
        assert sentence["trans"] == "번역" and sentence["source_mapping"]["status"] == "exact"
    finally:
        sessions.pop("reparse-doc", None)


@pytest.mark.parametrize("engine", ["marker", "mineru"])
@pytest.mark.parametrize("original, schema", [(False, 3), (True, 3), (True, 4)])
def test_results_of_a_model_are_kept_and_only_arranged_again(isolated_dirs, monkeypatch, engine, original, schema):
    from services import cache, reparse
    monkeypatch.setattr(reparse, "parse_document_isolated", lambda *a, **k: pytest.fail("the model ran again"))
    path = _make_document(isolated_dirs)
    box = [100, 70, 900, 110] if engine == "mineru" else [70, 60, 400, 80]
    page = {"page_num": 1, "text": TEXT, "parser_engine": engine, "blocks": [{"text": TEXT, "bbox": box, "type": 0}]}
    if original:  # an older layout read it wrongly
        page = {**page, "original_text": TEXT, "original_blocks": page["blocks"], "text": "wrong", "layout": {"rule_version": "1"},
                "blocks": [{**page["blocks"][0], "text": "wrong", "id": "p1-b0"}]}
    _store(path, [page], engine, "1", schema)
    [renewed] = cache.get_cached_pages("reparse-doc", str(path), engine, "1")
    assert renewed["text"] == TEXT and renewed["blocks"][0]["text_range"] == [0, len(TEXT)] and renewed["original_text"] == TEXT
    renewed = json.loads(json.dumps(renewed))
    assert json.loads(Path(cache._pages_cache_path("reparse-doc")).read_text())["pages"] == [renewed]
    monkeypatch.setattr("services.pdf_layout.normalize_document", lambda *a, **k: pytest.fail("arranged twice"))
    assert cache.get_cached_pages("reparse-doc", str(path), engine, "1") == [renewed]


def test_a_scanned_page_keeps_the_places_that_ocr_found(isolated_dirs):
    from services import cache
    path = _make_document(isolated_dirs)
    page = {"page_num": 1, "text": "Scan", "parser_engine": "marker", "blocks": [{"text": "Scan", "bbox": [70, 60, 400, 80], "source_chars": [[70, 60, 80, 80]] * 4}],
            "text_recovery": "ocr", "text_layer": [], "layout": {"rule_version": "1"}, "original_text": "Scan", "original_blocks": []}
    _store(path, [page], "marker", "1", 3)
    assert cache.get_cached_pages("reparse-doc", str(path), "marker", "1") == [page]


@pytest.mark.parametrize("schema", [3, 4, 5])
def test_regions_found_by_a_model_stay_valid(isolated_dirs, schema):
    from services import cache
    path = _make_document(isolated_dirs)
    region = {"page": 1, "left": 10, "top": 20, "width": 20, "height": 4, "label": "Figure 1", "caption": None}
    cache.save_images_cache("reparse-doc", str(path), [region], "marker", "1")
    stored = Path(cache._images_cache_path("reparse-doc"))
    stored.write_text(json.dumps({**json.loads(stored.read_text()), "cache_schema_version": schema}))
    assert cache.get_cached_images("reparse-doc", str(path), "marker", "1") == [region]


def test_much_older_results_are_read_anew(isolated_dirs):
    from services import cache
    path = _make_document(isolated_dirs)
    _store(path, [{"page_num": 1, "text": TEXT, "parser_engine": "marker", "blocks": []}], "marker", "1", 2)
    assert cache.get_cached_pages("reparse-doc", str(path), "marker", "1") is None
