import asyncio
import json
import pytest
from fastapi.testclient import TestClient

from main import app
from services import auth, db, paper2code, rate_limiter


def _turn_seen_by_model(hist, kw):
    from services.llm_client import _turn_context_block
    block = _turn_context_block(kw.get("turn_header", ""), kw.get("turn_evidence", ()))
    return f"{block}\n\n{hist[-1]['content']}"


def _parse_sse(text: str):
    events = []
    for block in text.strip().split("\n\n"):
        ev, data = "message", None
        for line in block.splitlines():
            if line.startswith("event:"):
                ev = line[6:].strip()
            elif line.startswith("data:"):
                data = json.loads(line[5:].strip())
        if data is not None:
            events.append((ev, data))
    return events


@pytest.fixture(autouse=True)
def _reset_rate_limiter_and_overrides():
    rate_limiter.request_rate_limiter.reset()
    paper2code._active_state.clear()
    paper2code._eligibility_last_failure_at.clear()
    yield
    app.dependency_overrides.clear()
    rate_limiter.request_rate_limiter.reset()
    paper2code._active_state.clear()
    paper2code._eligibility_last_failure_at.clear()


def _setup_isolated_db(tmp_path, monkeypatch, name: str = "api.db"):
    import config

    db_path = tmp_path / name
    lib_dir = tmp_path / "library"
    cache_dir = tmp_path / "cache"
    lib_dir.mkdir(exist_ok=True)
    cache_dir.mkdir(exist_ok=True)
    monkeypatch.setattr(db, "DB_PATH", str(db_path))
    monkeypatch.setattr(config, "LIBRARY_DIR", str(lib_dir))
    monkeypatch.setattr("services.library.LIBRARY_DIR", str(lib_dir))
    monkeypatch.setattr("services.cache.CACHE_DIR", str(cache_dir))
    db.init_db()
    return db_path, lib_dir


