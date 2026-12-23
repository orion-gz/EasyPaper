"""API tests for Track 2 Task 3: Bibliography, Identifier Import,
Citation Import/Export, Related References BibTeX Export, and Pending PDFs."""

from __future__ import annotations

import io
import json
import stat
import zipfile
from unittest.mock import AsyncMock

import fitz
import httpx
import pytest

from services.bibtex import parse_bibtex
from services.web_import import FetchResult, MAX_PDF_BYTES, WebImportError


def _make_pdf_bytes(text: str = "Attention Is All You Need. Transformers for sequence transduction.") -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _build_zip(entries: list[tuple[str | zipfile.ZipInfo, bytes]]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name_or_info, payload in entries:
            zf.writestr(name_or_info, payload)
    return buf.getvalue()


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
        1,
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


def test_citation_export_single_multi_folder_and_all(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("folder-root", "testuser", "Transformers", None, "#64748b")
    db.db_create_folder("folder-child", "testuser", "Attention", "folder-root", "#64748b")
    db.db_create_folder("folder-foreign", "otheruser", "Other", None, "#64748b")

    _seed_doc(
        isolated_dirs,
        "doc-1",
        "testuser",
        "Attention Is All You Need",
        bib={
            "citekey": "vaswani2017attention",
            "citekey_locked": True,
            "entry_type": "inproceedings",
            "title": "Attention Is All You Need",
            "authors": ["Ashish Vaswani", "Noam Shazeer"],
            "year": 2017,
            "venue": "NeurIPS",
            "booktitle": "NeurIPS",
            "pages": "5998-6008",
            "doi": "10.48550/arXiv.1706.03762",
            "arxiv_id": "1706.03762",
            "url": "https://arxiv.org/abs/1706.03762",
        },
        extra_meta={"user_tags": ["Transformer", "NLP"]},
        folder_id="folder-root",
    )
    _seed_doc(
        isolated_dirs,
        "doc-2",
        "testuser",
        "Deep Residual Learning for Image Recognition",
        bib={
            "citekey": "he2016deep",
            "citekey_locked": False,
            "entry_type": "inproceedings",
            "title": "Deep Residual Learning for Image Recognition",
            "authors": ["Kaiming He", "Xiangyu Zhang"],
            "year": 2016,
            "venue": "CVPR",
            "booktitle": "CVPR",
            "doi": "10.1109/CVPR.2016.90",
        },
        folder_id="folder-child",
    )
    _seed_doc(
        isolated_dirs,
        "doc-3",
        "testuser",
        "BERT: Pre-training of Deep Bidirectional Transformers",
        bib={
            "citekey": "devlin2019bert",
            "entry_type": "inproceedings",
            "title": "BERT: Pre-training of Deep Bidirectional Transformers",
            "authors": ["Jacob Devlin"],
            "year": 2019,
            "venue": "NAACL",
            "booktitle": "NAACL",
        },
    )
    _seed_doc(
        isolated_dirs,
        "doc-trashed",
        "testuser",
        "Trashed Paper",
        bib={"citekey": "trashed2020", "title": "Trashed Paper", "year": 2020},
        deleted=True,
    )
    _seed_doc(
        isolated_dirs,
        "doc-foreign",
        "otheruser",
        "Secret Foreign Paper",
        bib={"citekey": "secret2025", "title": "Secret Foreign Paper", "year": 2025},
        folder_id="folder-foreign",
    )

    # 1. Single-doc BibTeX / RIS / CSL-JSON
    bib_res = test_client.get("/api/library/doc-1/citation?format=bibtex")
    assert bib_res.status_code == 200, bib_res.text
    parsed_single = parse_bibtex(bib_res.text)
    assert len(parsed_single) == 1
    assert parsed_single[0]["citekey"] == "vaswani2017attention"
    assert parsed_single[0]["doi"] == "10.48550/arXiv.1706.03762"
    assert parsed_single[0]["tags"] == ["Transformer", "NLP"]

    ris_res = test_client.get("/api/library/doc-1/citation?format=ris")
    assert ris_res.status_code == 200, ris_res.text
    assert "TY  - CONF" in ris_res.text
    assert "AU  - Vaswani, Ashish" in ris_res.text
    assert "DO  - 10.48550/arXiv.1706.03762" in ris_res.text
    assert "ER  -" in ris_res.text

    csl_res = test_client.get("/api/library/doc-1/citation?format=csl-json")
    assert csl_res.status_code == 200, csl_res.text
    csl_items = csl_res.json()
    assert len(csl_items) == 1
    assert csl_items[0]["id"] == "vaswani2017attention"
    assert csl_items[0]["DOI"] == "10.48550/arXiv.1706.03762"
    assert csl_items[0]["issued"] == {"date-parts": [[2017]]}

    # Invalid format returns 400
    assert test_client.get("/api/library/doc-1/citation?format=endnote").status_code == 400

    # 2. Multi-doc export via doc_ids
    multi_res = test_client.post(
        "/api/library/export-citations",
        json={"doc_ids": ["doc-1", "doc-3"], "format": "bibtex"},
    )
    assert multi_res.status_code == 200, multi_res.text
    multi_parsed = parse_bibtex(multi_res.text)
    assert [e["citekey"] for e in multi_parsed] == ["vaswani2017attention", "devlin2019bert"]

    # 3. Folder export includes folder + subfolder, excludes other docs
    folder_res = test_client.post(
        "/api/library/export-citations",
        json={"folder_id": "folder-root", "format": "csl-json"},
    )
    assert folder_res.status_code == 200, folder_res.text
    folder_ids = {item["id"] for item in folder_res.json()}
    assert folder_ids == {"vaswani2017attention", "he2016deep"}

    # 4. Scope=all exports all active owned docs, never trashed or foreign docs
    all_res = test_client.post(
        "/api/library/export-citations",
        json={"scope": "all", "format": "ris"},
    )
    assert all_res.status_code == 200, all_res.text
    assert "vaswani2017attention" in all_res.text
    assert "he2016deep" in all_res.text
    assert "devlin2019bert" in all_res.text
    assert "trashed2020" not in all_res.text
    assert "secret2025" not in all_res.text

    # 5. Strict user isolation
    assert test_client.get("/api/library/doc-foreign/citation?format=bibtex").status_code == 404
    assert test_client.post(
        "/api/library/export-citations",
        json={"doc_ids": ["doc-1", "doc-foreign"], "format": "bibtex"},
    ).status_code == 404
    assert test_client.post(
        "/api/library/export-citations",
        json={"folder_id": "folder-foreign", "format": "bibtex"},
    ).status_code == 404


def test_patch_bibliography_locks_citekey_and_rejects_duplicate(test_client, isolated_dirs, monkeypatch):
    _seed_doc(
        isolated_dirs,
        "doc-a",
        "testuser",
        "Attention Is All You Need",
        bib={
            "citekey": "vaswani2017attention",
            "citekey_locked": False,
            "entry_type": "inproceedings",
            "title": "Attention Is All You Need",
            "authors": ["Ashish Vaswani"],
            "year": 2017,
            "venue": "NeurIPS",
        },
    )
    _seed_doc(
        isolated_dirs,
        "doc-b",
        "testuser",
        "Second Paper",
        bib={
            "citekey": "smith2020second",
            "citekey_locked": False,
            "entry_type": "article",
            "title": "Second Paper",
            "authors": ["Jane Smith"],
            "year": 2020,
        },
    )
    _seed_doc(
        isolated_dirs,
        "doc-other-user",
        "otheruser",
        "Other User Paper",
        bib={"citekey": "shared_across_users", "citekey_locked": True, "title": "Other User Paper"},
    )

    # Editing citekey sets citekey_locked=True and persists structured edits
    patch_res = test_client.patch(
        "/api/library/doc-a/bibliography",
        json={
            "citekey": "my_attention_key",
            "publisher": "Curran Associates",
            "pages": "5998-6008",
            "volume": "30",
        },
    )
    assert patch_res.status_code == 200, patch_res.text
    bib_a = patch_res.json()["bibliography"]
    assert bib_a["citekey"] == "my_attention_key"
    assert bib_a["citekey_locked"] is True
    assert bib_a["publisher"] == "Curran Associates"
    assert bib_a["pages"] == "5998-6008"
    assert bib_a["volume"] == "30"

    # Duplicate citekey on another owned research doc returns 409 citation_citekey_duplicate (case-insensitive)
    dup_res = test_client.patch(
        "/api/library/doc-b/bibliography",
        json={"citekey": "MY_ATTENTION_KEY"},
    )
    assert dup_res.status_code == 409, dup_res.text
    assert dup_res.json()["code"] == "citation_citekey_duplicate"

    # Same citekey owned by a DIFFERENT user is allowed (per-user isolation)
    ok_cross_user = test_client.patch(
        "/api/library/doc-b/bibliography",
        json={"citekey": "shared_across_users"},
    )
    assert ok_cross_user.status_code == 200, ok_cross_user.text
    assert ok_cross_user.json()["bibliography"]["citekey"] == "shared_across_users"
    assert ok_cross_user.json()["bibliography"]["citekey_locked"] is True

    # Foreign doc cannot be patched
    assert test_client.patch(
        "/api/library/doc-other-user/bibliography",
        json={"citekey": "hijack"},
    ).status_code == 404

    # GET /library/{doc_id}/bibliography?refresh=true preserves locked citekey & merged structured fields
    fake_openalex = AsyncMock(
        return_value={
            "title": "Attention Is All You Need",
            "authors": ["Ashish Vaswani", "Noam Shazeer"],
            "year": 2017,
            "venue": "Advances in Neural Information Processing Systems",
            "booktitle": "Advances in Neural Information Processing Systems",
            "journal": None,
            "volume": None,
            "issue": None,
            "pages": None,
            "publisher": None,
            "entry_type": "inproceedings",
            "doi": "10.48550/arXiv.1706.03762",
            "arxiv_id": "1706.03762",
            "url": "https://arxiv.org/abs/1706.03762",
            "citation_count": 135000,
            "source": "openalex",
        }
    )
    monkeypatch.setattr("services.reference_linker.resolve_paper_metadata", fake_openalex)

    refresh_res = test_client.get("/api/library/doc-a/bibliography?refresh=true")
    assert refresh_res.status_code == 200, refresh_res.text
    refreshed = refresh_res.json()
    assert refreshed["citekey"] == "my_attention_key"
    assert refreshed["citekey_locked"] is True
    assert refreshed["citation_count"] == 135000
    assert refreshed["doi"] == "10.48550/arXiv.1706.03762"
    # Existing manual structured fields not supplied by OpenAlex are preserved
    assert refreshed["publisher"] == "Curran Associates"
    assert refreshed["pages"] == "5998-6008"
    assert refreshed["volume"] == "30"


def test_user_tags_and_external_notes_endpoints(test_client, isolated_dirs):
    existing_paper_tags = {
        "schema_version": 2,
        "source": "ai",
        "primary_topics": [{"name": "Machine Learning", "confidence": 0.95}],
        "domains": [{"name": "NLP", "confidence": 0.9}],
        "methods": [],
    }
    existing_categories = ["Machine Learning", "NLP"]
    _seed_doc(
        isolated_dirs,
        "doc-tags",
        "testuser",
        "Tagged Paper",
        extra_meta={
            "paper_tags": existing_paper_tags,
            "categories": existing_categories,
        },
    )
    _seed_doc(isolated_dirs, "doc-foreign", "otheruser", "Foreign Paper")

    tags_res = test_client.put(
        "/api/library/doc-tags/user-tags",
        json={"tags": ["  Reading List ", "reading list", "Transformer", "", "  "]},
    )
    assert tags_res.status_code == 200, tags_res.text
    assert tags_res.json()["user_tags"] == ["Reading List", "Transformer"]

    doc_after_tags = isolated_dirs["db"].db_get_document("doc-tags")
    assert doc_after_tags["metadata"]["user_tags"] == ["Reading List", "Transformer"]
    assert doc_after_tags["metadata"]["paper_tags"] == existing_paper_tags
    assert doc_after_tags["metadata"]["categories"] == existing_categories

    notes_res = test_client.put(
        "/api/library/doc-tags/external-notes",
        json={
            "notes": [
                {
                    "id": "z-note-1",
                    "source": "zotero",
                    "title": "Reading Notes",
                    "content_md": "- Key insight on multi-head attention",
                    "zotero_key": "ZNOTE01",
                },
                {
                    "source": "manual",
                    "title": "",
                    "content_md": "Follow-up experiment idea",
                },
                {"title": "   ", "content_md": ""},
            ]
        },
    )
    assert notes_res.status_code == 200, notes_res.text
    saved_notes = notes_res.json()["external_notes"]
    assert len(saved_notes) == 2
    assert saved_notes[0]["id"] == "z-note-1"
    assert saved_notes[0]["source"] == "zotero"
    assert saved_notes[0]["zotero_key"] == "ZNOTE01"
    assert saved_notes[1]["source"] == "manual"
    assert saved_notes[1]["content_md"] == "Follow-up experiment idea"

    doc_after_notes = isolated_dirs["db"].db_get_document("doc-tags")
    assert doc_after_notes["metadata"]["external_notes"] == saved_notes
    assert doc_after_notes["metadata"]["user_tags"] == ["Reading List", "Transformer"]
    assert doc_after_notes["metadata"]["paper_tags"] == existing_paper_tags
    assert doc_after_notes["metadata"]["categories"] == existing_categories

    # Foreign document isolation
    assert test_client.put("/api/library/doc-foreign/user-tags", json={"tags": ["x"]}).status_code == 404
    assert test_client.put("/api/library/doc-foreign/external-notes", json={"notes": []}).status_code == 404


def test_related_references_bibtex_export_respects_local_only(test_client, isolated_dirs, monkeypatch):
    from services.library import save_page_insight

    _seed_doc(
        isolated_dirs,
        "doc-local",
        "testuser",
        "Local Confidential Survey",
        processing_policy="local_only",
    )
    _seed_doc(
        isolated_dirs,
        "doc-linked",
        "testuser",
        "Attention Is All You Need",
        bib={
            "citekey": "vaswani2017attention",
            "citekey_locked": True,
            "entry_type": "inproceedings",
            "title": "Attention Is All You Need",
            "authors": ["Ashish Vaswani", "Noam Shazeer"],
            "year": 2017,
            "venue": "NeurIPS",
            "booktitle": "NeurIPS",
            "doi": "10.48550/arXiv.1706.03762",
        },
    )
    _seed_doc(isolated_dirs, "doc-foreign", "otheruser", "Foreign Paper")

    # Seed stored reference ranking referencing doc-linked (ref 1) and an unlinked paper (ref 2)
    ranking_payload = {
        "status": "complete",
        "target_lang": "en",
        "top": ["1", "2"],
        "items": {
            "1": {
                "score": 95,
                "rank": 1,
                "relation": "uses",
                "reason": "Core backbone.",
                "concepts": ["Transformer"],
                "text": "A. Vaswani, N. Shazeer. Attention Is All You Need. NeurIPS, 2017.",
            },
            "2": {
                "score": 82,
                "rank": 2,
                "relation": "baseline",
                "reason": "Main baseline.",
                "concepts": ["ResNet"],
                "text": "K. He, X. Zhang. Deep Residual Learning for Image Recognition. CVPR, 2016. doi:10.1109/CVPR.2016.90",
            },
        },
    }
    save_page_insight(
        "doc-local",
        0,
        "reference_ranking",
        json.dumps(ranking_payload, ensure_ascii=False),
        suffix="v1_en",
    )

    # Forbid ANY external HTTP / OpenAlex call
    async def forbid_external(*_args, **_kwargs):
        raise AssertionError("External network / OpenAlex call forbidden for local_only documents")

    monkeypatch.setattr("services.reference_linker.resolve_paper_metadata", forbid_external)
    monkeypatch.setattr("services.reference_linker.resolve_reference", forbid_external)
    monkeypatch.setattr(httpx.AsyncClient, "get", forbid_external)

    res = test_client.get("/api/library/doc-local/related-references/export?format=bibtex")
    assert res.status_code == 200, res.text
    entries = parse_bibtex(res.text)
    assert len(entries) == 2

    by_doi = {e.get("doi"): e for e in entries}
    assert "10.48550/arXiv.1706.03762" in by_doi
    assert by_doi["10.48550/arXiv.1706.03762"]["citekey"] == "vaswani2017attention"
    assert by_doi["10.48550/arXiv.1706.03762"]["authors"] == ["Ashish Vaswani", "Noam Shazeer"]

    # Unlinked reference parsed purely locally with DOI & year & title
    unlinked = next(e for e in entries if e["citekey"] != "vaswani2017attention")
    assert unlinked["doi"] and unlinked["doi"].lower() == "10.1109/cvpr.2016.90"
    assert unlinked["year"] == 2016
    assert "deep residual learning" in unlinked["title"].lower()

    # Ownership check
    assert test_client.get("/api/library/doc-foreign/related-references/export?format=bibtex").status_code == 404


def test_import_identifier_downloads_oa_pdf_or_queues_pending(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    db.db_create_folder("folder-imports", "testuser", "Imports", None, "#64748b")
    db.db_create_folder("folder-other", "otheruser", "Other", None, "#64748b")
    # Verify ingest_pdf_with_bibliography honors Track 1 language & Source-Only mode
    db.db_upsert_language_settings("testuser", "ja", "auto", "ja", "source_only")

    oa_meta = {
        "title": "Attention Is All You Need",
        "authors": ["Ashish Vaswani", "Noam Shazeer"],
        "year": 2017,
        "venue": "NeurIPS",
        "booktitle": "NeurIPS",
        "journal": None,
        "volume": "30",
        "issue": None,
        "pages": "5998-6008",
        "publisher": "Curran Associates",
        "entry_type": "inproceedings",
        "doi": "10.48550/arXiv.1706.03762",
        "arxiv_id": "1706.03762",
        "url": "https://arxiv.org/abs/1706.03762",
        "citation_count": 120000,
        "oa_pdf_url": "https://arxiv.org/pdf/1706.03762.pdf",
        "source": "openalex",
    }
    paywalled_meta = {
        "title": "Closed Access Quantum Study",
        "authors": ["Alice Quantum"],
        "year": 2024,
        "venue": "Nature Physics",
        "journal": "Nature Physics",
        "entry_type": "article",
        "doi": "10.1038/s41567-024-00001-x",
        "arxiv_id": None,
        "url": "https://doi.org/10.1038/s41567-024-00001-x",
        "citation_count": 42,
        "oa_pdf_url": None,
        "source": "openalex",
    }

    async def fake_resolve(identifier: str):
        if "1706.03762" in identifier:
            return dict(oa_meta)
        if "10.1038/s41567-024-00001-x" in identifier:
            return dict(paywalled_meta)
        return None

    pdf_bytes = _make_pdf_bytes("Attention Is All You Need full text.")

    def fake_fetch_url(url: str):
        assert url == "https://arxiv.org/pdf/1706.03762.pdf"
        return FetchResult("remote_pdf", url, "application/pdf", {}, content=pdf_bytes)

    monkeypatch.setattr("services.bibliography.resolve_identifier_metadata", fake_resolve)
    monkeypatch.setattr("services.web_import.fetch_url", fake_fetch_url)

    # 1. OA PDF available -> downloads & ingests into documents
    imp = test_client.post(
        "/api/library/import-identifier",
        json={"identifier": "arXiv:1706.03762", "folder_id": "folder-imports", "document_mode": "research"},
    )
    assert imp.status_code == 200, imp.text
    imp_body = imp.json()
    assert imp_body["status"] == "imported"
    doc_id = imp_body["doc_id"]
    assert doc_id
    assert imp_body["bibliography"]["citekey"] == "vaswani2017attention"
    assert imp_body["bibliography"]["doi"] == "10.48550/arXiv.1706.03762"
    assert "oa_pdf_url" not in imp_body["bibliography"]

    saved = isolated_dirs["library"].get_document(doc_id)
    assert saved is not None
    assert saved["classification_status"] == "confirmed"
    assert saved["document_type"] == "research_paper"
    assert saved["document_mode"] == "research"
    assert saved["preferred_target_language"] == "ja"
    assert saved["effective_reading_mode"] == "source_only"
    assert (isolated_dirs["library_dir"] / doc_id / "document.pdf").is_file()
    assert db.db_get_document_folder_map("testuser").get(doc_id) == "folder-imports"

    # 2. Repeat call deduplicates
    dup = test_client.post(
        "/api/library/import-identifier",
        json={"identifier": "https://doi.org/10.48550/arXiv.1706.03762"},
    )
    assert dup.status_code == 200, dup.text
    assert dup.json()["status"] == "duplicate"
    assert dup.json()["doc_id"] == doc_id

    # 3. No OA PDF available -> creates pending_imports row
    pend = test_client.post(
        "/api/library/import-identifier",
        json={"identifier": "10.1038/s41567-024-00001-x", "folder_id": "folder-imports"},
    )
    assert pend.status_code == 200, pend.text
    pend_body = pend.json()
    assert pend_body["status"] == "pending_pdf"
    assert pend_body["pending_import_id"]
    assert pend_body["bibliography"]["doi"] == "10.1038/s41567-024-00001-x"

    pending_rows = db.db_list_pending_imports("testuser")
    assert len(pending_rows) == 1
    assert pending_rows[0]["id"] == pend_body["pending_import_id"]
    assert pending_rows[0]["folder_id"] == "folder-imports"

    # 4. Invalid identifier -> 400; foreign folder -> 404
    assert test_client.post("/api/library/import-identifier", json={"identifier": "not-an-id"}).status_code == 400
    assert test_client.post(
        "/api/library/import-identifier",
        json={"identifier": "10.1038/s41567-024-00001-x", "folder_id": "folder-other"},
    ).status_code == 404


def test_import_citations_bib_csl_and_offline_zip_with_pdf_matching(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    db.db_create_folder("folder-zot", "testuser", "Zotero Import", None, "#64748b")
    db.db_create_folder("folder-other", "otheruser", "Other", None, "#64748b")

    # Seed existing document with locked citekey and sparse bibliography
    _seed_doc(
        isolated_dirs,
        "doc-existing",
        "testuser",
        "Attention Is All You Need",
        bib={
            "citekey": "custom_locked_attn",
            "citekey_locked": True,
            "entry_type": "misc",
            "title": "Attention Is All You Need",
            "doi": "10.48550/arXiv.1706.03762",
        },
        extra_meta={"user_tags": ["ExistingTag"]},
    )

    # 1. .bib import: enriches existing match & queues unmatched
    bib_content = """
@inproceedings{vaswani2017attention,
  author = {Ashish Vaswani and Noam Shazeer},
  title = {Attention Is All You Need},
  booktitle = {NeurIPS},
  year = {2017},
  pages = {5998--6008},
  doi = {10.48550/arXiv.1706.03762},
  keywords = {Transformer, Attention},
  note = {Foundational transformer architecture}
}

@article{lecun2015deep,
  author = {Yann LeCun and Yoshua Bengio and Geoffrey Hinton},
  title = {Deep learning},
  journal = {Nature},
  year = {2015},
  volume = {521},
  pages = {436--444},
  doi = {10.1038/nature14539},
  keywords = {Review, Deep Learning}
}
""".encode("utf-8")

    bib_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("refs.bib", bib_content, "application/x-bibtex")},
        data={"folder_id": "folder-zot"},
    )
    assert bib_res.status_code == 200, bib_res.text
    bib_body = bib_res.json()
    assert len(bib_body["enriched"]) == 1
    assert bib_body["enriched"][0]["doc_id"] == "doc-existing"
    assert len(bib_body["pending_pdfs"]) == 1
    assert bib_body["imported"] == []
    assert bib_body["errors"] == []

    # Verify existing doc enriched without losing locked citekey
    enriched_doc = db.db_get_document("doc-existing")
    assert enriched_doc["metadata"]["bibliography"]["citekey"] == "custom_locked_attn"
    assert enriched_doc["metadata"]["bibliography"]["citekey_locked"] is True
    assert enriched_doc["metadata"]["bibliography"]["year"] == 2017
    assert enriched_doc["metadata"]["bibliography"]["booktitle"] == "NeurIPS"
    assert set(enriched_doc["metadata"]["user_tags"]) == {"ExistingTag", "Transformer", "Attention"}
    assert len(enriched_doc["metadata"]["external_notes"]) == 1
    assert "Foundational transformer architecture" in enriched_doc["metadata"]["external_notes"][0]["content_md"]

    # 2. CSL-JSON import queues unmatched entry
    csl_payload = json.dumps(
        [
            {
                "id": "silver2016mastering",
                "type": "article-journal",
                "title": "Mastering the game of Go with deep neural networks and tree search",
                "author": [{"family": "Silver", "given": "David"}],
                "issued": {"date-parts": [[2016]]},
                "container-title": "Nature",
                "DOI": "10.1038/nature16961",
            }
        ]
    ).encode("utf-8")
    csl_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("library.json", csl_payload, "application/json")},
    )
    assert csl_res.status_code == 200, csl_res.text
    assert len(csl_res.json()["pending_pdfs"]) == 1

    # 3. Offline Zotero .zip matches file={...:files/1/paper.pdf:...} and ingests PDF directly
    zotero_bib = """
@inproceedings{he2016resnet,
  author = {Kaiming He and Xiangyu Zhang and Shaoqing Ren and Jian Sun},
  title = {Deep Residual Learning for Image Recognition},
  booktitle = {CVPR},
  year = {2016},
  doi = {10.1109/CVPR.2016.90},
  keywords = {Vision, ResNet},
  note = {Residual connections prevent degradation},
  file = {Full Text PDF:files/1/paper.pdf:application/pdf}
}
""".encode("utf-8")
    zotero_zip = _build_zip(
        [
            ("export/library.bib", zotero_bib),
            ("export/files/1/paper.pdf", _make_pdf_bytes("Deep Residual Learning for Image Recognition")),
        ]
    )
    zip_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("zotero_export.zip", zotero_zip, "application/zip")},
        data={"folder_id": "folder-zot"},
    )
    assert zip_res.status_code == 200, zip_res.text
    zip_body = zip_res.json()
    assert len(zip_body["imported"]) == 1
    assert zip_body["pending_pdfs"] == []
    assert zip_body["errors"] == []

    imported_id = zip_body["imported"][0]["doc_id"]
    imported_doc = db.db_get_document(imported_id)
    assert imported_doc["classification_status"] == "confirmed"
    assert imported_doc["document_type"] == "research_paper"
    assert imported_doc["metadata"]["bibliography"]["doi"] == "10.1109/CVPR.2016.90"
    assert imported_doc["metadata"]["user_tags"] == ["Vision", "ResNet"]
    assert "Residual connections" in imported_doc["metadata"]["external_notes"][0]["content_md"]
    assert db.db_get_document_folder_map("testuser").get(imported_id) == "folder-zot"
    assert (isolated_dirs["library_dir"] / imported_id / "document.pdf").is_file()

    # Record baseline counts before security-rejection checks
    docs_before = len(db.db_list_documents("testuser"))
    pending_before = len(db.db_list_pending_imports("testuser"))

    # 4a. Reject zip-slip (../../evil.pdf) before writing anything
    slip_zip = _build_zip(
        [
            ("library.bib", zotero_bib),
            ("../../evil.pdf", _make_pdf_bytes("evil")),
        ]
    )
    slip_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("slip.zip", slip_zip, "application/zip")},
    )
    assert slip_res.status_code == 400, slip_res.text
    assert slip_res.json()["code"] == "citation_import_invalid_archive"

    # 4b. Reject symlink member in ZIP
    symlink_info = zipfile.ZipInfo("files/link.pdf")
    symlink_info.create_system = 3  # Unix
    symlink_info.external_attr = (stat.S_IFLNK | 0o777) << 16
    symlink_zip = _build_zip(
        [
            ("library.bib", zotero_bib),
            (symlink_info, b"/etc/passwd"),
        ]
    )
    sym_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("symlink.zip", symlink_zip, "application/zip")},
    )
    assert sym_res.status_code == 400, sym_res.text
    assert sym_res.json()["code"] == "citation_import_invalid_archive"

    # 4c. Reject oversized PDF (> MAX_PDF_BYTES) inside ZIP
    oversized_pdf = b"%PDF-1.7\n" + (b"\x00" * (MAX_PDF_BYTES + 1024))
    big_pdf_zip = _build_zip(
        [
            ("library.bib", zotero_bib),
            ("files/1/paper.pdf", oversized_pdf),
        ]
    )
    big_pdf_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("big_pdf.zip", big_pdf_zip, "application/zip")},
    )
    assert big_pdf_res.status_code == 400, big_pdf_res.text
    assert big_pdf_res.json()["code"] == "citation_import_invalid_archive"

    # 4d. Reject oversized archive (> 200 MB expanded total size)
    chunk_45mb = b"\x00" * (45 * 1024 * 1024)
    big_archive_zip = _build_zip(
        [
            ("library.bib", zotero_bib),
            ("data/blob1.bin", chunk_45mb),
            ("data/blob2.bin", chunk_45mb),
            ("data/blob3.bin", chunk_45mb),
            ("data/blob4.bin", chunk_45mb),
            ("data/blob5.bin", chunk_45mb),  # 225 MB expanded > 200 MB cap
        ]
    )
    big_arch_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("big_archive.zip", big_archive_zip, "application/zip")},
    )
    assert big_arch_res.status_code == 400, big_arch_res.text
    assert big_arch_res.json()["code"] == "citation_import_invalid_archive"

    # 4e. Reject > 200 entries in a single batch before writing anything
    too_many_bib = "\n\n".join(
        f"@article{{key{i}, title={{Paper Number {i}}}, year={{2024}}}}"
        for i in range(201)
    ).encode("utf-8")
    many_res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("many.bib", too_many_bib, "application/x-bibtex")},
    )
    assert many_res.status_code == 400, many_res.text
    assert many_res.json()["code"] == "citation_import_invalid_archive"

    # Foreign folder rejected before writing anything
    assert test_client.post(
        "/api/library/import-citations",
        files={"file": ("ok.bib", bib_content, "application/x-bibtex")},
        data={"folder_id": "folder-other"},
    ).status_code == 404

    # Zero side effects from any rejected request
    assert len(db.db_list_documents("testuser")) == docs_before
    assert len(db.db_list_pending_imports("testuser")) == pending_before


