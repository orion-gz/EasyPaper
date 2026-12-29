"""Tests for Track 2 Task 4: Obsidian Markdown & Vault ZIP Export."""

from __future__ import annotations

import io
import json
import zipfile

import fitz
import httpx
import pytest
import yaml

from services.bibtex import parse_bibtex


def _make_pdf_bytes(text: str = "Attention Is All You Need.") -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _seed_doc(
    isolated_dirs,
    doc_id: str,
    username: str,
    title: str,
    *,
    bib: dict | None = None,
    extra_meta: dict | None = None,
    document_mode: str = "research",
    processing_policy: str = "inherit",
    folder_id: str | None = None,
    deleted: bool = False,
) -> dict:
    db = isolated_dirs["db"]
    pdf_path = isolated_dirs["library_dir"] / doc_id / "document.pdf"
    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    pdf_path.write_bytes(_make_pdf_bytes(title))
    meta: dict = {"title": title}
    if bib is not None:
        meta["bibliography"] = bib
    if extra_meta:
        meta.update(extra_meta)
    doc = db.db_save_document(
        doc_id,
        username,
        f"{doc_id}.pdf",
        str(pdf_path),
        2,
        meta,
        document_mode=document_mode,
        document_type="research_paper" if document_mode == "research" else "other",
        classification_status="confirmed",
    )
    if processing_policy != "inherit":
        db.db_update_processing_policy(doc_id, processing_policy)
    if folder_id is not None:
        db.db_move_documents_to_folder([doc_id], username, folder_id)
    if deleted:
        db.db_soft_delete_document(doc_id)
    return doc


def _split_frontmatter(md: str) -> tuple[dict, str]:
    assert md.startswith("---\n"), f"Expected YAML frontmatter, got:\n{md[:200]}"
    end_idx = md.find("\n---\n", 4)
    assert end_idx != -1, "Unterminated YAML frontmatter"
    raw_yaml = md[4:end_idx]
    parsed = yaml.safe_load(raw_yaml)
    assert isinstance(parsed, dict)
    return parsed, md[end_idx + 5 :]