def test_code_chat_grounds_paper_and_live_code_isolated_from_general_chat_review_focus(tmp_path, monkeypatch):
    # Review Focus #3: CLI turn 2+ still gets latest edited user_code, diff summary, line comments,
    # quoted selection, fresh paper retrieve_context, uses isolated session f"{doc_id}/paper2code",
    # attaches translation_quote on cited evidence, and never writes to `chats`. Each conversation has its own
    # CLI session (f"{doc_id}/conv/{id}") and its own rows in paper2code_chats.
    _setup_isolated_db(tmp_path, monkeypatch, "chat.db")
    db.create_user("alice", "hash")
    db.db_save_document(
        "doc1",
        "alice",
        "attn.pdf",
        str(tmp_path / "attn.pdf"),
        2,
        {"title": "Attention Is All You Need"},
    )
    db.db_save_translation("doc1", 1, "식 1은 기울기 소실을 막기 위해 sqrt(d_k)로 나눈다.", content_revision=1)
    db.db_upsert_paper2code_project("doc1", status="ready", language="python", overview_summary="Attention")
    db.db_replace_paper2code_concepts(
        "doc1",
        [
            {
                "id": "c1",
                "position": 0,
                "title": "Scaled Dot-Product",
                "summary": "Scales by sqrt(d_k)",
                "paper_section": "3.2.1",
                "paper_page_num": 1,
                "paper_equations": ["Eq. 1"],
                "original_code": "scores = q @ k.T",
                "user_code": "scores = (q @ k.T) / math.sqrt(d_k)",
                "key_lines": [1],
                "verification_status": "verified",
                "verification_notes": [{"severity": "info", "category": "equation", "message": "Matches Eq. 1"}],
            },
            {
                "id": "c2",
                "position": 1,
                "title": "Multi-Head Attention",
                "summary": "Projects Q, K, V across h heads",
                "paper_section": "3.2.2",
                "paper_page_num": 2,
                "paper_equations": ["Eq. 2"],
                "original_code": "out = concat(heads) @ w_o",
                "user_code": None,
                "key_lines": [1],
                "verification_status": "verified",
                "verification_notes": [],
            },
        ],
    )
    db.db_create_paper2code_comment("doc1", "concept", "c1", 1, 1, "Check scaling factor")

    fake_session = {
        "id": "doc1",
        "username": "alice",
        "filename": "attn.pdf",
        "document_mode": "research",
        "document_type": "research_paper",
        "content_revision": 1,
        "processing_policy": "inherit",
        "pages": [
            {"page_num": 1, "text": "Equation 1 divides dot products by sqrt(d_k) to prevent small gradients."},
            {"page_num": 2, "text": "Multi-head attention allows the model to jointly attend to information."},
        ],
    }
    monkeypatch.setattr("routers.paper2code.require_session_owner", lambda sid, u: fake_session)
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"

    captured = []

    async def fake_stream(sys_p, hist, **kw):
        # 모델이 받는 마지막 턴: 코드 상태와 근거(turn_header/turn_evidence) + 질문
        turn = _turn_seen_by_model(hist, kw)
        captured.append({"sys": sys_p, "hist": hist, "kw": kw, "turn": turn})
        ev_id = turn.split("[E:")[1].split("]")[0] if "[E:" in turn else "ev_none"
        yield f"The scaling prevents softmax saturation [E:{ev_id}]."

    monkeypatch.setattr("routers.paper2code.stream_with_override", fake_stream)

    client = TestClient(app)
    resp = client.post(
        "/api/paper2code/doc1/chat/stream",
        json={
            "question": "Why divide by sqrt(d_k)?",
            "target_type": "concept",
            "concept_id": "c1",
            "quoted_code": "scores = (q @ k.T) / math.sqrt(d_k)",
            "quoted_line_start": 1,
            "quoted_line_end": 1,
            "provider": "claude_code",
            "model": "sonnet|high",
            "effort": "high",
        },
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    event_names = [ev for ev, _ in events]
    assert event_names[:2] == ["conversation", "context"]
    cid = events[0][1]["id"]
    assert events[0][1]["kind"] == "paper2code" and events[0][1]["target"] == "doc1"
    assert "answer" in event_names
    assert "evidence" in event_names
    assert "verification" in event_names
    assert event_names[-1] == "done"

    ev_payload = next(d for ev, d in events if ev == "evidence")
    assert len(ev_payload["items"]) >= 1
    assert ev_payload["items"][0]["translation_quote"].startswith("식 1은")

    assert captured[0]["kw"]["session_id"] == f"doc1/conv/{cid}"
    assert captured[0]["kw"]["is_chat"] is True
    assert "always_include_turn_context" not in captured[0]["kw"]
    last_user_msg = captured[0]["turn"]
    assert "scores = (q @ k.T) / math.sqrt(d_k)" in last_user_msg
    assert "Check scaling factor" in last_user_msg
    assert "Equation 1 divides dot products" in last_user_msg
    assert "Multi-Head Attention" in last_user_msg  # compact index of other concepts

    # Isolated from general `chats` table; stored cleanly in paper2code_chats without context bloat
    assert db.db_get_chat_history("doc1") == []
    assert db.db_list_paper2code_chats("doc1") == []  # legacy scope untouched
    hist = db.db_list_paper2code_chats("doc1", conversation_id=cid)
    assert len(hist) == 2
    assert hist[0]["content"] == "Why divide by sqrt(d_k)?"
    assert hist[0]["code_ref"]["concept_id"] == "c1"
    assert hist[1]["evidence_verification"]["items"][0]["page_num"] == 1
    shown = client.get(f"/api/conversations/{cid}/messages").json()["messages"]
    assert [m["role"] for m in shown] == ["user", "assistant"]

    # Turn 2 after editing code + adding a comment still injects fresh live state
    client.patch(
        "/api/paper2code/doc1/concepts/c1",
        json={"user_code": "scores = (q @ k.T) / math.sqrt(d_k * 2)"},
    )
    client.post(
        "/api/paper2code/doc1/comments",
        json={"target_type": "concept", "p2c_concept_id": "c1", "line_start": 1, "line_end": 1, "content": "Updated note"},
    )
    resp2 = client.post(
        "/api/paper2code/doc1/chat/stream",
        json={
            "question": "What changed with d_k * 2?",
            "conversation_id": cid,
            "target_type": "concept",
            "concept_id": "c1",
            "provider": "claude_code",
            "model": "sonnet|high",
            "effort": "high",
        },
    )
    assert resp2.status_code == 200
    assert [ev for ev, _ in _parse_sse(resp2.text)][0] == "context"
    assert captured[1]["kw"]["session_id"] == f"doc1/conv/{cid}"
    assert [m["role"] for m in captured[1]["hist"][:2]] == ["user", "assistant"]
    turn2_user_msg = captured[1]["turn"]
    assert "scores = (q @ k.T) / math.sqrt(d_k * 2)" in turn2_user_msg
    assert "Updated note" in turn2_user_msg

    # Deleting the conversation drops only its paper2code_chats rows
    assert client.delete(f"/api/conversations/{cid}").status_code == 200
    assert db.db_list_paper2code_chats("doc1", conversation_id=cid) == []

    # Reset concept user_code works
    patch_res = client.patch("/api/paper2code/doc1/concepts/c1", json={"reset": True})
    assert patch_res.status_code == 200 and patch_res.json()["user_code"] is None


def test_cli_turn2_resume_receives_live_code_context_end_to_end(tmp_path, monkeypatch):
    # Verify real llm_client.stream_with_override forwards live user_code & comments on CLI turn 2+
    _, lib_dir = _setup_isolated_db(tmp_path, monkeypatch, "cli_turn2.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc_cli", "alice", "alg.pdf", str(tmp_path / "alg.pdf"), 1, {"title": "Alg"})
    db.db_upsert_paper2code_project("doc_cli", status="ready", language="python", overview_summary="Alg")
    db.db_replace_paper2code_concepts(
        "doc_cli",
        [{
            "id": "c1",
            "position": 0,
            "title": "Step",
            "summary": "Core step",
            "paper_section": "2",
            "paper_page_num": 1,
            "original_code": "y = x + 1",
        }],
    )
    fake_session = {
        "id": "doc_cli",
        "username": "alice",
        "filename": "alg.pdf",
        "document_mode": "research",
        "document_type": "research_paper",
        "content_revision": 1,
        "processing_policy": "inherit",
        "pages": [{"page_num": 1, "text": "Method step adds one to x."}],
    }
    monkeypatch.setattr("routers.paper2code.require_session_owner", lambda sid, u: fake_session)
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": False})

    cli_prompts = []

    async def fake_claude_cli(prompt, **kw):
        cli_prompts.append((prompt, kw))
        from services.llm_client import save_provider_session_meta
        save_provider_session_meta(kw["session_id"], "claude_code", "conv-p2c-1")
        yield "Done."

    monkeypatch.setattr("services.llm_client.stream_claude_code", fake_claude_cli)
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"

    client = TestClient(app)
    r1 = client.post(
        "/api/paper2code/doc_cli/chat/stream",
        json={"question": "Explain step", "target_type": "concept", "concept_id": "c1", "provider": "claude_code", "model": "sonnet|high"},
    )
    assert r1.status_code == 200
    cid = _parse_sse(r1.text)[0][1]["id"]
    assert "y = x + 1" in cli_prompts[0][0]
    assert cli_prompts[0][1]["session_id"] == f"doc_cli/conv/{cid}"

    # Mutate code & comment before turn 2 (CLI now thinks context was already sent on turn 1!)
    client.patch("/api/paper2code/doc_cli/concepts/c1", json={"user_code": "y = x + 99"})
    client.post(
        "/api/paper2code/doc_cli/comments",
        json={"target_type": "concept", "concept_id": "c1", "line_start": 1, "line_end": 1, "content": "Why 99?"},
    )
    r2 = client.post(
        "/api/paper2code/doc_cli/chat/stream",
        json={"question": "What about 99?", "conversation_id": cid, "target_type": "concept", "concept_id": "c1", "provider": "claude_code", "model": "sonnet|high"},
    )
    assert r2.status_code == 200
    assert "y = x + 99" in cli_prompts[1][0]
    assert "Why 99?" in cli_prompts[1][0]
    # 1턴에 본문을 받은 근거는 ID로만 다시 알리고, 세션을 잃으면 쓸 fresh_prompt에는 본문째 싣는다
    assert "Method step adds one to x." not in cli_prompts[1][0]
    assert "supplied earlier in this conversation: [E:ev_" in cli_prompts[1][0]
    assert "Method step adds one to x." in cli_prompts[1][1]["fresh_prompt"]
    session_meta = lib_dir / "doc_cli" / "conv" / cid / "ai_session.json"
    assert session_meta.exists()

    # Turn 3 retrieves nothing new, yet the answer may cite evidence the session got on turn 1.
    import dataclasses
    import routers.paper2code as p2c_router
    import re
    earlier_id = re.search(r"\[E:(ev_[0-9a-f]{20})\]", cli_prompts[0][0]).group(1)
    real_retrieve = p2c_router.retrieve_context
    monkeypatch.setattr(p2c_router, "retrieve_context",
                        lambda *a, **k: dataclasses.replace(real_retrieve(*a, **k), evidence=()))

    async def citing_cli(prompt, **kw):
        cli_prompts.append((prompt, kw))
        yield f"Step adds one [E:{earlier_id}]."
    monkeypatch.setattr("services.llm_client.stream_claude_code", citing_cli)
    r3 = client.post(
        "/api/paper2code/doc_cli/chat/stream",
        json={"question": "Cite it", "conversation_id": cid, "target_type": "concept", "concept_id": "c1", "provider": "claude_code", "model": "sonnet|high"},
    )
    verification = next(d for ev, d in _parse_sse(r3.text) if ev == "verification")
    assert "invalid_evidence_id" not in verification["risks"]
    assert [item["evidence_id"] for item in next(d for ev, d in _parse_sse(r3.text) if ev == "evidence")["items"]] == [earlier_id]

    delete_calls = []
    monkeypatch.setattr("services.library.delete_chat_sessions", lambda sid: delete_calls.append(sid))
    clear_res = client.delete(f"/api/conversations/{cid}")
    assert clear_res.status_code == 200
    assert delete_calls == [f"doc_cli/conv/{cid}"]
    # Clearing bumps the session generation so Claude Code also starts a new
    # conversation (a removed meta file alone resumed the same UUID).
    assert json.loads(session_meta.read_text()) == {"generation": 1, "providers": {}}


def test_lab_mode_local_only_rejects_client_ollama_override_when_lab_selects_external(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "lab_policy.db")
    db.create_user("alice", "hash")
    db.db_save_document(
        "doc_lab_loc", "alice", "private.pdf", str(tmp_path / "p.pdf"), 1, {"title": "Local Lab Paper"},
        document_mode="research", document_type="research_paper", processing_policy="local_only",
    )
    # Prior stored project had provider="ollama", which must be ignored when Lab Mode is active
    db.db_upsert_paper2code_project("doc_lab_loc", status="ready", language="python", provider="ollama")
    db.db_replace_paper2code_concepts(
        "doc_lab_loc",
        [{"id": "c1", "position": 0, "title": "Core", "original_code": "x = 1"}],
    )
    monkeypatch.setattr(
        "routers.paper2code.require_session_owner",
        lambda sid, u: {
            "id": sid, "username": u, "filename": "private.pdf", "document_mode": "research",
            "document_type": "research_paper", "content_revision": 1, "processing_policy": "local_only",
            "pages": [{"page_num": 1, "text": "Algorithm 1"}], "pdf_path": str(tmp_path / "p.pdf"),
        },
    )
    monkeypatch.setattr("services.lab.settings", lambda: {"enabled": True})
    monkeypatch.setattr(
        "services.lab.selection",
        lambda: {"provider": "vllm", "model": "meta-llama/Llama-3.3-70B", "url": "http://10.0.0.5:8000"},
    )
    monkeypatch.setattr("services.processing_policy.provider_is_local", lambda p, *a: p == "ollama")
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)

    gen_res = client.post(
        "/api/paper2code/doc_lab_loc/generate",
        json={"provider": "ollama", "model": "qwen3.5:9b", "force_ai_only": True},
    )
    assert gen_res.status_code == 409
    assert gen_res.json()["code"] == "external_processing_blocked"

    fe_res = client.post(
        "/api/paper2code/doc_lab_loc/full-example",
        json={"provider": "ollama", "model": "qwen3.5:9b"},
    )
    assert fe_res.status_code == 409
    assert fe_res.json()["code"] == "external_processing_blocked"

    chat_res = client.post(
        "/api/paper2code/doc_lab_loc/chat/stream",
        json={"question": "Explain", "provider": "ollama", "model": "qwen3.5:9b"},
    )
    assert chat_res.status_code == 409
    assert chat_res.json()["code"] == "external_processing_blocked"

    # Direct service calls under Lab Mode also enforce Lab provider instead of client/project overrides
    doc_lab = db.db_get_document("doc_lab_loc")
    pages = [{"page_num": 1, "text": "Algorithm 1"}]
    with pytest.raises(Exception) as exc_gen:
        paper2code.start_generation_task(
            "doc_lab_loc", doc_lab, pages, str(tmp_path / "p.pdf"),
            provider="ollama", model="qwen3.5:9b", effort="low",
            language="python", framework="", repo_url_override=None, force_ai_only=True,
        )
    assert getattr(exc_gen.value, "status_code", None) == 409
    with pytest.raises(Exception) as exc_fe:
        paper2code.start_full_example_task(
            "doc_lab_loc", doc_lab, pages,
            provider="ollama", model="qwen3.5:9b", effort="low", include_user_edits=False,
        )
    assert getattr(exc_fe.value, "status_code", None) == 409

    # When Lab Mode selects loopback ollama, generation is allowed and ignores external client override
    monkeypatch.setattr(
        "services.lab.selection",
        lambda: {"provider": "ollama", "model": "qwen3.5:9b", "url": "http://127.0.0.1:11434"},
    )
    async def fake_lab_json(sys_p, user_p, **kw):
        if kw.get("usage_label") == "paper2code_generate":
            return {
                "overview_summary": "Lab local",
                "language": "python",
                "framework": "",
                "concepts": [{"title": "Local Step", "summary": "ok", "code": "x = 1", "key_lines": [1]}],
            }
        return {"summary": "ok", "concepts": [{"index": 0, "status": "verified", "notes": []}]}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_lab_json)
    ok_res = client.post(
        "/api/paper2code/doc_lab_loc/generate",
        json={"provider": "openai", "model": "gpt-6.2-astra", "effort": "high", "force_ai_only": True},
    )
    assert ok_res.status_code == 200
    proj_after = db.db_get_paper2code_project("doc_lab_loc")
    assert proj_after["provider"] == "ollama"
    assert proj_after["model"] == "qwen3.5:9b"
    assert proj_after["effort"] is None