def test_pending_imports_attach_pdf_and_retry_oa(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    db.db_create_folder("folder-p", "testuser", "Queue Folder", None, "#64748b")

    p_attach = db.db_create_pending_import(
        "testuser",
        "zotero",
        "Pending Manual Attach Paper",
        {
            "citekey": "doe2023pending",
            "entry_type": "article",
            "title": "Pending Manual Attach Paper",
            "authors": ["Jane Doe"],
            "year": 2023,
            "journal": "JMLR",
            "doi": "10.5555/pending-attach",
        },
        folder_id="folder-p",
        tags=["QueueTag", "Priority"],
        note_html="<p>Imported Zotero note body</p>",
    )
    p_oa = db.db_create_pending_import(
        "testuser",
        "doi",
        "Pending OA Retry Paper",
        {
            "citekey": "roe2024retry",
            "entry_type": "misc",
            "title": "Pending OA Retry Paper",
            "authors": ["Richard Roe"],
            "year": 2024,
            "arxiv_id": "2401.12345",
        },
        folder_id="folder-p",
        tags=["RetryTag"],
        pdf_url="https://arxiv.org/pdf/2401.12345.pdf",
    )
    p_delete = db.db_create_pending_import(
        "testuser",
        "bibtex",
        "Pending To Delete",
        {"citekey": "del2022paper", "title": "Pending To Delete", "year": 2022},
    )
    p_foreign = db.db_create_pending_import(
        "otheruser",
        "bibtex",
        "Foreign Pending Item",
        {"citekey": "foreign2024", "title": "Foreign Pending Item", "year": 2024},
    )

    # 1. GET /api/library/pending-imports lists only current user's items
    list_res = test_client.get("/api/library/pending-imports")
    assert list_res.status_code == 200, list_res.text
    listed_ids = {item["id"] for item in list_res.json()["pending_imports"]}
    assert listed_ids == {p_attach["id"], p_oa["id"], p_delete["id"]}
    assert p_foreign["id"] not in listed_ids

    # 2. Invalid PDF upload rejected cleanly, leaving pending row intact and zero orphan library dirs
    bad_attach = test_client.post(
        f"/api/library/pending-imports/{p_attach['id']}/attach-pdf",
        files={"file": ("not_a_pdf.pdf", b"<html>not pdf</html>", "application/pdf")},
    )
    assert bad_attach.status_code == 400
    assert db.db_get_pending_import(p_attach["id"], "testuser") is not None
    assert list(isolated_dirs["library_dir"].iterdir()) == []

    # 3. Valid PDF attach promotes pending row into documents carrying bib, user_tags, external_notes, folder_id
    attach_res = test_client.post(
        f"/api/library/pending-imports/{p_attach['id']}/attach-pdf",
        files={"file": ("manual.pdf", _make_pdf_bytes("Pending Manual Attach Paper"), "application/pdf")},
    )
    assert attach_res.status_code == 200, attach_res.text
    attach_body = attach_res.json()
    assert attach_body["status"] == "imported"
    doc_id = attach_body["doc_id"]

    promoted = db.db_get_document(doc_id)
    assert promoted is not None
    assert promoted["classification_status"] == "confirmed"
    assert promoted["document_type"] == "research_paper"
    assert promoted["metadata"]["bibliography"]["citekey"] == "doe2023pending"
    assert promoted["metadata"]["bibliography"]["doi"] == "10.5555/pending-attach"
    assert promoted["metadata"]["user_tags"] == ["QueueTag", "Priority"]
    assert len(promoted["metadata"]["external_notes"]) == 1
    assert "Imported Zotero note body" in promoted["metadata"]["external_notes"][0]["content_md"]
    assert promoted["metadata"]["external_notes"][0]["source"] == "zotero"
    assert db.db_get_document_folder_map("testuser").get(doc_id) == "folder-p"
    assert (isolated_dirs["library_dir"] / doc_id / "document.pdf").is_file()
    # Pending row deleted after promotion
    assert db.db_get_pending_import(p_attach["id"], "testuser") is None

    # 4. Retry OA: first fails (paywall/error) -> marks failed; then succeeds -> promotes & deletes pending row
    def fake_fetch_fail(_url: str):
        raise WebImportError("access_blocked", "Blocked")

    monkeypatch.setattr("services.web_import.fetch_url", fake_fetch_fail)
    retry_fail = test_client.post(f"/api/library/pending-imports/{p_oa['id']}/fetch-oa")
    assert retry_fail.status_code == 200, retry_fail.text
    assert retry_fail.json()["status"] == "failed"
    assert retry_fail.json()["error_code"] == "access_blocked"
    assert db.db_get_pending_import(p_oa["id"], "testuser")["status"] == "failed"

    def fake_fetch_ok(url: str):
        return FetchResult("remote_pdf", url, "application/pdf", {}, content=_make_pdf_bytes("OA Retry Success"))

    monkeypatch.setattr("services.web_import.fetch_url", fake_fetch_ok)
    retry_ok = test_client.post(f"/api/library/pending-imports/{p_oa['id']}/fetch-oa")
    assert retry_ok.status_code == 200, retry_ok.text
    assert retry_ok.json()["status"] == "imported"
    oa_doc_id = retry_ok.json()["doc_id"]
    oa_doc = db.db_get_document(oa_doc_id)
    assert oa_doc["metadata"]["bibliography"]["arxiv_id"] == "2401.12345"
    assert oa_doc["metadata"]["user_tags"] == ["RetryTag"]
    assert db.db_get_document_folder_map("testuser").get(oa_doc_id) == "folder-p"
    assert db.db_get_pending_import(p_oa["id"], "testuser") is None

    # 5. DELETE removes owned pending row; foreign pending row returns 404 on all mutations
    del_res = test_client.delete(f"/api/library/pending-imports/{p_delete['id']}")
    assert del_res.status_code == 200, del_res.text
    assert db.db_get_pending_import(p_delete["id"], "testuser") is None
    assert test_client.delete(f"/api/library/pending-imports/{p_delete['id']}").status_code == 404

    assert test_client.delete(f"/api/library/pending-imports/{p_foreign['id']}").status_code == 404
    assert test_client.post(f"/api/library/pending-imports/{p_foreign['id']}/fetch-oa").status_code == 404
    assert test_client.post(
        f"/api/library/pending-imports/{p_foreign['id']}/attach-pdf",
        files={"file": ("x.pdf", _make_pdf_bytes("x"), "application/pdf")},
    ).status_code == 404


@pytest.mark.asyncio
async def test_ingest_pdf_with_bibliography_cleanup_and_source_only_deferred_finalize(isolated_dirs, monkeypatch):
    from routers import primer, upload
    from services import knowledge_graph, paper2code, parse_job, pdf_parser, translation_job
    from services.bibliography import ingest_pdf_with_bibliography

    db = isolated_dirs["db"]
    db.db_upsert_language_settings("testuser", "ja", "auto", "ja", "source_only")

    # 1. Corrupt PDF (valid %PDF- prefix, broken structure) leaves zero orphan files or DB rows
    with pytest.raises(ValueError, match="invalid_pdf"):
        await ingest_pdf_with_bibliography(
            "testuser",
            b"%PDF-1.7\ncorrupted-body-bytes",
            "corrupt.pdf",
            {"title": "Corrupt"},
        )
    assert list(isolated_dirs["upload_dir"].iterdir()) == []
    assert list(isolated_dirs["library_dir"].iterdir()) == []
    assert db.db_list_documents("testuser") == []

    # 2. Foreign folder rejected before touching disk
    db.db_create_folder("foreign-f", "otheruser", "Foreign", None, "#64748b")
    with pytest.raises(ValueError, match="folder_not_found"):
        await ingest_pdf_with_bibliography(
            "testuser",
            _make_pdf_bytes("Valid PDF"),
            "valid.pdf",
            {"title": "Valid"},
            folder_id="foreign-f",
        )
    assert list(isolated_dirs["upload_dir"].iterdir()) == []
    assert list(isolated_dirs["library_dir"].iterdir()) == []

    # 3. Valid ingest + finalize_deferred_document preserves bibliography/tags/notes & honors Source-Only
    ingested = await ingest_pdf_with_bibliography(
        "testuser",
        _make_pdf_bytes("This paper studies neural attention mechanisms for language modeling. " * 6),
        "attention.pdf",
        {
            "title": "Neural Attention Study",
            "authors": ["Ada Lovelace"],
            "year": 2024,
            "doi": "10.1234/neural-attn",
        },
        user_tags=["KeepTag"],
        external_notes=[{"source": "manual", "title": "Note", "content_md": "Keep this note"}],
    )
    doc_id = ingested["id"]
    assert list(isolated_dirs["upload_dir"].iterdir()) == []
    assert (isolated_dirs["library_dir"] / doc_id / "document.pdf").is_file()

    translate_calls = []
    primer_calls = []
    graph_calls = []
    monkeypatch.setattr(pdf_parser, "extract_pdf_images", lambda *_a, **_k: [])
    monkeypatch.setattr(translation_job, "start_job", lambda *a, **k: translate_calls.append((a, k)))
    monkeypatch.setattr(primer, "_ensure_generation_started", lambda *a, **k: primer_calls.append((a, k)))
    monkeypatch.setattr(knowledge_graph, "schedule_initial_graph_sync", lambda *a, **k: graph_calls.append((a, k)))
    monkeypatch.setattr(paper2code, "start_eligibility_task", lambda *a, **k: None)

    saved_doc = db.db_get_document(doc_id)
    monkeypatch.setattr(
        upload,
        "sessions",
        {
            doc_id: {
                "pdf_path": saved_doc["pdf_path"],
                "filename": saved_doc["filename"],
                "pages": [
                    {
                        "page_num": 1,
                        "text": "This paper studies neural attention mechanisms for language modeling. " * 6,
                    }
                ],
                "total_pages": 1,
                "metadata": saved_doc["metadata"],
                "username": "testuser",
                "document_mode": "research",
                "document_type": "research_paper",
                "classification_status": "confirmed",
                "source_language": "auto",
                "detected_source_language": "und",
                "preferred_target_language": saved_doc["preferred_target_language"],
                "parser_engine": "pymupdf",
                "parser_version": "1",
            }
        },
    )

    await parse_job.finalize_deferred_document(doc_id)

    final_doc = db.db_get_document(doc_id)
    assert final_doc["metadata"]["bibliography"]["doi"] == "10.1234/neural-attn"
    assert final_doc["metadata"]["user_tags"] == ["KeepTag"]
    assert final_doc["metadata"]["external_notes"][0]["content_md"] == "Keep this note"
    assert parse_job.EXTRACTION_DEFERRED not in final_doc["metadata"]
    assert translate_calls == []
    assert upload.sessions[doc_id]["translation_skipped_reason"] == "source_only_mode"
    assert len(primer_calls) == 1
    assert primer_calls[0][0][1] == "ja"
    assert len(graph_calls) == 1


def test_import_citations_zip_with_non_utf8_json_returns_400(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    bad_utf8_zip = _build_zip(
        [
            ("library.json", b"\xff\xfe\x80not-valid-utf8"),
        ]
    )
    res = test_client.post(
        "/api/library/import-citations",
        files={"file": ("bad_utf8.zip", bad_utf8_zip, "application/zip")},
    )
    assert res.status_code == 400, res.text
    assert res.json()["code"] == "citation_import_invalid_archive"
    assert db.db_list_documents("testuser") == []
    assert db.db_list_pending_imports("testuser") == []


def test_import_identifier_rejects_disabled_general_mode_before_network_or_db(
    test_client, isolated_dirs, monkeypatch
):
    db = isolated_dirs["db"]
    monkeypatch.setattr("services.document_policy.feature_enabled", lambda flag: False)

    async def forbid_resolve(*_args, **_kwargs):
        raise AssertionError("resolve_identifier_metadata must not be called when general mode is disabled")

    def forbid_fetch(*_args, **_kwargs):
        raise AssertionError("fetch_url must not be called when general mode is disabled")

    monkeypatch.setattr("services.bibliography.resolve_identifier_metadata", forbid_resolve)
    monkeypatch.setattr("services.web_import.fetch_url", forbid_fetch)

    res = test_client.post(
        "/api/library/import-identifier",
        json={"identifier": "arXiv:1706.03762", "document_mode": "general"},
    )
    assert res.status_code == 400, res.text
    assert db.db_list_documents("testuser") == []
    assert db.db_list_pending_imports("testuser") == []


def test_patch_venue_syncs_booktitle_journal_and_export_citations_strict_scope_and_unicode_cd(
    test_client, isolated_dirs
):
    """Important #8 & #9: PATCH venue syncs/clears booktitle & journal for BibTeX output,
    export-citations strictly validates scope, and Unicode folder names are preserved in RFC 5987."""
    from urllib.parse import unquote

    db = isolated_dirs["db"]
    db.db_create_folder("folder-uni", "testuser", "강화학습 폴더", None, "#22c55e")
    _seed_doc(
        isolated_dirs,
        "doc-venue",
        "testuser",
        "Venue Sync Paper",
        bib={
            "citekey": "venue2025paper",
            "entry_type": "inproceedings",
            "title": "Venue Sync Paper",
            "authors": ["Ada Lovelace"],
            "year": 2025,
            "venue": "OldConf",
            "booktitle": "OldConf",
            "journal": "StaleJournal",
        },
        folder_id="folder-uni",
    )

    # 1a. PATCH venue on inproceedings -> updates booktitle & clears stale journal
    p1 = test_client.patch("/api/library/doc-venue/bibliography", json={"venue": "ICML 2026"})
    assert p1.status_code == 200, p1.text
    bib1 = p1.json()["bibliography"]
    assert bib1["venue"] == "ICML 2026"
    assert bib1["booktitle"] == "ICML 2026"
    assert bib1["journal"] is None
    exp1 = test_client.get("/api/library/doc-venue/citation?format=bibtex")
    assert exp1.status_code == 200
    assert "booktitle = {ICML 2026}" in exp1.text
    assert "OldConf" not in exp1.text
    assert "StaleJournal" not in exp1.text

    # 1b. PATCH venue + entry_type=article -> updates journal & clears stale booktitle
    p2 = test_client.patch(
        "/api/library/doc-venue/bibliography",
        json={"entry_type": "article", "venue": "Nature Machine Intelligence"},
    )
    assert p2.status_code == 200, p2.text
    bib2 = p2.json()["bibliography"]
    assert bib2["journal"] == "Nature Machine Intelligence"
    assert bib2["booktitle"] is None
    exp2 = test_client.get("/api/library/doc-venue/citation?format=bibtex")
    assert "journal = {Nature Machine Intelligence}" in exp2.text
    assert "ICML 2026" not in exp2.text

    # 1c. PATCH venue + entry_type=misc -> clears stale journal & booktitle; exports howpublished
    p3 = test_client.patch(
        "/api/library/doc-venue/bibliography",
        json={"entry_type": "misc", "venue": "arXiv preprint"},
    )
    assert p3.status_code == 200, p3.text
    bib3 = p3.json()["bibliography"]
    assert bib3["venue"] == "arXiv preprint"
    assert bib3["journal"] is None
    assert bib3["booktitle"] is None
    exp3 = test_client.get("/api/library/doc-venue/citation?format=bibtex")
    assert "howpublished = {arXiv preprint}" in exp3.text
    assert "Nature Machine Intelligence" not in exp3.text

    # 2. Strict scope validation on POST /api/library/export-citations
    assert test_client.post(
        "/api/library/export-citations",
        json={"scope": "selected", "format": "bibtex"},
    ).status_code == 400
    assert test_client.post(
        "/api/library/export-citations",
        json={"scope": "selected", "doc_ids": [], "format": "bibtex"},
    ).status_code == 400
    assert test_client.post(
        "/api/library/export-citations",
        json={"scope": "folder", "format": "bibtex"},
    ).status_code == 400
    assert test_client.post(
        "/api/library/export-citations",
        json={"scope": "folder", "folder_id": "   ", "format": "bibtex"},
    ).status_code == 400
    assert test_client.post(
        "/api/library/export-citations",
        json={"scope": "unknown_scope", "format": "bibtex"},
    ).status_code == 400

    # 3. Unicode folder download filename preserved via RFC 5987 filename*=UTF-8''
    uni_res = test_client.post(
        "/api/library/export-citations",
        json={"scope": "folder", "folder_id": "folder-uni", "format": "bibtex"},
    )
    assert uni_res.status_code == 200, uni_res.text
    cd = uni_res.headers["content-disposition"]
    assert 'filename="folder-citations.bib"' in cd
    assert "filename*=UTF-8''" in cd
    utf8_name = unquote(cd.split("filename*=UTF-8''", 1)[1].split(";", 1)[0].strip())
    assert utf8_name == "강화학습 폴더.bib"




@pytest.mark.parametrize("route", ["title", "metadata"])
def test_title_change_keeps_bibliography_the_user_owns(test_client, isolated_dirs, route):
    imported = {"citekey": "my2020key", "citekey_locked": True, "venue": "My Venue", "source": "openalex"}
    _seed_doc(isolated_dirs, "locked", "testuser", "Old", bib=imported)
    _seed_doc(isolated_dirs, "zotero", "testuser", "Old", bib={"venue": "Imported Venue", "source": "zotero"})
    _seed_doc(isolated_dirs, "looked-up", "testuser", "Old", bib={"venue": "Guess", "source": "openalex"})

    kept = {
        doc_id: test_client.put(f"/api/library/{doc_id}/{route}", json={"title": "New"}).json()["metadata"].get("bibliography")
        for doc_id in ("locked", "zotero", "looked-up")
    }

    assert kept["locked"] == imported
    assert kept["zotero"]["venue"] == "Imported Venue"
    assert kept["looked-up"] is None  # looked up again by the new title


def test_title_change_keeps_a_hand_edited_bibliography(test_client, isolated_dirs):
    _seed_doc(isolated_dirs, "doc", "testuser", "Old", bib={"venue": "Guess", "source": "openalex"})
    assert test_client.patch("/api/library/doc/bibliography", json={"venue": "Right Venue"}).status_code == 200

    metadata = test_client.put("/api/library/doc/title", json={"title": "New"}).json()["metadata"]

    assert metadata["bibliography"]["venue"] == "Right Venue"


@pytest.mark.parametrize("failure", ["rate_limited", "offline"])
def test_failed_bibliography_lookup_is_tried_again(test_client, isolated_dirs, monkeypatch, failure):
    import httpx
    import services.reference_linker as linker

    calls = []

    class Client:
        def __init__(self, *_args, **_kwargs): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *_args): return False
        async def get(self, *_args, **_kwargs):
            calls.append(1)
            if failure == "offline":
                raise httpx.ConnectError("offline")
            return httpx.Response(429, json={})

    monkeypatch.setattr(linker.httpx, "AsyncClient", Client)
    _seed_doc(isolated_dirs, "doc", "testuser", "Attention Is All You Need")

    assert test_client.get("/api/library/doc/bibliography").json()["venue"] is None
    first = len(calls)
    test_client.get("/api/library/doc/bibliography")

    assert first > 0
    assert len(calls) == first * 2


def test_saving_notes_keeps_what_changed_elsewhere_since_the_page_loaded(test_client, isolated_dirs):
    note = lambda note_id, content, day: {  # noqa: E731
        "id": note_id, "source": "manual", "title": note_id, "content_md": content, "zotero_key": None, "updated_at": f"2026-01-0{day}T00:00:00Z"}
    loaded = [note("mine", "old", 1), note("synced", "old", 1), note("deleted-here", "x", 1), note("deleted-there", "x", 1)]
    stored = [note("mine", "old", 1), note("synced", "changed by Zotero", 2), note("deleted-here", "x", 1), note("added-there", "new", 2)]
    _seed_doc(isolated_dirs, "doc-merge", "testuser", "Paper", extra_meta={"external_notes": stored})

    response = test_client.put("/api/library/doc-merge/external-notes", json={
        "notes": [note("mine", "edited", 3), loaded[1], loaded[3], note("created-here", "new", 3)],
        "known": {item["id"]: item["updated_at"] for item in loaded},
    })

    assert {item["id"]: item["content_md"] for item in response.json()["external_notes"]} == {
        "mine": "edited", "synced": "changed by Zotero", "created-here": "new", "added-there": "new"}
