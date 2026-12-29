import httpx
import json
from pathlib import Path
import pytest

from services import web_import
from services.web_import import FetchResult, WebImportError


def test_rejects_private_and_nonstandard_urls(monkeypatch):
    monkeypatch.setattr(web_import.socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("127.0.0.1", 80))])
    with pytest.raises(WebImportError, match="사설") as exc:
        web_import._validate_url("http://example.test/article")
    assert exc.value.code == "blocked_address"
    with pytest.raises(WebImportError) as exc:
        web_import._validate_url("ftp://example.test/file")
    assert exc.value.code == "invalid_url"


def test_magic_bytes_override_content_type(monkeypatch):
    monkeypatch.setattr(web_import, "_validate_url", lambda url: None)
    transport = httpx.MockTransport(lambda request: httpx.Response(200, headers={"content-type": "application/octet-stream"}, content=b"%PDF-1.7\nbody", request=request))
    with httpx.Client(transport=transport) as client:
        result = web_import.fetch_url("https://example.test/download", client)
    assert result.kind == "remote_pdf"


def test_rejects_amazon_waf_challenge_response(monkeypatch):
    monkeypatch.setattr(web_import, "_validate_url", lambda url: None)
    transport = httpx.MockTransport(lambda request: httpx.Response(
        202,
        headers={"content-type": "text/html", "x-amzn-waf-action": "challenge"},
        request=request,
    ))
    with httpx.Client(transport=transport) as client:
        with pytest.raises(WebImportError) as exc:
            web_import.fetch_url("https://example.test/challenge", client)
    assert exc.value.code == "challenge_page"


def test_extracts_sanitized_stable_article_units(tmp_path):
    html = b"""<!doctype html><html><head><title>Useful article</title><link rel='canonical' href='/canonical'></head><body><article><h1>Useful article</h1><p onclick='bad()'>""" + (b"A useful paragraph. " * 20) + b"""</p><script>alert(1)</script><h2>Details</h2><p>Second section with enough meaningful content for extraction and translation.</p><a href='javascript:alert(1)'>bad</a></article></body></html>"""
    result = FetchResult("web_article", "https://example.test/post", "text/html", {"x-frame-options": "DENY"}, html)
    manifest, pages = web_import.extract_article(result, tmp_path / "article")
    assert manifest["canonical_url"] == "https://example.test/canonical"
    assert manifest["embed_allowed"] is False
    assert len(manifest["units"]) >= 1
    assert pages[0]["page_num"] == 1
    serialized = (tmp_path / "article" / "article.json").read_text()
    assert "<script" not in serialized
    assert "onclick" not in serialized
    assert "javascript:" not in serialized
    assert manifest["blocks"][0]["id"] == "block-1"


def test_fetch_streams_large_octet_pdf_to_temp_file(monkeypatch, tmp_path):
    monkeypatch.setattr(web_import, "_validate_url", lambda url: None)
    payload = b"%PDF-1.7\n" + b"x" * (11 * 1024 * 1024)
    transport = httpx.MockTransport(lambda request: httpx.Response(200, headers={"content-type": "application/octet-stream"}, content=payload, request=request))
    with httpx.Client(transport=transport) as client:
        result = web_import.fetch_url("https://example.test/download", client)
    try:
        assert result.kind == "remote_pdf"
        assert result.content is None
        assert result.temp_path and Path(result.temp_path).stat().st_size == len(payload)
    finally:
        result.cleanup()
    assert not Path(result.temp_path).exists()


def test_manifest_rebuilds_pages_without_cache(tmp_path):
    manifest = {"units": [{"index": 1, "id": "section-1", "title": "Intro", "text": "Recovered text"}]}
    path = tmp_path / "article.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    pages = web_import.pages_from_manifest(path)
    assert pages[0]["text"] == "Recovered text"
    assert pages[0]["unit_id"] == "section-1"


DOCC_SHELL = b"""<!doctype html><html><head><title>Documentation</title><script>var baseUrl = "/latest/"</script></head><body><noscript><h1>This page requires JavaScript.</h1><p>Please turn on JavaScript in your browser and refresh the page to view its content.</p></noscript><div id="app"></div></body></html>"""


def _docc_page(title, *content, hierarchy=None, topics=None, references=None):
    page = {"metadata": {"title": title}, "abstract": [{"type": "text", "text": f"About {title}."}], "primaryContentSections": [{"kind": "content", "content": list(content)}], "references": references or {}}
    if hierarchy:
        page["hierarchy"] = {"paths": [hierarchy]}
    if topics:
        page["topicSections"] = [{"title": "Guide", "identifiers": topics}]
    return page


def _paragraph(text):
    return {"type": "paragraph", "inlineContent": [{"type": "text", "text": text}]}


