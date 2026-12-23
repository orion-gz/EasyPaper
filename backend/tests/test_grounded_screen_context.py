import json
import fitz
import pytest


def _events(response):
    result = []
    for frame in response.text.replace("\r\n", "\n").split("\n\n"):
        if not frame.strip():
            continue
        event, data = "message", []
        for line in frame.splitlines():
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data.append(line[5:].lstrip())
        if data:
            result.append((event, json.loads("\n".join(data))))
    return result


def _chat_document(isolated_dirs, doc_id="grounded-doc", policy="inherit"):
    from routers.upload import sessions
    pdf_path = isolated_dirs["library_dir"] / (doc_id + ".pdf")
    pdf = fitz.open()
    page = pdf.new_page()
    page.insert_text((72, 72), "Figure 1 shows the grounded accuracy result.")
    pdf.save(pdf_path)
    pdf.close()
    isolated_dirs["db"].db_save_document(
        doc_id, "testuser", "paper.pdf", str(pdf_path), 1, {"title": "Paper"},
        processing_policy=policy,
    )
    isolated_dirs["db"].db_save_translation(doc_id, 1, "그림 1은 근거 정확도 결과를 보여준다.")
    sessions[doc_id] = {
        "pdf_path": str(pdf_path), "filename": "paper.pdf",
        "pages": [{"page_num": 1, "text": "Figure 1 shows the grounded accuracy result.",
                   "blocks": [{"bbox": [70, 60, 350, 90], "text": "Figure 1 shows the grounded accuracy result."}]}],
        "total_pages": 1, "metadata": {"title": "Paper"}, "username": "testuser",
        "document_mode": "research", "document_type": "research_paper",
        "processing_policy": policy, "content_revision": 1,
    }
    return sessions


@pytest.fixture()
def grounded_doc(isolated_dirs):
    sessions = _chat_document(isolated_dirs)
    try:
        yield sessions
    finally:
        sessions.pop("grounded-doc", None)


def test_visual_question_detection_avoids_korean_false_positive():
    from routers.chat import _VISUAL_QUESTION_RE
    assert _VISUAL_QUESTION_RE.search("이 표를 설명해줘")
    assert not _VISUAL_QUESTION_RE.search("연구 목표를 설명해줘")


def test_evidence_ids_are_deterministic_and_invalid_ids_are_removed(isolated_dirs):
    from services.context_retrieval import retrieve_context, validate_evidence_citations
    pages = [{"page_num": 3, "text": "# Results\n\nAccuracy improved by 12 percent."}]
    first = retrieve_context("doc", pages, "accuracy", content_revision=4)
    second = retrieve_context("doc", pages, "accuracy", content_revision=4)
    assert first.evidence == second.evidence
    item = first.evidence[0]
    assert item["content_revision"] == 4 and item["page_num"] == 3
    assert item["char_start"] is not None and item["evidence_id"].startswith("ev_")
    answer, cited, verification = validate_evidence_citations(
        "Improved [E:" + item["evidence_id"] + "]. Invented [E:ev_missing].", first.evidence,
    )
    assert "[p.3]" in answer and "ev_missing" not in answer
    assert cited[0]["evidence_id"] == item["evidence_id"]
    assert "invalid_evidence_id" in verification["risks"]


def test_repeated_citations_keep_identity_in_table():
    from services.context_retrieval import validate_evidence_citations
    items = [{"page_num": 3, "evidence_id": key} for key in ("A", "B")]
    answer, cited, info = validate_evidence_citations("🔎 [p.3]\n| [E:A] | [E:A] | [E:B] |", items)
    positions = [pos for pos in range(len(answer)) if answer.startswith("[p.3]", pos)]
    assert info["citation_links"] == dict(zip(positions[1:], ["A", "A", "B"]))
    assert cited == items


@pytest.mark.parametrize("question,screen_context,expect_visual", [
    ("이 페이지 그림을 설명해줘", {"mode": "viewer", "page_num": 1, "include_visual": None}, True),
    ("핵심 내용을 설명해줘", {"mode": "viewer", "page_num": 1, "include_visual": None}, False),
    ("이 페이지 그림을 설명해줘", {"mode": "standalone", "include_visual": True}, False),
])
def test_screen_context_visual_attachment_rules(
    test_client, grounded_doc, isolated_dirs, monkeypatch, question, screen_context, expect_visual,
):
    import routers.chat as chat_router
    captures = []

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, turn_header="", turn_evidence=(), **kwargs):
        evidence_id = turn_evidence[0]["evidence_id"]
        captures.append(page_image_b64)
        # 자동 렌더링한 이미지만 페이지 번호를 달아 CLI 세션이 중복을 걸러낼 수 있게 한다
        assert kwargs["page_image_page"] == (1 if expect_visual else None)
        yield "Supported claim [E:" + evidence_id + "]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-vision")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": question}],
        "screen_context": screen_context,
    })
    assert response.status_code == 200
    events = _events(response)
    assert [name for name, _ in events] == ["context", "question", "answer", "evidence", "verification", "done"]
    context = events[0][1]
    assert context["visual_included"] is expect_visual
    assert bool(captures[0]) is expect_visual
    assert context["current_page_text_included"] is (screen_context["mode"] == "viewer")
    assert "[p.1]" in events[2][1]["delta"]
    evidence = events[3][1]["items"]
    assert evidence and evidence[0]["quote"].startswith("Figure 1")
    assert evidence[0]["translation_quote"].startswith("그림 1")
    history = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)
    assert history[-1]["evidence"][0]["content_revision"] == 1
    assert history[-1]["evidence"][0]["translation_quote"].startswith("그림 1")


def test_unsupported_vision_model_reports_reason_without_render(test_client, grounded_doc, monkeypatch):
    import routers.chat as chat_router
    captures = []

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, turn_header="", turn_evidence=(), **_kwargs):
        evidence_id = turn_evidence[0]["evidence_id"]
        captures.append(page_image_b64)
        yield "Supported [E:" + evidence_id + "]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "llama3")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": "이 페이지 그림을 설명해줘"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": True},
    })
    context = _events(response)[0][1]
    assert context["visual_included"] is False
    assert context["visual_reason"] == "vision_not_supported"
    assert captures == [None]