def test_render_paper_markdown_frontmatter_tags_callouts_notes_and_wikilinks():
    from services.obsidian_export import compute_vault_filenames, render_paper_markdown

    tricky_title = 'BERT: "Pre-training" #1\nDeep Bidirectional Transformers'
    tricky_venue = 'Proceedings of NAACL: "HLT" #2019'

    doc_main = {
        "id": "doc-bert",
        "filename": "bert.pdf",
        "created_at": "2026-12-20T10:00:00+00:00",
        "metadata": {
            "title": tricky_title,
            "categories": ["NLP", "Transformer", "Deep Learning"],
            "user_tags": ["Reading List", "nlp", "#Transformer", "2024"],
            "bibliography": {
                "citekey": "devlin2019bert",
                "entry_type": "inproceedings",
                "title": tricky_title,
                "authors": ["Jacob Devlin", 'Ming-Wei "MW" Chang'],
                "year": 2019,
                "venue": tricky_venue,
                "doi": "10.18653/v1/N19-1423",
                "arxiv_id": "1810.04805",
                "url": "https://arxiv.org/abs/1810.04805",
            },
            "external_notes": [
                {
                    "id": "note-z1",
                    "source": "zotero",
                    "title": "Zotero Reading Summary",
                    "content_md": "- Masked LM enables bidirectional conditioning.\n- Next sentence prediction.",
                    "zotero_key": "ZNOTE1",
                    "updated_at": "2026-12-20T12:00:00+00:00",
                },
                {
                    "id": "note-m1",
                    "source": "manual",
                    "title": "",
                    "content_md": "Compare fine-tuning learning rates on small benchmarks.",
                    "zotero_key": None,
                    "updated_at": "2026-12-20T13:00:00+00:00",
                },
            ],
        },
    }
    doc_target_1 = {
        "id": "doc-attn-1",
        "filename": "attn1.pdf",
        "metadata": {
            "title": "Attention Is All You Need",
            "bibliography": {
                "citekey": "vaswani2017attention",
                "title": "Attention Is All You Need",
            },
        },
    }
    doc_target_2 = {
        "id": "doc-attn-2",
        "filename": "attn2.pdf",
        "metadata": {
            "title": "Attention Revisited | Extended Edition",
            "bibliography": {
                "citekey": "vaswani2017attention",
                "title": "Attention Revisited | Extended Edition",
            },
        },
    }

    filename_map = compute_vault_filenames([doc_main, doc_target_1, doc_target_2])
    assert filename_map["doc-bert"] == "devlin2019bert.md"
    assert filename_map["doc-attn-1"] != filename_map["doc-attn-2"]
    assert filename_map["doc-attn-1"].endswith(".md")
    assert filename_map["doc-attn-2"].endswith(".md")

    briefing = {
        "schema_version": 3,
        "headline": "Introduces bidirectional masked language model pre-training.",
        "sections": [
            {
                "id": "core_contribution",
                "title": "Core Contribution",
                "kind": "prose",
                "content": "Jointly conditions on both left and right context in all layers.",
                "items": [],
            },
            {
                "id": "key_findings",
                "title": "Key Findings",
                "kind": "list",
                "content": "",
                "items": [
                    "Sets SOTA on 11 NLP benchmarks.",
                    {"title": "Ablation", "detail": "Removing NSP hurts QNLI and MNLI."},
                ],
            },
        ],
    }

    annotations = {
        "page_2": [
            {
                "id": "a2",
                "type": "underline",
                "text": "BERT alleviates the unidirectionality constraint.",
                "color": "#ef4444",
            }
        ],
        "page_1": [
            {
                "id": "a1",
                "type": "highlight",
                "text": "We introduce a new language representation model called BERT.\nLine two of highlight.",
                "color": "#fef08a",
            }
        ],
    }
    memos = {
        "page_3": [
            {
                "id": "m1",
                "sentenceText": "We mask 15% of all WordPiece tokens in each sequence at random.",
                "content": "80% [MASK], 10% random token, 10% unchanged.",
            }
        ]
    }
    concepts = ["Masked Language Modeling", "Self-Attention", "Masked Language Modeling"]
    linked_docs = [
        {**doc_target_1, "relation": "cites"},
        {**doc_target_2, "relation": "user_link", "reason": "Follow-up analysis"},
    ]

    filename, md = render_paper_markdown(
        doc_main,
        annotations=annotations,
        memos=memos,
        briefing=briefing,
        concepts=concepts,
        linked_docs=linked_docs,
        filename_map=filename_map,
        include_translation=True,
        translations={
            2: json.dumps({"translation": "2페이지 번역 본문", "sentences": []}),
            1: "1페이지 레거시 평문 번역",
        },
        ui_locale="en",
    )

    assert filename == "devlin2019bert.md"
    fm, body = _split_frontmatter(md)

    # Lossless YAML round-trip for tricky characters
    assert fm["citekey"] == "devlin2019bert"
    assert fm["title"] == tricky_title
    assert fm["venue"] == tricky_venue
    assert fm["authors"] == ["Jacob Devlin", 'Ming-Wei "MW" Chang']
    assert fm["year"] == 2019
    assert fm["doi"] == "10.18653/v1/N19-1423"
    assert fm["arxiv"] == "1810.04805"
    assert fm["easypaper_id"] == "doc-bert"
    assert tricky_title in fm["aliases"]

    # Combined & deduplicated Obsidian YAML tags (user_tags + categories)
    tags = fm["tags"]
    assert isinstance(tags, list)
    assert all(isinstance(t, str) for t in tags)
    assert all(" " not in t and not t.startswith("#") for t in tags)
    lowered = [t.lower() for t in tags]
    assert len(lowered) == len(set(lowered))
    assert {"reading-list", "nlp", "transformer", "deep-learning", "2024"} <= set(lowered)

    # Sections
    assert "## Overview" in body
    assert "Introduces bidirectional masked language model pre-training." in body
    assert "Sets SOTA on 11 NLP benchmarks." in body
    assert "## Key Concepts" in body
    assert "Masked Language Modeling" in body

    # Highlights as > [!quote] Page N callouts in page order (Page 1 before Page 2)
    assert "## Highlights & Underlines" in body
    idx_p1 = body.index("> [!quote] Page 1")
    idx_p2 = body.index("> [!quote] Page 2")
    assert idx_p1 < idx_p2
    assert "> We introduce a new language representation model called BERT." in body
    assert "> Line two of highlight." in body
    assert "> BERT alleviates the unidirectionality constraint." in body

    # Memos with anchored quotes
    assert "## Memos" in body
    assert "We mask 15% of all WordPiece tokens in each sequence at random." in body
    assert "80% [MASK], 10% random token, 10% unchanged." in body

    # Document Notes from external_notes
    assert "## Document Notes" in body
    assert "Zotero Reading Summary" in body
    assert "Masked LM enables bidirectional conditioning." in body
    assert "Compare fine-tuning learning rates on small benchmarks." in body

    # Wikilinks match pre-computed deduplicated filenames (without .md)
    target_1_stem = filename_map["doc-attn-1"][:-3]
    target_2_stem = filename_map["doc-attn-2"][:-3]
    assert "## Related Papers" in body
    assert f"[[{target_1_stem}|Attention Is All You Need]]" in body
    assert f"[[{target_2_stem}|" in body
    assert "Attention Revisited" in body

    # Translations in page order (Page 1 before Page 2), JSON wrapper unwrapped
    assert "## Translation" in body
    assert body.index("1페이지 레거시 평문 번역") < body.index("2페이지 번역 본문")

    # When include_translation=False, Translation section is omitted even if translations dict is supplied
    _, md_no_trans = render_paper_markdown(
        doc_main,
        annotations={},
        memos={},
        briefing=None,
        concepts=[],
        linked_docs=[],
        filename_map=filename_map,
        include_translation=False,
        translations={1: "Should not appear"},
        ui_locale="en",
    )
    assert "## Translation" not in md_no_trans
    assert "Should not appear" not in md_no_trans


