"""POST /chat/compare/stream HTTP 레벨 테스트.

routers.chat._build_compare_id는 순수 함수라 직접 단위 테스트하고, 스트리밍
엔드포인트는 routers.chat.stream_chat(모듈 상단에서 `from ... import
stream_chat`으로 바인딩되어 있으므로 routers.chat.stream_chat을 패치)을
가짜 비동기 제너레이터로 교체해 실제 CLI/외부 API 호출 없이 검증한다.
"""

import json
import pytest

from services.conversations import compare_key as _build_compare_id
import routers.chat as chat_module
from tests.test_grounded_screen_context import _events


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
    """routers.upload.sessions는 프로세스 전역 dict라 테스트 간 오염을 막기
    위해, 이 파일에서 주입한 fake 세션 항목을 테스트 후 반드시 지운다."""
    yield
    for key in list(chat_module.sessions.keys()):
        if key.startswith("cmp-doc-"):
            del chat_module.sessions[key]


def _create_doc(isolated_dirs, doc_id, username="testuser", title=None, text="Sample paper text."):
    db = isolated_dirs["db"]
    metadata = {"title": title} if title else {}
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


def test_build_compare_id_is_order_independent():
    assert _build_compare_id(["a", "b", "c"]) == _build_compare_id(["c", "a", "b"])


def test_build_compare_id_differs_for_different_sets():
    assert _build_compare_id(["a", "b"]) != _build_compare_id(["a", "c"])


def test_compare_stream_rejects_fewer_than_two_docs(test_client, isolated_dirs):
    _create_doc(isolated_dirs, "cmp-doc-1")
    res = test_client.post("/api/chat/compare/stream", json={"doc_ids": ["cmp-doc-1"], "messages": []})
    assert res.status_code == 400


def test_compare_stream_rejects_more_than_five_docs(test_client, isolated_dirs):
    ids = []
    for i in range(6):
        doc_id = f"cmp-doc-{i}"
        _create_doc(isolated_dirs, doc_id)
        ids.append(doc_id)
    res = test_client.post("/api/chat/compare/stream", json={"doc_ids": ids, "messages": []})
    assert res.status_code == 400


def test_compare_stream_rejects_other_users_document(test_client, isolated_dirs):
    _create_doc(isolated_dirs, "cmp-doc-1", username="testuser")
    _create_doc(isolated_dirs, "cmp-doc-2", username="otheruser")
    res = test_client.post(
        "/api/chat/compare/stream",
        json={"doc_ids": ["cmp-doc-1", "cmp-doc-2"], "messages": [{"role": "user", "content": "비교해줘"}]},
    )
    assert res.status_code == 404


def _fake_stream(monkeypatch):
    seen = {}

    async def fake(system_prompt, history_messages, session_id=None, context_key="", **_kw):
        seen.update(key=session_id, system=system_prompt, context_key=context_key)
        yield "Hello"
        yield " World"

    monkeypatch.setattr(chat_module, "stream_chat", fake)
    return seen