def test_local_only_external_provider_blocks_before_page_render(test_client, isolated_dirs, monkeypatch):
    from routers.upload import sessions
    _chat_document(isolated_dirs, "local-grounded", policy="local_only")
    rendered = []
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("services.pdf_parser.render_page_image_base64", lambda *_args: rendered.append(True))
    try:
        response = test_client.post("/api/chat/stream", json={
            "session_id": "local-grounded", "messages": [{"role": "user", "content": "이 페이지 그림을 설명해줘"}],
            "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": True},
        })
    finally:
        sessions.pop("local-grounded", None)
    assert response.status_code == 409
    assert response.json()["code"] == "external_processing_blocked"
    assert rendered == []


def test_invalid_evidence_id_emits_risk_and_is_not_persisted(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router

    async def fake_stream(*_args, **_kwargs):
        yield "Unsupported statement [E:ev_not_supplied]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "model")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": "question"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
    })
    events = dict(_events(response))
    assert "ev_not_supplied" not in events["answer"]["delta"]
    assert "invalid_evidence_id" in events["verification"]["risks"]
    history = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)
    assert history[-1]["evidence"] == []
    assert "invalid_evidence_id" in history[-1]["verification"]["risks"]


def test_explicit_verification_runs_separate_semantic_pass(test_client, grounded_doc, monkeypatch):
    import routers.chat as chat_router
    calls = []

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, usage_label=None, turn_evidence=(), **_kwargs):
        calls.append(session_id)
        if "evidence verification model" in system_prompt:
            yield "{\"status\":\"supported\"}"
            return
        evidence_id = turn_evidence[0]["evidence_id"]
        yield "Supported [E:" + evidence_id + "]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "model")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "Verify the evidence"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
        "verify_evidence": True,
    })
    verification = dict(_events(response))["verification"]
    assert verification["semantic"]["mode"] == "semantic_model"
    # The verification pass is one-shot: it must not grow a persistent CLI session.
    assert calls == ["grounded-doc", "grounded-doc/ephemeral"]


def test_local_only_without_model_limits_verification_to_structure(test_client, isolated_dirs, monkeypatch):
    import routers.chat as chat_router
    from routers.upload import sessions
    _chat_document(isolated_dirs, "local-verify", policy="local_only")
    calls = []

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, turn_header="", turn_evidence=(), **_kwargs):
        calls.append(session_id)
        evidence_id = turn_evidence[0]["evidence_id"]
        yield "Supported [E:" + evidence_id + "]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "")
    monkeypatch.setattr("config.get_ollama_host", lambda: "http://127.0.0.1:11434")
    try:
        response = test_client.post("/api/chat/stream", json={
            "session_id": "local-verify",
            "messages": [{"role": "user", "content": "근거 검증"}],
            "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
            "verify_evidence": True,
        })
    finally:
        sessions.pop("local-verify", None)
    verification = dict(_events(response))["verification"]
    assert verification["semantic"] == {
        "mode": "structural_only", "status": "no_allowed_local_verifier",
    }
    assert len(calls) == 1


def test_screen_page_range_is_validated_before_rate_accounting(test_client, grounded_doc, monkeypatch):
    import routers.chat as chat_router
    calls = []
    monkeypatch.setattr(chat_router, "enforce_rate_limit", lambda *_args: calls.append(True))
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "question"}],
        "screen_context": {"mode": "viewer", "page_num": 9, "include_visual": False},
    })
    assert response.status_code == 400
    assert response.json()["code"] == "screen_page_out_of_range"
    assert calls == []


def test_selected_text_is_resolved_to_canonical_page_source():
    from services.context_retrieval import resolve_page_selected_text

    pages = [{"page_num": 2, "text": "Grounded accuracy\n  improves by 12 percent."}]
    assert resolve_page_selected_text(
        pages, 2, "Grounded accuracy improves by 12 percent.",
    ) == "Grounded accuracy\n  improves by 12 percent."
    assert resolve_page_selected_text(pages, 2, "invented statement") is None


def test_selected_text_tolerates_common_pdf_extractor_differences():
    from services.context_retrieval import resolve_page_selected_text

    pages = [{
        "page_num": 8,
        "text": "The ﬁnal docu-\nment uses “grounded evidence” safely.",
    }]
    assert resolve_page_selected_text(
        pages, 8, 'The final document uses "grounded evidence" safely.',
    ) == "The ﬁnal docu-\nment uses “grounded evidence” safely."


def test_selected_text_tolerates_missing_pdf_span_spaces_but_rejects_forgery():
    from services.context_retrieval import resolve_page_selected_text

    pages = [{"page_num": 8, "text": "Grounded evidence remains server canonical."}]
    assert resolve_page_selected_text(
        pages, 8, "Groundedevidenceremainsservercanonical.",
    ) == "Grounded evidence remains server canonical."
    assert resolve_page_selected_text(pages, 8, "inventedselection") is None


def test_selected_text_tolerates_pdf_span_punctuation_differences():
    from services.context_retrieval import resolve_page_selected_text

    pages = [{
        "page_num": 9,
        "text": "The model's two stages—retrieval, then reranking—improve accuracy.",
    }]
    assert resolve_page_selected_text(
        pages, 9, "The models two stages retrieval then reranking improve accuracy.",
    ) == "The model's two stages—retrieval, then reranking—improve accuracy."
    assert resolve_page_selected_text(
        pages, 9, "The models two stages generation then reranking improve accuracy.",
    ) is None


def test_forged_selected_text_is_rejected_before_rate_or_llm(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router
    calls = []
    monkeypatch.setattr(chat_router, "enforce_rate_limit", lambda *_args: calls.append("rate"))

    async def forbidden_stream(*_args, **_kwargs):
        calls.append("llm")
        yield "unexpected"

    monkeypatch.setattr(chat_router, "stream_chat", forbidden_stream)
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "question"}],
        "selected_text": "This forged text is not in the PDF.",
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
    })
    assert response.status_code == 400
    assert response.json()["code"] == "selected_text_not_on_page"
    assert calls == []
    assert isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True) == []


def test_standalone_chat_rejects_selected_text_without_viewer_page(
    test_client, grounded_doc, monkeypatch,
):
    import routers.chat as chat_router
    calls = []
    monkeypatch.setattr(chat_router, "enforce_rate_limit", lambda *_args: calls.append(True))
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "question"}],
        "selected_text": "Figure 1 shows the grounded accuracy result.",
        "screen_context": {"mode": "standalone", "include_visual": False},
    })
    assert response.status_code == 400
    assert response.json()["code"] == "selected_text_requires_viewer_page"
    assert calls == []


