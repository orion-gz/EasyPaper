"""POST /api/chat/graph/stream HTTP 레벨 테스트.

Research Graph 우측 사이드바 AI 질문 엔드포인트가 선택한 노드와 연결된
관련 논문·인용/사용자 연결·추출 개념·메모 데이터를 조합해 스트리밍 응답을
생성하고, 소유권 경계를 강제하는지 검증한다.
"""

from unittest.mock import patch
import pytest

import routers.chat as chat_module
from services import llm_client
from tests.test_grounded_screen_context import _events
from tests.test_per_turn_context import _fake_cli


def _sse_events(response):
    parsed = []
    for frame in response.text.strip().split("\n\n"):
        if not frame.strip():
            continue
        event_name = "message"
        data_lines = []
        for line in frame.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            parsed.append((event_name, json.loads("\n".join(data_lines))))
    return parsed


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


def _fake_stream(monkeypatch):
    seen = {}

    async def fake(system_prompt, history_messages, session_id=None, config_group="chat",
                   turn_header="", turn_evidence=(), context_key="", **_kw):
        seen.update(context_key=context_key, system=system_prompt, key=session_id, group=config_group, header=turn_header,
                    ev=list(turn_evidence), history=history_messages)
        yield "Graph "
        yield "Answer"

    monkeypatch.setattr(chat_module, "stream_chat", fake)
    return seen


def _ask(test_client, **body):
    body.setdefault("messages", [{"role": "user", "content": "How do they relate?"}])
    return test_client.post("/api/chat/graph/stream", json=body)


def _two_papers(isolated_dirs):
    db = isolated_dirs["db"]
    _create_doc(isolated_dirs, "rgchat-doc-1", title="Sparse Attention Transformer",
                text="We introduce block-sparse attention for long context language models.",
                metadata_extra={"document_mode": "research"})
    _create_doc(isolated_dirs, "rgchat-doc-2", title="Vanilla Transformer",
                text="Standard scaled dot-product attention scales quadratically with sequence length.",
                metadata_extra={"document_mode": "research"})
    db.db_upsert_paper_edge("rgchat-doc-1", "rgchat-doc-2", "user_link",
                            {"relation": "extends", "note": "Reduces quadratic complexity"})
    db.db_upsert_paper_edge("rgchat-doc-1", "rgchat-doc-2", "citation", {"ref_num": 5})
    cid = db.db_upsert_concept("Attention Mechanism", "attention mechanism", "method")
    db.db_link_paper_concept("rgchat-doc-1", cid)
    db.db_link_paper_concept("rgchat-doc-2", cid)
    db.db_put_memos("rgchat-doc-1", {"page_1": [{"id": "m1", "content": "핵심 아이디어: 블록 희소성", "page": 1}]})


_NODE = {"node_id": "paper:rgchat-doc-1", "node_type": "paper", "node_label": "Sparse Attention Transformer",
         "primary_doc_id": "rgchat-doc-1", "related_doc_ids": ["rgchat-doc-2"]}


def test_graph_chat_stream_emits_a2ui_and_enforces_doc_ownership_and_sandbox_toggle(
    test_client, isolated_dirs, monkeypatch,
):
    _create_doc(isolated_dirs, "rgchat-doc-1", title="Sparse Attention")
    _create_doc(isolated_dirs, "rgchat-doc-2", title="Vanilla Transformer")

    async def fake_dsl_stream(system_prompt, history_messages, session_id=None, **_kwargs):
        yield "그래프 분석입니다.\n<a2ui>\n"
        yield "root = Column([b_ok, b_evil, vis])\n"
        yield 'b_ok = Button(label="비교하기", action={scope:"local", name:"compare_docs", doc_ids:["rgchat-doc-1", "rgchat-doc-2"]})\n'
        yield 'b_evil = Button(label="남의문서", action={scope:"local", name:"open_document", doc_id:"not-owned"})\n'
        yield 'vis = SandboxVisual(title="Graph", html="""<div>g</div>""")\n'
        yield "</a2ui>"

    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    with patch.object(chat_module, "stream_chat", new=fake_dsl_stream):
        res = test_client.post(
            "/api/chat/graph/stream",
            json={
                "node_id": "paper:rgchat-doc-1",
                "primary_doc_id": "rgchat-doc-1",
                "related_doc_ids": ["rgchat-doc-2"],
                "messages": [{"role": "user", "content": "비교해줘"}],
                "enable_sandbox_visual": False,
            },
        )

    assert res.status_code == 200
    events = _events(res)
    ui = next(payload for name, payload in events if name == "a2ui")
    ids = {c["id"] for c in ui["components"]}
    assert "b_ok" in ids
    assert "b_evil" not in ids
    assert "vis" not in ids


