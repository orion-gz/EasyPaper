"""services/pdf_export.py 테스트 - 번역/하이라이트/밑줄/메모가 포함된 PDF 생성."""

import fitz
import pytest

from services.pdf_export import generate_annotated_pdf


@pytest.fixture()
def sample_pdf(tmp_path):
    """2페이지짜리 간단한 영문 PDF를 만들어 경로를 반환한다."""
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_textbox(
        fitz.Rect(50, 50, 545, 700),
        "Transformer Architecture\n\nThe transformer relies on self-attention mechanisms.",
        fontsize=12, fontname="helv",
    )
    p2 = doc.new_page()
    p2.insert_textbox(
        fitz.Rect(50, 50, 545, 700),
        "Results\n\nOur experiments show strong performance.",
        fontsize=12, fontname="helv",
    )
    path = tmp_path / "source.pdf"
    doc.save(str(path))
    doc.close()
    return str(path)


def test_generate_pdf_preserves_original_pages(sample_pdf):
    result = generate_annotated_pdf(sample_pdf, {}, {}, {})
    doc = fitz.open("pdf", result)
    assert doc.page_count == 2  # 주석/번역/메모가 전부 없으면 원본 페이지 수 그대로
    doc.close()


def test_generate_pdf_bakes_highlight_annotation(sample_pdf):
    annotations = {"page_1": [{"type": "highlight", "text": "self-attention mechanisms", "color": "#eab308"}]}
    result = generate_annotated_pdf(sample_pdf, annotations, {}, {})
    doc = fitz.open("pdf", result)
    page1_annots = list(doc[0].annots())
    assert len(page1_annots) == 1
    assert page1_annots[0].type[1] == "Highlight"
    doc.close()


def test_generate_pdf_bakes_underline_annotation(sample_pdf):
    annotations = {"page_1": [{"type": "underline", "text": "self-attention mechanisms", "color": "#ef4444"}]}
    result = generate_annotated_pdf(sample_pdf, annotations, {}, {})
    doc = fitz.open("pdf", result)
    page1_annots = list(doc[0].annots())
    assert len(page1_annots) == 1
    assert page1_annots[0].type[1] == "Underline"
    doc.close()


def test_generate_pdf_skips_annotation_when_text_not_found(sample_pdf):
    """페이지에 없는 문구를 하이라이트하려 해도 예외 없이 조용히 건너뛰어야 한다."""
    annotations = {"page_1": [{"type": "highlight", "text": "this text does not exist anywhere", "color": "#eab308"}]}
    result = generate_annotated_pdf(sample_pdf, annotations, {}, {})
    doc = fitz.open("pdf", result)
    assert len(list(doc[0].annots())) == 0
    doc.close()


def test_generate_pdf_pairs_original_and_translation_per_page(sample_pdf):
    """뷰어 화면처럼 원문과 번역이 페이지마다 나란히(같은 출력 페이지의 좌/우)
    배치되어야 한다 - 번역을 별도 섹션으로 뒤에 이어붙이는 대신."""
    translations = {
        "1": "트랜스포머 아키텍처는 셀프 어텐션 메커니즘에 의존합니다.",
        "2": "우리의 실험은 강력한 성능을 보여줍니다.",
    }
    result = generate_annotated_pdf(sample_pdf, {}, translations, {})
    doc = fitz.open("pdf", result)
    # 페이지 수는 항상 원본과 1:1로 유지된다(번역용 페이지가 뒤에 추가되지 않음)
    assert doc.page_count == 2

    src = fitz.open(sample_pdf)
    src_page_width = src[0].rect.width
    src.close()
    # 번역 영역은 원문보다 조금 좁은 90% 폭을 사용해야 한다.
    assert doc[0].rect.width == pytest.approx(src_page_width * 1.9, rel=0.01)

    page1_text = doc[0].get_text()
    assert "self-attention mechanisms" in page1_text  # 왼쪽: 원문 그대로(벡터 삽입, 텍스트 추출 가능)
    assert "셀프 어텐션" in page1_text  # 오른쪽: 같은 페이지에 번역이 나란히
    doc.close()