def test_valid_selected_text_uses_server_canonical_quote(
    test_client, grounded_doc, monkeypatch,
):
    import routers.chat as chat_router
    prompts = []

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, turn_header="", turn_evidence=(), **_kwargs):
        from services.llm_client import _turn_context_block
        prompts.append(_turn_context_block(turn_header, turn_evidence))
        evidence_id = turn_evidence[0]["evidence_id"]
        yield "Supported [E:" + evidence_id + "]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "model")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "explain selection"}],
        "selected_text": "Figure 1   shows the grounded accuracy result.",
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
    })
    events = dict(_events(response))
    assert response.status_code == 200
    assert "Figure 1 shows the grounded accuracy result." in prompts[0]
    assert events["evidence"]["items"][0]["quote"] == "Figure 1 shows the grounded accuracy result."


def test_cli_answer_may_cite_evidence_supplied_in_an_earlier_turn(test_client, grounded_doc, monkeypatch):
    import routers.chat as chat_router
    import services.llm_client as llm_client
    from services.context_retrieval import _chunk_evidence, chunk_pages
    doc = grounded_doc["grounded-doc"]
    doc["pages"] = doc["pages"] + [{"page_num": 2, "text": "Zeta baseline scored 61 points."}]
    doc["total_pages"] = 2
    earlier = _chunk_evidence("grounded-doc", 1, chunk_pages(doc["pages"])[1], doc["pages"][1])
    llm_client._record_sent_evidence("grounded-doc", "claude_code", [earlier])

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, turn_evidence=(), **_kwargs):
        assert earlier["evidence_id"] not in {item["evidence_id"] for item in turn_evidence}
        yield ("Figure 1 shows accuracy [E:" + turn_evidence[0]["evidence_id"] + "]. "
               "The baseline scored 61 [E:" + earlier["evidence_id"] + "].")

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr("config.get_chat_model", lambda: "sonnet")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "Explain figure 1"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
    })
    events = dict(_events(response))
    assert "invalid_evidence_id" not in events["verification"]["risks"]
    assert "[p.2]" in events["answer"]["delta"]
    assert earlier["evidence_id"] in {item["evidence_id"] for item in events["evidence"]["items"]}


def test_chat_stream_emits_and_persists_a2ui_dsl_and_injects_ui_action(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router
    captured_prompts = []
    captured_headers = []

    async def fake_stream(
        system_prompt, messages, session_id=None, page_image_b64=None, turn_header="", turn_evidence=(), **_kwargs
    ):
        captured_prompts.append(system_prompt)
        captured_headers.append(turn_header)
        evidence_id = turn_evidence[0]["evidence_id"]
        yield (
            f"핵심 정확도 결과입니다 [E:{evidence_id}].\n\n"
            "<a2ui>\n"
            "root = Column([m1, chip])\n"
            'm1 = Metric(label="Accuracy", value="94.2%", page_num=1)\n'
            f'chip = CitationChip(page_num=1, label="1쪽 근거", evidence_id="{evidence_id}")\n'
            "</a2ui>"
        )

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "정확도 요약"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
        "ui_action": {"surface_id": "prev_1", "action_name": "submit_form", "context": {"depth": "deep"}},
    })
    assert response.status_code == 200
    events = _events(response)
    event_map = {name: payload for name, payload in events}
    assert "a2ui" in event_map
    assert "<a2ui>" not in event_map["answer"]["delta"]
    assert "[p.1]" in event_map["answer"]["delta"]
    assert "[AVAILABLE SKILLS]" in captured_prompts[0]
    assert "[USER UI ACTION]" not in captured_prompts[0]
    assert "[USER UI ACTION]" in captured_headers[0]
    assert "submit_form" in captured_headers[0]

    ui = event_map["a2ui"]
    assert ui["version"] == "1.0"
    assert ui["rootId"] == "root"
    by_id = {c["id"]: c for c in ui["components"]}
    assert by_id["m1"]["type"] == "Metric"
    assert by_id["chip"]["evidence_id"]

    last_msg = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)[-1]
    assert last_msg["ui"] == ui


def test_chat_stream_ollama_allows_sandbox_visual_with_local_warning_and_respects_toggle(
    test_client, grounded_doc, monkeypatch,
):
    import routers.chat as chat_router
    captured_prompts = []

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, **_kwargs):
        captured_prompts.append(system_prompt)
        yield (
            "설명입니다.\n<a2ui>\n"
            "root = Column([vis, m1])\n"
            'vis = SandboxVisual(title="Sim", html="""<div>hi</div>""", fallbackText="정적 폴백")\n'
            'm1 = Metric(label="Score", value="1.0", page_num=1)\n'
            "</a2ui>"
        )

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "qwen2.5")

    # Allowed when toggle is enabled, with local warning flag set
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "시뮬레이터 만들어줘"}],
        "enable_ui": True,
        "enable_sandbox_visual": True,
    })
    assert response.status_code == 200
    events = dict(_events(response))
    assert events["context"]["sandbox_visual_allowed"] is True
    assert events["context"]["sandbox_visual_warning"] is True
    assert "[AVAILABLE SKILLS]" in captured_prompts[0]
    assert "SandboxVisual" not in captured_prompts[0]
    types = [c["type"] for c in events["a2ui"]["components"]]
    assert "SandboxVisual" in types

    # Stripped to fallbackText when user disables SandboxVisual toggle
    response_off = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "시뮬레이터 만들어줘"}],
        "enable_ui": True,
        "enable_sandbox_visual": False,
    })
    assert response_off.status_code == 200
    events_off = dict(_events(response_off))
    assert events_off["context"]["sandbox_visual_allowed"] is False
    assert "[AVAILABLE SKILLS]" in captured_prompts[1]
    assert "SandboxVisual" not in captured_prompts[1]
    types_off = [c["type"] for c in events_off["a2ui"]["components"]]
    assert "SandboxVisual" not in types_off
    assert any(c["type"] == "Text" and c["text"] == "정적 폴백" for c in events_off["a2ui"]["components"])


def test_chat_stream_rejects_oversized_ui_action_context(test_client, grounded_doc):
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "hi"}],
        "ui_action": {
            "surface_id": "surf_1",
            "action_name": "submit_form",
            "context": {"blob": "x" * 4000},
        },
    })
    assert response.status_code == 422