def test_ownership_general_mode_and_policy_enforcement(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "own.db")
    db.create_user("alice", "hash")
    db.create_user("bob", "hash")
    db.db_save_document(
        "doc_gen", "alice", "manual.pdf", str(tmp_path / "m.pdf"), 1, {"title": "Manual"},
        document_mode="general", document_type="manual",
    )
    db.db_save_document(
        "doc_bob", "bob", "secret.pdf", str(tmp_path / "s.pdf"), 1, {"title": "Bob Paper"},
        document_mode="research", document_type="research_paper",
    )
    db.db_upsert_paper2code_project("doc_bob", status="ready", language="python", full_example_code="print(1)")
    db.db_replace_paper2code_concepts("doc_bob", [{"id": "c_bob", "position": 0, "title": "Secret", "original_code": "x=1"}])
    bob_cmt = db.db_create_paper2code_comment("doc_bob", "concept", "c_bob", 1, 1, "Bob note")

    db.db_save_document(
        "doc_loc", "alice", "private.pdf", str(tmp_path / "p.pdf"), 1, {"title": "Local Paper"},
        document_mode="research", document_type="research_paper", processing_policy="local_only",
    )
    db.db_upsert_paper2code_project("doc_loc", status="ready", language="python")
    db.db_replace_paper2code_concepts("doc_loc", [{"id": "c_loc", "position": 0, "title": "Local", "original_code": "x=1"}])
    monkeypatch.setattr(
        "routers.paper2code.require_session_owner",
        lambda sid, u: {
            "id": sid, "username": u, "filename": "private.pdf", "document_mode": "research",
            "document_type": "research_paper", "content_revision": 1, "processing_policy": "local_only",
            "pages": [{"page_num": 1, "text": "Algorithm 1"}], "pdf_path": str(tmp_path / "p.pdf"),
        },
    )

    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)

    # General mode: eligibility returns non_implementable False; generation/full-example/chat reject with 400
    res = client.get("/api/paper2code/doc_gen/eligibility")
    assert res.status_code == 200
    assert res.json()["eligible"] is False
    assert res.json()["domain_category"] == "non_implementable"
    assert client.post("/api/paper2code/doc_gen/generate", json={}).status_code == 400
    assert client.post("/api/paper2code/doc_gen/full-example", json={}).status_code == 400

    # Papers list only includes Alice's research docs (excludes general & Bob's)
    papers = client.get("/api/paper2code/papers").json()["papers"]
    assert [p["id"] for p in papers] == ["doc_loc"]

    # Ownership: Bob's doc returns 404 across all endpoints
    for method, path, body in [
        ("GET", "/api/paper2code/doc_bob", None),
        ("GET", "/api/paper2code/doc_bob/eligibility", None),
        ("GET", "/api/paper2code/doc_bob/events", None),
        ("POST", "/api/paper2code/doc_bob/generate", {}),
        ("POST", "/api/paper2code/doc_bob/full-example", {}),
        ("POST", "/api/paper2code/doc_bob/cancel", None),
        ("PATCH", "/api/paper2code/doc_bob/concepts/c_bob", {"user_code": "hack"}),
        ("PATCH", "/api/paper2code/doc_bob/full-example", {"user_code": "hack"}),
        ("POST", "/api/paper2code/doc_bob/comments", {"target_type": "concept", "p2c_concept_id": "c_bob", "line_start": 1, "line_end": 1, "content": "hi"}),
        ("PATCH", f"/api/paper2code/doc_bob/comments/{bob_cmt['id']}", {"content": "hack"}),
        ("DELETE", f"/api/paper2code/doc_bob/comments/{bob_cmt['id']}", None),
        ("POST", "/api/paper2code/doc_bob/chat/stream", {"question": "hi"}),
    ]:
        r = client.request(method, path, json=body)
        assert r.status_code == 404, f"{method} {path} expected 404, got {r.status_code}"

    # Cross-doc concept/comment probing on Alice's own doc_loc must also fail cleanly
    cross_cmt = client.post(
        "/api/paper2code/doc_loc/comments",
        json={"target_type": "concept", "p2c_concept_id": "c_bob", "line_start": 1, "line_end": 1, "content": "x"},
    )
    assert cross_cmt.status_code == 404

    cross_anchor = client.patch(
        "/api/paper2code/doc_loc/concepts/c_loc",
        json={"user_code": "x = 2", "comment_anchors": [{"id": bob_cmt["id"], "line_start": 1, "line_end": 1}]},
    )
    assert cross_anchor.status_code == 404
    # Transaction rolled back: user_code must NOT be modified
    assert db.db_list_paper2code_concepts("doc_loc")[0]["user_code"] is None

    # local_only policy blocks external providers BEFORE SSE streaming starts (HTTP 409)
    gen_block = client.post("/api/paper2code/doc_loc/generate", json={"provider": "openai", "model": "gpt-6.2-astra"})
    assert gen_block.status_code == 409
    assert gen_block.json()["code"] == "external_processing_blocked"

    fe_block = client.post("/api/paper2code/doc_loc/full-example", json={"provider": "claude", "model": "claude-sonnet-5"})
    assert fe_block.status_code == 409

    chat_block = client.post("/api/paper2code/doc_loc/chat/stream", json={"question": "Explain", "provider": "claude_code"})
    assert chat_block.status_code == 409