def test_graph_stream_rejects_unowned_related_doc(test_client, isolated_dirs):
    _create_doc(isolated_dirs, "rgchat-doc-1", username="testuser", title="Mine")
    _create_doc(isolated_dirs, "rgchat-doc-2", username="otheruser", title="Secret")
    res = _ask(test_client, primary_doc_id="rgchat-doc-1", related_doc_ids=["rgchat-doc-2"], new_conversation=True)
    assert res.status_code == 404


def test_graph_stream_creates_conversation_and_persists(test_client, isolated_dirs, monkeypatch):
    _two_papers(isolated_dirs)
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True, **_NODE))
    names = [name for name, _ in events]
    assert names[0] == "conversation" and names.count("answer") == 2 and names[-1] == "done"
    conv = events[0][1]
    assert conv["kind"] == "graph" and conv["target"] == "graph" and conv["title"] == "How do they relate?"
    assert seen["key"] == f"conv_{conv['id']}" and seen["group"] == "chat"
    assert "Sparse Attention Transformer" not in seen["system"]
    header = seen["header"]
    assert "[논문: Sparse Attention Transformer]" in header and "Reduces quadratic complexity" in header
    assert "Ref #5" in header and "Attention Mechanism" in header
    ids = [item["evidence_id"] for item in seen["ev"]]
    assert ids[:2] == ["paper_rgchat-doc-1", "paper_rgchat-doc-2"]
    assert "핵심 아이디어: 블록 희소성" in seen["ev"][0]["quote"]
    chunks = {item["section"].split("]")[0] + "]": item["quote"] for item in seen["ev"][2:]}
    assert "block-sparse attention" in chunks["[논문: Sparse Attention Transformer]"]
    msgs = test_client.get(f"/api/conversations/{conv['id']}/messages").json()["messages"]
    assert [m["content"] for m in msgs] == ["How do they relate?", "Graph Answer"]
    assert events[-1][1]["answer_message_id"] == msgs[1]["id"]
    listed = test_client.get("/api/conversations", params={"kind": "graph"}).json()["conversations"]
    assert listed[0]["paper_ids"] == ["rgchat-doc-1", "rgchat-doc-2"]


def test_graph_stream_continues_a_conversation(test_client, isolated_dirs, monkeypatch):
    _two_papers(isolated_dirs)
    seen = _fake_stream(monkeypatch)
    conv = _events(_ask(test_client, new_conversation=True, **_NODE))[0][1]
    events = _events(_ask(test_client, conversation_id=conv["id"], **_NODE))
    assert "conversation" not in [name for name, _ in events] and seen["key"] == f"conv_{conv['id']}"
    other = _ask(test_client, kind="whiteboard", board_id="b-missing", conversation_id=conv["id"])
    assert other.status_code == 404


def test_graph_turn_context_carries_node_papers_and_only_new_metadata(test_client, isolated_dirs, monkeypatch):
    _two_papers(isolated_dirs)
    prompts = _fake_cli(monkeypatch)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "sonnet")
    first = _events(_ask(test_client, new_conversation=True, node_id="paper:rgchat-doc-1", node_type="paper",
                         node_label="Sparse Attention Transformer", primary_doc_id="rgchat-doc-1"))
    _events(_ask(test_client, conversation_id=first[0][1]["id"], **_NODE))
    turn1, turn2 = prompts[0][0], prompts[1][0]
    assert "[E:paper_rgchat-doc-1] Page" in turn1 and "paper_rgchat-doc-2" not in turn1
    assert "[E:paper_rgchat-doc-2] Page" in turn2 and "Also relevant, supplied earlier" in turn2
    assert "[E:paper_rgchat-doc-1] Page" not in turn2


def test_graph_overview_without_selection_lists_titles_not_papers(test_client, isolated_dirs, monkeypatch):
    _two_papers(isolated_dirs)
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True))
    assert events[-1][0] == "done"
    assert "Sparse Attention Transformer" in seen["header"] and "Vanilla Transformer" in seen["header"]
    assert seen["ev"] == []


def test_graph_stream_without_any_paper_still_answers(test_client, isolated_dirs, monkeypatch):
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True))
    assert [name for name, _ in events][-1] == "done" and seen["ev"] == []