def test_chat_stream_local_only_document_disables_sandbox_visual_even_on_ollama(
    test_client, grounded_doc, monkeypatch,
):
    import routers.chat as chat_router
    from routers.upload import sessions
    sessions["grounded-doc"]["processing_policy"] = "local_only"
    captured_prompts = []

    async def fake_stream(system_prompt, messages, session_id=None, page_image_b64=None, **_kwargs):
        captured_prompts.append(system_prompt)
        yield (
            "로컬 문서 설명입니다.\n<a2ui>\n"
            "root = Column([vis, m1])\n"
            'vis = SandboxVisual(title="Sim", html="""<div>hi</div>""", fallbackText="로컬 안전 폴백")\n'
            'm1 = Metric(label="Score", value="1.0", page_num=1)\n'
            "</a2ui>"
        )

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "qwen2.5")

    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "시각화"}],
        "enable_ui": True,
        "enable_sandbox_visual": True,
    })
    assert response.status_code == 200
    events = dict(_events(response))
    assert events["context"]["sandbox_visual_allowed"] is False
    assert "[AVAILABLE SKILLS]" in captured_prompts[0]
    assert "SandboxVisual" not in captured_prompts[0]
    types = [c["type"] for c in events["a2ui"]["components"]]
    assert "SandboxVisual" not in types
    assert any(c["type"] == "Text" and c["text"] == "로컬 안전 폴백" for c in events["a2ui"]["components"])


def test_follow_up_questions_ride_on_the_answer_not_a_second_call(test_client, grounded_doc, isolated_dirs, monkeypatch):
    import routers.chat as chat_router
    systems = []

    async def fake_stream(system_prompt, messages, turn_evidence=(), **_kwargs):
        systems.append(system_prompt)
        yield (f"Figure 1 shows accuracy [E:{turn_evidence[0]['evidence_id']}].\n\n"
               "<<<SQ>>>\nSQ1: What baseline is used?\n**SQ2:** How large is the dataset?\nSQ3: Why does it work?")

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "Explain figure 1"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
    })
    events = dict(_events(response))
    assert len(systems) == 1 and "<<<SQ>>>" in systems[0]  # 추천 질문용 호출이 따로 없다
    assert events["done"]["suggested_questions"] == [
        "What baseline is used?", "How large is the dataset?", "Why does it work?",
    ]
    assert "SQ1" not in events["answer"]["delta"] and "<<<SQ>>>" not in events["answer"]["delta"]
    assert events["verification"]["risks"] == []
    assert "SQ1" not in isolated_dirs["db"].db_get_chat_history("grounded-doc")[-1]["content"]


def test_follow_up_lines_without_marker_are_still_cut_from_the_answer():
    from routers.chat import _split_followups
    assert _split_followups("Answer [E:a].\n\nSQ1: One?\nSQ2: Two?\n") == ("Answer [E:a].", ["One?", "Two?"])
    assert _split_followups("Plain answer.") == ("Plain answer.", [])


def test_chat_system_prompt_carries_the_cached_document_profile(test_client, grounded_doc, monkeypatch):
    import json
    import routers.chat as chat_router
    from services.library import save_page_insight
    save_page_insight("grounded-doc", 0, "adaptive_briefing_v3", json.dumps(
        {"schema_version": 3, "headline": "PROFILE-HEADLINE", "sections": []}), suffix="adaptive-briefing-v4:auto:ko:research_paper")
    systems = []

    async def fake_stream(system_prompt, messages, turn_evidence=(), **_kwargs):
        systems.append(system_prompt)
        yield "Answer."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": "What is this?"}],
    })
    assert "PROFILE-HEADLINE" in systems[0]


def test_evidence_translation_quote_unwraps_json_and_truncated_legacy_rows(test_client, grounded_doc, monkeypatch):
    import routers.chat as chat_router
    db = grounded_doc and __import__("services.db", fromlist=["*"])

    # 1. Helper handles full JSON, truncated legacy JSON, and plain text.
    wrapped = json.dumps({"translation": "BIT-LLM\n\nChae Lynn $\\mathbf{Kim}^{1}$", "sentences": []}, ensure_ascii=False)
    assert db.extract_translation_text(wrapped) == "BIT-LLM\n\nChae Lynn $\\mathbf{Kim}^{1}$"
    truncated = '{"translation": "BIT-LLM\\n\\nChae Lynn $\\\\mathbf { K i m } ^ { 1 }$ Ji Yun Park'
    assert db.extract_translation_text(truncated) == "BIT-LLM\n\nChae Lynn $\\mathbf { K i m } ^ { 1 }$ Ji Yun Park"
    assert db.extract_translation_text("일반 번역 문장") == "일반 번역 문장"

    # 2. Chat stream unwraps JSON translation envelope when attaching translation_quote.
    db.db_save_translation("grounded-doc", 1, wrapped, suffix="ko_json")

    async def fake_stream(system_prompt, messages, turn_evidence=(), **_kwargs):
        eid = turn_evidence[0]["evidence_id"]
        yield f"Figure 1 shows accuracy [E:{eid}]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": "What does Figure 1 show?"}],
    })
    events = dict(_events(response))
    quote = events["evidence"]["items"][0]["translation_quote"]
    assert quote == "BIT-LLM\n\nChae Lynn $\\mathbf{Kim}^{1}$"
    assert not quote.startswith("{")

    # 3. Legacy truncated JSON already saved in chat_evidence is unwrapped on read.
    ans_id = events["done"]["answer_message_id"]
    with db.get_db() as conn:
        conn.execute("UPDATE chat_evidence SET translation_quote = ? WHERE answer_message_id = ?", (truncated, ans_id))
        conn.commit()
    assert db.db_get_chat_evidence(ans_id)[0]["translation_quote"] == "BIT-LLM\n\nChae Lynn $\\mathbf { K i m } ^ { 1 }$ Ji Yun Park"
    history_ev = db.db_get_chat_history("grounded-doc", include_revision=True)[-1]["evidence"][0]
    assert history_ev["translation_quote"] == "BIT-LLM\n\nChae Lynn $\\mathbf { K i m } ^ { 1 }$ Ji Yun Park"