def test_atomic_code_patch_comments_crud_and_validation(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "crud.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "paper.pdf", str(tmp_path / "p.pdf"), 1, {"title": "Paper"})
    db.db_upsert_paper2code_project(
        "doc1", status="ready", language="python", full_example_code="a = 1\nb = 2\nc = 3\n",
    )
    db.db_replace_paper2code_concepts(
        "doc1",
        [{"id": "c1", "position": 0, "title": "Core", "original_code": "line1\nline2\nline3"}],
    )

    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)

    # Validation limits: line_end < line_start or empty content rejected
    assert client.post(
        "/api/paper2code/doc1/comments",
        json={"target_type": "concept", "p2c_concept_id": "c1", "line_start": 3, "line_end": 1, "content": "bad"},
    ).status_code == 422
    assert client.post(
        "/api/paper2code/doc1/comments",
        json={"target_type": "concept", "p2c_concept_id": "c1", "line_start": 1, "line_end": 1, "content": "   "},
    ).status_code == 422

    # Create concept comment via p2c_concept_id AND alias concept_id, plus full_example comment
    c_cmt = client.post(
        "/api/paper2code/doc1/comments",
        json={"target_type": "concept", "p2c_concept_id": "c1", "line_start": 2, "line_end": 3, "content": "Note 1"},
    )
    assert c_cmt.status_code == 200
    assert c_cmt.json()["p2c_concept_id"] == "c1"

    c_alias = client.post(
        "/api/paper2code/doc1/comments",
        json={"target_type": "concept", "concept_id": "c1", "line_start": 1, "line_end": 1, "content": "Alias note"},
    )
    assert c_alias.status_code == 200
    assert c_alias.json()["p2c_concept_id"] == "c1"

    fe_cmt = client.post(
        "/api/paper2code/doc1/comments",
        json={"target_type": "full_example", "line_start": 2, "line_end": 2, "content": "Example note"},
    )
    assert fe_cmt.status_code == 200
    assert fe_cmt.json()["p2c_concept_id"] is None

    # Atomic concept patch + comment anchor shift
    patch_concept = client.patch(
        "/api/paper2code/doc1/concepts/c1",
        json={
            "user_code": "# inserted\nline1\nline2\nline3",
            "comment_anchors": [{"id": c_cmt.json()["id"], "line_start": 3, "line_end": 4}],
        },
    )
    assert patch_concept.status_code == 200
    assert patch_concept.json()["user_code"].startswith("# inserted")
    cmts = db.db_list_paper2code_comments("doc1")
    shifted = next(c for c in cmts if c["id"] == c_cmt.json()["id"])
    assert (shifted["line_start"], shifted["line_end"]) == (3, 4)

    # Atomic full-example patch + comment anchor shift + reset
    patch_fe = client.patch(
        "/api/paper2code/doc1/full-example",
        json={
            "user_code": "# top\na = 1\nb = 2\nc = 3\n",
            "comment_anchors": [{"id": fe_cmt.json()["id"], "line_start": 3, "line_end": 3}],
        },
    )
    assert patch_fe.status_code == 200
    assert patch_fe.json()["full_example_user_code"].startswith("# top")
    fe_shifted = next(c for c in db.db_list_paper2code_comments("doc1") if c["id"] == fe_cmt.json()["id"])
    assert (fe_shifted["line_start"], fe_shifted["line_end"]) == (3, 3)

    reset_fe = client.patch("/api/paper2code/doc1/full-example", json={"reset": True})
    assert reset_fe.status_code == 200
    assert reset_fe.json()["full_example_user_code"] is None

    # Update & delete comment
    upd = client.patch(f"/api/paper2code/doc1/comments/{c_cmt.json()['id']}", json={"content": "Updated text"})
    assert upd.status_code == 200 and upd.json()["content"] == "Updated text"
    assert client.delete(f"/api/paper2code/doc1/comments/{c_cmt.json()['id']}").status_code == 200
    assert client.delete(f"/api/paper2code/doc1/comments/{c_cmt.json()['id']}").status_code == 404