def test_compare_stream_creates_conversation_and_streams_tokens(test_client, isolated_dirs, monkeypatch):
    _create_doc(isolated_dirs, "cmp-doc-a", title="Paper A")
    _create_doc(isolated_dirs, "cmp-doc-b", title="Paper B")
    seen = _fake_stream(monkeypatch)

    res = test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-b", "cmp-doc-a"], "new_conversation": True,
        "messages": [{"role": "user", "content": "두 논문의 차이가 뭐야?"}]})

    assert res.status_code == 200
    events = _events(res)
    assert events[0][0] == "conversation" and events[0][1]["target"] == "cmp-doc-a,cmp-doc-b"
    assert "".join(p["delta"] for n, p in events if n == "answer") == "Hello World"
    assert events[-1][0] == "done" and events[-1][1]["answer_message_id"]
    cid = events[0][1]["id"]
    assert seen["key"] == f"conv_{cid}"
    msgs = test_client.get(f"/api/conversations/{cid}/messages").json()["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[1]["content"] == "Hello World"


def test_compare_stream_emits_a2ui_patches_persists_ui_and_respects_sandbox_toggle(
    test_client, isolated_dirs, monkeypatch,
):
    from unittest.mock import patch
    _create_doc(isolated_dirs, "cmp-doc-1", title="Paper One", text="Paper one content.")
    _create_doc(isolated_dirs, "cmp-doc-2", title="Paper Two", text="Paper two content.")
    captured = {}

    async def fake_dsl_stream(system_prompt, history_messages, session_id=None, **_kwargs):
        captured["prompt"] = system_prompt
        yield "비교 요약입니다.\n<a2ui>\n"
        yield "root = Column([tbl, vis])\n"
        yield 'tbl = Table(title="비교표", columns=[{key:"paper",label:"논문"}], rows=[{paper:"Paper One", doc_id:"cmp-doc-1", page_num:1}])\n'
        yield 'vis = SandboxVisual(title="Plot", html="""<div>plot</div>""", fallbackText="정적 차트 대체")\n'
        yield "</a2ui>"

    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    with patch.object(chat_module, "stream_chat", new=fake_dsl_stream):
        res = test_client.post(
            "/api/chat/compare/stream",
            json={
                "doc_ids": ["cmp-doc-1", "cmp-doc-2"],
                "new_conversation": True,
                "messages": [{"role": "user", "content": "표로 비교해줘"}],
                "enable_ui": True,
                "enable_sandbox_visual": False,
            },
        )

    assert res.status_code == 200
    assert "SandboxVisual" not in captured["prompt"]
    events = _events(res)
    names = [name for name, _ in events]
    assert "a2ui_status" in names
    assert "a2ui" in names
    ui = next(payload for name, payload in events if name == "a2ui")
    types = [c["type"] for c in ui["components"]]
    assert "Table" in types
    assert "SandboxVisual" not in types

    conv_id = next(payload["id"] for name, payload in events if name == "conversation")
    hist_res = test_client.get(f"/api/conversations/{conv_id}/messages")
    assert hist_res.status_code == 200
    assert hist_res.json()["messages"][-1]["ui"] == ui


def test_compare_legacy_conversation_keeps_cmp_key(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    _create_doc(isolated_dirs, "cmp-doc-a", title="Paper A")
    _create_doc(isolated_dirs, "cmp-doc-b", title="Paper B")
    key = _build_compare_id(["cmp-doc-a", "cmp-doc-b"])
    db.db_upsert_compare_session(key, "testuser", ["cmp-doc-a", "cmp-doc-b"])
    db.db_save_chat_message(key, "user", "예전 질문")
    db.db_save_chat_message(key, "assistant", "예전 답")
    legacy = test_client.get("/api/conversations", params={"kind": "compare"}).json()["conversations"][0]
    seen = _fake_stream(monkeypatch)

    res = test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-a", "cmp-doc-b"], "conversation_id": legacy["id"],
        "messages": [{"role": "user", "content": "이어서"}]})

    assert [n for n, _ in _events(res)][:2] == ["question", "answer"]
    assert seen["key"] == key
    assert [m["content"] for m in db.db_get_chat_history(key)] == ["예전 질문", "예전 답", "이어서", "Hello World"]


def test_compare_stream_rejects_conversation_of_other_target(test_client, isolated_dirs, monkeypatch):
    for doc in ("cmp-doc-a", "cmp-doc-b", "cmp-doc-c"):
        _create_doc(isolated_dirs, doc)
    _fake_stream(monkeypatch)
    first = _events(test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-a", "cmp-doc-b"], "messages": [{"role": "user", "content": "q"}]}))
    res = test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-a", "cmp-doc-c"], "conversation_id": first[0][1]["id"],
        "messages": [{"role": "user", "content": "q"}]})
    assert res.status_code == 400


def test_compare_stream_leaves_out_a_removed_paper_in_the_same_conversation(test_client, isolated_dirs, monkeypatch):
    for name in "abc":
        _create_doc(isolated_dirs, f"cmp-doc-{name}", title=f"Paper {name.upper()}", text=f"BODY-{name}")
    ids = ["cmp-doc-a", "cmp-doc-b", "cmp-doc-c"]
    seen = _fake_stream(monkeypatch)

    def ask(**body):
        return test_client.post("/api/chat/compare/stream", json={
            "doc_ids": ids, "messages": [{"role": "user", "content": "q"}], **body})

    cid = _events(ask())[0][1]["id"]
    assert "BODY-b" in seen["system"] and seen["context_key"] == ""

    res = ask(conversation_id=cid, excluded_doc_ids=["cmp-doc-b"])
    assert res.status_code == 200 and seen["key"] == f"conv_{cid}" and seen["context_key"] == "cmp-doc-b"
    assert "BODY-a" in seen["system"] and "BODY-b" not in seen["system"] and "Paper B" not in seen["system"]
    # 남은 논문의 번호는 앞선 답변과 같다
    assert "Paper 3: Paper C" in seen["system"]
    assert len(test_client.get(f"/api/conversations/{cid}/messages").json()["messages"]) == 4

    assert ask(conversation_id=cid, excluded_doc_ids=ids).status_code == 400