def test_chat_stream_skill_marker_triggers_ephemeral_a2ui_and_strips_marker(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router
    calls = []

    async def fake_stream(
        system_prompt, messages, session_id=None, config_group="chat", usage_label=None,
        turn_header="", turn_evidence=(), **kwargs,
    ):
        calls.append({
            "system_prompt": system_prompt,
            "messages": messages,
            "session_id": session_id,
            "config_group": config_group,
            "usage_label": usage_label,
            "turn_header": turn_header,
            "kwargs": kwargs,
        })
        if len(calls) == 1:
            eid = turn_evidence[0]["evidence_id"]
            yield (
                f"인코더는 입력에서 출력으로 흐릅니다 [E:{eid}].\n\n"
                "<<<SQ>>>\n"
                "SQ1: What loss is used?\n"
                "SQ2: How deep is the encoder?\n"
                "SQ3: What dataset is evaluated?\n"
                "<<<SKILL:a2ui|Encoder architecture>>>\n"
            )
            return
        yield (
            "<a2ui>\n"
            'root = ArchitectureDiagram(title="Encoder", direction="BT", '
            'nodes=[{id:"inp", label:"Input", kind:"input", page_num:1}, '
            '{id:"out", label:"Output", kind:"output", page_num:1}], '
            'edges=[{from:"inp", to:"out"}])\n'
            "</a2ui>"
        )

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "인코더 구조 설명해줘"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
    })
    assert response.status_code == 200
    assert len(calls) == 2

    # Turn 1 injects compact [AVAILABLE SKILLS] catalog (<750 chars added, no full DSL)
    turn1_sys = calls[0]["system_prompt"]
    assert "[AVAILABLE SKILLS]" in turn1_sys
    assert "ArchitectureDiagram(" not in turn1_sys
    catalog_part = "[AVAILABLE SKILLS]" + turn1_sys.split("[AVAILABLE SKILLS]", 1)[1]
    assert len(catalog_part) < 750
    assert calls[0]["kwargs"].get("skills_catalog_version")

    # Turn 2 runs ephemerally with a2ui_skill usage label
    assert calls[1]["session_id"] == "grounded-doc/ephemeral"
    assert calls[1]["usage_label"] == "a2ui_skill"
    assert calls[1]["config_group"] == "chat"
    assert "[Skill Focus]\nEncoder architecture" in calls[1]["messages"][-1]["content"]

    events = _events(response)
    names = [name for name, _ in events]
    assert "a2ui_status" in names and "a2ui" in names and names[-1] == "done"
    assert names.index("answer") < names.index("a2ui_status") < names.index("a2ui") < names.index("done")
    status_payloads = [payload for name, payload in events if name == "a2ui_status"]
    assert status_payloads == [{"state": "building"}]

    answer_text = "".join(payload["delta"] for name, payload in events if name == "answer")
    assert "<<<SKILL:" not in answer_text
    assert "Encoder architecture" not in answer_text
    assert "[p.1]" in answer_text

    done_payload = dict(events)["done"]
    assert done_payload["suggested_questions"] == [
        "What loss is used?",
        "How deep is the encoder?",
        "What dataset is evaluated?",
    ]
    assert all("<<<SKILL:" not in q for q in done_payload["suggested_questions"])

    ui = dict(events)["a2ui"]
    assert ui["surfaceId"] == f"msg_{done_payload['answer_message_id']}"
    assert ui["components"][0]["type"] == "ArchitectureDiagram"

    last_msg = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)[-1]
    assert "<<<SKILL:" not in last_msg["content"]
    assert last_msg["ui"] == ui


def test_chat_stream_explicit_slash_a2ui_and_requested_skills_force_ephemeral_and_handle_sandbox_policy(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router
    from routers.upload import sessions
    sessions["grounded-doc"]["processing_policy"] = "local_only"
    calls = []

    async def fake_stream(
        system_prompt, messages, session_id=None, usage_label=None, turn_header="", turn_evidence=(), **_kwargs
    ):
        calls.append({
            "system_prompt": system_prompt,
            "messages": messages,
            "session_id": session_id,
            "usage_label": usage_label,
            "turn_header": turn_header,
        })
        if usage_label == "a2ui_skill":
            yield (
                "<a2ui>\n"
                "root = Column([vis, m1])\n"
                'vis = SandboxVisual(title="Sim", html="""<div>hi</div>""", fallbackText="로컬 안전 폴백")\n'
                'm1 = Metric(label="Layers", value="6", page_num=1)\n'
                "</a2ui>"
            )
            return
        eid = turn_evidence[0]["evidence_id"]
        yield f"모델 구조 설명입니다 [E:{eid}]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "qwen2.5")

    # 1. Explicit /a2ui slash command + unknown requested skill (ignored cleanly, no 422)
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "/a2ui 모델 구조 그려줘"}],
        "requested_skills": ["unknown_skill"],
        "enable_ui": True,
        "enable_sandbox_visual": True,
    })
    assert response.status_code == 200
    assert len(calls) == 2
    assert calls[0]["messages"][-1]["content"] == "모델 구조 그려줘"
    assert "[Skill queued: a2ui]" in calls[0]["turn_header"]
    assert calls[1]["usage_label"] == "a2ui_skill"
    assert calls[1]["session_id"] == "grounded-doc/ephemeral"
    assert "SandboxVisual" not in calls[1]["system_prompt"]

    events = dict(_events(response))
    ui = events["a2ui"]
    types = [c["type"] for c in ui["components"]]
    assert "SandboxVisual" not in types
    assert any(c["type"] == "Text" and c["text"] == "로컬 안전 폴백" for c in ui["components"])

    history = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)
    assert history[-2]["role"] == "user"
    assert history[-2]["content"] == "모델 구조 그려줘"
    assert history[-1]["ui"] == ui

    # 2. Explicit requested_skills=["a2ui"] without slash prefix also forces ephemeral call
    calls.clear()
    response2 = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "레이어 수치 보여줘"}],
        "requested_skills": ["a2ui", "stale_skill"],
        "enable_ui": True,
        "enable_sandbox_visual": True,
    })
    assert response2.status_code == 200
    assert len(calls) == 2
    assert "[Skill queued: a2ui]" in calls[0]["turn_header"]
    assert calls[1]["usage_label"] == "a2ui_skill"