def test_whiteboard_stream_uses_board_target_and_chat_provider(test_client, isolated_dirs, monkeypatch):
    from services import whiteboards
    _two_papers(isolated_dirs)
    board = whiteboards.create_whiteboard("testuser", "Reading board")
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, kind="whiteboard", board_id=board["id"], new_conversation=True,
                          graph_context="Sticky: idea", related_doc_ids=["rgchat-doc-1"], excluded_doc_ids=["rgchat-doc-2"]))
    conv = events[0][1]
    assert conv["kind"] == "whiteboard" and conv["target"] == board["id"] and seen["group"] == "chat"
    assert "<board>" in seen["header"] and "Sticky: idea" in seen["header"] and "Reading board" in seen["header"]
    assert [item["evidence_id"] for item in seen["ev"]][0] == "paper_rgchat-doc-1"
    assert "Sparse Attention Transformer" not in seen["system"]
    assert seen["context_key"] == "rgchat-doc-2"


def test_whiteboard_without_papers_sends_board_text_only(test_client, isolated_dirs, monkeypatch):
    from services import whiteboards
    _two_papers(isolated_dirs)
    board = whiteboards.create_whiteboard("testuser", "Empty board")
    seen = _fake_stream(monkeypatch)
    _events(_ask(test_client, kind="whiteboard", board_id=board["id"], new_conversation=True, graph_context="Note: x"))
    assert seen["ev"] == [] and "Vanilla Transformer" not in seen["header"]


def test_whiteboard_stream_rejects_a_board_of_another_user(test_client, isolated_dirs):
    from services import whiteboards
    board = whiteboards.create_whiteboard("otheruser", "Theirs")
    r = _ask(test_client, kind="whiteboard", board_id=board["id"], new_conversation=True)
    assert r.status_code == 404 and r.json()["detail"]["code"] == "whiteboard_not_found"


def test_graph_overview_leaves_out_local_only_titles_for_an_external_provider(test_client, isolated_dirs, monkeypatch):
    import config
    _two_papers(isolated_dirs)
    isolated_dirs["db"].db_update_processing_policy("rgchat-doc-2", "local_only")
    monkeypatch.setattr(config, "get_chat_provider", lambda: "openai")
    seen = _fake_stream(monkeypatch)
    events = _events(_ask(test_client, new_conversation=True))
    assert events[-1][0] == "done"
    assert "Sparse Attention Transformer" in seen["header"] and "Vanilla Transformer" not in seen["header"]
    assert "로컬 전용 논문 1편" in seen["header"]


def test_whiteboard_checks_policy_on_every_board_paper_not_only_the_evidence_ones(test_client, isolated_dirs, monkeypatch):
    import config
    from services import whiteboards
    _two_papers(isolated_dirs)
    isolated_dirs["db"].db_update_processing_policy("rgchat-doc-2", "local_only")
    monkeypatch.setattr(config, "get_chat_provider", lambda: "openai")
    monkeypatch.setattr(chat_module, "MAX_GRAPH_CHAT_DOCS", 1)
    _fake_stream(monkeypatch)
    board = whiteboards.create_whiteboard("testuser", "Board")
    r = _ask(test_client, kind="whiteboard", board_id=board["id"], new_conversation=True,
             graph_context="Paper: Vanilla Transformer", related_doc_ids=["rgchat-doc-1", "rgchat-doc-2"])
    assert r.status_code == 409 and r.json()["code"] == "external_processing_blocked"


def _refuse(*_a, **_k):
    from fastapi import HTTPException
    raise HTTPException(status_code=429, detail="slow down")


def test_a_refused_graph_or_compare_send_leaves_no_conversation(test_client, isolated_dirs, monkeypatch):
    _two_papers(isolated_dirs)
    _fake_stream(monkeypatch)
    monkeypatch.setattr(chat_module, "enforce_rate_limit", _refuse)
    assert _ask(test_client, new_conversation=True, **_NODE).status_code == 429
    r = test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["rgchat-doc-1", "rgchat-doc-2"], "new_conversation": True,
        "messages": [{"role": "user", "content": "ghost"}]})
    assert r.status_code == 429
    assert test_client.get("/api/conversations").json()["conversations"] == []