def test_generate_pdf_shrinks_long_translation_to_fit_single_page(sample_pdf):
    """번역이 원본 페이지 한 장에 다 들어가지 않을 만큼 길어도, 페어링(원문
    페이지 수 = 출력 페이지 수)을 깨는 별도 페이지를 추가하는 대신 글자
    크기를 줄여서라도 반드시 한 페이지 안에 담아야 한다."""
    long_translation = "이 문장은 페이지를 넘칠 정도로 아주 길게 반복되는 번역 텍스트입니다. " * 400
    translations = {"1": long_translation}
    result = generate_annotated_pdf(sample_pdf, {}, translations, {})
    doc = fitz.open("pdf", result)
    assert doc.page_count == 2  # 번역이 아무리 길어도 원본 페이지 수 그대로

    page1_text = doc[0].get_text()
    assert "self-attention mechanisms" in page1_text
    assert "아주 길게 반복되는" in page1_text  # 축소되어도 텍스트 자체는 온전히 들어가 있어야 함
    doc.close()


def test_generate_pdf_renders_markdown_bold_without_literal_asterisks(sample_pdf):
    """번역 텍스트의 "**볼드**" 마크다운이 <b> 태그로 변환되어야 하며, 원문
    그대로의 "**" 기호가 출력 텍스트에 남아있으면 안 된다."""
    translations = {"1": "이것은 **매우 중요한** 결과입니다."}
    result = generate_annotated_pdf(sample_pdf, {}, translations, {})
    doc = fitz.open("pdf", result)
    page1_text = doc[0].get_text()
    assert "**" not in page1_text
    assert "매우 중요한" in page1_text
    doc.close()


def test_generate_pdf_renders_latex_formula_as_image_not_raw_text(sample_pdf):
    """번역 텍스트의 LaTeX 수식($...$/$$...$$)은 원문 그대로의 "$", "\\sum"
    같은 기호로 노출되지 말고, 실제 렌더링된 이미지로 삽입되어야 한다."""
    translations = {"1": "손실 함수는 $f(x) = \\sum_{i=1}^n x_i$ 로 정의됩니다."}
    result = generate_annotated_pdf(sample_pdf, {}, translations, {})
    doc = fitz.open("pdf", result)
    page1_text = doc[0].get_text()
    assert "$" not in page1_text
    assert "\\sum" not in page1_text
    assert len(doc[0].get_images()) >= 1  # 수식이 이미지로 삽입됨
    doc.close()


def test_generate_pdf_falls_back_to_plain_text_for_korean_inside_formula(sample_pdf):
    """수식 렌더링용 폰트(matplotlib mathtext)에는 한글 글리프가 없어, 번역
    모델이 실수로 수식 안에 한글을 넣은 경우(예: \\text{여기서 ...}) 그대로
    이미지화하면 네모 박스(tofu)로 깨진다 - 이 경우는 이미지 대신 일반
    텍스트로 안전하게 대체되어야 하며, 예외 없이 내보내기가 끝나야 한다."""
    translations = {"1": "다음이 성립합니다: $\\int f(z) dz \\quad \\left(\\text{여기서 } z \\sim p(z)\\right)$"}
    result = generate_annotated_pdf(sample_pdf, {}, translations, {})
    doc = fitz.open("pdf", result)
    page1_text = doc[0].get_text()
    assert "여기서" in page1_text  # 렌더링 대신 텍스트로라도 내용은 보존되어야 함
    doc.close()


def test_generate_pdf_shows_placeholder_for_page_without_translation(sample_pdf):
    """일부 페이지만 번역이 있는 경우, 번역이 없는 페이지는 페어링이 깨지지
    않도록 안내 문구만 표시하고 페이지 자체는 그대로 유지해야 한다."""
    translations = {"1": "트랜스포머 아키텍처는 셀프 어텐션 메커니즘에 의존합니다."}
    result = generate_annotated_pdf(sample_pdf, {}, translations, {}, ui_locale="ko")
    doc = fitz.open("pdf", result)
    assert doc.page_count == 2
    assert "번역 없음" in doc[1].get_text()
    assert "Results" in doc[1].get_text()  # 왼쪽 원문은 그대로 보여야 함
    doc.close()