def test_chat_stream_ephemeral_a2ui_failure_emits_idle_status_and_preserves_answer(
    test_client, grounded_doc, isolated_dirs, monkeypatch, caplog,
):
    import logging
    import routers.chat as chat_router
    calls = []

    async def fake_stream(system_prompt, messages, usage_label=None, turn_evidence=(), **_kwargs):
        calls.append(usage_label)
        if usage_label == "a2ui_skill":
            yield "Plain text without any widget tag."
            return
        eid = turn_evidence[0]["evidence_id"]
        yield f"정상 마크다운 답변입니다 [E:{eid}].\n<<<SKILL:a2ui|Summary card>>>"

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    with caplog.at_level(logging.WARNING):
        response = test_client.post("/api/chat/stream", json={
            "session_id": "grounded-doc",
            "messages": [{"role": "user", "content": "요약해줘"}],
        })
    assert response.status_code == 200
    assert len(calls) == 2

    events = _events(response)
    names = [name for name, _ in events]
    assert "a2ui" not in names
    status_events = [(idx, payload) for idx, (name, payload) in enumerate(events) if name == "a2ui_status"]
    assert [payload for _, payload in status_events] == [{"state": "building"}, {"state": "idle"}]
    assert status_events[0][0] < status_events[1][0] < names.index("done")

    answer_text = "".join(payload["delta"] for name, payload in events if name == "answer")
    assert "정상 마크다운 답변입니다 [p.1]." in answer_text
    assert "<<<SKILL:" not in answer_text

    last_msg = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)[-1]
    assert last_msg["content"] == "정상 마크다운 답변입니다 [p.1]."
    assert last_msg.get("ui") is None
    assert any("no_a2ui_block" in rec.message for rec in caplog.records)


def test_chat_stream_mermaid_fast_path_promotes_flowchart_and_strips_raw_fence(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router
    calls = []
    mode = {"reply": "flowchart"}

    async def fake_stream(system_prompt, messages, turn_evidence=(), **_kwargs):
        calls.append(system_prompt)
        eid = turn_evidence[0]["evidence_id"]
        if mode["reply"] == "flowchart":
            yield (
                f"구조 흐름입니다 [E:{eid}].\n\n"
                "```mermaid\n"
                "flowchart TD\n"
                "A[Input]-->B[Output]\n"
                "```\n"
            )
        else:
            yield (
                f"시퀀스 설명입니다 [E:{eid}].\n\n"
                "```mermaid\n"
                "sequenceDiagram\n"
                "A->>B: Request\n"
                "```\n"
            )

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    # 1. Flowchart promoted to ArchitectureDiagram with 0 extra LLM calls & raw fence stripped
    res_flow = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "흐름도 그려줘"}],
    })
    assert res_flow.status_code == 200
    assert len(calls) == 1
    events_flow = _events(res_flow)
    names_flow = [name for name, _ in events_flow]
    assert "a2ui" in names_flow
    assert "a2ui_status" not in names_flow
    answer_flow = "".join(payload["delta"] for name, payload in events_flow if name == "answer")
    assert "```mermaid" not in answer_flow
    assert "flowchart TD" not in answer_flow
    assert "구조 흐름입니다 [p.1]." in answer_flow

    ui = dict(events_flow)["a2ui"]
    done_flow = dict(events_flow)["done"]
    assert ui["surfaceId"] == f"msg_{done_flow['answer_message_id']}"
    assert ui["components"][0]["type"] == "ArchitectureDiagram"

    last_flow = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)[-1]
    assert "```mermaid" not in last_flow["content"]
    assert last_flow["ui"] == ui

    # 2. Non-flowchart sequenceDiagram leaves Markdown untouched and emits no a2ui
    calls.clear()
    mode["reply"] = "sequence"
    res_seq = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "시퀀스 설명"}],
    })
    assert res_seq.status_code == 200
    assert len(calls) == 1
    events_seq = _events(res_seq)
    assert "a2ui" not in [name for name, _ in events_seq]
    answer_seq = "".join(payload["delta"] for name, payload in events_seq if name == "answer")
    assert "```mermaid" in answer_seq
    assert "sequenceDiagram" in answer_seq
    last_seq = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)[-1]
    assert "sequenceDiagram" in last_seq["content"]
    assert last_seq.get("ui") is None


def test_chat_stream_cli_turn2_delivers_ui_action_in_turn_header(
    test_client, grounded_doc, monkeypatch,
):
    from tests.test_per_turn_context import _fake_cli
    prompts = _fake_cli(monkeypatch)
    monkeypatch.setattr("config.get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr("config.get_chat_model", lambda: "sonnet")

    res1 = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "Explain Figure 1"}],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
    })
    assert res1.status_code == 200
    assert "[AVAILABLE SKILLS]" in prompts[0][0]
    assert "[USER UI ACTION]" not in prompts[0][0]

    res2 = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [
            {"role": "user", "content": "Explain Figure 1"},
            {"role": "assistant", "content": "ok"},
            {"role": "user", "content": "Quiz submission"},
        ],
        "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
        "ui_action": {"surface_id": "msg_1", "action_name": "submit_quiz", "context": {"score": 2}},
    })
    assert res2.status_code == 200
    assert len(prompts) == 2
    turn2_prompt = prompts[1][0]
    assert "System instructions:" not in turn2_prompt
    assert "[AVAILABLE SKILLS]" not in turn2_prompt
    assert "[USER UI ACTION]" in turn2_prompt
    assert "submit_quiz" in turn2_prompt


def test_chat_stream_enable_ui_false_still_strips_skill_marker_and_logs_inline_compile_failure(
    test_client, grounded_doc, isolated_dirs, monkeypatch, caplog,
):
    import logging
    import routers.chat as chat_router
    calls = []

    async def fake_stream_stray(system_prompt, messages, turn_evidence=(), **_kwargs):
        calls.append(system_prompt)
        eid = turn_evidence[0]["evidence_id"]
        yield f"일반 답변입니다 [E:{eid}].\n<<<SKILL:a2ui|Should strip>>>"

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream_stray)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    res_off = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "설명해줘"}],
        "enable_ui": False,
    })
    assert res_off.status_code == 200
    assert len(calls) == 1
    assert "[AVAILABLE SKILLS]" not in calls[0]
    events_off = _events(res_off)
    answer_off = "".join(p["delta"] for n, p in events_off if n == "answer")
    assert "<<<SKILL:" not in answer_off
    assert "a2ui" not in [n for n, _ in events_off]
    assert "<<<SKILL:" not in isolated_dirs["db"].db_get_chat_history("grounded-doc")[-1]["content"]

    async def fake_stream_bad_inline(system_prompt, messages, turn_evidence=(), **_kwargs):
        eid = turn_evidence[0]["evidence_id"]
        yield f"답변 [E:{eid}].\n<a2ui>not valid dsl {{{{</a2ui>"

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream_bad_inline)
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res_bad = test_client.post("/api/chat/stream", json={
            "session_id": "grounded-doc",
            "messages": [{"role": "user", "content": "위젯"}],
            "enable_ui": True,
        })
    assert res_bad.status_code == 200
    assert any("a2ui compile failed" in rec.message and "parse_failed" in rec.message for rec in caplog.records)


