"""GET /library/{doc_id}/references, GET /library/{doc_id}/references/{ref_num}
HTTP 레벨 테스트 - 캐싱, 소유자 격리, 외부 API 미매칭 처리를 확인한다.
"""

import json
from unittest.mock import AsyncMock, patch


def _create_doc(isolated_dirs, doc_id="doc-1", username="testuser"):
    db = isolated_dirs["db"]
    db.db_save_document(doc_id, username, "paper.pdf", "/x/paper.pdf", 3, {"title": "Test Paper"})


def _stored(references, style="bracket", start_page=3):
    return json.dumps({"references": references, "style": style, "start_page": start_page})


def test_get_references_parses_and_caches(test_client, isolated_dirs, tmp_path):
    _create_doc(isolated_dirs)

    pdf_path = tmp_path / "paper.pdf"
    pdf_path.write_bytes(b"PDF fingerprint fixture")
    fake_pages = [{"page_num": 1, "text": "References\n\n[1] Someone. A Paper. 2020."}]
    with patch("services.pdf_parser.extract_pages", return_value=fake_pages), \
         patch("services.library.get_pdf_path", return_value=str(pdf_path)):
        res = test_client.get("/api/library/doc-1/references")

    assert res.status_code == 200
    expected = {"references": {"1": "Someone. A Paper. 2020."}, "style": "bracket", "start_page": 1}
    assert res.json() == expected

    # 두 번째 호출은 캐시를 써야 하므로 extract_pages가 다시 호출되지 않아야 한다
    with patch("services.pdf_parser.extract_pages") as mock_extract:
        res2 = test_client.get("/api/library/doc-1/references")
    assert res2.status_code == 200
    assert res2.json() == expected
    mock_extract.assert_not_called()


def test_get_references_other_users_document_returns_404(test_client, isolated_dirs):
    _create_doc(isolated_dirs, doc_id="doc-other", username="otheruser")
    res = test_client.get("/api/library/doc-other/references")
    assert res.status_code == 404


def test_resolve_reference_returns_url_when_matched(test_client, isolated_dirs):
    _create_doc(isolated_dirs)
    isolated_dirs["db"].db_save_page_insight(
        "doc-1", 0, "reference_list", _stored({"1": "Vaswani et al. Attention Is All You Need."}), suffix="v2"
    )

    mock_result = {"title": "Attention Is All You Need", "url": "https://arxiv.org/abs/1706.03762", "year": 2017}
    with patch("services.reference_linker.resolve_reference", new=AsyncMock(return_value=mock_result)):
        res = test_client.get("/api/library/doc-1/references/1")

    assert res.status_code == 200
    assert res.json()["url"] == "https://arxiv.org/abs/1706.03762"


def test_resolve_reference_caches_result(test_client, isolated_dirs):
    _create_doc(isolated_dirs)
    isolated_dirs["db"].db_save_page_insight(
        "doc-1", 0, "reference_list", _stored({"1": "Some paper title."}), suffix="v2"
    )

    mock_result = {"title": "Some paper title.", "url": "https://example.com/paper", "year": 2020}
    mock_resolve = AsyncMock(return_value=mock_result)
    with patch("services.reference_linker.resolve_reference", new=mock_resolve):
        test_client.get("/api/library/doc-1/references/1")

    # 두 번째 호출은 캐시를 써야 하므로 resolve_reference가 다시 호출되지 않아야 한다
    with patch("services.reference_linker.resolve_reference", new=AsyncMock()) as mock_resolve_2:
        res2 = test_client.get("/api/library/doc-1/references/1")
    assert res2.status_code == 200
    mock_resolve_2.assert_not_called()


def test_resolve_reference_returns_404_when_no_match_found(test_client, isolated_dirs):
    _create_doc(isolated_dirs)
    isolated_dirs["db"].db_save_page_insight(
        "doc-1", 0, "reference_list", _stored({"1": "unmatchable nonsense query"}), suffix="v2"
    )

    with patch("services.reference_linker.resolve_reference", new=AsyncMock(return_value=None)):
        res = test_client.get("/api/library/doc-1/references/1")

    assert res.status_code == 404