def test_generate_pdf_appends_memo_page(sample_pdf):
    memos = {"page_1": [{"content": "이 부분이 핵심입니다.", "sentenceText": "self-attention mechanisms"}]}
    result = generate_annotated_pdf(sample_pdf, {}, {}, memos)
    doc = fitz.open("pdf", result)
    assert doc.page_count > 2

    full_text = "".join(page.get_text() for page in doc)
    assert "이 부분이 핵심입니다" in full_text
    doc.close()


def test_generate_pdf_with_no_memo_content_adds_no_memo_page(sample_pdf):
    """memo content가 비어있으면 메모 섹션 자체를 추가하지 않아야 한다."""
    memos = {"page_1": [{"content": "  ", "sentenceText": "something"}]}
    result = generate_annotated_pdf(sample_pdf, {}, {}, memos)
    doc = fitz.open("pdf", result)
    assert doc.page_count == 2
    doc.close()


def test_generate_pdf_handles_invalid_page_key_gracefully(sample_pdf):
    """존재하지 않는 페이지 번호나 잘못된 키 형식이 들어와도 에러 없이 무시해야 한다."""
    annotations = {
        "page_999": [{"type": "highlight", "text": "anything", "color": "#eab308"}],
        "not-a-page-key": [{"type": "highlight", "text": "anything", "color": "#eab308"}],
    }
    result = generate_annotated_pdf(sample_pdf, annotations, {}, {})
    doc = fitz.open("pdf", result)
    assert doc.page_count == 2
    doc.close()


def test_generate_article_pdf_includes_pairs_annotations_and_memos(tmp_path):
    import fitz
    from PIL import Image
    from services.pdf_export import generate_article_pdf
    article_dir = tmp_path / "article"; assets = article_dir / "assets"; assets.mkdir(parents=True)
    Image.new("RGB", (20, 20), "red").save(assets / "figure.png")
    manifest = {"blocks": [{"id": "block-1", "html": '<h1 data-block-id="block-1">Source title</h1><p>Source body</p><img src="assets/figure.png">', "text": "Source title Source body"}], "units": [{"index": 1, "id": "section-1", "title": "Source title", "block_ids": ["block-1"]}]}
    result = generate_article_pdf(manifest, {"1": "Translated body"}, {"section_1": [{"content": "Memo body", "sentenceText": "Source body"}]}, {"section_1": [{"type": "highlight", "text": "Source body", "color": "#eab308"}]}, str(article_dir))
    pdf = fitz.open(stream=result, filetype="pdf")
    text = "\n".join(page.get_text() for page in pdf)
    assert pdf.page_count >= 3
    assert "Source title" in text
    assert "Translated body" in text
    assert "Source body" in text
    assert "Memo body" in text


def test_non_mathtext_scripts_bypass_matplotlib(monkeypatch):
    import services.pdf_export as pdf_export

    rendered_formulas: list[str] = []

    def fake_render(formula: str, fontsize: float) -> str:
        rendered_formulas.append(formula)
        return f'<img data-formula="{formula}">'

    monkeypatch.setattr(pdf_export, "_render_formula_img_tag", fake_render)

    non_mathtext_cases = [
        ("$\\text{注意} + x$", "注意"),
        ("$\\text{ここで}$", "ここで"),
        ("$\\text{यहाँ}$", "यहाँ"),
        ("$\\text{هنا}$", "هنا"),
        ("$\\text{여기서}$", "여기서"),
    ]
    for expr, expected_text in non_mathtext_cases:
        rendered_formulas.clear()
        html = pdf_export._inline_content_to_html(f"Prefix {expr} suffix", 10.5)
        assert rendered_formulas == [], f"Unexpected mathtext render for {expr}"
        assert expected_text in html
        assert "<img " not in html

    rendered_formulas.clear()
    pure_html = pdf_export._inline_content_to_html("Formula $x^2 + \\alpha$ end", 10.5)
    assert rendered_formulas == ["x^2 + \\alpha"]
    assert '<img data-formula="x^2 + \\alpha">' in pure_html