def test_generate_full_example_events_cancel_and_409_single_flight(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "sse.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "paper.pdf", str(tmp_path / "p.pdf"), 1, {"title": "Paper"})
    monkeypatch.setattr(
        "routers.paper2code.require_session_owner",
        lambda sid, u: {
            "id": sid, "username": u, "filename": "paper.pdf", "document_mode": "research",
            "document_type": "research_paper", "content_revision": 1, "processing_policy": "inherit",
            "pages": [{"page_num": 1, "text": "1. Method\ny = f(x)"}], "pdf_path": str(tmp_path / "p.pdf"),
        },
    )

    async def fake_json(sys_p, user_p, **kw):
        label = kw.get("usage_label")
        if label == "paper2code_generate":
            return {
                "overview_summary": "Core summary",
                "language": "python",
                "framework": "",
                "concepts": [{"title": "Step 1", "summary": "Compute f", "code": "def f(x):\n    return x\n", "key_lines": [1]}],
            }
        if label == "paper2code_full_example":
            return {"language": "python", "code": "def f(x):\n    return x\nprint(f(1))\n"}
        if label == "paper2code_verify":
            if "Static syntax" in user_p and "Source type:" not in user_p:
                return {"status": "verified", "summary": "Example verified", "notes": []}
            return {"summary": "All verified", "concepts": [{"index": 0, "status": "verified", "notes": []}]}
        return {}

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_json)
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)

    # Full generation via SSE
    gen_res = client.post(
        "/api/paper2code/doc1/generate",
        json={"provider": "openai", "model": "gpt-6.2-astra", "effort": "high", "language": "python", "force_ai_only": True},
    )
    assert gen_res.status_code == 200
    gen_events = _parse_sse(gen_res.text)
    assert gen_events[0][0] == "snapshot"
    assert any(ev == "stage" and d["stage"] == "extracting_concepts" for ev, d in gen_events)
    assert gen_events[-1][0] == "complete"

    # Full project fetch
    proj_res = client.get("/api/paper2code/doc1")
    assert proj_res.status_code == 200
    assert proj_res.json()["project"]["status"] == "ready"
    assert len(proj_res.json()["concepts"]) == 1

    # Full example via SSE
    fe_res = client.post(
        "/api/paper2code/doc1/full-example",
        json={"provider": "openai", "model": "gpt-6.2-astra", "effort": "medium", "include_user_edits": False},
    )
    assert fe_res.status_code == 200
    fe_events = _parse_sse(fe_res.text)
    assert fe_events[-1][0] == "complete"
    assert db.db_get_paper2code_project("doc1")["full_example_code"] is not None

    # Reconnectable /events on completed project emits snapshot + complete
    ev_res = client.get("/api/paper2code/doc1/events")
    assert ev_res.status_code == 200
    ev_events = _parse_sse(ev_res.text)
    assert ev_events[0][0] == "snapshot"
    assert ev_events[-1][0] == "complete"

    # Simulate an active task to verify 409 single-flight and cancel endpoint
    with monkeypatch.context() as m:
        m.setattr("services.paper2code._has_active_generation_task", lambda doc_id: True)
        dup_res = client.post("/api/paper2code/doc1/generate", json={"provider": "openai", "model": "gpt-6.2-astra", "force_ai_only": True})
        assert dup_res.status_code == 409
        assert dup_res.json()["code"] == "paper2code_generation_in_progress"

    cancel_res = client.post("/api/paper2code/doc1/cancel")
    assert cancel_res.status_code == 200
    assert "cancelled" in cancel_res.json()