def test_graph_stream_explicit_requested_skills_and_ui_action_in_turn_header(
    test_client, isolated_dirs, monkeypatch,
):
    _two_papers(isolated_dirs)
    calls = []

    async def fake_stream(
        system_prompt, history_messages, session_id=None, usage_label=None, turn_header="", **kwargs
    ):
        calls.append({
            "system_prompt": system_prompt,
            "history_messages": history_messages,
            "session_id": session_id,
            "usage_label": usage_label,
            "turn_header": turn_header,
            "kwargs": kwargs,
        })
        if usage_label == "a2ui_skill":
            yield (
                "<a2ui>\n"
                'root = Timeline(title="Attention Lineage", events=['
                '{date:"2017", title:"Vanilla Transformer", summary:"Quadratic attention", doc_id:"rgchat-doc-2", page_num:1}, '
                '{date:"2019", title:"Sparse Attention Transformer", summary:"Block-sparse attention", doc_id:"rgchat-doc-1", page_num:1}'
                "])\n"
                "</a2ui>"
            )
            return
        yield "두 논문의 계보와 핵심 차이입니다."

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    res = _ask(
        test_client,
        new_conversation=True,
        requested_skills=["a2ui", "unknown_skill"],
        ui_action={"surface_id": "graph_prev", "action_name": "ask_followup", "context": {"focus": "attention"}},
        **_NODE,
    )
    assert res.status_code == 200
    assert len(calls) == 2

    # Turn 1: compact catalog in system_prompt; ui_action & queued skill note in turn_header; no old Allowed doc_id block
    assert "[AVAILABLE SKILLS]" in calls[0]["system_prompt"]
    assert "Timeline(" not in calls[0]["system_prompt"]
    assert "[USER UI ACTION]" not in calls[0]["system_prompt"]
    assert "[USER UI ACTION]" in calls[0]["turn_header"]
    assert "ask_followup" in calls[0]["turn_header"]
    assert "[Skill queued: a2ui]" in calls[0]["turn_header"]
    assert "Allowed doc_id values:" not in calls[0]["turn_header"]
    assert calls[0]["kwargs"].get("skills_catalog_version")

    # Turn 2: ephemeral a2ui_skill call receives Allowed doc_id values
    assert calls[1]["usage_label"] == "a2ui_skill"
    assert calls[1]["session_id"].endswith("/ephemeral")
    assert "rgchat-doc-1" in calls[1]["system_prompt"]
    assert "rgchat-doc-2" in calls[1]["system_prompt"]

    events = _events(res)
    names = [name for name, _ in events]
    assert "a2ui_status" in names and "a2ui" in names and names[-1] == "done"
    assert names.index("a2ui_status") < names.index("a2ui") < names.index("done")
    assert [p for n, p in events if n == "a2ui_status"] == [{"state": "building"}]

    ui = next(p for n, p in events if n == "a2ui")
    done_payload = next(p for n, p in events if n == "done")
    assert ui["surfaceId"] == f"graph_{done_payload['answer_message_id']}"
    assert ui["components"][0]["type"] == "Timeline"

    conv_id = next(p["id"] for n, p in events if n == "conversation")
    msgs = test_client.get(f"/api/conversations/{conv_id}/messages").json()["messages"]
    assert msgs[-1]["ui"] == ui


def test_graph_stream_enable_ui_false_strips_stray_skill_marker_and_mermaid_fast_path(
    test_client, isolated_dirs, monkeypatch,
):
    _two_papers(isolated_dirs)
    calls = []

    async def fake_stream_stray(system_prompt, history_messages, turn_header="", **_kwargs):
        calls.append({"system_prompt": system_prompt, "turn_header": turn_header})
        for chunk in ("그래프 요약입니다.\n<", "<<SKILL:a2ui|Should strip>>>"):
            yield chunk

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream_stray)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    # 1. enable_ui=False still strips stray <<<SKILL:...>>> markers and keeps ui_action in turn_header
    res_off = _ask(
        test_client,
        new_conversation=True,
        enable_ui=False,
        ui_action={"surface_id": "graph_1", "action_name": "deep_dive", "context": {"node": "paper"}},
        **_NODE,
    )
    assert res_off.status_code == 200
    assert len(calls) == 1
    assert "[AVAILABLE SKILLS]" not in calls[0]["system_prompt"]
    assert "[USER UI ACTION]" in calls[0]["turn_header"]
    events_off = _events(res_off)
    answer_off = "".join(p["delta"] for n, p in events_off if n == "answer")
    assert "<<<SKILL" not in answer_off
    assert "Should strip" not in answer_off
    assert "a2ui" not in [n for n, _ in events_off]

    # 2. Mermaid fast-path emits ArchitectureDiagram with 0 extra calls without mutating streamed text
    calls.clear()

    async def fake_stream_mermaid(system_prompt, history_messages, **_kwargs):
        calls.append(system_prompt)
        yield "구조:\n```mermaid\nflowchart TD\nA[Vanilla] --> B[Sparse]\n```\n"

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream_mermaid)
    res_mermaid = _ask(test_client, new_conversation=True, **_NODE)
    assert res_mermaid.status_code == 200
    assert len(calls) == 1
    events_m = _events(res_mermaid)
    answer_m = "".join(p["delta"] for n, p in events_m if n == "answer")
    assert "```mermaid" in answer_m
    ui_m = next(p for n, p in events_m if n == "a2ui")
    assert ui_m["components"][0]["type"] == "ArchitectureDiagram"

    # 3. excluded_doc_ids is never re-exposed into ephemeral graph allowed_docs_meta
    calls.clear()
    ephemeral_capture = {}

    async def fake_stream_excluded(system_prompt, history_messages, usage_label=None, **_kwargs):
        if usage_label == "a2ui_skill":
            ephemeral_capture["system_prompt"] = system_prompt
            ephemeral_capture["user_prompt"] = history_messages[-1]["content"]
            yield '<a2ui>root = Text(text="ok")</a2ui>'
            return
        yield "핵심 논문 요약입니다.\n<<<SKILL:a2ui|Summary>>>"

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream_excluded)
    res_excl = _ask(
        test_client,
        new_conversation=True,
        primary_doc_id="rgchat-doc-1",
        related_doc_ids=["rgchat-doc-2"],
        excluded_doc_ids=["rgchat-doc-2"],
    )
    assert res_excl.status_code == 200
    assert "rgchat-doc-1" in ephemeral_capture["system_prompt"]
    assert "rgchat-doc-2" not in ephemeral_capture["system_prompt"]
    assert "rgchat-doc-2" not in ephemeral_capture["user_prompt"]