def test_export_pdf_uses_localized_labels_and_rtl(sample_pdf, monkeypatch):
    htmlbox_calls: list[str] = []
    textbox_calls: list[tuple[tuple, dict]] = []

    orig_insert_htmlbox = fitz.Page.insert_htmlbox
    orig_insert_textbox = fitz.Page.insert_textbox

    def spy_htmlbox(self, rect, buffer, *args, **kwargs):
        htmlbox_calls.append(str(buffer))
        return orig_insert_htmlbox(self, rect, buffer, *args, **kwargs)

    def spy_textbox(self, rect, buffer, *args, **kwargs):
        textbox_calls.append(((rect, buffer, *args), kwargs))
        return orig_insert_textbox(self, rect, buffer, *args, **kwargs)

    monkeypatch.setattr(fitz.Page, "insert_htmlbox", spy_htmlbox)
    monkeypatch.setattr(fitz.Page, "insert_textbox", spy_textbox)

    translations = {"1": "تعتمد بنية المحول على آليات الانتباه الذاتي."}
    memos = {"page_1": [{"content": "Important note", "sentenceText": "self-attention mechanisms"}]}
    result = generate_annotated_pdf(
        sample_pdf, {}, translations, memos, target_lang="ar", ui_locale="en"
    )

    assert any('dir="rtl"' in html for html in htmlbox_calls)
    assert not any(kwargs.get("fontname") == "korea" for _, kwargs in textbox_calls)

    doc = fitz.open("pdf", result)
    assert doc.page_count >= 3
    page2_text = doc[1].get_text()
    assert "(No translation)" in page2_text
    assert "번역 없음" not in page2_text

    memo_text = "\n".join(doc[i].get_text() for i in range(2, doc.page_count))
    assert "Memos" in memo_text
    assert "Page 1" in memo_text
    assert "메모" not in memo_text
    assert "페이지" not in memo_text
    doc.close()


def test_export_pdf_filename_localized(sample_pdf, isolated_dirs, test_client):
    import shutil
    from urllib.parse import unquote

    doc_dir = isolated_dirs["library_dir"] / "export-doc"
    doc_dir.mkdir(parents=True, exist_ok=True)
    pdf_dest = doc_dir / "document.pdf"
    shutil.copyfile(sample_pdf, pdf_dest)
    isolated_dirs["db"].db_save_document("export-doc", "testuser", "paper.pdf", str(pdf_dest), 2, {})

    cases = [
        ("en", "paper_translated_annotated.pdf"),
        ("ja", "paper_翻訳_注釈.pdf"),
        ("zh-Hans", "paper_翻译_批注.pdf"),
        ("ko", "paper_번역_주석.pdf"),
    ]
    for locale, expected_filename in cases:
        resp = test_client.post(
            "/api/library/export-doc/export-pdf",
            json={"annotations": {}, "memos": {}, "ui_locale": locale},
        )
        assert resp.status_code == 200
        disposition = resp.headers["content-disposition"]
        assert "filename*=UTF-8''" in disposition
        encoded = disposition.split("filename*=UTF-8''", 1)[1].split(";", 1)[0].strip()
        decoded = unquote(encoded)
        assert decoded == expected_filename
        if locale != "ko":
            assert "_번역_주석.pdf" not in decoded

    # Omitted ui_locale falls back to user's saved ui_locale via resolve_output_language
    isolated_dirs["db"].db_upsert_language_settings("testuser", "ja", "auto", "ja", "bilingual")
    resp_default = test_client.post(
        "/api/library/export-doc/export-pdf",
        json={"annotations": {}, "memos": {}},
    )
    assert resp_default.status_code == 200
    encoded = resp_default.headers["content-disposition"].split("filename*=UTF-8''", 1)[1].split(";", 1)[0].strip()
    assert unquote(encoded) == "paper_翻訳_注釈.pdf"