def test_full_example_chat_target_and_atomic_target_mismatch_rollback(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "fe_chat.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "paper.pdf", str(tmp_path / "p.pdf"), 1, {"title": "Paper"})
    db.db_upsert_paper2code_project(
        "doc1",
        status="ready",
        language="python",
        full_example_code="x = 1\ny = 2\n",
        full_example_user_code="x = 1\ny = 99\n",
        full_example_language="python",
        full_example_verification={"status": "warning", "notes": [{"severity": "warning", "category": "shape", "message": "Check batch dim"}]},
    )
    db.db_replace_paper2code_concepts("doc1", [{"id": "c1", "position": 0, "title": "Core", "original_code": "z = 3"}])
    c_cmt = db.db_create_paper2code_comment("doc1", "concept", "c1", 1, 1, "Concept note")
    db.db_create_paper2code_comment("doc1", "full_example", None, 2, 2, "Check y=99")

    fake_session = {
        "id": "doc1", "username": "alice", "filename": "paper.pdf", "document_mode": "research",
        "document_type": "research_paper", "content_revision": 1, "processing_policy": "inherit",
        "pages": [{"page_num": 1, "text": "Equation 2 sets y = 2 for batch dimension stability."}],
    }
    monkeypatch.setattr("routers.paper2code.require_session_owner", lambda sid, u: fake_session)

    captured = []

    async def fake_stream(sys_p, hist, **kw):
        captured.append(_turn_seen_by_model(hist, kw))
        yield "Full example uses y=99 [E:invalid_id]."

    monkeypatch.setattr("routers.paper2code.stream_with_override", fake_stream)
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)

    # Attempting to attach a concept comment anchor during full-example patch fails with 400 and rolls back code edit
    bad_fe_patch = client.patch(
        "/api/paper2code/doc1/full-example",
        json={"user_code": "x = 500\n", "comment_anchors": [{"id": c_cmt["id"], "line_start": 1, "line_end": 1}]},
    )
    assert bad_fe_patch.status_code == 400
    assert db.db_get_paper2code_project("doc1")["full_example_user_code"] == "x = 1\ny = 99\n"

    # Full-example chat includes edited code, diff, verification note, and full_example comment
    res = client.post(
        "/api/paper2code/doc1/chat/stream",
        json={"question": "Why warning?", "target_type": "full_example", "provider": "openai", "model": "gpt-6.2-astra"},
    )
    assert res.status_code == 200
    events = _parse_sse(res.text)
    ver = next(d for ev, d in events if ev == "verification")
    assert ver["status"] == "risk"
    assert "invalid_evidence_id" in ver["risks"]
    assert "y = 99" in captured[0]
    assert "Check y=99" in captured[0]
    assert "Check batch dim" in captured[0]
    assert "Equation 2 sets y = 2" in captured[0]