def test_compare_policy_ignores_a_removed_local_only_paper(test_client, isolated_dirs, monkeypatch):
    for name in "ab":
        _create_doc(isolated_dirs, f"cmp-doc-{name}", title=f"Paper {name.upper()}")
    _fake_stream(monkeypatch)
    checked = []
    monkeypatch.setattr("services.processing_policy.ensure_documents_processing_allowed",
                        lambda docs, _operation: checked.append([doc["id"] for doc in docs]))
    test_client.post("/api/chat/compare/stream", json={
        "doc_ids": ["cmp-doc-a", "cmp-doc-b"], "excluded_doc_ids": ["cmp-doc-b"], "messages": [{"role": "user", "content": "q"}]})
    assert checked == [["cmp-doc-a"]]


def test_compare_stream_skill_marker_strips_live_stream_and_respects_excluded_doc_ids(
    test_client, isolated_dirs, monkeypatch,
):
    for name in "abc":
        _create_doc(
            isolated_dirs,
            f"cmp-doc-{name}",
            title=f"Paper {name.upper()}",
            text=f"Unique body content for paper {name.upper()}.",
        )

    calls = []

    async def fake_stream(
        system_prompt, history_messages, session_id=None, usage_label=None, turn_header="", context_key="", **kwargs
    ):
        calls.append({
            "system_prompt": system_prompt,
            "history_messages": history_messages,
            "session_id": session_id,
            "usage_label": usage_label,
            "turn_header": turn_header,
            "context_key": context_key,
            "kwargs": kwargs,
        })
        if usage_label == "a2ui_skill":
            yield (
                "<a2ui>\n"
                'root = CompareDiff(title="Paper A vs C", leftTitle="Paper A", rightTitle="Paper C", '
                'items=[{aspect:"Method", left:"A method", right:"C method", '
                'left_doc_id:"cmp-doc-a", left_page_num:1, right_doc_id:"cmp-doc-c", right_page_num:1}])\n'
                "</a2ui>"
            )
            return
        for chunk in ("논문 1과 논문 3의 비교입니다.\n<", "<<", "SK", "ILL:a2ui|Compare ", "diff>>>\n"):
            yield chunk

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    res = test_client.post(
        "/api/chat/compare/stream",
        json={
            "doc_ids": ["cmp-doc-a", "cmp-doc-b", "cmp-doc-c"],
            "excluded_doc_ids": ["cmp-doc-b"],
            "new_conversation": True,
            "messages": [{"role": "user", "content": "비교해줘"}],
            "ui_action": {"surface_id": "cmp_prev", "action_name": "deep_dive", "context": {"topic": "speed"}},
        },
    )
    assert res.status_code == 200
    assert len(calls) == 2

    # Turn 1 checks: compact catalog in system_prompt, ui_action in turn_header (not system_prompt)
    assert "[AVAILABLE SKILLS]" in calls[0]["system_prompt"]
    assert "CompareDiff(" not in calls[0]["system_prompt"]
    assert "[USER UI ACTION]" not in calls[0]["system_prompt"]
    assert "[USER UI ACTION]" in calls[0]["turn_header"]
    assert "deep_dive" in calls[0]["turn_header"]
    assert calls[0]["kwargs"].get("skills_catalog_version")

    # Turn 2 checks: ephemeral call strictly excludes cmp-doc-b
    assert calls[1]["usage_label"] == "a2ui_skill"
    assert calls[1]["session_id"].endswith("/ephemeral")
    assert "cmp-doc-a" in calls[1]["system_prompt"]
    assert "cmp-doc-c" in calls[1]["system_prompt"]
    assert "cmp-doc-b" not in calls[1]["system_prompt"]
    assert "cmp-doc-b" not in calls[1]["history_messages"][-1]["content"]
    assert "Paper B" not in calls[1]["history_messages"][-1]["content"]

    events = _events(res)
    names = [name for name, _ in events]
    assert "a2ui_status" in names and "a2ui" in names and names[-1] == "done"
    assert names.index("a2ui_status") < names.index("a2ui") < names.index("done")
    assert [p for n, p in events if n == "a2ui_status"] == [{"state": "building"}]

    answer_text = "".join(p["delta"] for n, p in events if n == "answer")
    assert "논문 1과 논문 3의 비교입니다." in answer_text
    assert "<<<SKILL" not in answer_text
    assert "Compare diff" not in answer_text

    ui = next(p for n, p in events if n == "a2ui")
    done_payload = next(p for n, p in events if n == "done")
    assert ui["surfaceId"] == f"cmp_{done_payload['answer_message_id']}"
    assert ui["components"][0]["type"] == "CompareDiff"

    conv_id = next(p["id"] for n, p in events if n == "conversation")
    msgs = test_client.get(f"/api/conversations/{conv_id}/messages").json()["messages"]
    assert "<<<SKILL" not in msgs[-1]["content"]
    assert msgs[-1]["ui"] == ui

    # When enable_ui=False, stray split <<<SKILL:...>>> markers are STILL stripped with 0 extra calls
    calls.clear()
    res_off = test_client.post(
        "/api/chat/compare/stream",
        json={
            "doc_ids": ["cmp-doc-a", "cmp-doc-b", "cmp-doc-c"],
            "excluded_doc_ids": ["cmp-doc-b"],
            "conversation_id": conv_id,
            "messages": [{"role": "user", "content": "다시 비교"}],
            "enable_ui": False,
        },
    )
    assert res_off.status_code == 200
    assert len(calls) == 1
    events_off = _events(res_off)
    answer_off = "".join(p["delta"] for n, p in events_off if n == "answer")
    assert "<<<SKILL" not in answer_off
    assert "Compare diff" not in answer_off
    assert "a2ui" not in [n for n, _ in events_off]


