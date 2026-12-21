"""Tests for Zotero bidirectional delta sync engine, conflict resolver, and local import
(`backend/services/zotero_sync.py`).
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

import fitz
import pytest
from fastapi import HTTPException

from services import zotero_sync
from services.paper_tags import normalize_tag_items
from services.ssh_connections import secrets
from services.zotero_client import (
    ZoteroPreconditionError,
    ZoteroRateLimitError,
)
from services.zotero_sync import (
    MANAGED_NOTE_HEADER_FMT,
    MANAGED_NOTE_TAG,
    bibliography_to_zotero_item,
    html_note_to_markdown,
    import_from_zotero_local,
    render_managed_child_note,
    resolve_zotero_conflict,
    sync_user_library,
    zotero_item_to_bibliography,
)


def _make_pdf_bytes(text: str = "Attention Is All You Need") -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _seed_doc(
    isolated_dirs: dict[str, Any],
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
    meta: dict[str, Any] = {"title": title}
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
    return db.db_get_document(doc_id)


def _zotero_item(
    key: str,
    version: int,
    *,
    item_type: str = "conferencePaper",
    title: str = "Attention Is All You Need",
    creators: list[dict] | None = None,
    date: str = "2017",
    proceedings_title: str = "NeurIPS",
    publication_title: str = "",
    doi: str = "",
    url: str = "",
    extra: str = "",
    collections: list[str] | None = None,
    tags: list[dict] | None = None,
    extra_fields: dict[str, Any] | None = None,
) -> dict:
    data: dict[str, Any] = {
        "key": key,
        "version": version,
        "itemType": item_type,
        "title": title,
        "creators": creators
        if creators is not None
        else [{"creatorType": "author", "firstName": "Ashish", "lastName": "Vaswani"}],
        "date": date,
        "collections": list(collections or []),
        "tags": list(tags or []),
    }
    if item_type == "conferencePaper" and proceedings_title:
        data["proceedingsTitle"] = proceedings_title
    if item_type == "journalArticle" and publication_title:
        data["publicationTitle"] = publication_title
    if doi:
        data["DOI"] = doi
    if url:
        data["url"] = url
    if extra:
        data["extra"] = extra
    if extra_fields:
        data.update(extra_fields)
    return {"key": key, "version": version, "data": data}


def _zotero_pdf_attachment(
    key: str,
    parent_key: str,
    version: int = 1,
    filename: str = "paper.pdf",
) -> dict:
    return {
        "key": key,
        "version": version,
        "data": {
            "key": key,
            "version": version,
            "itemType": "attachment",
            "parentItem": parent_key,
            "linkMode": "imported_file",
            "contentType": "application/pdf",
            "filename": filename,
            "title": filename,
        },
    }


def _zotero_note(
    key: str,
    parent_key: str,
    note_html: str,
    *,
    version: int = 1,
    tags: list[dict] | None = None,
) -> dict:
    return {
        "key": key,
        "version": version,
        "data": {
            "key": key,
            "version": version,
            "itemType": "note",
            "parentItem": parent_key,
            "note": note_html,
            "tags": list(tags or []),
        },
    }


def _zotero_collection(
    key: str,
    name: str,
    *,
    version: int = 1,
    parent_collection: str | bool = False,
) -> dict:
    return {
        "key": key,
        "version": version,
        "data": {
            "key": key,
            "version": version,
            "name": name,
            "parentCollection": parent_collection,
        },
    }


class FakeZoteroWebClient:
    """In-memory mock of ZoteroWebClient tracking all calls & simulating versions, 304, 412, 429."""

    def __init__(self) -> None:
        self.last_backoff_seconds: int = 0
        # library_prefix -> {"version": int, "collections": list[dict], "items": list[dict],
        #                    "deleted": dict, "pdfs": dict[str, bytes]}
        self.libraries: dict[str, dict[str, Any]] = {}
        self.calls: list[tuple[str, str, Any]] = []
        self.patch_errors: dict[tuple[str, str], Exception] = {}
        self.patch_version_jump: dict[tuple[str, str], int] = {}
        self.fetch_error: Exception | None = None
        self.backoff_on_fetch: int = 0
        self.method_backoffs: dict[str, list[int]] = {}
        self._key_counter: int = 0

    def _consume_backoff(self, method: str, default: int = 0) -> None:
        queue = self.method_backoffs.get(method)
        if queue:
            self.last_backoff_seconds = queue.pop(0)
        else:
            self.last_backoff_seconds = default

    def ensure_library(self, prefix: str, version: int = 1) -> dict[str, Any]:
        return self.libraries.setdefault(
            prefix,
            {
                "version": version,
                "collections": [],
                "items": [],
                "deleted": {"collections": [], "items": [], "searches": [], "tags": [], "settings": []},
                "pdfs": {},
            },
        )

    def _next_key(self, tag: str) -> str:
        self._key_counter += 1
        return f"{tag}{self._key_counter:04d}"

    async def fetch_collections(
        self, library_prefix: str, *, since: int = 0
    ) -> tuple[list[dict], int, bool]:
        self.calls.append(("fetch_collections", library_prefix, {"since": since}))
        self._consume_backoff("fetch_collections", self.backoff_on_fetch)
        if self.fetch_error is not None:
            raise self.fetch_error
        lib = self.ensure_library(library_prefix, version=0)
        if since > 0 and since >= lib["version"]:
            return [], lib["version"], True
        return list(lib["collections"]), lib["version"], False

    async def fetch_items(
        self, library_prefix: str, *, since: int = 0, item_type: str | None = None
    ) -> tuple[list[dict], int, bool]:
        self.calls.append(("fetch_items", library_prefix, {"since": since, "item_type": item_type}))
        self._consume_backoff("fetch_items", self.backoff_on_fetch)
        if self.fetch_error is not None:
            raise self.fetch_error
        lib = self.ensure_library(library_prefix, version=0)
        if since > 0 and since >= lib["version"]:
            return [], lib["version"], True
        items = list(lib["items"])
        if item_type:
            items = [i for i in items if (i.get("data") or {}).get("itemType") == item_type]
        return items, lib["version"], False

    async def fetch_deleted(self, library_prefix: str, *, since: int = 0) -> tuple[dict, int]:
        self.calls.append(("fetch_deleted", library_prefix, {"since": since}))
        self._consume_backoff("fetch_deleted", 0)
        lib = self.ensure_library(library_prefix, version=0)
        return dict(lib["deleted"]), lib["version"]

    async def write_collections(self, library_prefix: str, payload: list[dict]) -> dict:
        self.calls.append(("write_collections", library_prefix, payload))
        self._consume_backoff("write_collections", 0)
        lib = self.ensure_library(library_prefix, version=0)
        successful: dict[str, dict] = {}
        success: dict[str, str] = {}
        lib["version"] += 1
        ver = lib["version"]
        for idx, entry in enumerate(payload):
            key = entry.get("key") or self._next_key("ZCOL")
            col_obj = {
                "key": key,
                "version": ver,
                "data": {**entry, "key": key, "version": ver},
            }
            lib["collections"] = [c for c in lib["collections"] if c["key"] != key] + [col_obj]
            successful[str(idx)] = col_obj
            success[str(idx)] = key
        return {
            "successful": successful,
            "success": success,
            "unchanged": {},
            "failed": {},
            "last_modified_version": ver,
        }

    async def write_items(self, library_prefix: str, payload: list[dict]) -> dict:
        self.calls.append(("write_items", library_prefix, payload))
        self._consume_backoff("write_items", 0)
        lib = self.ensure_library(library_prefix, version=0)
        successful: dict[str, dict] = {}
        success: dict[str, str] = {}
        lib["version"] += 1
        ver = lib["version"]
        for idx, entry in enumerate(payload):
            key = entry.get("key") or self._next_key("ZITM")
            item_obj = {
                "key": key,
                "version": ver,
                "data": {**entry, "key": key, "version": ver},
            }
            lib["items"] = [i for i in lib["items"] if i["key"] != key] + [item_obj]
            successful[str(idx)] = item_obj
            success[str(idx)] = key
        return {
            "successful": successful,
            "success": success,
            "unchanged": {},
            "failed": {},
            "last_modified_version": ver,
        }

    async def patch_item(
        self, library_prefix: str, key: str, payload: dict, *, version: int
    ) -> int:
        self.calls.append(("patch_item", library_prefix, {"key": key, "payload": payload, "version": version}))
        self._consume_backoff("patch_item", 0)
        err = self.patch_errors.get((library_prefix, key))
        if err is not None:
            raise err
        lib = self.ensure_library(library_prefix, version=0)
        jump = self.patch_version_jump.pop((library_prefix, key), 1)
        for item in lib["items"]:
            if item["key"] == key:
                if item["version"] != version:
                    raise ZoteroPreconditionError(detail="version mismatch")
                lib["version"] += jump
                ver = lib["version"]
                item["version"] = ver
                item["data"] = {**item["data"], **payload, "version": ver}
                return ver
        lib["version"] += jump
        return lib["version"]

    async def download_attachment_pdf(
        self, library_prefix: str, item_key: str, *, max_bytes: int | None = None
    ) -> bytes:
        self.calls.append(("download_attachment_pdf", library_prefix, {"item_key": item_key}))
        self._consume_backoff("download_attachment_pdf", 0)
        lib = self.ensure_library(library_prefix, version=0)
        if item_key not in lib["pdfs"]:
            raise KeyError(f"missing pdf {item_key}")
        return lib["pdfs"][item_key]


class FakeZoteroLocalClient:
    """In-memory mock of ZoteroLocalClient (`127.0.0.1:23119`)."""

    def __init__(self) -> None:
        self.collections: list[dict] = []
        self.items: list[dict] = []
        self.children: dict[str, list[dict]] = {}
        self.pdfs: dict[str, bytes] = {}
        self.calls: list[tuple[str, Any]] = []

    async def check_status(self) -> dict:
        self.calls.append(("check_status", None))
        return {"available": True, "zotero_version": "7.0.10"}

    async def list_collections(self) -> list[dict]:
        self.calls.append(("list_collections", None))
        return list(self.collections)

    async def fetch_items(self, collection_keys=None) -> list[dict]:
        self.calls.append(("fetch_items", list(collection_keys) if collection_keys is not None else None))
        if collection_keys is None:
            return list(self.items)
        wanted = set(collection_keys)
        return [
            item
            for item in self.items
            if wanted.intersection(set((item.get("data") or {}).get("collections") or []))
        ]

    async def fetch_item_children(self, item_key: str) -> list[dict]:
        self.calls.append(("fetch_item_children", item_key))
        return list(self.children.get(item_key, []))

    async def download_attachment_pdf(self, item_key: str, max_bytes: int | None = None) -> bytes:
        self.calls.append(("download_attachment_pdf", item_key))
        return self.pdfs[item_key]


# ── Pure conversion & managed note helper tests ──────────────────────────────


def test_mapping_and_managed_note_helpers():
    z_data = {
        "itemType": "conferencePaper",
        "title": "Attention Is All You Need",
        "creators": [
            {"creatorType": "author", "firstName": "Ashish", "lastName": "Vaswani"},
            {"creatorType": "author", "name": "Google Brain"},
        ],
        "date": "2017-06-12",
        "proceedingsTitle": "Advances in Neural Information Processing Systems",
        "pages": "5998–6008",
        "publisher": "Curran Associates",
        "DOI": "https://doi.org/10.48550/arXiv.1706.03762",
        "url": "https://arxiv.org/abs/1706.03762",
        "extra": "Citation Key: vaswani2017custom",
    }
    bib = zotero_item_to_bibliography(z_data)
    assert bib["entry_type"] == "inproceedings"
    assert bib["title"] == "Attention Is All You Need"
    assert bib["authors"] == ["Ashish Vaswani", "Google Brain"]
    assert bib["year"] == 2017
    assert bib["venue"] == "Advances in Neural Information Processing Systems"
    assert bib["booktitle"] == "Advances in Neural Information Processing Systems"
    assert bib["pages"] == "5998-6008"
    assert bib["doi"] == "10.48550/arXiv.1706.03762"
    assert bib["arxiv_id"] == "1706.03762"
    assert bib["citekey"] == "vaswani2017custom"

    z_out = bibliography_to_zotero_item(
        bib,
        tags=[{"tag": "transformers"}, {"tag": "Transformers"}],
        collections=["COL_A", "COL_B", "COL_A"],
    )
    assert z_out["itemType"] == "conferencePaper"
    assert z_out["title"] == "Attention Is All You Need"
    assert z_out["proceedingsTitle"] == "Advances in Neural Information Processing Systems"
    assert z_out["date"] == "2017"
    assert z_out["DOI"] == "10.48550/arXiv.1706.03762"
    assert z_out["collections"] == ["COL_A", "COL_B"]
    assert len(z_out["tags"]) == 1
    assert z_out["tags"][0]["tag"] == "transformers"
    assert "Citation Key: vaswani2017custom" in z_out.get("extra", "")

    # Managed child note rendering is deterministic, escapes HTML/XSS safely,
    # includes manual/bibtex external_notes, and EXCLUDES source=="zotero" notes.
    doc = {
        "id": "doc-42",
        "metadata": {
            "title": "Paper <script>alert(1)</script>",
            "external_notes": [
                {
                    "id": "ext-manual",
                    "source": "manual",
                    "title": "Manual Summary",
                    "content_md": "Important derivation on page 3.",
                    "zotero_key": None,
                },
                {
                    "id": "ext-zotero",
                    "source": "zotero",
                    "title": "Zotero Hand Note",
                    "content_md": "Hand-written Zotero content must not echo back.",
                    "zotero_key": "ZNOTE1",
                },
            ],
        },
    }
    annotations = {
        "data": {
            "page_1": [{"text": "Self-attention connects all positions", "type": "highlight", "color": "#fef08a"}]
        }
    }
    memos = {
        "data": {
            "page_2": [{"sentenceText": "Scaled Dot-Product", "content": "Check sqrt(d_k) scaling"}]
        }
    }
    briefing = {"headline": "Introduces the Transformer architecture.", "sections": []}
    html_a, hash_a = render_managed_child_note(doc, annotations=annotations, memos=memos, briefing=briefing)
    html_b, hash_b = render_managed_child_note(doc, annotations=annotations, memos=memos, briefing=briefing)
    assert html_a == html_b
    assert hash_a == hash_b
    assert MANAGED_NOTE_HEADER_FMT.format(doc_id="doc-42") in html_a
    assert "<script>" not in html_a
    assert "Self-attention connects all positions" in html_a
    assert "Check sqrt(d_k) scaling" in html_a
    assert "Introduces the Transformer architecture." in html_a
    assert "Important derivation on page 3." in html_a
    assert "Hand-written Zotero content must not echo back." not in html_a

    # HTML -> Markdown sanitizer strips dangerous tags & javascript: links
    dirty_html = (
        "<!-- easypaper-note:v1 doc=doc-42 -->"
        "<h2>Key Finding</h2>"
        "<script>evil()</script><style>body{display:none}</style>"
        "<p>See <a href='https://arxiv.org/abs/1706.03762'>arXiv</a> and "
        "<a href='javascript:alert(1)'>bad</a>.</p>"
        "<ul><li><strong>Point 1</strong></li><li><em>Point 2</em></li></ul>"
        "<blockquote>Quoted insight</blockquote>"
    )
    md = html_note_to_markdown(dirty_html)
    assert "evil()" not in md
    assert "display:none" not in md
    assert "javascript:" not in md
    assert "easypaper-note" not in md
    assert "## Key Finding" in md
    assert "[arXiv](https://arxiv.org/abs/1706.03762)" in md
    assert "**Point 1**" in md
    assert "*Point 2*" in md
    assert "> Quoted insight" in md


# ── 1. Incremental collections hierarchy + 304 no-op ─────────────────────────


async def test_pull_incremental_collections_hierarchy_and_304_noop(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(username, user_id="101", enabled=True, prefer_local_api=False)

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/101", version=12)
    # Intentionally deliver child BEFORE parent to test topological parent resolution
    lib["collections"] = [
        _zotero_collection("COL_CHILD", "Attention", version=11, parent_collection="COL_ROOT"),
        _zotero_collection("COL_ROOT", "Transformers", version=10, parent_collection=False),
    ]
    lib["items"] = [
        _zotero_item(
            "ITEM_PDF",
            12,
            title="Attention Is All You Need",
            doi="10.48550/arXiv.1706.03762",
            collections=["COL_CHILD"],
            tags=[{"tag": "nlp"}],
        ),
        _zotero_pdf_attachment("ATT_PDF", "ITEM_PDF", version=12, filename="attention.pdf"),
        _zotero_item(
            "ITEM_NOPDF",
            12,
            title="Unpublished Draft Without PDF",
            date="2024",
            collections=["COL_ROOT"],
        ),
    ]
    lib["pdfs"]["ATT_PDF"] = _make_pdf_bytes("Attention Is All You Need")

    summary1 = await sync_user_library(username, web_client=fake)
    assert summary1["pulled"] == 1
    assert summary1["pending_pdfs"] == 1
    assert summary1["conflicts_opened"] == 0
    assert summary1["errors"] == []

    # Verify nested folder hierarchy created accurately
    folders = {f["name"]: f for f in db.db_list_folders(username)}
    assert "Transformers" in folders
    assert "Attention" in folders
    assert folders["Transformers"]["parent_id"] is None
    assert folders["Attention"]["parent_id"] == folders["Transformers"]["id"]

    # Verify PDF paper assigned to child folder & pending import queued for no-PDF paper
    docs = db.db_list_documents(username)
    assert len(docs) == 1
    folder_map = db.db_get_document_folder_map(username)
    assert folder_map[docs[0]["id"]] == folders["Attention"]["id"]
    pending = db.db_list_pending_imports(username)
    assert len(pending) == 1
    assert pending[0]["external_key"] == "ITEM_NOPDF"
    assert pending[0]["source"] == "zotero_web"

    conn = db.db_get_zotero_connection(username)
    assert conn["last_library_version"] == 12

    # Second sync with unchanged version must pass since=12, hit 304, and skip /deleted + mutations
    fake.calls.clear()
    summary2 = await sync_user_library(username, web_client=fake)
    assert summary2["pulled"] == 0
    assert summary2["pushed"] == 0
    assert summary2["merged"] == 0
    assert summary2["pending_pdfs"] == 0
    assert summary2["conflicts_opened"] == 0
    assert any(c[0] == "fetch_collections" and c[2]["since"] == 12 for c in fake.calls)
    assert any(c[0] == "fetch_items" and c[2]["since"] == 12 for c in fake.calls)
    assert not any(c[0] == "fetch_deleted" for c in fake.calls)


# ── 2. 3-way merge, citekey_locked, same-field conflict, HTTP 412 ────────────


async def test_three_way_merge_disjoint_fields_and_same_field_conflict(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="102",
        enabled=True,
        prefer_local_api=False,
        sync_notes=False,
    )

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/102", version=5)
    lib["items"] = [
        _zotero_item(
            "ITEM1",
            5,
            title="Original Title",
            date="2020",
            proceedings_title="ICML",
            doi="10.1000/test-merge",
            extra="Citation Key: remote_key_v1",
        ),
        _zotero_pdf_attachment("ATT1", "ITEM1", version=5),
    ]
    lib["pdfs"]["ATT1"] = _make_pdf_bytes("Original Title")

    # Initial pull
    s1 = await sync_user_library(username, web_client=fake)
    assert s1["pulled"] == 1
    doc = db.db_list_documents(username)[0]
    doc_id = doc["id"]

    # Lock citekey locally; remote-only edit changes venue + extra Citation Key -> locked citekey MUST survive
    meta = dict(doc["metadata"])
    meta["bibliography"] = {**meta["bibliography"], "citekey": "my_locked_key", "citekey_locked": True}
    db.db_update_document_metadata(doc_id, meta)

    lib["version"] = 6
    lib["items"][0]["version"] = 6
    lib["items"][0]["data"]["version"] = 6
    lib["items"][0]["data"]["proceedingsTitle"] = "NeurIPS"
    lib["items"][0]["data"]["extra"] = "Citation Key: should_not_overwrite"

    s2 = await sync_user_library(username, web_client=fake)
    assert s2["pulled"] == 1
    assert s2["conflicts_opened"] == 0
    doc_after_remote = db.db_get_document(doc_id)
    assert doc_after_remote["metadata"]["bibliography"]["venue"] == "NeurIPS"
    assert doc_after_remote["metadata"]["bibliography"]["citekey"] == "my_locked_key"
    assert doc_after_remote["metadata"]["bibliography"]["citekey_locked"] is True

    # Local-only edit: change pages locally -> pushes cleanly
    meta2 = dict(doc_after_remote["metadata"])
    meta2["bibliography"] = {**meta2["bibliography"], "pages": "100-110"}
    db.db_update_document_metadata(doc_id, meta2)
    s3 = await sync_user_library(username, web_client=fake)
    assert s3["pushed"] == 1
    assert lib["items"][0]["data"]["pages"] == "100-110"

    # Disjoint edits: local edits `year` (2020 -> 2021), remote edits `venue` (NeurIPS -> ICLR)
    doc_now = db.db_get_document(doc_id)
    meta3 = dict(doc_now["metadata"])
    meta3["bibliography"] = {**meta3["bibliography"], "year": 2021}
    db.db_update_document_metadata(doc_id, meta3)

    lib["version"] += 1
    lib["items"][0]["version"] = lib["version"]
    lib["items"][0]["data"]["version"] = lib["version"]
    lib["items"][0]["data"]["proceedingsTitle"] = "ICLR"

    s4 = await sync_user_library(username, web_client=fake)
    assert s4["merged"] == 1
    assert s4["pushed"] == 1
    assert s4["conflicts_opened"] == 0
    doc_merged = db.db_get_document(doc_id)
    assert doc_merged["metadata"]["bibliography"]["year"] == 2021
    assert doc_merged["metadata"]["bibliography"]["venue"] == "ICLR"
    assert lib["items"][0]["data"]["date"] == "2021"
    assert lib["items"][0]["data"]["proceedingsTitle"] == "ICLR"

    # Overlapping edit on SAME field (`title`): creates field_edit conflict without mutating either side
    doc_before_conflict = db.db_get_document(doc_id)
    meta4 = dict(doc_before_conflict["metadata"])
    meta4["bibliography"] = {**meta4["bibliography"], "title": "Local Edited Title"}
    meta4["title"] = "Local Edited Title"
    db.db_update_document_metadata(doc_id, meta4)

    lib["version"] += 1
    lib["items"][0]["version"] = lib["version"]
    lib["items"][0]["data"]["version"] = lib["version"]
    lib["items"][0]["data"]["title"] = "Remote Edited Title"

    s5 = await sync_user_library(username, web_client=fake)
    assert s5["conflicts_opened"] == 1
    conflicts = db.db_list_zotero_conflicts(username, status="open")
    assert len(conflicts) == 1
    assert conflicts[0]["conflict_kind"] == "field_edit"
    # Neither side mutated
    assert db.db_get_document(doc_id)["metadata"]["bibliography"]["title"] == "Local Edited Title"
    assert lib["items"][0]["data"]["title"] == "Remote Edited Title"

    # Resolve with keep_local pushes local title and resolves conflict
    resolved = await resolve_zotero_conflict(username, conflicts[0]["id"], "keep_local", web_client=fake)
    assert resolved["status"] == "resolved"
    assert resolved["resolution"] == "keep_local"
    assert lib["items"][0]["data"]["title"] == "Local Edited Title"

    # HTTP 412 Precondition Failed on push aborts item push cleanly without advancing base_snapshot
    link_before_412 = db.db_get_zotero_link_by_local(username, "item", doc_id)
    doc_412 = db.db_get_document(doc_id)
    meta5 = dict(doc_412["metadata"])
    meta5["bibliography"] = {**meta5["bibliography"], "volume": "99"}
    db.db_update_document_metadata(doc_id, meta5)

    fake.patch_errors[("users/102", "ITEM1")] = ZoteroPreconditionError(detail="concurrent edit")
    s6 = await sync_user_library(username, web_client=fake)
    assert s6["pushed"] == 0
    assert any(
        (e.get("code") if isinstance(e, dict) else str(e)) == "zotero_precondition_failed"
        for e in s6["errors"]
    )
    link_after_412 = db.db_get_zotero_link_by_local(username, "item", doc_id)
    assert link_after_412["last_synced_version"] == link_before_412["last_synced_version"]
    assert link_after_412["base_snapshot"]["bibliography"].get("volume") != "99"


# ── 3. Multi-collection secondary keys preserved on push ─────────────────────


async def test_multi_collection_secondary_keys_preserved_on_push(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="103",
        enabled=True,
        prefer_local_api=False,
        sync_notes=False,
    )

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/103", version=4)
    lib["collections"] = [
        _zotero_collection("COL_A", "Folder A", version=4),
        _zotero_collection("COL_B", "Folder B", version=4),
        _zotero_collection("COL_C", "Folder C", version=4),
        _zotero_collection("COL_D", "Folder D", version=4),
    ]
    lib["items"] = [
        _zotero_item(
            "ITEM_MULTI",
            4,
            title="Multi-Collection Paper",
            doi="10.1000/multi-col",
            collections=["COL_A", "COL_B", "COL_C"],
        ),
        _zotero_pdf_attachment("ATT_MULTI", "ITEM_MULTI", version=4),
    ]
    lib["pdfs"]["ATT_MULTI"] = _make_pdf_bytes("Multi-Collection Paper")

    s1 = await sync_user_library(username, web_client=fake)
    assert s1["pulled"] == 1

    folders = {f["name"]: f["id"] for f in db.db_list_folders(username)}
    doc = db.db_list_documents(username)[0]
    doc_id = doc["id"]
    folder_map = db.db_get_document_folder_map(username)
    assert folder_map[doc_id] == folders["Folder A"]

    link = db.db_get_zotero_link_by_local(username, "item", doc_id)
    assert link["base_snapshot"]["primary_collection_key"] == "COL_A"
    assert link["base_snapshot"]["secondary_collection_keys"] == ["COL_B", "COL_C"]

    # Move doc in EasyPaper to COL_D's folder and push
    db.db_move_documents_to_folder([doc_id], username, folders["Folder D"])
    fake.calls.clear()
    s2 = await sync_user_library(username, web_client=fake)
    assert s2["pushed"] == 1

    patch_calls = [c for c in fake.calls if c[0] == "patch_item" and c[2]["key"] == "ITEM_MULTI"]
    assert len(patch_calls) == 1
    pushed_collections = patch_calls[0][2]["payload"]["collections"]
    assert pushed_collections == ["COL_D", "COL_B", "COL_C"]
    assert lib["items"][0]["data"]["collections"] == ["COL_D", "COL_B", "COL_C"]

    # Subsequent metadata-only edit still preserves COL_D + secondary COL_B, COL_C
    doc_after = db.db_get_document(doc_id)
    meta = dict(doc_after["metadata"])
    meta["bibliography"] = {**meta["bibliography"], "pages": "1-12"}
    db.db_update_document_metadata(doc_id, meta)
    fake.calls.clear()
    s3 = await sync_user_library(username, web_client=fake)
    assert s3["pushed"] == 1
    assert lib["items"][0]["data"]["collections"] == ["COL_D", "COL_B", "COL_C"]


# ── 4. Personal library wins dedup & Group libraries pull-only by default ────


async def test_personal_library_wins_dedup_and_group_libraries_pull_only_by_default(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="1",
        group_ids=["99"],
        allow_group_folder_push=False,
        enabled=True,
        prefer_local_api=False,
        sync_notes=False,
    )

    fake = FakeZoteroWebClient()
    personal = fake.ensure_library("users/1", version=5)
    group = fake.ensure_library("groups/99", version=3)

    # Same DOI in BOTH personal user:1 and group:99
    shared_doi = "10.1000/shared-paper"
    personal["items"] = [
        _zotero_item("PERS_SHARED", 5, title="Shared Paper", doi=shared_doi),
        _zotero_pdf_attachment("ATT_PS", "PERS_SHARED", version=5),
    ]
    personal["pdfs"]["ATT_PS"] = _make_pdf_bytes("Shared Paper")

    group["items"] = [
        _zotero_item("GRP_SHARED", 3, title="Shared Paper (Group Copy)", doi=shared_doi),
        _zotero_pdf_attachment("ATT_GS", "GRP_SHARED", version=3),
        _zotero_item("GRP_ONLY", 3, title="Lab Group Exclusive Paper", doi="10.1000/group-only"),
        _zotero_pdf_attachment("ATT_GO", "GRP_ONLY", version=3),
    ]
    group["pdfs"]["ATT_GS"] = _make_pdf_bytes("Shared Paper")
    group["pdfs"]["ATT_GO"] = _make_pdf_bytes("Lab Group Exclusive Paper")

    s1 = await sync_user_library(username, web_client=fake)
    assert s1["pulled"] == 2  # Shared paper (from user:1) + Group-only paper (from group:99)

    docs = db.db_list_documents(username)
    assert len(docs) == 2  # Zero duplicates for shared DOI!

    by_doi = {d["metadata"]["bibliography"]["doi"]: d for d in docs}
    shared_doc = by_doi[shared_doi]
    group_only_doc = by_doi["10.1000/group-only"]

    shared_link = db.db_get_zotero_link_by_local(username, "item", shared_doc["id"])
    assert shared_link["zotero_library"] == "user:1"
    assert shared_link["zotero_key"] == "PERS_SHARED"

    group_link = db.db_get_zotero_link_by_local(username, "item", group_only_doc["id"])
    assert group_link["zotero_library"] == "group:99"
    assert group_link["zotero_key"] == "GRP_ONLY"

    # Add a brand new EasyPaper folder + doc AND edit the group-linked doc while allow_group_folder_push == 0
    new_folder = db.db_create_folder("f-new", username, "Private Ideas", None, "#64748b")
    _seed_doc(
        isolated_dirs,
        "doc-private",
        username,
        "Brand New Private Paper",
        bib={
            "citekey": "alice2026private",
            "entry_type": "article",
            "title": "Brand New Private Paper",
            "authors": ["Alice Smith"],
            "year": 2026,
            "doi": "10.1000/private-new",
        },
        folder_id=new_folder["id"],
    )
    g_meta = dict(group_only_doc["metadata"])
    g_meta["bibliography"] = {**g_meta["bibliography"], "pages": "42-55"}
    db.db_update_document_metadata(group_only_doc["id"], g_meta)

    fake.calls.clear()
    s2 = await sync_user_library(username, web_client=fake)
    assert s2["pushed"] == 2  # 1 new folder + 1 new doc to users/1 ONLY

    # Verify ZERO outbound writes to groups/99 while allow_group_folder_push == 0
    group_writes = [
        c for c in fake.calls if c[1] == "groups/99" and c[0] in ("write_items", "write_collections", "patch_item")
    ]
    assert group_writes == []
    private_link = db.db_get_zotero_link_by_local(username, "item", "doc-private")
    assert private_link["zotero_library"] == "user:1"
    folder_link = db.db_get_zotero_link_by_local(username, "collection", "f-new")
    assert folder_link["zotero_library"] == "user:1"

    # Now enable allow_group_folder_push = True AND add another new local doc
    db.db_upsert_zotero_connection(username, allow_group_folder_push=True)
    _seed_doc(
        isolated_dirs,
        "doc-private-2",
        username,
        "Another Private Paper",
        bib={
            "citekey": "alice2026private2",
            "entry_type": "misc",
            "title": "Another Private Paper",
            "authors": ["Alice Smith"],
            "year": 2026,
        },
    )
    fake.calls.clear()
    s3 = await sync_user_library(username, web_client=fake)
    assert s3["pushed"] == 2  # existing group-linked doc patch to groups/99 + new local doc to users/1

    group_patches = [c for c in fake.calls if c[0] == "patch_item" and c[1] == "groups/99"]
    assert len(group_patches) == 1
    assert group_patches[0][2]["key"] == "GRP_ONLY"
    assert group_patches[0][2]["payload"]["pages"] == "42-55"

    # Newly created local doc STILL pushed exclusively to personal library user:1!
    private2_link = db.db_get_zotero_link_by_local(username, "item", "doc-private-2")
    assert private2_link["zotero_library"] == "user:1"


# ── 5. Tags opt-in toggles & closed ontology untouched ───────────────────────


async def test_tags_opt_in_toggles_and_closed_ontology_untouched(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="105",
        enabled=True,
        prefer_local_api=False,
        sync_notes=False,
        sync_tags=True,
        sync_auto_tags=False,
        push_ai_tags=False,
    )

    ai_paper_tags = normalize_tag_items(
        [
            {"name": "Language Modeling", "role": "primary_topic", "confidence": 0.95},
            {"name": "Natural Language Processing", "role": "domain", "confidence": 0.9},
        ],
        source="ai",
    )
    doc = _seed_doc(
        isolated_dirs,
        "doc-tags",
        username,
        "Tagged Paper",
        bib={
            "citekey": "vaswani2017tagged",
            "entry_type": "inproceedings",
            "title": "Tagged Paper",
            "authors": ["Ashish Vaswani"],
            "year": 2017,
            "doi": "10.1000/tagged-paper",
        },
        extra_meta={
            "user_tags": ["must-read"],
            "paper_tags": ai_paper_tags,
            "categories": ["Language Modeling", "Natural Language Processing"],
        },
    )

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/105", version=2)
    lib["items"] = [
        _zotero_item(
            "ITEM_TAG",
            2,
            title="Tagged Paper",
            doi="10.1000/tagged-paper",
            tags=[
                {"tag": "manual-zotero", "type": 0},
                {"tag": "Auto-Topic-Type1", "type": 1},
            ],
        )
    ]

    # Sync 1: sync_auto_tags=0, push_ai_tags=0
    await sync_user_library(username, web_client=fake)
    refreshed = db.db_get_document(doc["id"])
    assert "manual-zotero" in refreshed["metadata"]["user_tags"]
    assert "must-read" in refreshed["metadata"]["user_tags"]
    assert "Auto-Topic-Type1" not in refreshed["metadata"]["user_tags"]
    # Closed ontology untouched
    assert refreshed["metadata"]["paper_tags"] == ai_paper_tags
    assert refreshed["metadata"]["categories"] == ["Language Modeling", "Natural Language Processing"]

    # Outbound push with push_ai_tags=0 must omit AI ontology tags while keeping manual tags
    pushed_tags = [t["tag"] for t in lib["items"][0]["data"]["tags"]]
    assert "must-read" in pushed_tags
    assert "manual-zotero" in pushed_tags
    assert "Language Modeling" not in pushed_tags
    assert "Natural Language Processing" not in pushed_tags
    # Remote type=1 auto-tag preserved on Zotero side rather than stripped
    assert any(t["tag"] == "Auto-Topic-Type1" and t.get("type") == 1 for t in lib["items"][0]["data"]["tags"])

    # Enable sync_auto_tags=1 and push_ai_tags=1
    db.db_upsert_zotero_connection(username, sync_auto_tags=True, push_ai_tags=True)
    lib["version"] += 1
    lib["items"][0]["version"] = lib["version"]
    lib["items"][0]["data"]["version"] = lib["version"]

    await sync_user_library(username, web_client=fake)
    refreshed2 = db.db_get_document(doc["id"])
    assert "Auto-Topic-Type1" in refreshed2["metadata"]["user_tags"]
    # Closed ontology STILL completely untouched by Zotero pull
    assert refreshed2["metadata"]["paper_tags"] == ai_paper_tags
    assert refreshed2["metadata"]["categories"] == ["Language Modeling", "Natural Language Processing"]

    pushed_tags2 = [t["tag"] for t in lib["items"][0]["data"]["tags"]]
    assert "Language Modeling" in pushed_tags2
    assert "Natural Language Processing" in pushed_tags2


# ── 6. Managed child note, external_notes, and note_edit resolutions ─────────


async def test_managed_child_note_external_notes_and_note_edit_resolutions(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="106",
        enabled=True,
        prefer_local_api=False,
        sync_notes=True,
    )

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/106", version=3)
    lib["items"] = [
        _zotero_item("ITEM_N", 3, title="Note Paper", doi="10.1000/note-paper"),
        _zotero_pdf_attachment("ATT_N", "ITEM_N", version=3),
        _zotero_note(
            "HAND_NOTE",
            "ITEM_N",
            "<h3>Author's Hand Note</h3><p>Never overwrite this note!</p>",
            version=3,
            tags=[{"tag": "personal"}],
        ),
    ]
    lib["pdfs"]["ATT_N"] = _make_pdf_bytes("Note Paper")

    # Sync 1: Pull item + hand-written note; add local highlight + memo and push managed note
    await sync_user_library(username, web_client=fake)
    doc = db.db_list_documents(username)[0]
    doc_id = doc["id"]

    # Hand-written note imported into external_notes
    ext_notes = doc["metadata"].get("external_notes") or []
    assert len(ext_notes) == 1
    assert ext_notes[0]["zotero_key"] == "HAND_NOTE"
    assert "Never overwrite this note!" in ext_notes[0]["content_md"]

    # Add PDF page-anchored annotations and memos
    db.db_put_annotations(doc_id, {"page_1": [{"id": "hl-1", "text": "Key highlight on p1", "type": "highlight"}]})
    db.db_put_memos(doc_id, {"page_1": [{"id": "m-1", "sentenceText": "Anchor text", "content": "My PDF memo v1"}]})

    # Sync 2: Pushes managed child note tagged `easypaper-sync` WITHOUT touching HAND_NOTE
    s2 = await sync_user_library(username, web_client=fake)
    assert s2["pushed"] >= 1
    hand_note_item = next(i for i in lib["items"] if i["key"] == "HAND_NOTE")
    assert "Never overwrite this note!" in hand_note_item["data"]["note"]

    note_link = db.db_get_zotero_link_by_local(username, "note", doc_id)
    assert note_link is not None
    managed_key = note_link["zotero_key"]
    assert managed_key != "HAND_NOTE"
    managed_item = next(i for i in lib["items"] if i["key"] == managed_key)
    assert MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id) in managed_item["data"]["note"]
    assert any(t["tag"] == MANAGED_NOTE_TAG for t in managed_item["data"]["tags"])

    # Trigger note_edit conflict #1: edit local memo AND edit remote managed note simultaneously
    db.db_put_memos(
        doc_id,
        {"page_1": [{"id": "m-2", "sentenceText": "Anchor text 2", "content": "My PDF memo v2"}]},
    )
    memos_before_kr = db.db_get_memos(doc_id)["data"]
    anns_before_kr = db.db_get_annotations(doc_id)["data"]
    lib["version"] += 1
    managed_item["version"] = lib["version"]
    managed_item["data"]["version"] = lib["version"]
    managed_item["data"]["note"] = (
        f"{MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id)}\n<p>Remote Zotero edit alpha</p>"
    )

    s3 = await sync_user_library(username, web_client=fake)
    assert s3["conflicts_opened"] == 1
    open_conflicts = db.db_list_zotero_conflicts(username, status="open")
    assert len(open_conflicts) == 1
    assert open_conflicts[0]["conflict_kind"] == "note_edit"

    # Resolve with keep_remote: updates external_notes while leaving PDF memos & annotations intact!
    res_remote = await resolve_zotero_conflict(username, open_conflicts[0]["id"], "keep_remote", web_client=fake)
    assert res_remote["status"] == "resolved"
    doc_after_kr = db.db_get_document(doc_id)
    ext_after_kr = doc_after_kr["metadata"].get("external_notes") or []
    assert any("Remote Zotero edit alpha" in n["content_md"] for n in ext_after_kr)
    # PDF page-anchored memos & annotations completely untouched
    memos_after_kr = db.db_get_memos(doc_id)
    anns_after_kr = db.db_get_annotations(doc_id)
    assert memos_after_kr["data"] == memos_before_kr
    assert anns_after_kr["data"] == anns_before_kr

    # Trigger note_edit conflict #2 for keep_both resolution
    db.db_put_memos(
        doc_id,
        {"page_1": [{"id": "m-3", "sentenceText": "Anchor text 3", "content": "My PDF memo v3"}]},
    )
    memos_before_kb = db.db_get_memos(doc_id)["data"]
    anns_before_kb = db.db_get_annotations(doc_id)["data"]
    lib["version"] += 1
    managed_item["version"] = lib["version"]
    managed_item["data"]["version"] = lib["version"]
    managed_item["data"]["note"] = (
        f"{MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id)}\n<p>Remote Zotero edit beta</p>"
    )

    s4 = await sync_user_library(username, web_client=fake)
    assert s4["conflicts_opened"] == 1
    c2 = db.db_list_zotero_conflicts(username, status="open")[0]
    assert c2["conflict_kind"] == "note_edit"

    res_both = await resolve_zotero_conflict(username, c2["id"], "keep_both", web_client=fake)
    assert res_both["status"] == "resolved"
    assert res_both["resolution"] == "keep_both"

    # 1. An unlinked Zotero note copy preserving remote beta exists (without easypaper-sync tag/header)
    unlinked_copies = [
        i
        for i in lib["items"]
        if (i.get("data") or {}).get("itemType") == "note"
        and i["key"] not in ("HAND_NOTE", managed_key)
    ]
    assert len(unlinked_copies) == 1
    assert "Remote Zotero edit beta" in unlinked_copies[0]["data"]["note"]
    assert MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id) not in unlinked_copies[0]["data"]["note"]
    assert not any(t["tag"] == MANAGED_NOTE_TAG for t in unlinked_copies[0]["data"].get("tags", []))

    # 2. Remote version saved in external_notes while PDF memos/annotations intact
    doc_after_kb = db.db_get_document(doc_id)
    assert any("Remote Zotero edit beta" in n["content_md"] for n in doc_after_kb["metadata"]["external_notes"])
    assert db.db_get_memos(doc_id)["data"] == memos_before_kb
    assert db.db_get_annotations(doc_id)["data"] == anns_before_kb

    # 3. Managed note pushed with EasyPaper content & header
    managed_after_kb = next(i for i in lib["items"] if i["key"] == managed_key)
    assert MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id) in managed_after_kb["data"]["note"]
    assert "My PDF memo v3" in managed_after_kb["data"]["note"]
    assert any(t["tag"] == MANAGED_NOTE_TAG for t in managed_after_kb["data"]["tags"])


# ── 7. Deletion policies, local_only exclusion, single-authority, 429, Lab ───


async def test_deletion_policies_local_only_exclusion_and_single_authority(isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    alice = "alice"
    bob = "bob"

    # Single-authority guard: remote desktop enabled -> 409 zotero_delegated_to_remote
    remote_app = SimpleNamespace(
        state=SimpleNamespace(desktop_connections=SimpleNamespace(config={"enabled": True}))
    )
    with pytest.raises(HTTPException) as exc_remote:
        await sync_user_library(alice, app=remote_app)
    assert exc_remote.value.status_code == 409
    assert exc_remote.value.detail["code"] == "zotero_delegated_to_remote"

    # Offline desktop user -> 409 zotero_delegated_to_remote
    with pytest.raises(HTTPException) as exc_offline:
        await sync_user_library("offline-deadbeef")
    assert exc_offline.value.status_code == 409
    assert exc_offline.value.detail["code"] == "zotero_delegated_to_remote"

    # Fail immediately if web_import.fetch_url is ever invoked for local_only items
    def _forbid_local_only_fetch(url: str, *args, **kwargs):
        raise AssertionError(f"web_import.fetch_url must never be called for local_only docs: {url}")

    monkeypatch.setattr("services.web_import.fetch_url", _forbid_local_only_fetch)

    # Seed alice's connection & bob's separate paper for Lab Mode isolation check
    db.db_upsert_zotero_connection(
        alice,
        user_id="107",
        enabled=True,
        prefer_local_api=False,
        sync_notes=False,
        remote_delete_policy="trash",
        local_delete_policy="unlink_only",
    )
    _seed_doc(
        isolated_dirs,
        "bob-doc-1",
        bob,
        "Bob Secret Paper",
        bib={"citekey": "bob2026secret", "entry_type": "article", "title": "Bob Secret Paper", "year": 2026},
    )

    # Seed a Zotero-linked folder and place alice-local-only INSIDE it -> MUST still be excluded!
    db.db_create_folder("folder-linked-lo", alice, "Linked Folder", None, "#64748b")
    db.db_upsert_zotero_link(
        alice,
        "collection",
        "folder-linked-lo",
        "user:107",
        "COL_LINKED",
        last_synced_version=1,
        base_snapshot={"name": "Linked Folder", "parent_collection_key": None},
    )

    # Seed alice's local_only document inside the Zotero-linked folder -> MUST be excluded with zero outbound calls
    _seed_doc(
        isolated_dirs,
        "alice-local-only",
        alice,
        "Confidential Local Only Paper",
        bib={
            "citekey": "alice2026local",
            "entry_type": "article",
            "title": "Confidential Local Only Paper",
            "year": 2026,
            "arxiv_id": "2601.99999",
        },
        processing_policy="local_only",
        folder_id="folder-linked-lo",
    )

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/107", version=2)
    lib["collections"] = [_zotero_collection("COL_LINKED", "Linked Folder", version=2)]
    lib["items"] = [
        _zotero_item("REM_TRASH", 2, title="Will Be Trashed Remotely", doi="10.1000/rem-trash"),
        _zotero_pdf_attachment("ATT_RT", "REM_TRASH", version=2),
        _zotero_item("REM_UNLINK", 2, title="Will Be Unlinked Remotely", doi="10.1000/rem-unlink"),
        _zotero_pdf_attachment("ATT_RU", "REM_UNLINK", version=2),
        _zotero_item("REM_CONFLICT", 2, title="Edit Vs Remote Delete", doi="10.1000/rem-conflict"),
        _zotero_pdf_attachment("ATT_RC", "REM_CONFLICT", version=2),
        _zotero_item("REM_FLIP_LO", 2, title="Flipped To Local Only Before Remote Delete", doi="10.1000/rem-flip-lo"),
        _zotero_pdf_attachment("ATT_FL", "REM_FLIP_LO", version=2),
        _zotero_item("LOC_UNLINK", 2, title="Local Trash Unlink Only", doi="10.1000/loc-unlink"),
        _zotero_pdf_attachment("ATT_LU", "LOC_UNLINK", version=2),
        _zotero_item("LOC_MIRROR", 2, title="Local Trash Mirror", doi="10.1000/loc-mirror"),
        _zotero_pdf_attachment("ATT_LM", "LOC_MIRROR", version=2),
    ]
    for att_k in ("ATT_RT", "ATT_RU", "ATT_RC", "ATT_FL", "ATT_LU", "ATT_LM"):
        lib["pdfs"][att_k] = _make_pdf_bytes(att_k)

    # Dry run first: zero DB writes & zero outbound writes, counts accurate
    dry_summary = await sync_user_library(alice, dry_run=True, web_client=fake)
    assert dry_summary["excluded_local_only"] == 1
    assert db.db_list_zotero_links(alice, entity_type="item") == []
    assert not any(c[0] in ("write_items", "patch_item", "write_collections") for c in fake.calls)

    # Real initial sync
    fake.calls.clear()
    s1 = await sync_user_library(alice, web_client=fake)
    assert s1["pulled"] == 6
    assert s1["excluded_local_only"] == 1
    # Zero outbound calls for local_only or bob's doc
    assert not any(c[0] in ("write_items", "patch_item") for c in fake.calls)
    assert db.db_get_zotero_link_by_local(alice, "item", "alice-local-only") is None
    assert db.db_list_zotero_links(bob) == []

    # Map zotero_key -> local doc_id
    links_by_key = {l["zotero_key"]: l["local_id"] for l in db.db_list_zotero_links(alice, entity_type="item")}

    # Edit REM_CONFLICT locally so remote delete triggers edit_vs_remote_delete
    rc_doc = db.db_get_document(links_by_key["REM_CONFLICT"])
    rc_meta = dict(rc_doc["metadata"])
    rc_meta["bibliography"] = {**rc_meta["bibliography"], "year": 2025}
    db.db_update_document_metadata(rc_doc["id"], rc_meta)

    # Flip previously synced REM_FLIP_LO to local_only AND edit its title locally before remote deletion
    flip_doc_id = links_by_key["REM_FLIP_LO"]
    flip_doc = db.db_get_document(flip_doc_id)
    flip_meta = dict(flip_doc["metadata"])
    flip_meta["bibliography"] = {**flip_meta["bibliography"], "title": "Confidential Local Only Edit"}
    db.db_update_document_metadata(flip_doc_id, flip_meta)
    db.db_update_processing_policy(flip_doc_id, "local_only")
    db.db_upsert_zotero_link(alice, "note", flip_doc_id, "user:107", "NOTE_FLIP_LO", last_synced_version=2)

    # Remotely delete REM_TRASH, REM_CONFLICT, and REM_FLIP_LO (policy=trash)
    lib["version"] = 3
    lib["items"] = [i for i in lib["items"] if i["key"] not in ("REM_TRASH", "REM_CONFLICT", "REM_FLIP_LO")]
    lib["deleted"] = {
        "collections": [],
        "items": ["REM_TRASH", "REM_CONFLICT", "REM_FLIP_LO"],
        "searches": [],
        "tags": [],
        "settings": [],
    }

    # Locally trash LOC_UNLINK while local_delete_policy == 'unlink_only'
    db.db_soft_delete_document(links_by_key["LOC_UNLINK"])

    fake.calls.clear()
    s2 = await sync_user_library(alice, web_client=fake)
    assert s2["conflicts_opened"] == 1
    assert s2["excluded_local_only"] == 2

    # REM_TRASH moved to EasyPaper trash & unlinked
    assert db.db_get_document(links_by_key["REM_TRASH"])["is_deleted"] == 1
    assert db.db_get_zotero_link_by_local(alice, "item", links_by_key["REM_TRASH"]) is None

    # REM_FLIP_LO (flipped to local_only) is NEVER soft-deleted and NEVER opens a conflict; only stale links removed
    assert db.db_get_document(flip_doc_id)["is_deleted"] == 0
    assert db.db_get_zotero_link_by_local(alice, "item", flip_doc_id) is None
    assert db.db_get_zotero_link_by_local(alice, "note", flip_doc_id) is None

    # REM_CONFLICT NOT trashed; edit_vs_remote_delete conflict opened ONLY for REM_CONFLICT
    assert db.db_get_document(links_by_key["REM_CONFLICT"])["is_deleted"] == 0
    open_c = db.db_list_zotero_conflicts(alice, status="open")
    assert len(open_c) == 1
    assert open_c[0]["local_id"] == links_by_key["REM_CONFLICT"]
    assert open_c[0]["conflict_kind"] == "edit_vs_remote_delete"

    # Lab Mode cross-user isolation: bob cannot resolve alice's conflict
    with pytest.raises(HTTPException) as exc_iso:
        await resolve_zotero_conflict(bob, open_c[0]["id"], "keep_remote", web_client=fake)
    assert exc_iso.value.status_code == 404

    # LOC_UNLINK: link deleted locally with ZERO outbound patch_item calls to Zotero
    assert db.db_get_zotero_link_by_local(alice, "item", links_by_key["LOC_UNLINK"]) is None
    assert not any(
        c[0] == "patch_item" and c[2]["key"] == "LOC_UNLINK" for c in fake.calls
    )

    # Switch remote_delete_policy='unlink_only' and local_delete_policy='mirror_trash'
    db.db_upsert_zotero_connection(alice, remote_delete_policy="unlink_only", local_delete_policy="mirror_trash")
    lib["version"] = 4
    lib["items"] = [i for i in lib["items"] if i["key"] != "REM_UNLINK"]
    lib["deleted"] = {"collections": [], "items": ["REM_UNLINK"], "searches": [], "tags": [], "settings": []}
    db.db_soft_delete_document(links_by_key["LOC_MIRROR"])

    fake.calls.clear()
    s3 = await sync_user_library(alice, web_client=fake)
    assert s3["pushed"] == 1
    # REM_UNLINK kept active in EasyPaper (is_deleted == 0), only unlinked and NOT resurrected
    assert db.db_get_document(links_by_key["REM_UNLINK"])["is_deleted"] == 0
    assert db.db_get_zotero_link_by_local(alice, "item", links_by_key["REM_UNLINK"]) is None
    assert not any(c[0] == "write_items" for c in fake.calls)
    # LOC_MIRROR mirrored delete to Zotero (`deleted: 1`)
    mirror_patches = [c for c in fake.calls if c[0] == "patch_item" and c[2]["key"] == "LOC_MIRROR"]
    assert len(mirror_patches) == 1
    assert mirror_patches[0][2]["payload"] == {"deleted": 1}

    # HTTP 429 + Backoff persisted in backoff_until, and subsequent non-forced sync skips API calls
    fake.fetch_error = ZoteroRateLimitError(backoff_seconds=120)
    fake.calls.clear()
    s4 = await sync_user_library(alice, web_client=fake)
    assert any(
        (e.get("code") if isinstance(e, dict) else str(e)) == "zotero_rate_limited"
        for e in s4["errors"]
    )
    conn_after_429 = db.db_get_zotero_connection(alice)
    assert conn_after_429["backoff_until"] is not None
    backoff_dt = datetime.fromisoformat(conn_after_429["backoff_until"])
    assert backoff_dt > datetime.now(timezone.utc) + timedelta(seconds=60)

    # While backoff_until is active, non-forced sync makes ZERO API calls
    fake.fetch_error = None
    fake.calls.clear()
    s5 = await sync_user_library(alice, web_client=fake)
    assert fake.calls == []
    assert any(
        (e.get("code") if isinstance(e, dict) else str(e)) == "zotero_backoff_active"
        for e in s5["errors"]
    )


# ── 8. Zotero 7 Local import registers zotero_links for later Web pairing ────


async def test_local_zotero_import_registers_links_for_later_web_pairing(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"

    local = FakeZoteroLocalClient()
    local.collections = [
        _zotero_collection("LCOL_ROOT", "Local Root", version=1, parent_collection=False),
        _zotero_collection("LCOL_SUB", "Local Sub", version=1, parent_collection="LCOL_ROOT"),
    ]
    # Intentionally omit DOI so later Web pairing MUST match by zotero_key, not DOI!
    local.items = [
        _zotero_item(
            "PAIR_KEY_1",
            4,
            title="Local Zotero Paper Without DOI",
            date="2023",
            proceedings_title="EMNLP",
            collections=["LCOL_SUB", "LCOL_ROOT"],
            tags=[{"tag": "local-tag", "type": 0}, {"tag": "auto-ignored", "type": 1}],
        ),
    ]
    local.children["PAIR_KEY_1"] = [
        _zotero_pdf_attachment("LATT_1", "PAIR_KEY_1", version=4, filename="local_paper.pdf"),
        _zotero_note("LNOTE_1", "PAIR_KEY_1", "<p>Local hand-written note</p>", version=4),
    ]
    local.pdfs["LATT_1"] = _make_pdf_bytes("Local Zotero Paper Without DOI")

    # Import BEFORE configuring Zotero Web API
    res_local = await import_from_zotero_local(username, fetch_pdfs=True, local_client=local)
    assert res_local["imported"] == 1
    assert res_local["pending_pdfs"] == 0
    assert res_local["errors"] == []

    docs = db.db_list_documents(username)
    assert len(docs) == 1
    doc = docs[0]
    assert "local-tag" in doc["metadata"]["user_tags"]
    assert "auto-ignored" not in doc["metadata"]["user_tags"]
    assert any("Local hand-written note" in n["content_md"] for n in doc["metadata"]["external_notes"])

    # Verify folder hierarchy & zotero_links recorded
    folders = {f["name"]: f for f in db.db_list_folders(username)}
    assert folders["Local Sub"]["parent_id"] == folders["Local Root"]["id"]
    item_link = db.db_get_zotero_link_by_local(username, "item", doc["id"])
    assert item_link is not None
    assert item_link["zotero_key"] == "PAIR_KEY_1"
    assert item_link["base_snapshot"]["secondary_collection_keys"] == ["LCOL_ROOT"]

    # Now connect Zotero Web API (user_id=777) where the SAME key has a renamed title (no DOI!)
    db.db_upsert_zotero_connection(
        username,
        user_id="777",
        enabled=True,
        prefer_local_api=False,
        sync_notes=False,
    )
    web = FakeZoteroWebClient()
    wlib = web.ensure_library("users/777", version=5)
    wlib["collections"] = list(local.collections)
    wlib["items"] = [
        _zotero_item(
            "PAIR_KEY_1",
            5,
            title="Renamed On Web Zotero",
            date="2023",
            proceedings_title="EMNLP",
            collections=["LCOL_SUB", "LCOL_ROOT"],
            tags=[{"tag": "local-tag", "type": 0}],
        ),
        _zotero_pdf_attachment("LATT_1", "PAIR_KEY_1", version=5, filename="local_paper.pdf"),
    ]
    wlib["pdfs"]["LATT_1"] = _make_pdf_bytes("Renamed On Web Zotero")

    res_web = await sync_user_library(username, web_client=web)
    assert res_web["errors"] == []
    # Matched immediately by zotero_key with ZERO duplicates!
    docs_after = db.db_list_documents(username)
    assert len(docs_after) == 1
    assert docs_after[0]["id"] == doc["id"]
    assert docs_after[0]["metadata"]["bibliography"]["title"] == "Renamed On Web Zotero"

    upgraded_link = db.db_get_zotero_link_by_local(username, "item", doc["id"])
    assert upgraded_link["zotero_library"] == "user:777"
    assert upgraded_link["zotero_key"] == "PAIR_KEY_1"
    assert upgraded_link["last_synced_version"] == 5


# ── 9. SecretStore isolation & zero API key leak ─────────────────────────────


async def test_secret_store_isolation_and_no_api_key_leak(isolated_dirs, monkeypatch):
    import httpx

    db = isolated_dirs["db"]
    username = "alice"
    secret_key = "zot-ultra-secret-do-not-leak-999"
    db.db_upsert_zotero_connection(username, user_id="555", enabled=True, prefer_local_api=False)

    # Missing secret -> 409 zotero_api_key_missing
    secrets.memory.pop(f"zotero:{username}", None)
    with pytest.raises(HTTPException) as exc_missing:
        await sync_user_library(username)
    assert exc_missing.value.status_code == 409
    assert exc_missing.value.detail["code"] == "zotero_api_key_missing"

    # Store in SecretStore (session memory); mock ZoteroWebClient's underlying httpx client
    # to return HTTP 401 echoing the key -> verify key is redacted everywhere!
    secrets.put(f"zotero:{username}", {"api_key": secret_key}, persist=False)
    try:
        def error_handler(request: httpx.Request) -> httpx.Response:
            assert request.headers.get("Zotero-API-Key") == secret_key
            return httpx.Response(401, text=f"Invalid key {secret_key}")

        orig_init = zotero_sync.ZoteroWebClient.__init__

        def patched_init(self, api_key: str, *, client=None):
            transport = httpx.MockTransport(error_handler)
            orig_init(self, api_key, client=httpx.AsyncClient(transport=transport))
            self._owns_client = True

        monkeypatch.setattr(zotero_sync.ZoteroWebClient, "__init__", patched_init)

        summary = await sync_user_library(username)
        assert len(summary["errors"]) == 1
        assert summary["errors"][0]["code"] == "zotero_auth_failed"
        assert secret_key not in str(summary)

        # Verify raw API key never persisted anywhere in SQLite
        conn_row = db.db_get_zotero_connection(username)
        assert secret_key not in str(conn_row)
        raw_db_bytes = isolated_dirs["db_path"].read_bytes()
        assert secret_key.encode("utf-8") not in raw_db_bytes
    finally:
        secrets.delete(f"zotero:{username}")


# ── 10. Additional conflict resolutions & local PDF preference on Web sync ───


async def test_conflict_resolutions_edge_cases_and_local_pdf_preference(isolated_dirs):
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="108",
        group_ids=["88"],
        allow_group_folder_push=False,
        enabled=True,
        prefer_local_api=True,
        sync_notes=False,
        local_delete_policy="mirror_trash",
    )

    fake_web = FakeZoteroWebClient()
    plib = fake_web.ensure_library("users/108", version=2)
    plib["items"] = [
        _zotero_item("LOCPREF1", 2, title="Local Preferred PDF Paper", doi="10.1000/loc-pref"),
        _zotero_pdf_attachment("LP_ATT", "LOCPREF1", version=2, filename="locpref.pdf"),
    ]
    # Deliberately omit LP_ATT from fake_web.pdfs so ONLY local_client can supply the PDF!
    fake_local = FakeZoteroLocalClient()
    fake_local.pdfs["LP_ATT"] = _make_pdf_bytes("Local Preferred PDF Paper")

    glib = fake_web.ensure_library("groups/88", version=2)
    glib["items"] = [
        _zotero_item("GRP_CONF", 2, title="Group Conflict Paper", doi="10.1000/grp-conf"),
        _zotero_pdf_attachment("GC_ATT", "GRP_CONF", version=2),
    ]
    glib["pdfs"]["GC_ATT"] = _make_pdf_bytes("Group Conflict Paper")

    s1 = await sync_user_library(username, web_client=fake_web, local_client=fake_local)
    assert s1["pulled"] == 2
    assert any(c == ("download_attachment_pdf", "LP_ATT") for c in fake_local.calls)
    assert not any(
        c[0] == "download_attachment_pdf" and c[2]["item_key"] == "LP_ATT" for c in fake_web.calls
    )

    links = {l["zotero_key"]: l for l in db.db_list_zotero_links(username, entity_type="item")}
    grp_doc_id = links["GRP_CONF"]["local_id"]
    pers_doc_id = links["LOCPREF1"]["local_id"]

    # Create field_edit conflict on group item; keep_local blocked (409) when allow_group_folder_push=0,
    # while keep_remote succeeds and preserves locked citekey!
    gdoc = db.db_get_document(grp_doc_id)
    gmeta = dict(gdoc["metadata"])
    gmeta["bibliography"] = {
        **gmeta["bibliography"],
        "title": "Local Group Title",
        "citekey": "locked_grp_key",
        "citekey_locked": True,
    }
    db.db_update_document_metadata(grp_doc_id, gmeta)
    glib["version"] = 3
    glib["items"][0]["version"] = 3
    glib["items"][0]["data"]["version"] = 3
    glib["items"][0]["data"]["title"] = "Remote Group Title"

    s2 = await sync_user_library(username, web_client=fake_web, local_client=fake_local)
    assert s2["conflicts_opened"] == 1
    grp_conflict = db.db_list_zotero_conflicts(username, status="open")[0]

    with pytest.raises(HTTPException) as exc_grp:
        await resolve_zotero_conflict(username, grp_conflict["id"], "keep_local", web_client=fake_web)
    assert exc_grp.value.status_code == 409
    assert exc_grp.value.detail["code"] == "zotero_group_push_disabled"

    res_kr = await resolve_zotero_conflict(username, grp_conflict["id"], "keep_remote", web_client=fake_web)
    assert res_kr["status"] == "resolved"
    gdoc_after = db.db_get_document(grp_doc_id)
    assert gdoc_after["metadata"]["bibliography"]["title"] == "Remote Group Title"
    assert gdoc_after["metadata"]["bibliography"]["citekey"] == "locked_grp_key"

    # Trigger edit_vs_local_delete: locally trash pers_doc while remote version bumped (412 on mirror_trash)
    db.db_soft_delete_document(pers_doc_id)
    plib["version"] = 4
    plib["items"][0]["version"] = 4
    plib["items"][0]["data"]["version"] = 4
    plib["items"][0]["data"]["title"] = "Concurrent Remote Edit Before Delete"

    # Force link version mismatch by bypassing pull on version 4 (simulate concurrent write between pull and push)
    db.db_upsert_zotero_connection(username, last_library_version=4)
    s3 = await sync_user_library(username, web_client=fake_web, local_client=fake_local)
    assert s3["conflicts_opened"] == 1
    del_conflict = db.db_list_zotero_conflicts(username, status="open")[0]
    assert del_conflict["conflict_kind"] == "edit_vs_local_delete"

    # Resolve edit_vs_local_delete with keep_local -> fetches fresh version (4) and mirrors delete cleanly!
    res_del = await resolve_zotero_conflict(username, del_conflict["id"], "keep_local", web_client=fake_web)
    assert res_del["status"] == "resolved"
    assert plib["items"][0]["data"].get("deleted") == 1
    assert db.db_get_zotero_link_by_local(username, "item", pers_doc_id) is None


# ── Fix Round 1 Regression Tests (Findings 1–7) ──────────────────────────────


async def test_handwritten_note_edit_with_managed_note_edit_no_spurious_conflict(isolated_dirs):
    """Finding 1: Editing a hand-written Zotero note + managed note on Zotero must NOT
    open a false note_edit conflict or duplicate Zotero notes into the managed child note."""
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(username, user_id="201", enabled=True, prefer_local_api=False, sync_notes=True)

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/201", version=2)
    lib["items"] = [
        _zotero_item("ITM_F1", 2, title="Notes Integrity Paper", doi="10.1000/f1-notes"),
        _zotero_pdf_attachment("ATT_F1", "ITM_F1", version=2),
        _zotero_note("HAND_F1", "ITM_F1", "<p>Hand note v1</p>", version=2),
    ]
    lib["pdfs"]["ATT_F1"] = _make_pdf_bytes("Notes Integrity Paper")

    await sync_user_library(username, web_client=fake)
    doc = db.db_list_documents(username)[0]
    doc_id = doc["id"]

    # Add a local memo so EasyPaper pushes its managed child note
    db.db_put_memos(doc_id, {"page_1": [{"id": "m-f1", "sentenceText": "Quote", "content": "Local memo v1"}]})
    await sync_user_library(username, web_client=fake)
    note_link = db.db_get_zotero_link_by_local(username, "note", doc_id)
    assert note_link is not None
    managed_key = note_link["zotero_key"]
    managed_item = next(i for i in lib["items"] if i["key"] == managed_key)
    assert "Hand note v1" not in managed_item["data"]["note"]

    # Remotely edit BOTH the hand-written note AND the managed note (ZERO local EasyPaper edits!)
    hand_item = next(i for i in lib["items"] if i["key"] == "HAND_F1")
    lib["version"] += 1
    hand_item["version"] = lib["version"]
    hand_item["data"]["version"] = lib["version"]
    hand_item["data"]["note"] = "<p>Hand note v2 edited in Zotero</p>"
    managed_item["version"] = lib["version"]
    managed_item["data"]["version"] = lib["version"]
    managed_item["data"]["note"] = f"{MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id)}\n<p>Remote managed edit</p>"

    fake.calls.clear()
    s_remote = await sync_user_library(username, web_client=fake)
    assert s_remote["conflicts_opened"] == 0
    assert db.db_list_zotero_conflicts(username, status="open") == []
    assert not any(c[0] in ("patch_item", "write_items") for c in fake.calls)

    refreshed = db.db_get_document(doc_id)
    ext_texts = [n["content_md"] for n in refreshed["metadata"].get("external_notes") or []]
    assert any("Hand note v2 edited in Zotero" in t for t in ext_texts)
    assert any("Remote managed edit" in t for t in ext_texts)

    # Now trigger a genuine conflict and resolve with keep_both -> remote text must NOT
    # be re-embedded inside the pushed managed note's Document Notes section!
    db.db_put_memos(doc_id, {"page_1": [{"id": "m-f1-2", "sentenceText": "Q2", "content": "Local memo v2"}]})
    lib["version"] += 1
    managed_item["version"] = lib["version"]
    managed_item["data"]["version"] = lib["version"]
    managed_item["data"]["note"] = f"{MANAGED_NOTE_HEADER_FMT.format(doc_id=doc_id)}\n<p>Unique Remote Beta Text</p>"

    s_conf = await sync_user_library(username, web_client=fake)
    assert s_conf["conflicts_opened"] == 1
    conflict = db.db_list_zotero_conflicts(username, status="open")[0]
    await resolve_zotero_conflict(username, conflict["id"], "keep_both", web_client=fake)

    managed_after = next(i for i in lib["items"] if i["key"] == managed_key)
    assert "Unique Remote Beta Text" not in managed_after["data"]["note"]
    assert "Hand note v2 edited in Zotero" not in managed_after["data"]["note"]
    assert "Local memo v2" in managed_after["data"]["note"]


async def test_zotero_links_upgrades_and_stale_links_no_integrity_error(isolated_dirs):
    """Finding 2: Upgrading local:0 folder/item links during push, upgrading group->user
    when a group managed note link exists, and re-importing a trashed locally linked item
    must never raise sqlite3.IntegrityError."""
    db = isolated_dirs["db"]
    username = "alice"

    # Subcase A: local:0 folder & item imported BEFORE Web API connection; pull hits 304,
    # then push upgrades BOTH local:0 links to user:202 without IntegrityError!
    local = FakeZoteroLocalClient()
    local.collections = [_zotero_collection("LCOL_A", "Orig Folder", version=5)]
    local.items = [
        _zotero_item("LITM_A", 5, title="Local Upgrade Paper", date="2023", collections=["LCOL_A"])
    ]
    local.children["LITM_A"] = [_zotero_pdf_attachment("LATT_A", "LITM_A", version=5)]
    local.pdfs["LATT_A"] = _make_pdf_bytes("Local Upgrade Paper")

    res_loc = await import_from_zotero_local(username, fetch_pdfs=True, local_client=local)
    assert res_loc["imported"] == 1
    doc_a = db.db_list_documents(username)[0]
    folder_a = db.db_list_folders(username)[0]
    assert db.db_get_zotero_link_by_local(username, "collection", folder_a["id"])["zotero_library"] == "local:0"
    assert db.db_get_zotero_link_by_local(username, "item", doc_a["id"])["zotero_library"] == "local:0"

    # Configure Web API at version=5 (so pull gets 304 and does NOT upgrade links during pull)
    db.db_upsert_zotero_connection(
        username, user_id="202", enabled=True, prefer_local_api=False, last_library_version=5, sync_notes=False
    )
    fake = FakeZoteroWebClient()
    plib = fake.ensure_library("users/202", version=5)
    plib["collections"] = [_zotero_collection("LCOL_A", "Orig Folder", version=5)]
    plib["items"] = [_zotero_item("LITM_A", 5, title="Local Upgrade Paper", date="2023", collections=["LCOL_A"])]

    # Modify folder name and item pages locally -> push must upgrade local:0 -> user:202 cleanly
    db.db_update_folder(folder_a["id"], username, name="Renamed Folder")
    meta_a = dict(doc_a["metadata"])
    meta_a["bibliography"] = {**meta_a["bibliography"], "pages": "10-20"}
    db.db_update_document_metadata(doc_a["id"], meta_a)

    s_upg = await sync_user_library(username, web_client=fake)
    assert s_upg["errors"] == []
    assert s_upg["pushed"] == 2
    assert db.db_get_zotero_link_by_local(username, "collection", folder_a["id"])["zotero_library"] == "user:202"
    assert db.db_get_zotero_link_by_local(username, "item", doc_a["id"])["zotero_library"] == "user:202"
    # Verify folder mapping worked even while folder was local:0 (did not drop LCOL_A!)
    assert plib["items"][0]["data"]["collections"] == ["LCOL_A"]

    # Subcase B: Doc linked to group:99 WITH a group managed note link -> same DOI arrives in user:202
    doc_g = _seed_doc(
        isolated_dirs,
        "doc-grp-upg",
        username,
        "Group Then Personal Paper",
        bib={
            "citekey": "grp2024paper",
            "entry_type": "article",
            "title": "Group Then Personal Paper",
            "year": 2024,
            "doi": "10.1000/grp-to-pers",
        },
    )
    db.db_put_memos(doc_g["id"], {"page_1": [{"id": "mg-1", "content": "Group memo"}]})
    db.db_upsert_zotero_link(
        username, "item", doc_g["id"], "group:99", "GRP_ITM_1", last_synced_version=2, base_snapshot={}
    )
    db.db_upsert_zotero_link(
        username, "note", doc_g["id"], "group:99", "GRP_NOTE_1", last_synced_version=2, base_snapshot={"note_hash": "old"}
    )

    db.db_upsert_zotero_connection(username, sync_notes=True)
    plib["version"] += 1
    plib["items"].append(
        _zotero_item("PERS_ITM_1", plib["version"], title="Group Then Personal Paper", date="2024", doi="10.1000/grp-to-pers")
    )
    s_g2p = await sync_user_library(username, web_client=fake)
    assert s_g2p["errors"] == []
    assert db.db_get_zotero_link_by_local(username, "item", doc_g["id"])["zotero_library"] == "user:202"
    new_note_link = db.db_get_zotero_link_by_local(username, "note", doc_g["id"])
    assert new_note_link is not None
    assert new_note_link["zotero_library"] == "user:202"
    assert new_note_link["zotero_key"] != "GRP_NOTE_1"

    # Subcase C: Re-importing a locally linked item whose doc was trashed must not crash
    db.db_soft_delete_document(doc_a["id"])
    res_reimp = await import_from_zotero_local(username, fetch_pdfs=True, local_client=local)
    assert res_reimp["imported"] == 1
    assert res_reimp["errors"] == []
    active_after = [d for d in db.db_list_documents(username) if d["metadata"]["bibliography"]["title"] == "Local Upgrade Paper"]
    assert len(active_after) == 1
    assert active_after[0]["id"] != doc_a["id"]


async def test_surgical_patch_preserves_item_type_extra_and_non_author_creators(isolated_dirs):
    """Finding 3: Folder-only, tag-only, and single-field bib PATCHes must send only
    changed sections, preserving remote itemType (e.g. webpage/preprint), unmanaged extra
    lines (e.g. PMID), and non-author creators (e.g. editor)."""
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(username, user_id="203", enabled=True, prefer_local_api=False, sync_notes=False)

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/203", version=4)
    lib["collections"] = [
        _zotero_collection("COL_A", "Alpha", version=4),
        _zotero_collection("COL_B", "Beta", version=4),
        _zotero_collection("COL_C", "Gamma", version=4),
    ]
    lib["items"] = [
        _zotero_item(
            "WEB_1",
            4,
            item_type="webpage",
            title="Important Blog Post",
            creators=[
                {"creatorType": "author", "firstName": "Jane", "lastName": "Doe"},
                {"creatorType": "editor", "firstName": "John", "lastName": "Editor"},
            ],
            date="2024",
            url="https://example.org/post",
            extra="PMID: 12345\nPMCID: PMC777\nCitation Key: doe2024blog",
            collections=["COL_A", "COL_B"],
            tags=[{"tag": "web"}],
            extra_fields={"websiteTitle": "Research Blog"},
        ),
        _zotero_pdf_attachment("ATT_W1", "WEB_1", version=4),
        _zotero_item(
            "BOOK_1",
            4,
            item_type="book",
            title="Foundations of ML",
            date="2020",
            extra="PMID: 99999",
            collections=["COL_A"],
        ),
        _zotero_pdf_attachment("ATT_B1", "BOOK_1", version=4),
    ]
    lib["pdfs"]["ATT_W1"] = _make_pdf_bytes("Important Blog Post")
    lib["pdfs"]["ATT_B1"] = _make_pdf_bytes("Foundations of ML")

    await sync_user_library(username, web_client=fake)
    links = {l["zotero_key"]: l["local_id"] for l in db.db_list_zotero_links(username, entity_type="item")}
    folders = {f["name"]: f["id"] for f in db.db_list_folders(username)}
    web_doc_id = links["WEB_1"]
    book_doc_id = links["BOOK_1"]

    # Subcase A: Folder-only move -> PATCH sends ONLY collections!
    db.db_move_documents_to_folder([web_doc_id], username, folders["Gamma"])
    fake.calls.clear()
    await sync_user_library(username, web_client=fake)
    patches_a = [c[2]["payload"] for c in fake.calls if c[0] == "patch_item" and c[2]["key"] == "WEB_1"]
    assert patches_a == [{"collections": ["COL_C", "COL_B"]}]
    assert lib["items"][0]["data"]["itemType"] == "webpage"
    assert lib["items"][0]["data"]["websiteTitle"] == "Research Blog"
    assert "PMID: 12345" in lib["items"][0]["data"]["extra"]

    # Subcase B: Tag-only edit -> PATCH sends ONLY tags!
    db.db_patch_document_metadata(web_doc_id, {"user_tags": ["web", "curated"]})
    fake.calls.clear()
    await sync_user_library(username, web_client=fake)
    patches_b = [c[2]["payload"] for c in fake.calls if c[0] == "patch_item" and c[2]["key"] == "WEB_1"]
    assert len(patches_b) == 1
    assert set(patches_b[0].keys()) == {"tags"}

    # Subcase C: Bib edit (title + authors) without changing entry_type -> preserves itemType,
    # non-author editor creator, and unmanaged PMID/PMCID extra lines!
    wdoc = db.db_get_document(web_doc_id)
    wmeta = dict(wdoc["metadata"])
    wmeta["bibliography"] = {
        **wmeta["bibliography"],
        "title": "Updated Blog Post",
        "authors": ["Jane Doe", "Second Author"],
    }
    db.db_update_document_metadata(web_doc_id, wmeta)
    fake.calls.clear()
    await sync_user_library(username, web_client=fake)
    patches_c = [c[2]["payload"] for c in fake.calls if c[0] == "patch_item" and c[2]["key"] == "WEB_1"]
    assert len(patches_c) == 1
    assert "itemType" not in patches_c[0]
    assert patches_c[0]["title"] == "Updated Blog Post"
    assert any(c.get("creatorType") == "editor" and c.get("lastName") == "Editor" for c in patches_c[0]["creators"])
    assert "extra" not in patches_c[0]
    assert "PMID: 12345" in lib["items"][0]["data"]["extra"]
    assert lib["items"][0]["data"]["itemType"] == "webpage"

    # Subcase D: Editing DOI on a `book` item (where DOI lives in `extra`) merges with preserved PMID!
    bdoc = db.db_get_document(book_doc_id)
    bmeta = dict(bdoc["metadata"])
    bmeta["bibliography"] = {**bmeta["bibliography"], "doi": "10.1000/book-doi"}
    db.db_update_document_metadata(book_doc_id, bmeta)
    fake.calls.clear()
    await sync_user_library(username, web_client=fake)
    patches_d = [c[2]["payload"] for c in fake.calls if c[0] == "patch_item" and c[2]["key"] == "BOOK_1"]
    assert len(patches_d) == 1
    assert "itemType" not in patches_d[0]
    assert "PMID: 99999" in patches_d[0]["extra"]
    assert "DOI: 10.1000/book-doi" in patches_d[0]["extra"]


async def test_per_library_watermark_does_not_skip_concurrent_group_edits(isolated_dirs):
    """Finding 4: Pushes in personal library must NOT inflate the allowed version-gap window
    for a group library (or vice versa)."""
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="204",
        group_ids=["99"],
        allow_group_folder_push=True,
        enabled=True,
        prefer_local_api=False,
        sync_notes=False,
    )

    fake = FakeZoteroWebClient()
    fake.ensure_library("users/204", version=2)
    glib = fake.ensure_library("groups/99", version=10)
    glib["items"] = [
        _zotero_item("GRP_W1", 10, title="Group Paper", doi="10.1000/grp-wm"),
        _zotero_pdf_attachment("GATT_W1", "GRP_W1", version=10),
    ]
    glib["pdfs"]["GATT_W1"] = _make_pdf_bytes("Group Paper")

    # Initial sync pulls group item at version 10
    await sync_user_library(username, web_client=fake)
    grp_doc_id = db.db_get_zotero_link_by_remote(username, "item", "group:99", "GRP_W1")["local_id"]

    # Create 5 brand-new local docs (which push to personal users/204 -> summary["pushed"] >= 5)
    for idx in range(5):
        _seed_doc(
            isolated_dirs,
            f"pers-doc-{idx}",
            username,
            f"Personal Paper {idx}",
            bib={"citekey": f"p2026_{idx}", "entry_type": "article", "title": f"Personal Paper {idx}", "year": 2026},
        )

    # Edit the 1 group-linked item AND simulate 4 concurrent remote edits landing on groups/99
    # between pull (v=10) and push (returns v=15 -> jump=5 > group_push_count=1!)
    gdoc = db.db_get_document(grp_doc_id)
    gmeta = dict(gdoc["metadata"])
    gmeta["bibliography"] = {**gmeta["bibliography"], "pages": "1-9"}
    db.db_update_document_metadata(grp_doc_id, gmeta)
    fake.patch_version_jump[("groups/99", "GRP_W1")] = 5

    s = await sync_user_library(username, web_client=fake)
    assert s["pushed"] == 6  # 5 personal + 1 group
    conn = db.db_get_zotero_connection(username)
    # Group watermark MUST stay at 10 (not 15!) so concurrent versions 11..14 are pulled next sync!
    assert conn["group_versions"]["99"] == 10


async def test_resolve_zotero_conflict_acquires_user_sync_lock(isolated_dirs):
    """Finding 5: resolve_zotero_conflict must serialize with _get_user_sync_lock(username)."""
    import asyncio

    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(username, user_id="205", enabled=True, prefer_local_api=False)
    doc = _seed_doc(
        isolated_dirs,
        "doc-lock",
        username,
        "Lock Test Paper",
        bib={"citekey": "lock2025", "entry_type": "article", "title": "Lock Test Paper", "year": 2025},
    )
    db.db_upsert_zotero_link(
        username, "item", doc["id"], "user:205", "ITM_LOCK", last_synced_version=3, base_snapshot={}
    )
    conflict = db.db_create_zotero_conflict(
        username,
        "item",
        doc["id"],
        "user:205",
        "ITM_LOCK",
        "field_edit",
        base={"bibliography": {"title": "Orig"}},
        local={"bibliography": {"title": "Lock Test Paper"}},
        remote={"bibliography": {"title": "Remote Title"}, "version": 4},
    )

    lock = zotero_sync._get_user_sync_lock(username)
    await lock.acquire()
    try:
        task = asyncio.create_task(resolve_zotero_conflict(username, conflict["id"], "keep_remote"))
        await asyncio.sleep(0.05)
        assert not task.done(), "resolve_zotero_conflict should wait while user sync lock is held"
    finally:
        lock.release()

    resolved = await task
    assert resolved["status"] == "resolved"
    assert db.db_get_document(doc["id"])["metadata"]["bibliography"]["title"] == "Remote Title"


async def test_intermediate_backoff_headers_persisted_across_writes_and_downloads(isolated_dirs):
    """Finding 6: Backoff headers returned by download_attachment_pdf or an intermediate
    write call must be captured immediately and persisted to backoff_until."""
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(username, user_id="206", enabled=True, prefer_local_api=False, sync_notes=False)

    # Subcase A: download_attachment_pdf returns Backoff=45, followed by write_items returning Backoff=0
    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/206", version=2)
    lib["items"] = [
        _zotero_item("ITM_DL", 2, title="Backoff Download Paper", doi="10.1000/bo-dl"),
        _zotero_pdf_attachment("ATT_DL", "ITM_DL", version=2),
    ]
    lib["pdfs"]["ATT_DL"] = _make_pdf_bytes("Backoff Download Paper")
    _seed_doc(
        isolated_dirs,
        "doc-push-after-dl",
        username,
        "Local Push After DL",
        bib={"citekey": "push2026dl", "entry_type": "article", "title": "Local Push After DL", "year": 2026},
    )
    fake.method_backoffs["download_attachment_pdf"] = [45]
    fake.method_backoffs["write_items"] = [0]

    await sync_user_library(username, web_client=fake)
    conn_a = db.db_get_zotero_connection(username)
    assert conn_a["backoff_until"] is not None
    assert datetime.fromisoformat(conn_a["backoff_until"]) > datetime.now(timezone.utc) + timedelta(seconds=30)

    # Subcase B: First write_items returns Backoff=90, second write_items returns Backoff=0
    db.db_upsert_zotero_connection(username, backoff_until=None)
    for idx in range(2):
        _seed_doc(
            isolated_dirs,
            f"doc-push-bo-{idx}",
            username,
            f"Backoff Push Paper {idx}",
            bib={"citekey": f"bopush2026_{idx}", "entry_type": "article", "title": f"Backoff Push Paper {idx}", "year": 2026},
        )
    fake.method_backoffs["write_items"] = [90, 0]
    await sync_user_library(username, web_client=fake)
    conn_b = db.db_get_zotero_connection(username)
    assert conn_b["backoff_until"] is not None
    assert datetime.fromisoformat(conn_b["backoff_until"]) > datetime.now(timezone.utc) + timedelta(seconds=70)


async def test_handwritten_note_preserved_alongside_field_edit_conflict(isolated_dirs):
    """Finding 7: Hand-written Zotero child notes arriving in the same delta as a new
    or existing field_edit conflict must still be imported into metadata['external_notes']."""
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(username, user_id="207", enabled=True, prefer_local_api=False, sync_notes=True)

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/207", version=2)
    lib["items"] = [
        _zotero_item("ITM_C7", 2, title="Original Title", doi="10.1000/c7-note"),
        _zotero_pdf_attachment("ATT_C7", "ITM_C7", version=2),
    ]
    lib["pdfs"]["ATT_C7"] = _make_pdf_bytes("Original Title")

    await sync_user_library(username, web_client=fake)
    doc = db.db_list_documents(username)[0]
    doc_id = doc["id"]

    # Local edit on title + remote edit on title (causes field_edit conflict) AND a brand-new
    # hand-written child note arriving in the SAME delta!
    meta = dict(doc["metadata"])
    meta["bibliography"] = {**meta["bibliography"], "title": "Local Conflict Title"}
    db.db_update_document_metadata(doc_id, meta)

    lib["version"] = 3
    lib["items"][0]["version"] = 3
    lib["items"][0]["data"]["version"] = 3
    lib["items"][0]["data"]["title"] = "Remote Conflict Title"
    lib["items"].append(_zotero_note("HAND_C7", "ITM_C7", "<p>Crucial hand-written note v1</p>", version=3))

    s2 = await sync_user_library(username, web_client=fake)
    assert s2["conflicts_opened"] == 1
    refreshed = db.db_get_document(doc_id)
    assert any("Crucial hand-written note v1" in n["content_md"] for n in refreshed["metadata"].get("external_notes") or [])

    # While field_edit conflict is STILL open, a subsequent delta updates the hand-written note
    lib["version"] = 4
    lib["items"][0]["version"] = 4
    lib["items"][0]["data"]["version"] = 4
    hand = next(i for i in lib["items"] if i["key"] == "HAND_C7")
    hand["version"] = 4
    hand["data"]["version"] = 4
    hand["data"]["note"] = "<p>Crucial hand-written note v2</p>"

    await sync_user_library(username, web_client=fake)
    refreshed2 = db.db_get_document(doc_id)
    assert any("Crucial hand-written note v2" in n["content_md"] for n in refreshed2["metadata"].get("external_notes") or [])


async def test_zotero_pending_import_promotion_creates_link_and_preserves_metadata_without_duplication(
    test_client, isolated_dirs, monkeypatch
):
    """Critical #1: Promoting Zotero Web (personal + group) and Local pending_imports via
    attach-pdf and fetch-oa must create zotero_links, preserve secondary_collection_keys & all
    hand-written notes, never leak _zotero_pending_link, and cause zero write_items duplicates."""
    from services.web_import import FetchResult

    db = isolated_dirs["db"]
    username = "testuser"
    db.db_upsert_zotero_connection(
        username,
        user_id="210",
        group_ids=["910"],
        allow_group_folder_push=False,
        enabled=True,
        prefer_local_api=False,
        sync_notes=True,
        sync_tags=True,
        sync_collections=True,
        sync_pdfs=True,
    )

    fake = FakeZoteroWebClient()
    personal_lib = fake.ensure_library("users/210", version=5)
    personal_lib["collections"] = [
        _zotero_collection("PCOL_1", "Personal Primary", version=5),
        _zotero_collection("PCOL_2", "Personal Secondary", version=5),
    ]
    personal_lib["items"] = [
        _zotero_item(
            "P_NOPDF",
            5,
            item_type="journalArticle",
            title="Personal PDF-less Paper",
            date="2024",
            publication_title="JMLR",
            doi="10.1000/personal-nopdf",
            extra="Custom-Field: keep-me",
            creators=[
                {"creatorType": "author", "firstName": "Ada", "lastName": "Lovelace"},
                {"creatorType": "editor", "firstName": "Charles", "lastName": "Babbage"},
            ],
            collections=["PCOL_1", "PCOL_2"],
            tags=[{"tag": "manual-p", "type": 0}, {"tag": "auto-p", "type": 1}],
        ),
        _zotero_note("PNOTE_1", "P_NOPDF", "<p>Personal note one</p>", version=5),
        _zotero_note("PNOTE_2", "P_NOPDF", "<p>Personal note two</p>", version=5),
        _zotero_item(
            "P_OA_RETRY",
            5,
            item_type="conferencePaper",
            title="Personal OA Retry Paper",
            date="2025",
            proceedings_title="ICLR",
            url="https://arxiv.org/abs/2501.00001",
            collections=["PCOL_1", "PCOL_2"],
            tags=[{"tag": "oa-tag", "type": 0}],
        ),
        _zotero_note("OANOTE_1", "P_OA_RETRY", "<p>OA note one</p>", version=5),
        _zotero_note("OANOTE_2", "P_OA_RETRY", "<p>OA note two</p>", version=5),
    ]

    group_lib = fake.ensure_library("groups/910", version=7)
    group_lib["collections"] = [
        _zotero_collection("GCOL_1", "Group Primary", version=7),
        _zotero_collection("GCOL_2", "Group Secondary", version=7),
    ]
    group_lib["items"] = [
        _zotero_item(
            "G_NOPDF",
            7,
            item_type="conferencePaper",
            title="Group PDF-less Paper",
            date="2025",
            proceedings_title="NeurIPS",
            doi="10.1000/group-nopdf",
            collections=["GCOL_1", "GCOL_2"],
            tags=[{"tag": "manual-g", "type": 0}, {"tag": "auto-g", "type": 1}],
        ),
        _zotero_note("GNOTE_1", "G_NOPDF", "<p>Group note alpha</p>", version=7),
        _zotero_note("GNOTE_2", "G_NOPDF", "<p>Group note beta</p>", version=7),
    ]

    # 1. Pull queues all 3 PDF-less items (OA fetch temporarily fails during pull)
    oa_ready = {"ok": False}

    def fake_fetch_url(url: str):
        if not oa_ready["ok"]:
            raise RuntimeError("temporary OA outage")
        return FetchResult("remote_pdf", url, "application/pdf", {}, content=_make_pdf_bytes("Personal OA Retry Paper"))

    monkeypatch.setattr("services.web_import.fetch_url", fake_fetch_url)

    s1 = await sync_user_library(username, web_client=fake)
    assert s1["pending_pdfs"] == 3
    assert s1["pulled"] == 0

    # API list endpoint must not expose private _zotero_pending_link key
    list_res = test_client.get("/api/library/pending-imports")
    assert list_res.status_code == 200, list_res.text
    for item in list_res.json()["pending_imports"]:
        assert "_zotero_pending_link" not in (item.get("bibliography") or {})

    pending_by_ext = {p["external_key"]: p for p in db.db_list_pending_imports(username)}
    assert set(pending_by_ext.keys()) == {"P_NOPDF", "P_OA_RETRY", "G_NOPDF"}

    # 2. Promote P_NOPDF & G_NOPDF via attach-pdf, and P_OA_RETRY via fetch-oa
    p_attach = test_client.post(
        f"/api/library/pending-imports/{pending_by_ext['P_NOPDF']['id']}/attach-pdf",
        files={"file": ("personal.pdf", _make_pdf_bytes("Personal PDF-less Paper"), "application/pdf")},
    )
    assert p_attach.status_code == 200, p_attach.text
    p_doc_id = p_attach.json()["doc_id"]

    g_attach = test_client.post(
        f"/api/library/pending-imports/{pending_by_ext['G_NOPDF']['id']}/attach-pdf",
        files={"file": ("group.pdf", _make_pdf_bytes("Group PDF-less Paper"), "application/pdf")},
    )
    assert g_attach.status_code == 200, g_attach.text
    g_doc_id = g_attach.json()["doc_id"]

    oa_ready["ok"] = True
    oa_retry = test_client.post(
        f"/api/library/pending-imports/{pending_by_ext['P_OA_RETRY']['id']}/fetch-oa",
    )
    assert oa_retry.status_code == 200, oa_retry.text
    assert oa_retry.json()["status"] == "imported"
    oa_doc_id = oa_retry.json()["doc_id"]
    oa_link = db.db_get_zotero_link_by_local(username, "item", oa_doc_id)
    assert oa_link is not None
    assert oa_link["zotero_library"] == "user:210"
    assert oa_link["zotero_key"] == "P_OA_RETRY"
    assert oa_link["base_snapshot"]["secondary_collection_keys"] == ["PCOL_2"]
    oa_notes = db.db_get_document(oa_doc_id)["metadata"].get("external_notes") or []
    assert {n["zotero_key"] for n in oa_notes} == {"OANOTE_1", "OANOTE_2"}

    # Verify links, preserved metadata, and both hand-written notes for each doc
    p_doc = db.db_get_document(p_doc_id)
    assert "_zotero_pending_link" not in p_doc["metadata"]["bibliography"]
    p_notes = p_doc["metadata"].get("external_notes") or []
    assert len(p_notes) == 2
    assert {n["zotero_key"] for n in p_notes} == {"PNOTE_1", "PNOTE_2"}
    assert all(n["source"] == "zotero" for n in p_notes)
    assert any("Personal note one" in n["content_md"] for n in p_notes)
    assert any("Personal note two" in n["content_md"] for n in p_notes)

    p_link = db.db_get_zotero_link_by_local(username, "item", p_doc_id)
    assert p_link is not None
    assert p_link["zotero_library"] == "user:210"
    assert p_link["zotero_key"] == "P_NOPDF"
    assert p_link["last_synced_version"] == 5
    assert p_link["base_snapshot"]["secondary_collection_keys"] == ["PCOL_2"]
    assert p_link["base_snapshot"]["remote_auto_tags"] == ["auto-p"]
    assert p_link["base_snapshot"]["remote_item_type"] == "journalArticle"
    assert p_link["base_snapshot"]["unmanaged_extra_lines"] == ["Custom-Field: keep-me"]
    assert p_link["base_snapshot"]["non_author_creators"] == [
        {"creatorType": "editor", "firstName": "Charles", "lastName": "Babbage"}
    ]

    g_doc = db.db_get_document(g_doc_id)
    assert "_zotero_pending_link" not in g_doc["metadata"]["bibliography"]
    g_notes = g_doc["metadata"].get("external_notes") or []
    assert len(g_notes) == 2
    assert {n["zotero_key"] for n in g_notes} == {"GNOTE_1", "GNOTE_2"}
    assert any("Group note alpha" in n["content_md"] for n in g_notes)
    assert any("Group note beta" in n["content_md"] for n in g_notes)

    g_link = db.db_get_zotero_link_by_local(username, "item", g_doc_id)
    assert g_link is not None
    assert g_link["zotero_library"] == "group:910"
    assert g_link["zotero_key"] == "G_NOPDF"
    assert g_link["last_synced_version"] == 7
    assert g_link["base_snapshot"]["secondary_collection_keys"] == ["GCOL_2"]

    # 3. Next sync cycle (pull returns 304): ZERO write_items / patch_item calls!
    fake.calls.clear()
    s2 = await sync_user_library(username, web_client=fake)
    assert s2["pushed"] == 0
    assert not any(c[0] == "write_items" for c in fake.calls), f"Unexpected duplicate write_items: {fake.calls}"
    assert not any(c[0] == "patch_item" for c in fake.calls), f"Unexpected patch_item: {fake.calls}"

    # Links and secondary_collection_keys remain completely intact after next sync
    p_link_after = db.db_get_zotero_link_by_local(username, "item", p_doc_id)
    g_link_after = db.db_get_zotero_link_by_local(username, "item", g_doc_id)
    assert p_link_after["zotero_library"] == "user:210"
    assert p_link_after["base_snapshot"]["secondary_collection_keys"] == ["PCOL_2"]
    assert g_link_after["zotero_library"] == "group:910"
    assert g_link_after["base_snapshot"]["secondary_collection_keys"] == ["GCOL_2"]

    # 4. Also verify zotero_local pending import promotion preserves zotero_links and both notes
    local = FakeZoteroLocalClient()
    local.collections = [
        _zotero_collection("LCOL_A", "Local Primary", version=3),
        _zotero_collection("LCOL_B", "Local Secondary", version=3),
    ]
    local.items = [
        _zotero_item(
            "L_NOPDF",
            3,
            title="Local PDF-less Paper",
            date="2023",
            proceedings_title="ICLR",
            collections=["LCOL_A", "LCOL_B"],
            tags=[{"tag": "local-tag", "type": 0}],
        ),
    ]
    local.children["L_NOPDF"] = [
        _zotero_note("LN_1", "L_NOPDF", "<p>Local note first</p>", version=3),
        _zotero_note("LN_2", "L_NOPDF", "<p>Local note second</p>", version=3),
    ]
    loc_res = await import_from_zotero_local(username, fetch_pdfs=False, local_client=local)
    assert loc_res["pending_pdfs"] == 1
    loc_pending = next(p for p in db.db_list_pending_imports(username) if p["external_key"] == "L_NOPDF")
    loc_attach = test_client.post(
        f"/api/library/pending-imports/{loc_pending['id']}/attach-pdf",
        files={"file": ("local.pdf", _make_pdf_bytes("Local PDF-less Paper"), "application/pdf")},
    )
    assert loc_attach.status_code == 200, loc_attach.text
    loc_doc_id = loc_attach.json()["doc_id"]
    loc_link = db.db_get_zotero_link_by_local(username, "item", loc_doc_id)
    assert loc_link is not None
    assert loc_link["zotero_library"] == "user:210"
    assert loc_link["zotero_key"] == "L_NOPDF"
    assert loc_link["base_snapshot"]["secondary_collection_keys"] == ["LCOL_B"]
    loc_notes = db.db_get_document(loc_doc_id)["metadata"].get("external_notes") or []
    assert len(loc_notes) == 2
    assert {n["zotero_key"] for n in loc_notes} == {"LN_1", "LN_2"}


async def test_remote_collection_deletion_unlink_only_does_not_resurrect(isolated_dirs):
    """Important #2: Deleting a Zotero collection under remote_delete_policy=='unlink_only'
    must keep the local folder, create a tombstone, and NOT recreate the collection on Zotero."""
    db = isolated_dirs["db"]
    username = "alice"
    db.db_upsert_zotero_connection(
        username,
        user_id="212",
        enabled=True,
        prefer_local_api=False,
        sync_collections=True,
        sync_notes=False,
        remote_delete_policy="unlink_only",
    )

    fake = FakeZoteroWebClient()
    lib = fake.ensure_library("users/212", version=2)
    lib["collections"] = [_zotero_collection("COL_KEEP_LOCAL", "Survey Papers", version=2)]

    # 1. Initial sync pulls COL_KEEP_LOCAL into a local folder
    await sync_user_library(username, web_client=fake)
    folders = db.db_list_folders(username)
    assert len(folders) == 1
    folder_id = folders[0]["id"]
    assert db.db_get_zotero_link_by_local(username, "collection", folder_id) is not None

    # 2. Delete COL_KEEP_LOCAL remotely on Zotero
    lib["version"] = 3
    lib["collections"] = []
    lib["deleted"] = {"collections": ["COL_KEEP_LOCAL"], "items": [], "searches": [], "tags": [], "settings": []}

    fake.calls.clear()
    await sync_user_library(username, web_client=fake)

    # Local folder MUST survive, collection link removed, tombstone written, ZERO write_collections!
    assert db.db_get_folder(folder_id, username) is not None
    assert db.db_get_zotero_link_by_local(username, "collection", folder_id) is None
    tombstone = db.db_get_zotero_link_by_local(username, "collection_unlinked", folder_id)
    assert tombstone is not None
    assert not any(c[0] == "write_collections" for c in fake.calls), f"Resurrected collection: {fake.calls}"

    # 3. Subsequent sync ALSO does not resurrect the unlinked folder
    fake.calls.clear()
    await sync_user_library(username, web_client=fake)
    assert not any(c[0] == "write_collections" for c in fake.calls)

    # 4. Unlinking the connection cleans up the tombstone automatically
    db.db_delete_zotero_connection(username, delete_links=True)
    assert db.db_list_zotero_links(username) == []


async def test_edit_vs_remote_delete_keep_local_guards_group_push_resolves_collection_and_clears_note_link(
    isolated_dirs,
):
    """Important #4: edit_vs_remote_delete + keep_local must reject group fallback when
    user_id is missing, resolve the local folder's collection in target_lib, and
    unconditionally clear any stale managed note link."""
    db = isolated_dirs["db"]
    username = "alice"

    # Case A: group:* conflict with allow_group_folder_push=False and missing user_id -> 409
    # (Reproduce empty user_id via an existing connection updated to blank user_id, as well as no connection row)
    _seed_doc(
        isolated_dirs,
        "doc-grp-noredir",
        username,
        "Group Doc No Personal ID",
        bib={"citekey": "grp2026noredir", "entry_type": "article", "title": "Group Doc No Personal ID", "year": 2026},
    )
    c_grp = db.db_create_zotero_conflict(
        username,
        "item",
        "doc-grp-noredir",
        "group:888",
        "G_DEL_1",
        "edit_vs_remote_delete",
        base={},
        local={"bibliography": {"title": "Group Doc No Personal ID"}},
        remote={"deleted": True},
    )
    fake = FakeZoteroWebClient()
    fake.ensure_library("groups/888", version=2)
    with pytest.raises(HTTPException) as exc_grp:
        await resolve_zotero_conflict(username, c_grp["id"], "keep_local", web_client=fake)
    assert exc_grp.value.status_code == 409
    assert exc_grp.value.detail["code"] == "zotero_group_push_disabled"
    assert not any(c[0] == "write_items" for c in fake.calls)

    # Also verify empty string user_id on an existing connection row still raises 409 (never leaks to group:888)
    db.db_upsert_zotero_connection(username, user_id="temp", group_ids=["888"], allow_group_folder_push=False)
    db.db_upsert_zotero_connection(username, user_id="")
    with pytest.raises(HTTPException) as exc_grp_blank:
        await resolve_zotero_conflict(username, c_grp["id"], "keep_local", web_client=fake)
    assert exc_grp_blank.value.status_code == 409
    assert exc_grp_blank.value.detail["code"] == "zotero_group_push_disabled"
    assert not any(c[0] == "write_items" for c in fake.calls)

    # Case B: Personal library conflict with mapped local folder AND stale same-library note link
    db.db_upsert_zotero_connection(
        username,
        user_id="211",
        allow_group_folder_push=False,
        enabled=True,
        sync_collections=True,
    )
    db.db_create_folder("folder-recreate", username, "Transformers", None, "#3b82f6")
    db.db_upsert_zotero_link(
        username,
        "collection",
        "folder-recreate",
        "user:211",
        "COL_P_REC",
        last_synced_version=2,
        base_snapshot={"name": "Transformers", "parent_collection_key": None},
    )
    _seed_doc(
        isolated_dirs,
        "doc-recreate-1",
        username,
        "Recreated Paper With Folder",
        bib={"citekey": "rec2026paper", "entry_type": "article", "title": "Recreated Paper With Folder", "year": 2026},
        folder_id="folder-recreate",
    )
    db.db_upsert_zotero_link(username, "item", "doc-recreate-1", "user:211", "OLD_ITEM_K", last_synced_version=3)
    db.db_upsert_zotero_link(username, "note", "doc-recreate-1", "user:211", "OLD_NOTE_K", last_synced_version=3)
    c_pers = db.db_create_zotero_conflict(
        username,
        "item",
        "doc-recreate-1",
        "user:211",
        "OLD_ITEM_K",
        "edit_vs_remote_delete",
        base={},
        local={"bibliography": {"title": "Recreated Paper With Folder"}},
        remote={"deleted": True},
    )

    fake.ensure_library("users/211", version=4)
    fake.calls.clear()
    resolved = await resolve_zotero_conflict(username, c_pers["id"], "keep_local", web_client=fake)
    assert resolved["status"] == "resolved"

    write_calls = [c for c in fake.calls if c[0] == "write_items"]
    assert len(write_calls) == 1
    assert write_calls[0][1] == "users/211"
    assert write_calls[0][2][0]["collections"] == ["COL_P_REC"]

    new_item_link = db.db_get_zotero_link_by_local(username, "item", "doc-recreate-1")
    assert new_item_link is not None
    assert new_item_link["zotero_library"] == "user:211"
    assert new_item_link["zotero_key"] != "OLD_ITEM_K"
    assert new_item_link["base_snapshot"]["primary_collection_key"] == "COL_P_REC"

    # Stale managed note link MUST be deleted unconditionally even when target_lib == library_key!
    assert db.db_get_zotero_link_by_local(username, "note", "doc-recreate-1") is None