def test_graph_stream_ephemeral_a2ui_evidence_interleaves_all_active_papers(
    test_client, isolated_dirs, monkeypatch,
):
    db = isolated_dirs["db"]
    doc_ids = [f"rgchat-doc-{i}" for i in (1, 2, 3, 4)]
    for i, doc_id in zip((1, 2, 3, 4), doc_ids):
        title = f"Graph Paper {i}"
        meta = {
            "title": title,
            "document_mode": "research",
            "summary": f"META-SUMMARY-{i} " + ("s" * 550),
        }
        db.db_save_document(doc_id, "testuser", f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 5, meta)
        chat_module.sessions[doc_id] = {
            "pdf_path": f"/x/{doc_id}.pdf",
            "filename": f"{doc_id}.pdf",
            "pages": [
                {
                    "page_num": p,
                    "text": f"GRAPH-CHUNK-{i}-P{p} transformer attention architecture details " + ("w" * 1200),
                }
                for p in (1, 2, 3, 4, 5)
            ],
            "total_pages": 5,
            "metadata": meta,
            "from_library": True,
            "username": "testuser",
        }

    ephemeral_user_prompts = []

    async def fake_stream(system_prompt, history_messages, usage_label=None, **_kwargs):
        if usage_label == "a2ui_skill":
            ephemeral_user_prompts.append(history_messages[-1]["content"])
            yield '<a2ui>root = Text(text="graph ok")</a2ui>'
            return
        yield "네 편 논문의 transformer 방법 비교입니다."

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    res = _ask(
        test_client,
        new_conversation=True,
        primary_doc_id="rgchat-doc-1",
        related_doc_ids=["rgchat-doc-2", "rgchat-doc-3", "rgchat-doc-4"],
        messages=[{"role": "user", "content": "Compare transformer attention across these papers"}],
        requested_skills=["a2ui"],
    )
    assert res.status_code == 200
    assert len(ephemeral_user_prompts) == 1
    user_prompt = ephemeral_user_prompts[0]
    assert "[Supporting Evidence]" in user_prompt
    ev_section = user_prompt.split("[Supporting Evidence]\n", 1)[1].split("\n\nOutput ONLY ONE", 1)[0]
    ev_lines = ev_section.splitlines()

    # All 4 papers' metadata appear first, followed by interleaved retrieved chunks from every paper
    for i, doc_id in zip((1, 2, 3, 4), doc_ids):
        assert f"[paper_{doc_id}]" in ev_section
        assert f"META-SUMMARY-{i}" in ev_section
        assert f"GRAPH-CHUNK-{i}-" in ev_section

    first_chunk_idx = next(idx for idx, line in enumerate(ev_lines) if "GRAPH-CHUNK-" in line)
    last_meta_idx = max(idx for idx, line in enumerate(ev_lines) if "[paper_rgchat-doc-" in line)
    assert last_meta_idx < first_chunk_idx