def test_compare_stream_mermaid_fast_path_emits_diagram_without_mutating_streamed_text(
    test_client, isolated_dirs, monkeypatch,
):
    _create_doc(isolated_dirs, "cmp-doc-a", title="Paper A", text="Body A")
    _create_doc(isolated_dirs, "cmp-doc-b", title="Paper B", text="Body B")
    calls = []

    async def fake_stream(system_prompt, history_messages, **_kwargs):
        calls.append(system_prompt)
        yield "비교 파이프라인:\n\n```mermaid\nflowchart LR\n"
        yield "A[Paper A] --> B[Paper B]\n```\n"

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    res = test_client.post(
        "/api/chat/compare/stream",
        json={
            "doc_ids": ["cmp-doc-a", "cmp-doc-b"],
            "new_conversation": True,
            "messages": [{"role": "user", "content": "흐름 비교해줘"}],
        },
    )
    assert res.status_code == 200
    assert len(calls) == 1
    events = _events(res)
    answer_text = "".join(p["delta"] for n, p in events if n == "answer")
    assert "```mermaid" in answer_text
    assert "flowchart LR" in answer_text

    ui = next(p for n, p in events if n == "a2ui")
    done_payload = next(p for n, p in events if n == "done")
    assert ui["surfaceId"] == f"cmp_{done_payload['answer_message_id']}"
    assert ui["components"][0]["type"] == "ArchitectureDiagram"
    assert ui["components"][0]["direction"] == "LR"

    conv_id = next(p["id"] for n, p in events if n == "conversation")
    msgs = test_client.get(f"/api/conversations/{conv_id}/messages").json()["messages"]
    assert "```mermaid" in msgs[-1]["content"]
    assert msgs[-1]["ui"] == ui