def test_merge_requested_skills_ignores_non_user_invocable_and_disabled_skills(tmp_path):
    from routers.chat import _merge_requested_skills
    from services.skill_registry import SkillDefinition, list_enabled_skills

    a2ui_skill = list_enabled_skills("single", {"enable_ui": True})[0]
    internal_skill = SkillDefinition(
        name="internal_only",
        description="Internal skill.",
        mode="post_answer",
        surfaces=("single",),
        user_invocable=False,
        setting_flag=None,
        body="Body",
        path=tmp_path / "SKILL.md",
    )
    merged, cleaned = _merge_requested_skills(
        "/internal_only question",
        ["internal_only", "A2UI", "unknown", "a2ui"],
        [a2ui_skill, internal_skill],
    )
    assert merged == ["a2ui"]
    assert cleaned == "/internal_only question"


def test_chat_stream_ephemeral_a2ui_exception_emits_idle_and_clean_done(
    test_client, grounded_doc, isolated_dirs, monkeypatch, caplog,
):
    import logging
    import routers.chat as chat_router
    import services.skill_harness as skill_harness

    # Case 1: ephemeral stream_chat raises RuntimeError -> building -> idle -> clean done (no error)
    async def fake_stream_ephemeral_boom(system_prompt, messages, usage_label=None, turn_evidence=(), **_kwargs):
        if usage_label == "a2ui_skill":
            raise RuntimeError("ephemeral provider boom")
            yield ""  # pragma: no cover
        eid = turn_evidence[0]["evidence_id"]
        yield f"정상 답변 유지 [E:{eid}].\n<<<SKILL:a2ui|Architecture diagram>>>"

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream_ephemeral_boom)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    with caplog.at_level(logging.WARNING):
        res1 = test_client.post("/api/chat/stream", json={
            "session_id": "grounded-doc",
            "messages": [{"role": "user", "content": "구조 설명해줘"}],
        })
    assert res1.status_code == 200
    events1 = _events(res1)
    names1 = [name for name, _ in events1]
    assert "error" not in names1
    assert "a2ui" not in names1
    assert names1[-1] == "done"
    done1 = dict(events1)["done"]
    assert not done1.get("failed")
    status_events1 = [(idx, payload) for idx, (name, payload) in enumerate(events1) if name == "a2ui_status"]
    assert [payload for _, payload in status_events1] == [{"state": "building"}, {"state": "idle"}]
    assert status_events1[0][0] < status_events1[1][0] < names1.index("done")
    answer1 = "".join(payload["delta"] for name, payload in events1 if name == "answer")
    assert "정상 답변 유지 [p.1]." in answer1
    assert "<<<SKILL:" not in answer1
    last1 = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)[-1]
    assert last1["content"] == "정상 답변 유지 [p.1]."
    assert last1.get("ui") is None
    assert any("timeout_or_error" in rec.message for rec in caplog.records)

    # Case 2: render_a2ui_skill_prompt raises FileNotFoundError during prompt setup -> building -> idle -> clean done
    def missing_skill_prompt(*_args, **_kwargs):
        raise FileNotFoundError("SKILL.md missing")

    monkeypatch.setattr(skill_harness, "render_a2ui_skill_prompt", missing_skill_prompt)
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res2 = test_client.post("/api/chat/stream", json={
            "session_id": "grounded-doc",
            "messages": [{"role": "user", "content": "다시 구조 설명해줘"}],
        })
    assert res2.status_code == 200
    events2 = _events(res2)
    names2 = [name for name, _ in events2]
    assert "error" not in names2
    assert "a2ui" not in names2
    assert names2[-1] == "done"
    done2 = dict(events2)["done"]
    assert not done2.get("failed")
    status_events2 = [(idx, payload) for idx, (name, payload) in enumerate(events2) if name == "a2ui_status"]
    assert [payload for _, payload in status_events2] == [{"state": "building"}, {"state": "idle"}]
    assert status_events2[0][0] < status_events2[1][0] < names2.index("done")
    answer2 = "".join(payload["delta"] for name, payload in events2 if name == "answer")
    assert "정상 답변 유지 [p.1]." in answer2
    assert any("timeout_or_error" in rec.message and "FileNotFoundError" in rec.message for rec in caplog.records)


def test_chat_stream_ephemeral_html_first_visual_emits_and_persists_sandbox_visual(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router

    calls = []

    async def fake_stream(system_prompt, messages, session_id=None, usage_label=None, turn_evidence=(), **_kwargs):
        calls.append({"system_prompt": system_prompt, "usage_label": usage_label, "session_id": session_id})
        if usage_label == "a2ui_skill":
            yield (
                '<visual title="모델 아키텍처" caption="인코더 흐름" height="340">\n'
                "<style>.diagram{display:grid;gap:8px}</style>\n"
                '<div class="diagram"><svg viewBox="0 0 360 120"><rect width="360" height="120" rx="8"/></svg>'
                '<button class="ep-cite" data-ep-page="1">p. 1</button></div>\n'
                "</visual>"
            )
            return
        eid = turn_evidence[0]["evidence_id"]
        yield f"모델 구조 설명 [E:{eid}].\n<<<SKILL:a2ui|모델 아키텍처 도식>>>"

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    res = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "모델 구조를 그림으로 그려줘"}],
    })
    assert res.status_code == 200
    events = _events(res)
    assert len(calls) == 2
    assert calls[1]["usage_label"] == "a2ui_skill"
    assert "<visual" in calls[1]["system_prompt"]

    a2ui_payload = dict(events)["a2ui"]
    assert a2ui_payload["components"][0]["type"] == "SandboxVisual"
    assert a2ui_payload["components"][0]["title"] == "모델 아키텍처"
    assert 'data-ep-page="1"' in a2ui_payload["components"][0]["html"]

    last_msg = isolated_dirs["db"].db_get_chat_history("grounded-doc", include_revision=True)[-1]
    assert last_msg["ui"]["components"][0]["type"] == "SandboxVisual"