def test_obsidian_zip_preserves_folders_dedupes_filenames_and_bundles_bibtex(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("f-root", "testuser", "Research", None, "#64748b")
    db.db_create_folder("f-child", "testuser", "Transformers", "f-root", "#64748b")

    # Two papers with the SAME citekey to verify collision-free filenames + exact wikilinks
    _seed_doc(
        isolated_dirs,
        "doc-1",
        "testuser",
        "Attention Is All You Need",
        bib={
            "citekey": "vaswani2017attention",
            "entry_type": "inproceedings",
            "title": "Attention Is All You Need",
            "authors": ["Ashish Vaswani", "Noam Shazeer"],
            "year": 2017,
            "venue": "NeurIPS",
            "doi": "10.48550/arXiv.1706.03762",
        },
        extra_meta={"user_tags": ["Transformer"], "categories": ["NLP"]},
        folder_id="f-child",
    )
    _seed_doc(
        isolated_dirs,
        "doc-2",
        "testuser",
        "Attention Variants Follow-up",
        bib={
            "citekey": "vaswani2017attention",
            "entry_type": "article",
            "title": "Attention Variants Follow-up",
            "authors": ["Ashish Vaswani"],
            "year": 2018,
            "venue": "JMLR",
        },
        folder_id="f-root",
    )
    _seed_doc(
        isolated_dirs,
        "doc-3",
        "testuser",
        "Unfiled Baseline Paper",
        bib={
            "citekey": "smith2020baseline",
            "entry_type": "misc",
            "title": "Unfiled Baseline Paper",
            "authors": ["Jane Smith"],
            "year": 2020,
        },
    )

    # Link doc-1 <-> doc-2 (citation) and doc-3 -> doc-2 (user_link)
    db.db_upsert_paper_edge("doc-1", "doc-2", "citation", {"ref_num": "1"})
    db.db_upsert_paper_edge("doc-3", "doc-2", "user_link", {"relation": "extends"})
    db.db_put_annotations(
        "doc-1",
        {"page_1": [{"id": "h1", "type": "highlight", "text": "Self-attention layers", "color": "#fef08a"}]},
    )
    db.db_put_memos(
        "doc-1",
        {"page_1": [{"id": "m1", "sentenceText": "Self-attention layers", "content": "O(n^2) complexity"}]},
    )

    # 1. ZIP via API preserving nested folders + bundling references.bib
    res = test_client.post(
        "/api/library/export-obsidian",
        json={
            "scope": "all",
            "preserve_folders": True,
            "include_bibtex": True,
            "include_translation": False,
            "ui_locale": "en",
        },
    )
    assert res.status_code == 200, res.text
    assert res.headers["content-type"].startswith("application/zip")

    with zipfile.ZipFile(io.BytesIO(res.content), "r") as zf:
        names = set(zf.namelist())
        assert "references.bib" in names
        bib_entries = parse_bibtex(zf.read("references.bib").decode("utf-8"))
        assert len(bib_entries) == 3
        assert len({e["citekey"] for e in bib_entries}) == 3

        md_names = sorted(n for n in names if n.endswith(".md"))
        assert len(md_names) == 3

        # Nested folder hierarchy Research/Transformers/... and Research/... and root
        doc_contents: dict[str, tuple[str, dict, str]] = {}
        for path in md_names:
            text = zf.read(path).decode("utf-8")
            fm, body = _split_frontmatter(text)
            doc_contents[fm["easypaper_id"]] = (path, fm, body)

        path_1, _, body_1 = doc_contents["doc-1"]
        path_2, _, body_2 = doc_contents["doc-2"]
        path_3, _, body_3 = doc_contents["doc-3"]

        assert path_1.startswith("Research/Transformers/")
        assert path_2.startswith("Research/") and not path_2.startswith("Research/Transformers/")
        assert "/" not in path_3

        stem_1 = path_1.rsplit("/", 1)[-1][:-3]
        stem_2 = path_2.rsplit("/", 1)[-1][:-3]
        assert stem_1 != stem_2

        # Wikilinks match the EXACT deduplicated filenames across nested folders
        assert f"[[{stem_2}|Attention Variants Follow-up]]" in body_1
        assert f"[[{stem_1}|Attention Is All You Need]]" in body_2
        assert f"[[{stem_2}|Attention Variants Follow-up]]" in body_3

    # 2. Flat ZIP without references.bib
    flat_res = test_client.post(
        "/api/library/export-obsidian",
        json={
            "folder_id": "f-root",
            "scope": "folder",
            "preserve_folders": False,
            "include_bibtex": False,
            "ui_locale": "en",
        },
    )
    assert flat_res.status_code == 200, flat_res.text
    with zipfile.ZipFile(io.BytesIO(flat_res.content), "r") as zf:
        names = set(zf.namelist())
        assert "references.bib" not in names
        assert len(names) == 2
        assert all("/" not in n and n.endswith(".md") for n in names)

    # 3. Localized headings across all 4 locales (en / ko / ja / zh-Hans)
    expected_headings = {
        "en": ("## Highlights & Underlines", "## Memos", "## Related Papers"),
        "ko": ("## 하이라이트 및 밑줄", "## 메모", "## 관련 논문"),
        "ja": ("## ハイライト・下線", "## メモ", "## 関連論文"),
        "zh-Hans": ("## 高亮与下划线", "## 笔记", "## 相关论文"),
    }
    for locale, (h_hl, h_memo, h_rel) in expected_headings.items():
        loc_res = test_client.post(
            "/api/library/doc-1/export-obsidian",
            json={"include_translation": False, "ui_locale": locale},
        )
        assert loc_res.status_code == 200, loc_res.text
        text = loc_res.text
        assert h_hl in text, f"Missing {h_hl} for locale {locale}"
        assert h_memo in text, f"Missing {h_memo} for locale {locale}"
        assert h_rel in text, f"Missing {h_rel} for locale {locale}"


def test_obsidian_export_works_for_local_only_docs_with_zero_network(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    from services.library import save_page_insight

    _seed_doc(
        isolated_dirs,
        "doc-local",
        "testuser",
        "Confidential Local Manuscript",
        bib={
            "citekey": "local2026confidential",
            "entry_type": "misc",
            "title": "Confidential Local Manuscript",
            "authors": ["Private Researcher"],
            "year": 2026,
        },
        extra_meta={
            "user_tags": ["Confidential", "Draft"],
            "categories": ["Security"],
            "external_notes": [
                {
                    "id": "ext-1",
                    "source": "manual",
                    "title": "Internal Review",
                    "content_md": "Keep strictly offline.",
                }
            ],
        },
        processing_policy="local_only",
    )

    save_page_insight(
        "doc-local",
        0,
        "adaptive_briefing_v3",
        json.dumps(
            {
                "schema_version": 3,
                "headline": "Local-only security evaluation.",
                "sections": [
                    {"id": "summary", "title": "Summary", "kind": "prose", "content": "No data leaves device.", "items": []}
                ],
            },
            ensure_ascii=False,
        ),
        suffix="adaptive-briefing-v4:en:en:research_paper",
    )
    cid = db.db_upsert_concept("Zero-Trust", "zero-trust", "method")
    db.db_link_paper_concept("doc-local", cid)
    db.db_put_annotations(
        "doc-local",
        {"page_1": [{"id": "a1", "type": "highlight", "text": "Offline invariant holds.", "color": "#fef08a"}]},
    )
    db.db_put_memos(
        "doc-local",
        {"page_1": [{"id": "m1", "sentenceText": "Offline invariant holds.", "content": "Verified locally."}]},
    )
    db.db_save_translation(
        "doc-local",
        1,
        json.dumps({"translation": "오프라인 불변 조건이 유지됩니다.", "sentences": []}),
        suffix="ko",
    )
    db.db_save_translation("doc-local", 2, "두 번째 페이지 레거시 평문 번역", suffix="ko")

    def forbid_network(*_args, **_kwargs):
        raise AssertionError("Outbound network call is strictly forbidden during Obsidian export")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", forbid_network)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", forbid_network)
    monkeypatch.setattr("urllib.request.urlopen", forbid_network)
    monkeypatch.setattr("services.reference_linker.resolve_paper_metadata", forbid_network)
    monkeypatch.setattr("services.web_import.fetch_url", forbid_network)

    # Single-doc .md export
    md_res = test_client.post(
        "/api/library/doc-local/export-obsidian",
        json={"include_translation": True, "ui_locale": "en"},
    )
    assert md_res.status_code == 200, md_res.text
    assert md_res.headers["content-type"].startswith("text/markdown")
    assert "local2026confidential.md" in md_res.headers["content-disposition"]

    fm, body = _split_frontmatter(md_res.text)
    assert fm["citekey"] == "local2026confidential"
    assert set(t.lower() for t in fm["tags"]) == {"confidential", "draft", "security"}
    assert "Local-only security evaluation." in body
    assert "Zero-Trust" in body
    assert "Offline invariant holds." in body
    assert "Verified locally." in body
    assert "Keep strictly offline." in body
    assert "오프라인 불변 조건이 유지됩니다." in body
    assert "두 번째 페이지 레거시 평문 번역" in body

    # Multi-doc .zip export
    zip_res = test_client.post(
        "/api/library/export-obsidian",
        json={
            "doc_ids": ["doc-local"],
            "scope": "selected",
            "preserve_folders": True,
            "include_bibtex": True,
            "include_translation": True,
            "ui_locale": "en",
        },
    )
    assert zip_res.status_code == 200, zip_res.text
    with zipfile.ZipFile(io.BytesIO(zip_res.content), "r") as zf:
        assert "local2026confidential.md" in zf.namelist()
        assert "references.bib" in zf.namelist()
        exported_md = zf.read("local2026confidential.md").decode("utf-8")
        assert "오프라인 불변 조건이 유지됩니다." in exported_md


def test_sanitize_filename_zip_path_hygiene_and_cyclic_folders(isolated_dirs):
    from services.obsidian_export import export_obsidian_zip, sanitize_obsidian_filename

    # Filename sanitization
    cleaned = sanitize_obsidian_filename('  ../../bad:name*with?"<>|[#]^\\chars\x00\n  ')
    for forbidden in ("/", "\\", ":", "*", "?", '"', "<", ">", "|", "[", "]", "#", "^", "\x00", "\n", ".."):
        assert forbidden not in cleaned
    assert sanitize_obsidian_filename("   ...   ") == "untitled"
    assert sanitize_obsidian_filename("CON").upper() != "CON"

    # Malicious folder names + cyclic parent_id in SQLite
    db = isolated_dirs["db"]
    db.db_create_folder("f-evil", "testuser", "../../etc/passwd\x00", None, "#64748b")
    db.db_create_folder("f-cyc-a", "testuser", "CycleA", None, "#64748b")
    db.db_create_folder("f-cyc-b", "testuser", "CycleB", "f-cyc-a", "#64748b")
    db.db_update_folder("f-cyc-a", "testuser", parent_id="f-cyc-b")

    _seed_doc(isolated_dirs, "doc-evil", "testuser", "Evil Folder Paper", folder_id="f-evil")
    _seed_doc(isolated_dirs, "doc-cyc", "testuser", "Cyclic Folder Paper", folder_id="f-cyc-a")

    zip_bytes = export_obsidian_zip(
        "testuser",
        ["doc-evil", "doc-cyc"],
        preserve_folders=True,
        include_bibtex=True,
    )
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        names = zf.namelist()
        assert len([n for n in names if n.endswith(".md")]) == 2
        for member in names:
            assert not member.startswith("/")
            assert "\\" not in member
            assert "\x00" not in member
            assert ".." not in member.split("/")


def test_obsidian_export_ownership_validation_and_edge_filtering(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("f-foreign", "otheruser", "Secret", None, "#64748b")
    db.db_upsert_language_settings("testuser", "ko", "auto", "ko", "bilingual")

    _seed_doc(isolated_dirs, "doc-own", "testuser", "My Own Paper", bib={"citekey": "own2026paper", "title": "My Own Paper"})
    _seed_doc(isolated_dirs, "doc-dismissed", "testuser", "Dismissed Link Paper", bib={"citekey": "dismissed2026", "title": "Dismissed Link Paper"})
    _seed_doc(isolated_dirs, "doc-unrelated", "testuser", "Unrelated Verified Paper", bib={"citekey": "unrelated2026", "title": "Unrelated Verified Paper"})
    _seed_doc(isolated_dirs, "doc-verified", "testuser", "Verified Related Paper", bib={"citekey": "verified2026", "title": "Verified Related Paper"})
    _seed_doc(isolated_dirs, "doc-trashed", "testuser", "Trashed Paper", bib={"citekey": "trashed2026", "title": "Trashed Paper"}, deleted=True)
    _seed_doc(isolated_dirs, "doc-foreign", "otheruser", "Foreign Secret Paper", bib={"citekey": "foreign2026", "title": "Foreign Secret Paper"}, folder_id="f-foreign")

    # Seed edges: foreign, dismissed, verified axis=none, verified axis=domain, trashed
    db.db_upsert_paper_edge("doc-own", "doc-foreign", "citation", {})
    db.db_upsert_paper_edge("doc-own", "doc-dismissed", "dismissed_link", {"dismissed": True})
    db.db_upsert_paper_edge("doc-own", "doc-dismissed", "verified_relation", {"axis": "domain", "same_domain": True})
    db.db_upsert_paper_edge("doc-own", "doc-unrelated", "verified_relation", {"axis": "none", "same_domain": False, "same_method": False})
    db.db_upsert_paper_edge("doc-own", "doc-verified", "verified_relation", {"axis": "method", "same_method": True, "relation": "extends"})
    db.db_upsert_paper_edge("doc-own", "doc-trashed", "citation", {})

    # Single-doc export defaults ui_locale from user settings ("ko") and filters edges strictly
    res = test_client.post("/api/library/doc-own/export-obsidian", json={})
    assert res.status_code == 200, res.text
    assert "## 관련 논문" in res.text
    assert "[[verified2026|Verified Related Paper]]" in res.text
    assert "foreign2026" not in res.text
    assert "Foreign Secret Paper" not in res.text
    assert "dismissed2026" not in res.text
    assert "unrelated2026" not in res.text
    assert "trashed2026" not in res.text

    # Ownership 404 checks
    assert test_client.post("/api/library/doc-foreign/export-obsidian", json={}).status_code == 404
    assert test_client.post(
        "/api/library/export-obsidian",
        json={"doc_ids": ["doc-own", "doc-foreign"], "scope": "selected"},
    ).status_code == 404
    assert test_client.post(
        "/api/library/export-obsidian",
        json={"folder_id": "f-foreign", "scope": "folder"},
    ).status_code == 404

    # Scope validation 400 checks
    assert test_client.post("/api/library/export-obsidian", json={"scope": "folder"}).status_code == 400
    assert test_client.post("/api/library/export-obsidian", json={"scope": "selected"}).status_code == 400
    assert test_client.post("/api/library/export-obsidian", json={"scope": "selected", "doc_ids": []}).status_code == 400
    assert test_client.post("/api/library/export-obsidian", json={"scope": "invalid_scope"}).status_code == 400


def test_obsidian_frontmatter_respects_metadata_read_flag(test_client, isolated_dirs):
    _seed_doc(
        isolated_dirs,
        "doc-read",
        "testuser",
        "Completed Paper",
        bib={"citekey": "done2026paper", "title": "Completed Paper"},
        extra_meta={"read": True},
    )
    _seed_doc(
        isolated_dirs,
        "doc-unread",
        "testuser",
        "Unread Paper",
        bib={"citekey": "todo2026paper", "title": "Unread Paper"},
        extra_meta={"read": False},
    )

    read_res = test_client.post("/api/library/doc-read/export-obsidian", json={"ui_locale": "en"})
    assert read_res.status_code == 200, read_res.text
    fm_read, _ = _split_frontmatter(read_res.text)
    assert fm_read["read"] is True
    assert fm_read["status"] == "read"

    unread_res = test_client.post("/api/library/doc-unread/export-obsidian", json={"ui_locale": "en"})
    assert unread_res.status_code == 200, unread_res.text
    fm_unread, _ = _split_frontmatter(unread_res.text)
    assert fm_unread["read"] is False
    assert fm_unread["status"] == "unread"


def test_obsidian_linked_docs_chunks_edges_and_scopes_to_targets(isolated_dirs, monkeypatch):
    from services import obsidian_export

    db = isolated_dirs["db"]
    # Build 550 owned docs (>499 so unchunked `doc_ids + doc_ids` exceeds 999 SQLite variables)
    owned_by_id: dict[str, dict] = {}
    for idx in range(550):
        did = f"doc-{idx}"
        owned_by_id[did] = {
            "id": did,
            "username": "testuser",
            "filename": f"{did}.pdf",
            "metadata": {"title": f"Paper {idx}", "bibliography": {"citekey": f"p{idx}", "title": f"Paper {idx}"}},
        }

    # Insert edges spanning across chunk boundaries (0->549, 450->451) + dismissed + foreign
    db.db_upsert_paper_edge("doc-0", "doc-549", "citation", {"ref_num": "1"})
    db.db_upsert_paper_edge("doc-450", "doc-451", "user_link", {"relation": "extends"})
    db.db_upsert_paper_edge("doc-0", "doc-1", "citation", {})
    db.db_upsert_paper_edge("doc-0", "doc-1", "dismissed_link", {"dismissed": True})
    db.db_upsert_paper_edge("doc-0", "foreign-999", "citation", {})

    # Enforce strict <=999 bind parameter cap on every SQLite execute call
    orig_get_db = db.get_db
    observed_param_counts: list[int] = []

    class _CheckingConn:
        def __init__(self, inner):
            self._inner = inner

        def execute(self, sql, params=()):
            observed_param_counts.append(len(params))
            if len(params) > 999:
                raise RuntimeError(f"too many SQL variables: {len(params)}")
            return self._inner.execute(sql, params)

        def __getattr__(self, name):
            return getattr(self._inner, name)

        def __enter__(self):
            self._inner.__enter__()
            return self

        def __exit__(self, *args):
            return self._inner.__exit__(*args)

    monkeypatch.setattr(db, "get_db", lambda: _CheckingConn(orig_get_db()))
    monkeypatch.setattr(obsidian_export, "get_db", lambda: _CheckingConn(orig_get_db()))

    # 1. Single-doc target should bind only 2 variables (not 1100!) and still filter foreign/dismissed
    single_map = obsidian_export._build_linked_docs_map(["doc-0"], owned_by_id)
    assert [d["id"] for d in single_map["doc-0"]] == ["doc-549"]
    assert observed_param_counts and max(observed_param_counts) <= 2

    # 2. Full 550-doc target batch should chunk safely under 999 variables and preserve cross-chunk edges
    observed_param_counts.clear()
    full_map = obsidian_export._build_linked_docs_map(list(owned_by_id.keys()), owned_by_id)
    assert observed_param_counts and max(observed_param_counts) <= 999
    assert [d["id"] for d in full_map["doc-0"]] == ["doc-549"]
    assert [d["id"] for d in full_map["doc-549"]] == ["doc-0"]
    assert [d["id"] for d in full_map["doc-450"]] == ["doc-451"]
    assert [d["id"] for d in full_map["doc-451"]] == ["doc-450"]


def test_obsidian_translation_selects_preferred_language_with_modern_cache_suffix(test_client, isolated_dirs):
    from services.document_policy import translation_cache_suffix

    db = isolated_dirs["db"]
    _seed_doc(
        isolated_dirs,
        "doc-multi-trans",
        "testuser",
        "Multilingual Translation Paper",
        bib={"citekey": "multi2026paper", "title": "Multilingual Translation Paper"},
    )
    db.db_update_document_languages("doc-multi-trans", "en", "ja")

    ja_suffix = translation_cache_suffix("research", "research_paper", "ja", "academic", False, False, False, source_lang="en")
    ja_auto_suffix = translation_cache_suffix("research", "research_paper", "ja", "academic", False, False, False, source_lang="auto")
    ko_suffix = translation_cache_suffix("research", "research_paper", "ko", "academic", False, False, False, source_lang="en")
    en_suffix = translation_cache_suffix("research", "research_paper", "en", "academic", False, False, False, source_lang="ja")

    # Save preferred "ja" first with an older timestamp, then "ko" later so ORDER BY saved_at DESC puts "ko" first
    db.db_save_translation("doc-multi-trans", 1, json.dumps({"translation": "日本語の翻訳テキスト"}), suffix=ja_suffix)
    db.db_save_translation("doc-multi-trans", 1, json.dumps({"translation": "한국어 최신 번역 텍스트"}), suffix=ko_suffix)
    db.db_save_translation("doc-multi-trans", 2, json.dumps({"translation": "日本語2ページ自動ソース"}), suffix=ja_auto_suffix)
    db.db_save_translation("doc-multi-trans", 2, json.dumps({"translation": "한국어 2페이지 최신"}), suffix=ko_suffix)
    with db.get_db() as conn:
        conn.execute(
            "UPDATE translations SET saved_at = '2026-01-01T00:00:00+00:00' WHERE doc_id = ? AND suffix IN (?, ?)",
            ("doc-multi-trans", ja_suffix, ja_auto_suffix),
        )
        conn.execute(
            "UPDATE translations SET saved_at = '2026-12-20T00:00:00+00:00' WHERE doc_id = ? AND suffix = ?",
            ("doc-multi-trans", ko_suffix),
        )
        conn.commit()

    res_ja = test_client.post(
        "/api/library/doc-multi-trans/export-obsidian",
        json={"include_translation": True, "ui_locale": "en"},
    )
    assert res_ja.status_code == 200, res_ja.text
    assert "日本語の翻訳テキスト" in res_ja.text
    assert "日本語2ページ自動ソース" in res_ja.text
    assert "한국어 최신 번역 텍스트" not in res_ja.text
    assert "한국어 2페이지 최신" not in res_ja.text

    # Now switch preferred_target_language to "en": srcen_ko must NOT false-match target "en"!
    db.db_update_document_languages("doc-multi-trans", "ja", "en")
    db.db_save_translation("doc-multi-trans", 1, json.dumps({"translation": "English target translation"}), suffix=en_suffix)
    with db.get_db() as conn:
        conn.execute(
            "UPDATE translations SET saved_at = '2025-06-01T00:00:00+00:00' WHERE doc_id = ? AND suffix = ?",
            ("doc-multi-trans", en_suffix),
        )
        conn.commit()

    res_en = test_client.post(
        "/api/library/doc-multi-trans/export-obsidian",
        json={"include_translation": True, "ui_locale": "en"},
    )
    assert res_en.status_code == 200, res_en.text
    assert "English target translation" in res_en.text
    assert "한국어 최신 번역 텍스트" not in res_en.text


def test_obsidian_lab_mode_translation_windows_reserved_dots_unicode_folder_and_citekey_parity(
    test_client, isolated_dirs
):
    """Important #8: Lab Mode _lab_<hex> translation suffix, Windows reserved names with dots,
    Unicode folder RFC 5987 Content-Disposition, and frontmatter/references.bib citekey parity."""
    from urllib.parse import unquote
    from services.document_policy import translation_cache_suffix
    from services.obsidian_export import _sanitize_folder_segment, sanitize_obsidian_filename

    # 1. Windows reserved names with dots must be prefixed with "_"
    assert sanitize_obsidian_filename("CON") == "_CON"
    assert sanitize_obsidian_filename("CON.1") == "_CON.1"
    assert sanitize_obsidian_filename("COM1.txt") == "_COM1.txt"
    assert _sanitize_folder_segment("AUX.2") == "_AUX.2"
    assert _sanitize_folder_segment("NUL.bak") == "_NUL.bak"

    db = isolated_dirs["db"]

    # 2. Lab Mode translation suffix matches preferred target language
    _seed_doc(
        isolated_dirs,
        "doc-lab-trans",
        "testuser",
        "Lab Mode Translation Paper",
        bib={"citekey": "lab2026trans", "title": "Lab Mode Translation Paper"},
    )
    db.db_update_document_languages("doc-lab-trans", "en", "ko")
    ko_lab_suffix = (
        translation_cache_suffix("research", "research_paper", "ko", "academic", True, True, True, source_lang="en")
        + "_lab_deadbeef01"
    )
    ja_lab_suffix = (
        translation_cache_suffix("research", "research_paper", "ja", "academic", True, True, True, source_lang="en")
        + "_lab_cafebabe02"
    )
    db.db_save_translation("doc-lab-trans", 1, json.dumps({"translation": "한국어 랩 모드 번역"}), suffix=ko_lab_suffix)
    db.db_save_translation("doc-lab-trans", 1, json.dumps({"translation": "日本語ラボ翻訳"}), suffix=ja_lab_suffix)
    with db.get_db() as conn:
        conn.execute(
            "UPDATE translations SET saved_at = '2026-01-01T00:00:00+00:00' WHERE doc_id = ? AND suffix = ?",
            ("doc-lab-trans", ko_lab_suffix),
        )
        conn.execute(
            "UPDATE translations SET saved_at = '2026-12-20T00:00:00+00:00' WHERE doc_id = ? AND suffix = ?",
            ("doc-lab-trans", ja_lab_suffix),
        )
        conn.commit()

    lab_res = test_client.post(
        "/api/library/doc-lab-trans/export-obsidian",
        json={"include_translation": True, "ui_locale": "en"},
    )
    assert lab_res.status_code == 200, lab_res.text
    assert "한국어 랩 모드 번역" in lab_res.text
    assert "日本語ラボ翻訳" not in lab_res.text

    # 3. Unicode folder download name + colliding citekey frontmatter/references.bib parity
    db.db_create_folder("folder-kr", "testuser", "딥러닝 논문", None, "#3b82f6")
    _seed_doc(
        isolated_dirs,
        "doc-col-1",
        "testuser",
        "Colliding Paper Alpha",
        bib={
            "citekey": "smith2024paper",
            "citekey_locked": True,
            "entry_type": "article",
            "title": "Colliding Paper Alpha",
            "authors": ["John Smith"],
            "year": 2024,
        },
        folder_id="folder-kr",
    )
    _seed_doc(
        isolated_dirs,
        "doc-col-2",
        "testuser",
        "Colliding Paper Beta",
        bib={
            "citekey": "smith2024paper",
            "citekey_locked": True,
            "entry_type": "article",
            "title": "Colliding Paper Beta",
            "authors": ["John Smith"],
            "year": 2024,
        },
        folder_id="folder-kr",
    )

    zip_res = test_client.post(
        "/api/library/export-obsidian",
        json={"scope": "folder", "folder_id": "folder-kr", "include_bibtex": True, "ui_locale": "en"},
    )
    assert zip_res.status_code == 200, zip_res.text
    cd = zip_res.headers["content-disposition"]
    assert 'filename="easypaper-obsidian-vault.zip"' in cd
    assert "filename*=UTF-8''" in cd
    utf8_name = unquote(cd.split("filename*=UTF-8''", 1)[1].split(";", 1)[0].strip())
    assert utf8_name == "딥러닝 논문.zip"

    with zipfile.ZipFile(io.BytesIO(zip_res.content), "r") as zf:
        bib_entries = parse_bibtex(zf.read("references.bib").decode("utf-8"))
        bib_keys = {e["title"]: e["citekey"] for e in bib_entries}
        assert len(set(bib_keys.values())) == 2

        md_keys: dict[str, str] = {}
        for name in zf.namelist():
            if not name.endswith(".md"):
                continue
            text = zf.read(name).decode("utf-8")
            fm_block = text.split("---", 2)[1]
            fm = yaml.safe_load(fm_block)
            md_keys[fm["title"]] = fm["citekey"]

        assert md_keys == bib_keys



def test_briefing_export_keeps_the_guide_and_the_review_questions():
    from services.obsidian_export import _render_briefing_lines
    lines = _render_briefing_lines({"schema_version": 3, "headline": "Fast radiance fields", "sections": [
        {"id": "reading_path", "title": "Reading path", "kind": "bullets",
         "items": [{"title": "Figure 2", "pages": "4", "focus": "the pipeline"}]},
        {"id": "review", "title": "Review", "kind": "quiz",
         "items": [{"question": "Why is it fast?", "answer": "Tiles [p.6]"}]},
    ]})
    assert "- **Figure 2**: the pipeline" in lines
    assert "- **Why is it fast?**: Tiles [p.6]" in lines
