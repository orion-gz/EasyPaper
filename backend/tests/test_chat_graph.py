"""POST /api/chat/graph/stream HTTP 레벨 테스트.

Research Graph 우측 사이드바 AI 질문 엔드포인트가 선택한 노드와 연결된
관련 논문·인용/사용자 연결·추출 개념·메모 데이터를 조합해 스트리밍 응답을
생성하고, 소유권 경계를 강제하는지 검증한다.
"""

from unittest.mock import patch
import pytest

import routers.chat as chat_module


@pytest.fixture(autouse=True)
def _cleanup_fake_sessions():
    yield
    for key in list(chat_module.sessions.keys()):
        if key.startswith("rgchat-doc-"):
            del chat_module.sessions[key]


def _create_doc(
    isolated_dirs,
    doc_id,
    username="testuser",
    title=None,
    text="Sample paper body text.",
    metadata_extra=None,
):
    db = isolated_dirs["db"]
    metadata = {"title": title} if title else {}
    if metadata_extra:
        metadata.update(metadata_extra)
    db.db_save_document(doc_id, username, f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 1, metadata)
    chat_module.sessions[doc_id] = {
        "pdf_path": f"/x/{doc_id}.pdf",
        "filename": f"{doc_id}.pdf",
        "pages": [{"page_num": 1, "text": text}],
        "total_pages": 1,
        "metadata": metadata,
        "from_library": True,
        "username": username,
    }


def test_graph_chat_stream_rejects_when_no_papers_exist(test_client, isolated_dirs):
    res = test_client.post(
        "/api/chat/graph/stream",
        json={"messages": [{"role": "user", "content": "요약해줘"}]},
    )
    assert res.status_code == 400


def test_graph_chat_stream_rejects_unowned_related_doc(test_client, isolated_dirs):
    _create_doc(isolated_dirs, "rgchat-doc-1", username="testuser", title="Mine")
    _create_doc(isolated_dirs, "rgchat-doc-2", username="otheruser", title="Secret")
    res = test_client.post(
        "/api/chat/graph/stream",
        json={
            "node_id": "paper:rgchat-doc-1",
            "primary_doc_id": "rgchat-doc-1",
            "related_doc_ids": ["rgchat-doc-2"],
            "messages": [{"role": "user", "content": "관련 논문 비교"}],
        },
    )
    assert res.status_code == 404


def test_graph_chat_stream_includes_primary_related_edges_concepts_and_memos(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    _create_doc(
        isolated_dirs,
        "rgchat-doc-1",
        title="Sparse Attention Transformer",
        text="We introduce block-sparse attention for long context language models.",
    )
    _create_doc(
        isolated_dirs,
        "rgchat-doc-2",
        title="Vanilla Transformer",
        text="Standard scaled dot-product attention scales quadratically with sequence length.",
    )
    db.db_upsert_paper_edge(
        "rgchat-doc-1",
        "rgchat-doc-2",
        "user_link",
        {"relation": "extends", "note": "Reduces quadratic complexity"},
    )
    db.db_upsert_paper_edge("rgchat-doc-1", "rgchat-doc-2", "citation", {"ref_num": 5})
    cid = db.db_upsert_concept("Attention Mechanism", "attention mechanism", "method")
    db.db_link_paper_concept("rgchat-doc-1", cid)
    db.db_link_paper_concept("rgchat-doc-2", cid)
    db.db_put_memos(
        "rgchat-doc-1",
        {"page_1": [{"id": "m1", "content": "핵심 아이디어: 블록 희소성", "page": 1}]},
    )

    captured = {}

    async def fake_stream_chat(system_prompt, history_messages, session_id=None, config_group="chat", turn_evidence=()):
        captured["system_prompt"] = system_prompt
        captured["evidence"] = turn_evidence
        captured["history"] = history_messages
        captured["session_id"] = session_id
        captured["config_group"] = config_group
        yield "Graph "
        yield "Answer"

    with patch.object(chat_module, "stream_chat", new=fake_stream_chat):
        res = test_client.post(
            "/api/chat/graph/stream",
            json={
                "node_id": "paper:rgchat-doc-1",
                "node_type": "paper",
                "node_label": "Sparse Attention Transformer",
                "primary_doc_id": "rgchat-doc-1",
                "related_doc_ids": ["rgchat-doc-2"],
                "thread_id": "t1",
                "messages": [{"role": "user", "content": "연결된 논문과 어떤 차이가 있어?"}],
            },
        )

    assert res.status_code == 200
    assert "Graph Answer" in res.text

    prompt = captured["system_prompt"]
    assert "Sparse Attention Transformer" in prompt
    assert "Vanilla Transformer" in prompt
    # 본문 발췌는 질문마다 바뀌므로 고정 system이 아니라 이번 질문의 근거로 간다
    assert "block-sparse attention" not in prompt
    quotes = {item["section"].split("]")[0] + "]": item["quote"] for item in captured["evidence"]}
    assert "block-sparse attention" in quotes["[논문 1]"]
    assert "scaled dot-product attention" in quotes["[논문 2]"]
    assert "Reduces quadratic complexity" in prompt
    assert "Ref #5" in prompt
    assert "Attention Mechanism" in prompt
    assert "핵심 아이디어: 블록 희소성" in prompt
    assert captured["session_id"].startswith("graph_")
    assert captured["config_group"] == "graph"


def test_graph_chat_stream_session_id_changes_when_related_docs_or_thread_change():
    s1 = chat_module._build_graph_chat_session_id("alice", "paper:p1", ["p1", "p2"], thread_id="t1")
    s2 = chat_module._build_graph_chat_session_id("alice", "paper:p1", ["p1"], thread_id="t1")
    s3 = chat_module._build_graph_chat_session_id("alice", "paper:p1", ["p1", "p2"], thread_id="t2")
    assert s1 != s2
    assert s1 != s3