def test_resolve_reference_returns_404_when_ref_num_unknown(test_client, isolated_dirs):
    _create_doc(isolated_dirs)
    isolated_dirs["db"].db_save_page_insight(
        "doc-1", 0, "reference_list", _stored({"1": "the only reference"}), suffix="v2"
    )
    res = test_client.get("/api/library/doc-1/references/999")
    assert res.status_code == 404


def test_resolve_reference_other_users_document_returns_404(test_client, isolated_dirs):
    _create_doc(isolated_dirs, doc_id="doc-other2", username="otheruser")
    res = test_client.get("/api/library/doc-other2/references/1")
    assert res.status_code == 404


def test_resolve_reference_ignores_legacy_inaccurate_cache(test_client, isolated_dirs):
    _create_doc(isolated_dirs)
    db = isolated_dirs["db"]
    db.db_save_page_insight(
        "doc-1", 0, "reference_list", _stored({"1": "Correct paper title. 2022."}), suffix="v2"
    )
    db.db_save_page_insight(
        "doc-1", 0, "reference_url",
        json.dumps({"title": "Wrong", "url": "https://example.com/wrong", "year": 1999}),
        suffix="v2_1",
    )

    corrected = {
        "title": "Correct paper title",
        "url": "https://example.com/correct",
        "year": 2022,
    }
    mock_resolve = AsyncMock(return_value=corrected)
    with patch("services.reference_linker.resolve_reference", new=mock_resolve):
        response = test_client.get("/api/library/doc-1/references/1")

    assert response.status_code == 200
    assert response.json()["url"] == "https://example.com/correct"
    mock_resolve.assert_awaited_once()


def test_list_parsed_before_the_new_rules_is_read_again(test_client, isolated_dirs, tmp_path):
    _create_doc(isolated_dirs)
    isolated_dirs["db"].db_save_page_insight("doc-1", 0, "reference_list", json.dumps({"1": "Supplement"}))
    pdf_path = tmp_path / "paper.pdf"
    pdf_path.write_bytes(b"PDF fingerprint fixture")
    pages = [{"page_num": 1, "text": "We use (Smith, 2020).\nReferences\nSmith, A. A paper. 2020."}]
    with patch("services.pdf_parser.extract_pages", return_value=pages), \
         patch("services.library.get_pdf_path", return_value=str(pdf_path)):
        res = test_client.get("/api/library/doc-1/references")
    assert res.json() == {"references": {"smith2020": "Smith, A. A paper. 2020."}, "style": "author-year", "start_page": 1}


def test_resolve_reference_reads_the_list_when_the_viewer_never_opened_the_document(test_client, isolated_dirs, tmp_path):
    _create_doc(isolated_dirs)
    pdf_path = tmp_path / "paper.pdf"
    pdf_path.write_bytes(b"PDF fingerprint fixture")
    pages = [{"page_num": 1, "text": "References\n\n[1] Someone. A Paper. 2020."}]
    resolve = AsyncMock(return_value={"title": "A Paper", "url": "https://example.com/a", "year": 2020})
    with patch("services.pdf_parser.extract_pages", return_value=pages), \
         patch("services.library.get_pdf_path", return_value=str(pdf_path)), \
         patch("services.reference_linker.resolve_reference", new=resolve):
        res = test_client.get("/api/library/doc-1/references/1")
    assert res.status_code == 200
    resolve.assert_awaited_once_with("Someone. A Paper. 2020.")


def test_get_references_without_a_pdf_returns_404(test_client, isolated_dirs):
    _create_doc(isolated_dirs)
    assert test_client.get("/api/library/doc-1/references").status_code == 404


def _model_doc(isolated_dirs, tmp_path, entries=("Smith, A. Graph papers. 2020.", "Jones, B. Tree papers. 2021.")):
    """A document read by MinerU whose PDF holds a bibliography that MinerU's page text lacks."""
    import fitz
    _create_doc(isolated_dirs)
    pdf_path = tmp_path / "paper.pdf"
    with fitz.open() as pdf:
        pdf.new_page().insert_text((72, 72), "Graphs (Smith, 2020) and trees (Jones, 2021) are useful.")
        if entries:
            pdf.new_page().insert_text((72, 72), ["References", *entries], fontsize=11)
        pdf.save(pdf_path)
    return {"id": "doc-1", "parser_engine": "mineru"}, str(pdf_path)