def test_generate_article_pdf_localized_and_rtl(tmp_path, monkeypatch):
    from services.pdf_export import generate_article_pdf

    htmlbox_calls: list[str] = []
    text_calls: list[dict] = []
    orig_insert_htmlbox = fitz.Page.insert_htmlbox
    orig_insert_text = fitz.Page.insert_text

    def spy_htmlbox(self, rect, buffer, *args, **kwargs):
        htmlbox_calls.append(str(buffer))
        return orig_insert_htmlbox(self, rect, buffer, *args, **kwargs)

    def spy_text(self, *args, **kwargs):
        text_calls.append(kwargs)
        return orig_insert_text(self, *args, **kwargs)

    monkeypatch.setattr(fitz.Page, "insert_htmlbox", spy_htmlbox)
    monkeypatch.setattr(fitz.Page, "insert_text", spy_text)

    manifest = {
        "blocks": [{"id": "b1", "html": "<p>Source</p>", "text": "Source"}],
        "units": [
            {"index": 1, "id": "s1", "title": "Section One", "block_ids": ["b1"]},
            {"index": 2, "id": "s2", "title": "Section Two", "block_ids": ["b1"]},
        ],
    }
    pdf_bytes = generate_article_pdf(
        manifest,
        {"1": "نص مترجم"},
        {"section_1": [{"content": "Note", "sentenceText": "Source"}]},
        annotations={"section_1": [{"type": "highlight", "text": "Source", "color": "#eab308"}]},
        article_dir=str(tmp_path),
        target_lang="ar",
        ui_locale="ja",
    )
    assert any('dir="rtl"' in html for html in htmlbox_calls)
    assert not any(kwargs.get("fontname") == "korea" for kwargs in text_calls)

    pdf = fitz.open(stream=pdf_bytes, filetype="pdf")
    full_text = "\n".join(page.get_text() for page in pdf)
    assert "翻訳なし" in full_text
    assert "メモ" in full_text
    assert "번역 없음" not in full_text
    pdf.close()


def test_markdown_export_uses_localized_labels(isolated_dirs, monkeypatch):
    import services.translation_job as tj

    monkeypatch.setattr(tj, "LIBRARY_DIR", str(isolated_dirs["library_dir"]))
    isolated_dirs["db"].db_save_document("md-doc", "testuser", "paper.pdf", "/tmp/paper.pdf", 1, {})
    isolated_dirs["library"].save_translation("md-doc", 1, '{"translation": "Translated text", "sentences": []}', "suf")

    expected = {
        "en": ("## Page 1", "> EasyPaper Translation"),
        "ko": ("## 1페이지", "> EasyPaper 번역본"),
        "ja": ("## 1ページ", "> EasyPaper 翻訳版"),
        "zh-Hans": ("## 第 1 页", "> EasyPaper 译文"),
    }
    for locale, (page_heading, subtitle_prefix) in expected.items():
        tj._save_page_md("md-doc", 1, "Translated text", suffix="suf", ui_locale=locale)
        page_md = (isolated_dirs["library_dir"] / "md-doc" / "md" / "page_1_suf.md").read_text(encoding="utf-8")
        assert page_md.startswith(f"{page_heading}\n\nTranslated text")

        tj._build_full_md("md-doc", [{"page_num": 1}], suffix="suf", ui_locale=locale)
        full_md = (isolated_dirs["library_dir"] / "md-doc" / "translation_suf.md").read_text(encoding="utf-8")
        assert subtitle_prefix in full_md
        assert page_heading in full_md
        if locale != "ko":
            assert "페이지" not in full_md
            assert "번역본" not in full_md


@pytest.mark.asyncio
async def test_run_job_passes_resolved_ui_locale_to_md_exports(isolated_dirs, monkeypatch):
    import services.translation_job as tj

    monkeypatch.setattr(tj, "LIBRARY_DIR", str(isolated_dirs["library_dir"]))
    isolated_dirs["db"].db_upsert_language_settings("alice", "ja", "auto", "ja", "bilingual")
    isolated_dirs["db"].db_save_document("job-md-doc", "alice", "paper.pdf", "/tmp/paper.pdf", 1, {"title": "Paper"})

    async def fake_translate_page(*args, **kwargs):
        return "[S0] テスト翻訳である。"

    monkeypatch.setattr(tj, "_translate_page", fake_translate_page)
    monkeypatch.setattr(tj, "_save_job", lambda *args, **kwargs: None)
    monkeypatch.setattr(tj, "get_pdf_path", lambda _sid: None)

    pages = [{"page_num": 1, "text": "Test translation."}]
    job = {
        "session_id": "job-md-doc",
        "status": "running",
        "total_pages": 1,
        "target_pages": [1],
        "completed_pages": [],
        "failed_pages": [],
        "options": {
            "target_lang": "ja",
            "source_lang": "en",
            "style": "academic",
            "ignore_math": False,
            "ignore_table": True,
            "ignore_refs": False,
        },
    }
    # Prevent post-translation research graph / tag LLM side effects
    import services.paper_tags as paper_tags
    import services.knowledge_graph as kg
    async def noop_async(*args, **kwargs):
        return None
    monkeypatch.setattr(paper_tags, "classify_and_store_paper_tags", noop_async)
    monkeypatch.setattr(kg, "sync_document_for_graph", noop_async)
    monkeypatch.setattr(kg, "verify_relations_for_document", noop_async)

    await tj._run_job("job-md-doc", pages, job)

    from services.document_policy import translation_cache_suffix
    suffix = translation_cache_suffix("research", "research_paper", "ja", "academic", False, True, False, "en")
    page_md = (isolated_dirs["library_dir"] / "job-md-doc" / "md" / f"page_1_{suffix}.md").read_text(encoding="utf-8")
    full_md = (isolated_dirs["library_dir"] / "job-md-doc" / f"translation_{suffix}.md").read_text(encoding="utf-8")
    assert page_md.startswith("## 1ページ\n\n")
    assert "> EasyPaper 翻訳版" in full_md
    assert "## 1ページ" in full_md
    assert "페이지" not in full_md
    assert "번역본" not in full_md