def test_rate_limit_enforced_on_paper2code_endpoints(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "rl.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "paper.pdf", str(tmp_path / "p.pdf"), 1, {"title": "Paper"})
    monkeypatch.setattr(
        "routers.paper2code.require_session_owner",
        lambda sid, u: {
            "id": sid, "username": u, "filename": "paper.pdf", "document_mode": "research",
            "document_type": "research_paper", "content_revision": 1, "processing_policy": "inherit",
            "pages": [{"page_num": 1, "text": "Method"}], "pdf_path": str(tmp_path / "p.pdf"),
        },
    )
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)

    def _raise_429(scope, user):
        from fastapi import HTTPException
        raise HTTPException(status_code=429, detail="rate limited")

    monkeypatch.setattr("routers.paper2code.enforce_rate_limit", _raise_429)
    assert client.post("/api/paper2code/doc1/generate", json={"provider": "openai", "model": "gpt-6.2-astra"}).status_code == 429
    assert client.post("/api/paper2code/doc1/chat/stream", json={"question": "Why?"}).status_code == 429


def test_research_eligibility_endpoint_and_auth_required(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "elig_api.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "alg.pdf", str(tmp_path / "alg.pdf"), 1, {"title": "Alg"})
    monkeypatch.setattr(
        "routers.paper2code.require_session_owner",
        lambda sid, u: {
            "id": sid, "username": u, "filename": "alg.pdf", "document_mode": "research",
            "document_type": "research_paper", "content_revision": 1, "processing_policy": "inherit",
            "pages": [{"page_num": 1, "text": "Algorithm 1: x = y + 1"}], "pdf_path": str(tmp_path / "alg.pdf"),
        },
    )

    async def fake_elig_json(sys_p, user_p, **kw):
        return {
            "eligible": True,
            "domain_category": "cs_sw",
            "reason": "Concrete algorithm.",
            "suggested_language": "python",
            "suggested_framework": "NumPy",
        }

    monkeypatch.setattr("services.paper2code.complete_json_with_override", fake_elig_json)

    # Unauthenticated request is rejected
    unauth_client = TestClient(app)
    assert unauth_client.get("/api/paper2code/papers").status_code == 401

    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)
    first = client.get("/api/paper2code/doc1/eligibility")
    assert first.status_code == 200
    assert first.json()["status"] in {"running", "ready"}
    # Cancel any in-flight background worker cleanly before asserting cached hit
    client.post("/api/paper2code/doc1/cancel")
    # Cached hit after worker completes
    db.db_upsert_paper2code_eligibility(
        "doc1", content_revision=1, status="ready", eligible=True, domain_category="cs_sw",
        reason="Concrete algorithm.", suggested_language="python", suggested_framework="NumPy",
    )
    second = client.get("/api/paper2code/doc1/eligibility")
    assert second.status_code == 200
    assert second.json()["eligible"] is True
    assert second.json()["suggested_framework"] == "NumPy"
    assert second.json()["has_project"] is False

    # Once a project exists, /eligibility returns has_project=True across ready and non-research modes
    db.db_upsert_paper2code_project("doc1", status="ready")
    with_proj = client.get("/api/paper2code/doc1/eligibility")
    assert with_proj.status_code == 200
    assert with_proj.json()["has_project"] is True