_MODEL_PAGES = [{"page_num": 1, "text": "Graphs (Smith, 2020) and trees (Jones, 2021) are useful."},
                {"page_num": 2, "text": ""}]


def test_bibliography_missing_from_the_model_text_is_read_from_the_pdf(isolated_dirs, tmp_path):
    """예전 버전이 저장한 빈 목록을 믿지 않고, 모델이 놓친 참고문헌은 PDF 텍스트에서 읽는다."""
    from services.reference_parser import load_reference_list
    doc, pdf_path = _model_doc(isolated_dirs, tmp_path)
    isolated_dirs["db"].db_save_page_insight("doc-1", 0, "reference_list", _stored({}, None, None), suffix="v2")

    with patch("services.library.get_pdf_path", return_value=pdf_path), \
         patch("services.reparse.load_document_pages", return_value=_MODEL_PAGES) as load:
        found = load_reference_list(doc)
        assert sorted(found["references"]) == ["jones2021", "smith2020"]
        assert (found["style"], found["start_page"]) == ("author-year", 2)
        assert load_reference_list(doc) == found
    load.assert_called_once()


def test_a_list_from_older_rules_is_read_again_only_from_stored_pages(isolated_dirs, tmp_path):
    """예전 규칙은 항목을 빠뜨렸다. 저장된 본문이 있으면 다시 읽고, 없으면 PDF를 다시 분석하지 않고 그대로 쓴다."""
    from services.reference_parser import load_reference_list
    doc, pdf_path = _model_doc(isolated_dirs, tmp_path)
    before = {"jones2021": "Jones, B. Tree papers. 2021. O’Connor, P. Spiking papers. 2016."}
    isolated_dirs["db"].db_save_page_insight("doc-1", 0, "reference_list", _stored(before, "author-year", 2), suffix="v2")
    pages = [{"page_num": 1, "text": "Trees (Jones, 2021) and spikes (O’Connor, 2016) are useful."},
             {"page_num": 2, "text": f"References\n\n{before['jones2021']}"}]

    with patch("services.library.get_pdf_path", return_value=pdf_path), \
         patch("services.reparse.load_document_pages", return_value=pages) as load:
        assert load_reference_list(doc)["references"] == before
        load.assert_not_called()
        with patch("services.cache.get_cached_pages", return_value=_MODEL_PAGES):  # without the bibliography
            assert load_reference_list(doc, cached_only=True)["references"] == before
        with patch("services.cache.get_cached_pages", return_value=pages):
            assert sorted(load_reference_list(doc)["references"]) == ["jones2021", "o'connor2016"]


def test_a_document_without_a_bibliography_is_read_only_once(isolated_dirs, tmp_path):
    from services.reference_parser import load_reference_list
    doc, pdf_path = _model_doc(isolated_dirs, tmp_path, entries=())

    with patch("services.library.get_pdf_path", return_value=pdf_path), \
         patch("services.cache.get_cached_pages", return_value=_MODEL_PAGES), \
         patch("services.reparse.load_document_pages", return_value=_MODEL_PAGES) as load:
        # Stored pages alone cannot tell that the PDF has no bibliography either.
        assert load_reference_list(doc, cached_only=True)["references"] == {}
        assert load_reference_list(doc)["references"] == {}
        assert load_reference_list(doc)["references"] == {}
    load.assert_called_once()


def test_clearing_the_parser_cache_reads_the_bibliography_again(test_client, isolated_dirs):
    """캐시를 지우면 본문을 다시 추출하므로, 예전 본문에서 읽은 참고문헌 목록도 남기지 않는다."""
    _create_doc(isolated_dirs)
    db = isolated_dirs["db"]
    db.db_save_page_insight("doc-1", 0, "reference_list", _stored({"1": "The only entry the old text had."}), suffix="v2")
    assert test_client.post("/api/library/doc-1/clear-cache").status_code == 200
    assert db.db_get_document("doc-1")["content_revision"] == 1
    assert db.db_get_page_insight("doc-1", 0, "reference_list", "v2") is None
