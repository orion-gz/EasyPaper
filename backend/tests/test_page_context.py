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
        _ctx("chats")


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


def _ago(days):
    from datetime import datetime, timedelta, timezone
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def _patch_timeline(monkeypatch, events):
    async def fake(username, mode=None):
        return events
    monkeypatch.setattr("services.page_context.get_activity_timeline", fake)


def test_history_context_keeps_the_period_and_questions(isolated_dirs, monkeypatch):
    _doc("A", "Alpha")
    _doc("B", "Beta")
    _patch_timeline(monkeypatch, [
        {"type": "question", "doc_id": "A", "doc_title": "Alpha", "timestamp": _ago(2), "summary": "왜 이 손실?", "is_deleted": False},
        {"type": "read", "doc_id": "A", "doc_title": "Alpha", "timestamp": _ago(3).replace("+00:00", "Z"), "is_deleted": False},
        {"type": "read", "doc_id": "B", "doc_title": "Beta", "timestamp": _ago(90), "is_deleted": False},
        {"type": "read", "doc_id": "B", "doc_title": "Beta", "timestamp": "garbage", "is_deleted": False},
    ])
    text = _ctx("history", period_days=30).text
    assert text.startswith("[읽기 기록] 최근 30일")
    line = next(l for l in text.splitlines() if "Alpha" in l)
    assert "질문 1개: 왜 이 손실?" in line and "읽은 시간 0분" in line
    assert "Beta" not in text
    assert "Beta" in _ctx("history").text and "[읽기 기록] 전체 기간" in _ctx("history").text


def test_history_marks_deleted_and_hides_local_only_for_external(isolated_dirs, monkeypatch):
    _doc("A", "Alpha")
    _doc("L", "Private")
    db.db_update_processing_policy("L", "local_only")
    soft_delete_document("A")
    _patch_timeline(monkeypatch, [
        {"type": "read", "doc_id": "A", "doc_title": "Alpha", "timestamp": _ago(1), "is_deleted": True},
        {"type": "read", "doc_id": "L", "doc_title": "Private", "timestamp": _ago(1), "is_deleted": False},
    ])
    ext = _ctx("history", external=True)
    assert "Alpha] (삭제됨)" in ext.text and "Private" not in ext.text and ext.local_only_hidden == 1
    assert "Private" in _ctx("history").text


def test_dashboard_context_lists_half_read_and_research_recommendations(isolated_dirs, monkeypatch):
    _doc("A", "Alpha", read=True, last_read_at=_ago(1))
    _doc("B", "Beta", last_page=3, last_read_at=_ago(2))
    _doc("G", "Memo", mode="general", last_page=1, last_read_at=_ago(2))
    _patch_timeline(monkeypatch, [
        {"type": "question", "doc_id": "B", "doc_title": "Beta", "timestamp": _ago(1), "summary": "무엇?", "is_deleted": False}])

    async def recs(username):
        return [{"title": "Outside Paper", "year": 2020}]
    monkeypatch.setattr("services.page_context.get_cached_reading_recommendations", recs)
    text = _ctx("dashboard").text
    assert text.startswith("[홈] 논문 2편 · 완독 1편 · 읽는 중 1편 · 최근 7일 읽은 시간 0분")
    half = text.split("[읽다 만 논문]")[1].split("\n[")[0]
    assert "Beta" in half and "Alpha" not in half
    assert "- [논문: Beta] 무엇?" in text and "- Outside Paper (2020)" in text
    gen = _ctx("dashboard", mode="general").text
    assert "Memo" in gen and "[추천 후보" not in gen


def test_dashboard_hides_local_only_for_external(isolated_dirs, monkeypatch):
    _doc("L", "Private", last_page=2, last_read_at=_ago(1))
    db.db_update_processing_policy("L", "local_only")
    _patch_timeline(monkeypatch, [
        {"type": "question", "doc_id": "L", "doc_title": "Private", "timestamp": _ago(1), "summary": "비밀", "is_deleted": False}])

    async def recs(username):
        return None
    monkeypatch.setattr("services.page_context.get_cached_reading_recommendations", recs)
    ext = _ctx("dashboard", external=True)
    assert "Private" not in ext.text and "비밀" not in ext.text and ext.local_only_hidden == 1
    assert "Private" in _ctx("dashboard").text


def test_history_ignores_events_of_other_modes_with_a_local_provider(isolated_dirs, monkeypatch):
    _doc("A", "Alpha")
    _doc("G", "GeneralMemo", mode="general")
    _patch_timeline(monkeypatch, [
        {"type": "read", "doc_id": "A", "doc_title": "Alpha", "timestamp": _ago(1), "is_deleted": False},
        {"type": "read", "doc_id": "G", "doc_title": "GeneralMemo", "timestamp": _ago(1), "is_deleted": True}])
    text = _ctx("history").text
    assert "GeneralMemo" not in text and "- [논문: Alpha] 20" in text


def test_dashboard_week_minutes_follow_reading_rows_and_hide_trashed_local_only(isolated_dirs, monkeypatch):
    _doc("A", "Alpha")
    _doc("T", "Trashed")
    db.db_add_reading_time("A", "testuser", "reading", 600)
    db.db_add_reading_time("T", "testuser", "reading", 1200)
    db.db_update_processing_policy("T", "local_only")
    soft_delete_document("T")
    _patch_timeline(monkeypatch, [])

    async def recs(username):
        return None
    monkeypatch.setattr("services.page_context.get_cached_reading_recommendations", recs)
    local = _ctx("dashboard").text
    assert "최근 7일 읽은 시간 30분" in local
    assert "- " + _ago(0)[:10] + " 30분" in local
    ext = _ctx("dashboard", external=True).text
    assert "최근 7일 읽은 시간 10분" in ext and "[최근 7일 읽은 시간]" not in ext and "30분" not in ext


def test_compare_question_with_a_local_only_paper_stays_out_of_external_contexts(isolated_dirs, monkeypatch):
    _doc("A", "Open Paper", last_page=2, last_read_at=_ago(1))
    _doc("L", "Secret Paper")
    db.db_update_processing_policy("L", "local_only")
    db.db_link_question_paper(7, "A")
    db.db_link_question_paper(7, "L")
    db.db_link_question_paper(8, "A")
    _patch_timeline(monkeypatch, [
        {"type": "question", "doc_id": "A", "chat_id": 7, "doc_title": "Open Paper", "timestamp": _ago(1), "summary": "Secret Paper의 실험 3과 비교하면?", "is_deleted": False},
        {"type": "question", "doc_id": "A", "chat_id": 8, "doc_title": "Open Paper", "timestamp": _ago(1), "summary": "공개 질문", "is_deleted": False}])

    async def recs(username):
        return None
    monkeypatch.setattr("services.page_context.get_cached_reading_recommendations", recs)
    for kind in ("history", "dashboard"):
        ext = _ctx(kind, external=True).text
        assert "Secret Paper의 실험" not in ext and "공개 질문" in ext
        assert "Secret Paper의 실험" in _ctx(kind).text