def test_compare_stream_ephemeral_a2ui_evidence_interleaves_all_active_papers(
    test_client, isolated_dirs, monkeypatch,
):
    db = isolated_dirs["db"]
    names = ("a", "b", "c", "d", "e")
    doc_ids = [f"cmp-doc-{n}" for n in names]
    for n, doc_id in zip(names, doc_ids):
        title = f"Paper {n.upper()}"
        db.db_save_document(doc_id, "testuser", f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 3, {"title": title})
        chat_module.sessions[doc_id] = {
            "pdf_path": f"/x/{doc_id}.pdf",
            "filename": f"{doc_id}.pdf",
            "pages": [
                {"page_num": p, "text": f"UNIQUE-{n}-P{p} " + ("x" * 1200)}
                for p in (1, 2, 3)
            ],
            "total_pages": 3,
            "metadata": {"title": title},
            "from_library": True,
            "username": "testuser",
        }

    ephemeral_user_prompts = []

    async def fake_stream(system_prompt, history_messages, usage_label=None, **_kwargs):
        if usage_label == "a2ui_skill":
            ephemeral_user_prompts.append(history_messages[-1]["content"])
            yield (
                "<a2ui>\n"
                'root = CompareDiff(title="All Papers", leftTitle="A", rightTitle="E", '
                'items=[{aspect:"Method", left:"A", right:"E", '
                'left_doc_id:"cmp-doc-a", left_page_num:1, right_doc_id:"cmp-doc-e", right_page_num:1}])\n'
                "</a2ui>"
            )
            return
        yield "다섯 편 논문 비교 설명입니다."

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    res = test_client.post(
        "/api/chat/compare/stream",
        json={
            "doc_ids": doc_ids,
            "new_conversation": True,
            "messages": [{"role": "user", "content": "다섯 편 비교해줘"}],
            "requested_skills": ["a2ui"],
        },
    )
    assert res.status_code == 200
    assert len(ephemeral_user_prompts) == 1
    user_prompt = ephemeral_user_prompts[0]
    assert "[Supporting Evidence]" in user_prompt
    ev_section = user_prompt.split("[Supporting Evidence]\n", 1)[1].split("\n\nOutput ONLY ONE", 1)[0]
    for n, doc_id in zip(names, doc_ids):
        assert f"doc_id={doc_id}" in ev_section
        assert f"UNIQUE-{n}-P1" in ev_section


def test_compare_evidence_quotes_use_english_paper_prefix(
    test_client, isolated_dirs, monkeypatch,
):
    from types import SimpleNamespace

    _create_doc(isolated_dirs, "cmp-doc-1", title="Alpha Method", text="Alpha details on page 1.")
    _create_doc(isolated_dirs, "cmp-doc-2", title="Beta Method", text="Beta details on page 1.")

    captured_contexts = []

    async def fake_stream(system_prompt, history_messages, **_kwargs):
        yield "Comparison summary."

    async def fake_post_skill(skill, ctx, **_kwargs):
        captured_contexts.append(ctx)
        return SimpleNamespace(status="skipped", ui_surface=None)

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr(chat_module, "run_post_answer_skill", fake_post_skill)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    res = test_client.post(
        "/api/chat/compare/stream",
        json={
            "doc_ids": ["cmp-doc-1", "cmp-doc-2"],
            "new_conversation": True,
            "messages": [{"role": "user", "content": "Compare Alpha and Beta."}],
            "requested_skills": ["a2ui"],
        },
    )
    assert res.status_code == 200
    assert len(captured_contexts) == 1
    quotes = [item["quote"] for item in captured_contexts[0].evidence]
    assert any(q.startswith("[Paper 1:") for q in quotes)
    assert any(q.startswith("[Paper 2:") for q in quotes)
    assert not any(q.startswith("[논문 ") for q in quotes)


@pytest.mark.parametrize("path, target", [
    ("/api/chat/stream", {"session_id": "cmp-doc-1"}),
    ("/api/chat/compare/stream", {"doc_ids": ["cmp-doc-1", "cmp-doc-2"]}),
    ("/api/chat/graph/stream", {"primary_doc_id": "cmp-doc-1", "related_doc_ids": ["cmp-doc-2"]}),
])
def test_every_chat_stream_hands_the_visual_format_to_the_skill(test_client, isolated_dirs, monkeypatch, path, target):
    from types import SimpleNamespace

    _create_doc(isolated_dirs, "cmp-doc-1", title="Alpha Method")
    _create_doc(isolated_dirs, "cmp-doc-2", title="Beta Method")
    formats = []

    async def fake_stream(*_args, **_kwargs):
        yield "An answer."

    async def fake_post_skill(skill, ctx, **_kwargs):
        formats.append(ctx.visual_format)
        return SimpleNamespace(status="skipped", ui_surface=None)

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr(chat_module, "run_post_answer_skill", fake_post_skill)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    body = {**target, "messages": [{"role": "user", "content": "Explain."}], "requested_skills": ["a2ui"]}
    for extra in ({}, {"visual_format": "sandbox"}, {"visual_format": "a2ui"}):
        assert test_client.post(path, json={**body, **extra}).status_code == 200
    assert formats == ["auto", "sandbox", "a2ui"]
    assert test_client.post(path, json={**body, "visual_format": "html"}).status_code == 422