def test_docc_page_renders_structured_json_instead_of_javascript_shell(monkeypatch, tmp_path):
    root_ref = {"doc://book/Root": {"type": "topic", "title": "The Book", "url": "/documentation/book"}}
    basics = _docc_page(
        "The Basics",
        {"type": "heading", "level": 2, "text": "Error Handling"},
        {"type": "paragraph", "inlineContent": [{"type": "text", "text": "Use "}, {"type": "codeVoice", "code": "try"}, {"type": "text", "text": " to call throwing functions. " * 5}, {"type": "reference", "identifier": "doc://book/Root", "isActive": True}]},
        {"type": "codeListing", "syntax": "swift", "code": ["func f() throws {", "}"]},
        {"type": "aside", "style": "note", "name": "Note", "content": [_paragraph("Errors propagate.")]},
        {"type": "unorderedList", "items": [{"content": [_paragraph("first")]}]},
        {"type": "table", "header": "row", "rows": [[[_paragraph("Name")], [_paragraph("Value")]], [[_paragraph("a")], [_paragraph("1")]]]},
        hierarchy=["doc://book/Root"], references=root_ref,
    )
    requested = []
    monkeypatch.setattr(web_import, "_get_json", lambda client, url: requested.append(url) or basics)
    result = FetchResult("web_article", "https://docs.example/latest/documentation/book/basics/", "text/html", {}, DOCC_SHELL)
    manifest, pages = web_import.extract_article(result, tmp_path / "article")
    assert requested == ["https://docs.example/latest/data/documentation/book/basics.json"]
    assert manifest["title"] == "The Basics"
    html = "".join(block["html"] for block in manifest["blocks"])
    assert "requires JavaScript" not in html
    assert "<pre" in html and "func f() throws {\n}" in html
    assert "<code>try</code>" in html
    assert 'href="https://docs.example/latest/documentation/book"' in html
    assert "<th" in html and "Errors propagate." in html
    assert '<blockquote class="aside aside-note" data-block-id=' in html
    assert [unit["title"] for unit in manifest["units"]] == ["The Basics", "Error Handling"]
    assert "```\nfunc f() throws {\n}\n```" in manifest["units"][1]["text"]


def test_docc_full_document_concatenates_root_topics_in_order(monkeypatch, tmp_path):
    refs = {
        "doc://book/Root": {"type": "topic", "title": "The Book", "url": "/documentation/book"},
        "doc://book/Root/A": {"type": "topic", "title": "Chapter A", "url": "/documentation/book/a"},
        "doc://book/Root/B": {"type": "topic", "title": "Chapter B", "url": "/documentation/book/b"},
    }
    data = {
        "https://docs.example/latest/data/documentation/book/b.json": _docc_page("Chapter B", _paragraph("Body of B. " * 10), hierarchy=["doc://book/Root"], references=refs),
        "https://docs.example/latest/data/documentation/book.json": _docc_page("The Book", topics=["doc://book/Root/A", "doc://book/Root/B"], references=refs),
        "https://docs.example/latest/data/documentation/book/a.json": _docc_page("Chapter A", _paragraph("Body of A. " * 10)),
    }
    monkeypatch.setattr(web_import, "_get_json", lambda client, url: data[url])
    result = FetchResult("web_article", "https://docs.example/latest/documentation/book/b", "text/html", {}, DOCC_SHELL)
    manifest, _ = web_import.extract_article(result, tmp_path / "article", full_document=True)
    assert manifest["title"] == "The Book"
    assert manifest["canonical_url"] == "https://docs.example/latest/documentation/book"
    assert [unit["title"] for unit in manifest["units"]] == ["The Book", "Guide", "Chapter A", "Chapter B"]
    assert [(item["title"], item["level"], bool(item.get("group"))) for item in manifest["toc"]] == [("The Book", 0, False), ("Guide", 1, True), ("Chapter A", 2, False), ("Chapter B", 2, False)]
    from services import chapter_summaries
    path = tmp_path / "article" / "article.json"
    assert [c["title"] for c in chapter_summaries._html_outline(str(path), 4)] == ["The Book", "Chapter A", "Chapter B"]


def test_non_docc_javascript_shell_reports_javascript_required(tmp_path):
    html = DOCC_SHELL.replace(b'<script>var baseUrl = "/latest/"</script>', b"")
    result = FetchResult("web_article", "https://spa.example/docs", "text/html", {}, html)
    with pytest.raises(WebImportError) as exc:
        web_import.extract_article(result, tmp_path / "article")
    assert exc.value.code == "javascript_required"


def test_toc_carries_heading_depth_and_skips_split_continuations(tmp_path):
    long = b"Long body sentence for splitting. " * 110
    html = b"<html><head><title>T</title></head><body><article><h1>Book</h1><p>" + b"Intro text. " * 20 + b"</p><h2>Part A</h2><p>" + long + b"</p><p>" + long + b"</p><h3>Detail B</h3><p>" + b"Detail text. " * 20 + b"</p></article></body></html>"
    result = FetchResult("web_article", "https://example.test/book", "text/html", {}, html)
    manifest, pages = web_import.extract_article(result, tmp_path / "article")
    assert [unit["title"] for unit in manifest["units"]] == ["Book", "Part A", "Part A", "Detail B"]
    assert [(item["title"], item["level"]) for item in manifest["toc"]] == [("Book", 0), ("Part A", 1), ("Detail B", 2)]


@pytest.mark.parametrize("widget, code", [
    ('<form><input type="password" name="pw"></form>', "login_required"),
    ('<script src="https://www.google.com/recaptcha/api.js"></script>', "challenge_page"),
])
def test_a_readable_article_with_a_login_box_or_captcha_script_is_imported(monkeypatch, widget, code):
    monkeypatch.setattr(web_import, "_validate_url", lambda url: None)

    def fetch(body):
        html = f"<!doctype html><html><head><title>Post</title></head><body>{widget}{body}</body></html>"
        transport = httpx.MockTransport(lambda request: httpx.Response(
            200, headers={"content-type": "text/html"}, content=html.encode(), request=request))
        with httpx.Client(transport=transport) as client:
            return web_import.fetch_url("https://example.test/post", client)

    article = "<article><h1>Post</h1>" + "<p>A public paragraph that anyone can read without an account.</p>" * 30 + "</article>"
    assert fetch(article).kind == "web_article"
    with pytest.raises(WebImportError) as exc:
        fetch("<p>Please continue.</p>")
    assert exc.value.code == code