def test_patch_reset_clamps_out_of_bounds_comments_and_general_mode_hides_stale_eligibility(tmp_path, monkeypatch):
    _setup_isolated_db(tmp_path, monkeypatch, "reset_clamp.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc1", "alice", "alg.pdf", str(tmp_path / "alg.pdf"), 2, {"title": "Alg"})
    db.db_upsert_paper2code_eligibility(
        "doc1", content_revision=1, status="ready", eligible=True, domain_category="cs_sw",
    )
    db.db_upsert_paper2code_project(
        "doc1",
        status="ready",
        full_example_code="a = 1\nb = 2",
        full_example_user_code="a = 1\nb = 2\nc = 3\nd = 4\ne = 5\nf = 6",
    )
    concepts = db.db_replace_paper2code_concepts(
        "doc1",
        [{"id": "c1", "title": "Core", "original_code": "line1\nline2", "user_code": "1\n2\n3\n4\n5\n6"}],
    )
    cmt_concept = db.db_create_paper2code_comment("doc1", "concept", concepts[0]["id"], 5, 6, "Out of bounds note")
    cmt_partial = db.db_create_paper2code_comment("doc1", "concept", concepts[0]["id"], 1, 5, "Spanning note")
    cmt_fe = db.db_create_paper2code_comment("doc1", "full_example", None, 4, 6, "Full example OOB note")

    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)

    # Reset concept code without explicit comment_anchors -> clamps to max_line = 2
    res_concept = client.patch(f"/api/paper2code/doc1/concepts/{concepts[0]['id']}", json={"reset": True})
    assert res_concept.status_code == 200
    body_c = res_concept.json()
    assert body_c["user_code"] is None
    by_id_c = {c["id"]: c for c in body_c["comments"]}
    assert by_id_c[cmt_concept["id"]]["line_start"] == 2
    assert by_id_c[cmt_concept["id"]]["line_end"] == 2
    assert by_id_c[cmt_partial["id"]]["line_start"] == 1
    assert by_id_c[cmt_partial["id"]]["line_end"] == 2

    # Reset full example without explicit comment_anchors -> clamps to max_line = 2
    res_fe = client.patch("/api/paper2code/doc1/full-example", json={"reset": True})
    assert res_fe.status_code == 200
    body_fe = res_fe.json()
    assert body_fe["full_example_user_code"] is None
    assert body_fe["comments"][0]["id"] == cmt_fe["id"]
    assert body_fe["comments"][0]["line_start"] == 2
    assert body_fe["comments"][0]["line_end"] == 2

    # Switching document to general mode must NOT return stale eligible=True on GET /api/paper2code/{doc_id}
    db.db_update_document_classification("doc1", "general", "article", "confirmed")
    proj_resp = client.get("/api/paper2code/doc1")
    assert proj_resp.status_code == 200
    elig_payload = proj_resp.json()["eligibility"]
    assert elig_payload["eligible"] is False
    assert elig_payload["domain_category"] == "non_implementable"

    elig_resp = client.get("/api/paper2code/doc1/eligibility")
    assert elig_resp.status_code == 200
    assert elig_resp.json()["eligible"] is False
    assert elig_resp.json()["has_project"] is True


def test_a_refused_paper2code_send_leaves_no_conversation(tmp_path, monkeypatch):
    from fastapi import HTTPException
    _setup_isolated_db(tmp_path, monkeypatch, "ghost.db")
    db.create_user("alice", "hash")
    db.db_save_document("doc_g", "alice", "g.pdf", str(tmp_path / "g.pdf"), 1, {"title": "G"})
    db.db_upsert_paper2code_project("doc_g", status="ready", language="python", overview_summary="G")
    session = {"id": "doc_g", "username": "alice", "filename": "g.pdf", "document_mode": "research",
               "document_type": "research_paper", "content_revision": 1, "processing_policy": "inherit",
               "pages": [{"page_num": 1, "text": "x"}]}
    monkeypatch.setattr("routers.paper2code.require_session_owner", lambda sid, u: session)

    def refuse(*_a, **_k):
        raise HTTPException(status_code=429, detail="slow down")
    monkeypatch.setattr("routers.paper2code.enforce_rate_limit", refuse)
    app.dependency_overrides[auth.get_current_user] = lambda: "alice"
    client = TestClient(app)
    r = client.post("/api/paper2code/doc_g/chat/stream", json={"question": "ghost", "target_type": "full_example"})
    assert r.status_code == 429
    assert client.get("/api/conversations", params={"kind": "paper2code"}).json()["conversations"] == []