def test_export_annotated_pdf_uses_resolved_target_lang_when_omitted(test_client, isolated_dirs, monkeypatch):
    import fitz
    import services.pdf_export as pdf_export
    from services.document_policy import translation_cache_suffix

    doc_dir = isolated_dirs["library_dir"] / "doc-exp-resolved"
    doc_dir.mkdir(parents=True, exist_ok=True)
    pdf_file = doc_dir / "document.pdf"
    doc_pdf = fitz.open()
    page = doc_pdf.new_page()
    page.insert_text((72, 72), "Sample PDF for export.")
    doc_pdf.save(str(pdf_file))
    doc_pdf.close()

    isolated_dirs["db"].db_upsert_language_settings("testuser", "en", "auto", "ja", "bilingual")
    isolated_dirs["db"].db_save_document(
        "doc-exp-resolved", "testuser", "paper.pdf", str(pdf_file), 1, {"title": "Paper"},
        source_language="en", detected_source_language="en", preferred_target_language=None,
    )
    suffix = translation_cache_suffix("research", "research_paper", "ja", "academic", False, True, False)
    isolated_dirs["library"].save_translation(
        "doc-exp-resolved", 1, '{"translation": "日本語のキャッシュ翻訳", "sentences": []}', suffix,
    )

    captured = {}

    def fake_generate(pdf_path, annotations, translations, memos, *, target_lang="en", ui_locale="en"):
        captured["translations"] = dict(translations)
        captured["target_lang"] = target_lang
        captured["ui_locale"] = ui_locale
        return b"%PDF-1.4\n%%EOF"

    monkeypatch.setattr(pdf_export, "generate_annotated_pdf", fake_generate)

    res = test_client.post(
        "/api/library/doc-exp-resolved/export-pdf",
        json={"style": "academic", "ignore_math": False, "ignore_table": True, "ignore_refs": False},
    )
    assert res.status_code == 200
    assert captured["target_lang"] == "ja"
    assert captured["translations"] == {"1": "日本語のキャッシュ翻訳"}


def test_building_the_pdf_does_not_block_other_requests(test_client, isolated_dirs, monkeypatch):
    import asyncio
    import services.pdf_export as pdf_export

    pdf_file = isolated_dirs["library_dir"] / "doc-exp-thread" / "document.pdf"
    pdf_file.parent.mkdir(parents=True, exist_ok=True)
    doc_pdf = fitz.open()
    doc_pdf.new_page()
    doc_pdf.save(str(pdf_file))
    doc_pdf.close()
    isolated_dirs["db"].db_save_document("doc-exp-thread", "testuser", "paper.pdf", str(pdf_file), 1, {"title": "Paper"})

    on_event_loop = []

    def fake_generate(*_args, **_kwargs):
        try:
            asyncio.get_running_loop()
            on_event_loop.append(True)
        except RuntimeError:
            on_event_loop.append(False)
        return b"%PDF-1.4\n%%EOF"

    monkeypatch.setattr(pdf_export, "generate_annotated_pdf", fake_generate)
    assert test_client.post("/api/library/doc-exp-thread/export-pdf", json={}).status_code == 200
    assert on_event_loop == [False]
