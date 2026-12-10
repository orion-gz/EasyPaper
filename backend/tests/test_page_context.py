import asyncio

import pytest

from services import db
from services.library import soft_delete_document
from services.page_context import PAGE_CONTEXT_CHARS, PageState, build_page_context


def _ctx(kind, mode="research", external=False, **state):
    return asyncio.run(build_page_context("testuser", kind, mode, PageState(**state), external=external))


def _doc(doc_id, title=None, user="testuser", mode="research", **meta):
    meta = {"title": title or doc_id, **meta}
    db.db_save_document(doc_id, user, f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 10, meta, document_mode=mode)


def test_library_context_lists_status_tags_and_order(isolated_dirs):
    _doc("A", "Alpha", read=True)
    _doc("B", "Beta", last_page=3)
    _doc("C", "Gamma")
    text = _ctx("library", selected_doc_ids=("C",), visible_doc_ids=("B",)).text
    assert text.startswith("[라이브러리] 논문 3편 · 선택 1편 · 화면 1편")
    lines = [l for l in text.splitlines() if l.startswith("- [논문: ")]
    assert [l.split("]")[0] for l in lines] == ["- [논문: Gamma", "- [논문: Beta", "- [논문: Alpha"]
    assert "완독" in lines[2] and "읽는 중 p.3/10" in lines[1] and "안 읽음" in lines[0]


def test_library_context_ignores_foreign_trashed_and_other_mode_ids(isolated_dirs):
    _doc("S", "Secret", user="otheruser")
    _doc("G", "Gone")
    _doc("M", "Memo", mode="general")
    _doc("K", "Kept")
    soft_delete_document("G")
    text = _ctx("library", selected_doc_ids=("S", "G", "M")).text
    assert "Secret" not in text and "Gone" not in text and "Memo" not in text
    assert "선택 0편" in text and "Kept" in text


def test_library_context_keeps_selected_first_and_summarizes_the_rest(isolated_dirs):
    for i in range(400):
        _doc(f"d{i:03}", f"Paper{i:03}", summary="s" * 300)
    last = db.db_list_documents("testuser")[0]
    text = _ctx("library", selected_doc_ids=(last["id"],)).text
    assert len(text) <= PAGE_CONTEXT_CHARS
    lines = text.splitlines()
    assert last["metadata"]["title"] in lines[1]
    listed = sum(l.startswith("- [논문: ") for l in lines)
    omitted = next(l for l in lines if l.startswith("- 생략한 논문"))
    n = int(omitted.split("논문 ")[1].split("편")[0])
    assert listed + n == 400


def test_library_context_leaves_out_local_only_for_external_provider(isolated_dirs):
    _doc("L", "Private")
    db.db_update_processing_policy("L", "local_only")
    ext = _ctx("library", external=True)
    assert "Private" not in ext.text and ext.local_only_hidden == 1 and "로컬 전용 논문 1편" in ext.text
    loc = _ctx("library", external=False)
    assert "Private" in loc.text and loc.local_only_hidden == 0


def test_general_mode_says_documents(isolated_dirs):
    _doc("g", "Memo", mode="general")
    text = _ctx("library", mode="general").text
    assert "[라이브러리] 문서 1편" in text and "[문서: " in text


def test_notes_context_lists_memos_and_annotations_by_page(isolated_dirs):
    _doc("A", "Alpha")
    _doc("B", "Beta")
    db.db_put_memos("A", {"page_2": [{"id": "m1", "content": "핵심 정리"}]})
    db.db_put_annotations("A", {"page_1": [{"id": "a1", "type": "highlight", "text": "강조 문장"}]})
    text = _ctx("notes").text
    assert "[노트] 논문 1편" in text
    assert text.index("  - 하이라이트 p.1: 강조 문장") < text.index("  - 메모 p.2: 핵심 정리")
    assert "Beta" not in text


def test_unsupported_kind_raises(isolated_dirs):
    with pytest.raises(ValueError):
        _ctx("history")


def test_notes_context_keeps_part_of_an_oversized_selected_paper(isolated_dirs):
    _doc("X", "Huge")
    _doc("Y", "Small")
    db.db_put_annotations("X", {"page_1": [
        {"id": f"a{i}", "type": "highlight", "text": f"{i:03} " + "h" * 100} for i in range(120)]})
    db.db_put_memos("Y", {"page_1": [{"id": "m", "content": "작은 메모"}]})
    text = _ctx("notes", selected_doc_ids=("X",)).text
    assert len(text) <= PAGE_CONTEXT_CHARS
    assert "[논문: Huge]" in text and "  - 하이라이트 p.1: 000 " in text
    assert "- 생략한 논문 1편" in text