def test_chat_stream_visual_intent_safety_net_and_mermaid_precedence(
    test_client, grounded_doc, isolated_dirs, monkeypatch,
):
    import routers.chat as chat_router

    # Case 1: Model forgets <<<SKILL:a2ui>>> AND emits no Mermaid on explicit visual prompt -> safety net triggers
    calls = []

    async def fake_stream_forgot_marker(system_prompt, messages, session_id=None, usage_label=None, turn_evidence=(), **_kwargs):
        calls.append({"usage_label": usage_label, "messages": messages})
        if usage_label == "a2ui_skill":
            yield (
                '<visual title="RoPE 회전 직관" height="240">'
                '<div class="ep-card">$$\\langle R_m q, R_n k \\rangle$$</div>'
                "</visual>"
            )
            return
        eid = turn_evidence[0]["evidence_id"]
        yield f"RoPE는 복소평면 회전으로 상대 거리를 보존합니다 [E:{eid}]."

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream_forgot_marker)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    res = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "RoPE 회전 원리를 시각화해줘"}],
        "enable_ui": True,
        "enable_sandbox_visual": True,
    })
    assert res.status_code == 200
    events = _events(res)
    assert len(calls) == 2
    assert calls[1]["usage_label"] == "a2ui_skill"
    assert "a2ui" in dict(events)
    assert dict(events)["a2ui"]["components"][0]["type"] == "SandboxVisual"

    # Case 2: Model emits convertible Mermaid on "그려줘" -> Mermaid fast-path wins at 0 extra LLM calls
    calls.clear()

    async def fake_stream_mermaid(system_prompt, messages, usage_label=None, turn_evidence=(), **_kwargs):
        calls.append({"usage_label": usage_label})
        eid = turn_evidence[0]["evidence_id"]
        yield f"구조 요약 [E:{eid}].\n\n```mermaid\nflowchart TB\n  A[Input] --> B[Encoder]\n```"

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream_mermaid)
    res_m = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "모델 구조 그려줘"}],
        "enable_ui": True,
        "enable_sandbox_visual": True,
    })
    assert res_m.status_code == 200
    assert len(calls) == 1
    assert dict(_events(res_m))["a2ui"]["components"][0]["type"] == "ArchitectureDiagram"

    # Case 3: User opts out ("그림 없이 텍스트로만") -> safety net does NOT fire
    calls.clear()
    monkeypatch.setattr(chat_router, "stream_chat", fake_stream_forgot_marker)
    res_opt = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc",
        "messages": [{"role": "user", "content": "그림 없이 텍스트로만 모델 구조 그려줘"}],
        "enable_ui": True,
        "enable_sandbox_visual": True,
    })
    assert res_opt.status_code == 200
    assert len(calls) == 1
    assert "a2ui" not in dict(_events(res_opt))



def _stream_document_chat(test_client, monkeypatch, tokens):
    """Answer with these tokens; "@" stands for the ID of evidence supplied with the question."""
    import routers.chat as chat_router

    async def fake_stream(*args, turn_evidence=(), **kwargs):
        for token in tokens:
            yield token.replace("@", turn_evidence[0]["evidence_id"]) if turn_evidence else token

    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")
    response = test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "messages": [{"role": "user", "content": "Explain the accuracy result"}]})
    assert response.status_code == 200, response.text
    return _events(response)


def _saved_answer(isolated_dirs):
    return isolated_dirs["db"].db_get_chat_history("grounded-doc")[-1]["content"]


def test_answer_appears_while_it_is_being_generated(test_client, grounded_doc, isolated_dirs, monkeypatch):
    events = _stream_document_chat(test_client, monkeypatch, [
        "\n\nAccuracy improved", " here [E:", "@", "].", " More text", ".\n\n<<<S", "Q>>>\nSQ1: What", " next?\n"])
    deltas = [payload["delta"] for name, payload in events if name == "answer"]

    assert deltas == ["Accuracy improved", " here", " [p.1].", " More text", "."]
    assert "answer_replace" not in dict(events)
    assert "".join(deltas) == _saved_answer(isolated_dirs)
    assert dict(events)["done"]["suggested_questions"] == ["What next?"]


@pytest.mark.parametrize("answer", [
    "Loss is $a < b$ and x<<2.\n\n- one\n- two [E:@]\n\n| a | b |\n|---|---|\n| 1 | [E:@] |\n\nSo it holds.",
    "Intro\n\n\n\nSection [E:ev_missing] text\n```python\nprint('<a>')\n```\nEnd `x` S\n\nSQ1: One?\nSQ2: Two?",
    "Before.\n\n```a2ui\nroot = Card(\"T\", [Text(\"hi\")])\n```\n\nAfter the panel.",
    "Before.\n\n```mermaid\nflowchart TD\n  A[Input] --> B[Output]\n```\n\nAfter the diagram.",
    "Body text.\n<<<SKILL:a2ui|show a chart>>>\n<<<SQ>>>\nSQ1: One?",
], ids=["markdown", "code-and-unmarked-questions", "inline-ui", "mermaid", "skill-marker"])
def test_live_answer_never_shows_text_that_the_finished_answer_lacks(
    test_client, grounded_doc, isolated_dirs, monkeypatch, answer,
):
    # One character at a time: every marker, fence and citation is cut at every possible place.
    events = _stream_document_chat(test_client, monkeypatch, list(answer))
    names = [name for name, _ in events]

    assert "answer_replace" not in names and names[-1] == "done"
    assert names.count("answer") > 5
    assert "".join(payload["delta"] for name, payload in events if name == "answer") == _saved_answer(isolated_dirs)


def test_answer_that_final_checks_change_is_replaced(test_client, grounded_doc, isolated_dirs, monkeypatch):
    import services.llm_client as llm_client
    # The session once sent this evidence, but the document no longer contains it.
    monkeypatch.setattr(llm_client, "get_sent_evidence", lambda *args: {"ev_old": 1})
    events = _stream_document_chat(test_client, monkeypatch, ["Old claim [E:ev_old]", " and more."])

    assert [payload["delta"] for name, payload in events if name == "answer"] == ["Old claim [p.1]", " and more."]
    replaced = dict(events)["answer_replace"]["text"]
    assert replaced == "Old claim [unverified citation removed] and more." == _saved_answer(isolated_dirs)
