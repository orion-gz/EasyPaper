"""Multilingual chat prompts, quote normalization, bare /a2ui language, triggers, and outside-paper notes."""

import asyncio
import re
from types import SimpleNamespace

import pytest

import routers.chat as chat_module
import services.outside_papers as op
from services import chapter_summaries as summaries
from services.skill_harness import BARE_SKILL_DEFAULT_PROMPT
from tests.test_grounded_screen_context import _events


def _seed_doc(isolated_dirs, doc_id, *, username="testuser", title="Test Paper", text="Sample text."):
    db = isolated_dirs["db"]
    db.db_save_document(doc_id, username, f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 1, {"title": title})
    chat_module.sessions[doc_id] = {
        "pdf_path": f"/x/{doc_id}.pdf",
        "filename": f"{doc_id}.pdf",
        "pages": [{"page_num": 1, "text": text}],
        "total_pages": 1,
        "metadata": {"title": title},
        "from_library": True,
        "username": username,
        "document_mode": "research",
        "document_type": "research_paper",
        "content_revision": 1,
    }


@pytest.fixture(autouse=True)
def _cleanup_sessions():
    yield
    for key in list(chat_module.sessions.keys()):
        if key.startswith("ml-doc-"):
            del chat_module.sessions[key]


def test_chat_system_prompts_contain_no_korean(test_client, isolated_dirs, monkeypatch):
    for kind in ("library", "dashboard", "history", "notes"):
        for mode in ("research", "general"):
            prompt = chat_module.page_system_prompt(kind, mode)
            assert not re.search(r"[가-힣]", prompt), f"Korean found in page_system_prompt({kind}, {mode})"
            expected_marker = "**[Paper: Title]**" if mode == "research" else "**[Document: Title]**"
            assert expected_marker in prompt

    for label, prompt in (
        ("GRAPH_SYSTEM_PROMPT", chat_module.GRAPH_SYSTEM_PROMPT),
        ("WHITEBOARD_SYSTEM_PROMPT", chat_module.WHITEBOARD_SYSTEM_PROMPT),
        ("PAPER_LIST_RULE", op.PAPER_LIST_RULE),
    ):
        assert not re.search(r"[가-힣]", prompt), f"Korean found in {label}"
    assert "**[Paper: Title]**" in chat_module.GRAPH_SYSTEM_PROMPT
    assert "**[Paper: Title]**" in chat_module.WHITEBOARD_SYSTEM_PROMPT

    long_body = "Attention weights scale with context length. " * 1200
    _seed_doc(isolated_dirs, "ml-doc-1", title="First Paper", text=long_body)
    _seed_doc(isolated_dirs, "ml-doc-2", title="Second Paper", text=long_body)
    _seed_doc(isolated_dirs, "ml-doc-3", title="Third Paper", text=long_body)

    captured = []

    async def fake_stream(system_prompt, history_messages, **_kw):
        captured.append(system_prompt)
        yield "Comparison summary."

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    res = test_client.post(
        "/api/chat/compare/stream",
        json={
            "doc_ids": ["ml-doc-1", "ml-doc-2", "ml-doc-3"],
            "excluded_doc_ids": ["ml-doc-3"],
            "new_conversation": True,
            "messages": [{"role": "user", "content": "Compare these papers."}],
        },
    )
    assert res.status_code == 200
    compare_prompt = captured[0]
    assert not re.search(r"[가-힣]", compare_prompt)
    assert "Paper 1" in compare_prompt
    assert "Paper 2" in compare_prompt
    assert "[remaining text omitted]" in compare_prompt
    assert "Reply in the language used by the user's question" in compare_prompt


def test_quote_marker_normalization_preserves_image_saving_and_skips_slash(
    test_client, isolated_dirs, monkeypatch,
):
    _seed_doc(isolated_dirs, "ml-doc-q", title="Quoted Paper", text="Figure 1 depicts attention.")
    raw_msg = "[인용된 이미지 (Page 1)|q1]\n/a2ui"
    assert chat_module._QUOTE_IMAGE_MARKER_RE.match(raw_msg)

    # Pure unit checks on normalize_quote_markers / normalize_history_for_llm
    assert chat_module.normalize_quote_markers(raw_msg).startswith("[Quoted image (Page 1)|q1]")
    text_quote = '[인용된 본문 내용 (Page 2, chars 1-4)]:\n"abc"\n\n[질문]:\nwhy?'
    normalized_text = chat_module.normalize_quote_markers(text_quote)
    assert normalized_text.startswith("[Quoted text (Page 2, chars 1-4)]:")
    assert "[Question]:" in normalized_text
    assert not re.search(r"[가-힣]", normalized_text)

    original_history = [
        {"role": "user", "content": text_quote},
        {"role": "assistant", "content": "[인용된 본문 내용 stays untouched in assistant]"},
    ]
    copied_history = chat_module.normalize_history_for_llm(original_history)
    assert original_history[0]["content"] == text_quote
    assert copied_history[0]["content"].startswith("[Quoted text (Page 2, chars 1-4)]:")
    assert copied_history[1]["content"] == original_history[1]["content"]

    saved_images = []
    monkeypatch.setattr(chat_module, "save_chat_quote_image", lambda doc_id, qid, b64: saved_images.append((doc_id, qid, b64)))

    slash_inputs = []
    orig_parse = chat_module.parse_slash_skill_prefix

    def spy_parse(text, available_skills):
        slash_inputs.append(text)
        return orig_parse(text, available_skills)

    monkeypatch.setattr(chat_module, "parse_slash_skill_prefix", spy_parse)

    stream_histories = []
    skill_contexts = []

    async def fake_stream(system_prompt, history_messages, **_kw):
        stream_histories.append(history_messages)
        yield "Figure 1 explanation."

    async def fake_post_skill(skill, ctx, **_kw):
        skill_contexts.append(ctx)
        return SimpleNamespace(status="skipped", ui_surface=None)

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr(chat_module, "run_post_answer_skill", fake_post_skill)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    res = test_client.post(
        "/api/chat/stream",
        json={
            "session_id": "ml-doc-q",
            "image_base64": "aW1n",
            "requested_skills": ["a2ui"],
            "messages": [{"role": "user", "content": raw_msg}],
        },
    )
    assert res.status_code == 200
    assert saved_images == [("ml-doc-q", "q1", "aW1n")]
    assert slash_inputs == [""]

    db_history = isolated_dirs["db"].db_get_chat_history("ml-doc-q")
    assert db_history[0]["content"] == raw_msg
    assert stream_histories[0][-1]["content"].startswith("[Quoted image (Page 1)|q1]")
    assert "[인용된 이미지" not in stream_histories[0][-1]["content"]
    assert len(skill_contexts) == 1
    assert skill_contexts[0].user_question.startswith("[Quoted image (Page 1)|q1]")
    assert "[인용된 이미지" not in skill_contexts[0].user_question


def test_bare_slash_a2ui_respects_user_language(test_client, isolated_dirs, monkeypatch):
    assert BARE_SKILL_DEFAULT_PROMPT == "Visualize the key structure or concepts from the current context."
    isolated_dirs["db"].db_upsert_language_settings("testuser", "ja", "auto", "ja")
    _seed_doc(isolated_dirs, "ml-doc-ja", title="Japanese Target Doc", text="Encoder-decoder architecture.")

    calls = []

    async def fake_stream(system_prompt, history_messages, usage_label=None, **_kw):
        calls.append({
            "usage_label": usage_label,
            "system_prompt": system_prompt,
            "history_messages": history_messages,
        })
        if usage_label == "a2ui_skill":
            yield '<a2ui>root = Text(text="構造")</a2ui>'
            return
        yield "エンコーダとデコーダの構造です。"

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    res = test_client.post(
        "/api/chat/stream",
        json={
            "session_id": "ml-doc-ja",
            "messages": [{"role": "user", "content": "/a2ui"}],
        },
    )
    assert res.status_code == 200
    assert len(calls) == 2
    turn1_prompt = calls[0]["history_messages"][-1]["content"]
    assert BARE_SKILL_DEFAULT_PROMPT in turn1_prompt
    assert "Japanese (ja)" in turn1_prompt
    assert "Japanese (ja)" in calls[1]["history_messages"][-1]["content"]
    assert "Japanese (ja)" in calls[1]["system_prompt"]

    # Stored DB user message retains clean BARE_SKILL_DEFAULT_PROMPT without system suffix
    db_history = isolated_dirs["db"].db_get_chat_history("ml-doc-ja")
    assert db_history[0]["content"] == BARE_SKILL_DEFAULT_PROMPT


def test_multilingual_visual_and_chapter_triggers():
    for query in ("图3", "表2", "这一页", "図3", "数式", "このページ", "चित्र 3", "समीकरण", "इस पृष्ठ"):
        assert chat_module._VISUAL_QUESTION_RE.search(query), f"Expected visual match for {query!r}"
    for non_visual in ("연구 목표를 설명해줘", "この表現の意味", "发表时间是什么"):
        assert not chat_module._VISUAL_QUESTION_RE.search(non_visual), f"Unexpected visual match for {non_visual!r}"

    chapters = [
        {"id": "c1", "title": "Introduction"},
        {"id": "c2", "title": "Methods"},
        {"id": "c3", "title": "Experiments"},
    ]
    assert summaries.match_chapter_request("请总结第3章", chapters)["id"] == "c3"
    assert summaries.match_chapter_request("अध्याय 2 समझाओ", chapters)["id"] == "c2"

    for intent_query in ("总结", "概括", "要約", "まとめ", "सारांश", "समझा"):
        assert chat_module._CHAPTER_INTENT_RE.search(intent_query), f"Expected chapter intent match for {intent_query!r}"


def test_outside_papers_note_4_locales(monkeypatch):
    async def resolve(title):
        if title.startswith("Found"):
            return {"title": "Found Paper", "url": "https://doi.org/10.1/x", "year": 2019}
        return None

    monkeypatch.setattr(op, "resolve_reference", resolve)
    monkeypatch.setattr(op, "_is_plausible_match", lambda q, r: True)

    expected = {
        "ko": ("라이브러리 밖 논문 (OpenAlex 확인)", "OpenAlex에서 찾지 못함"),
        "en": ("Papers outside your library (checked on OpenAlex)", "not found on OpenAlex"),
        "ja": ("ライブラリ外", "OpenAlex"),
        "zh-Hans": ("库外论文", "OpenAlex"),
        "fr": ("Papers outside your library (checked on OpenAlex)", "not found on OpenAlex"),
    }
    results = {}
    for locale, (head_part, missing_part) in expected.items():
        note = asyncio.run(op.outside_papers_note(["Found Paper (2019)", "Ghost Paper"], [], ui_locale=locale))
        assert head_part in note, f"Missing localized header for {locale}: {note!r}"
        assert f"Ghost Paper — " in note and missing_part in note, f"Missing localized missing-note for {locale}: {note!r}"
        results[locale] = note

    assert results["fr"] == results["en"]
    assert results["ja"] != results["en"]
    assert results["zh-Hans"] != results["en"]
    assert not re.search(r"[가-힣]", results["ja"])
    assert not re.search(r"[가-힣]", results["zh-Hans"])


def test_output_language_defaults_resolve_via_user_settings_instead_of_ko(isolated_dirs, monkeypatch):
    from routers import chapters as chapters_router
    from routers import paper2code as paper2code_router

    isolated_dirs["db"].db_upsert_language_settings("testuser", "ja", "auto", "ja")
    doc_without_target = {"id": "ml-doc-lang", "preferred_target_language": None}
    assert chapters_router._language(doc_without_target, username="testuser") == "ja"

    # Unconfigured user falls back to "en", never "ko"
    assert chapters_router._language(doc_without_target, username="brand-new-user") == "en"

    # chat_stream and paper2code profile calls use resolved output language ("ja")
    _seed_doc(isolated_dirs, "ml-doc-lang", title="Lang Doc")
    seen_profile_langs = []
    monkeypatch.setattr("services.primer.build_document_profile", lambda doc_id, lang: seen_profile_langs.append(lang) or "")

    async def fake_stream(*_a, **_kw):
        yield "ok"

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    from fastapi.testclient import TestClient
    from main import app
    from services.auth import get_current_user

    app.dependency_overrides[get_current_user] = lambda: "testuser"
    try:
        with TestClient(app) as client:
            res = client.post("/api/chat/stream", json={"session_id": "ml-doc-lang", "messages": [{"role": "user", "content": "hi"}]})
            assert res.status_code == 200
    finally:
        app.dependency_overrides.pop(get_current_user, None)
    assert seen_profile_langs == ["ja"]

    # paper2code stream also uses resolve_output_language instead of "ko"
    p2c_langs = []
    monkeypatch.setattr("services.primer.build_document_profile", lambda doc_id, lang: p2c_langs.append(lang) or "")

    async def fake_p2c_stream(*_a, **_kw):
        yield "code explanation"

    monkeypatch.setattr(paper2code_router, "stream_with_override", fake_p2c_stream)
    monkeypatch.setattr(paper2code_router, "retrieve_context", lambda *_a, **_kw: SimpleNamespace(evidence=[]))
    app.dependency_overrides[get_current_user] = lambda: "testuser"
    try:
        with TestClient(app) as client:
            res = client.post(
                "/api/paper2code/ml-doc-lang/chat/stream",
                json={"question": "Explain step 1", "target_type": "full_example"},
            )
            assert res.status_code == 200
    finally:
        app.dependency_overrides.pop(get_current_user, None)
    assert p2c_langs == ["ja"]


def test_quote_normalization_and_bare_a2ui_across_graph_compare_and_page(
    test_client, isolated_dirs, monkeypatch,
):
    isolated_dirs["db"].db_upsert_language_settings("testuser", "ja", "auto", "ja")
    _seed_doc(isolated_dirs, "ml-doc-a", title="Paper Alpha", text="Alpha body.")
    _seed_doc(isolated_dirs, "ml-doc-b", title="Paper Beta", text="Beta body.")

    raw_text_quote = '[인용된 본문 내용 (Page 1)]:\n"Alpha body."\n\n[질문]:\nSummarize'
    captured = []

    async def fake_stream(system_prompt, history_messages, usage_label=None, **_kw):
        captured.append((usage_label, history_messages, system_prompt))
        if usage_label == "a2ui_skill":
            yield '<a2ui>root = Text(text="要約")</a2ui>'
            return
        yield "Summary answer."

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    # 1. Graph, Compare, Page normalize user quote markers for LLM while preserving DB
    for endpoint, payload in (
        (
            "/api/chat/graph/stream",
            {"primary_doc_id": "ml-doc-a", "related_doc_ids": ["ml-doc-b"], "messages": [{"role": "user", "content": raw_text_quote}]},
        ),
        (
            "/api/chat/compare/stream",
            {"doc_ids": ["ml-doc-a", "ml-doc-b"], "messages": [{"role": "user", "content": raw_text_quote}]},
        ),
        (
            "/api/chat/page/stream",
            {"kind": "library", "mode": "research", "messages": [{"role": "user", "content": raw_text_quote}]},
        ),
    ):
        captured.clear()
        res = test_client.post(endpoint, json=payload)
        assert res.status_code == 200
        events = _events(res)
        cid = next(p["id"] for name, p in events if name == "conversation")
        llm_msg = captured[0][1][-1]["content"]
        assert llm_msg.startswith("[Quoted text (Page 1)]:")
        assert "[Question]:" in llm_msg
        assert "[인용된 본문 내용" not in llm_msg
        msgs = test_client.get(f"/api/conversations/{cid}/messages").json()["messages"]
        assert msgs[0]["content"] == raw_text_quote

    # 2. Bare /a2ui in graph & compare respects workspace resolved output language ("Japanese (ja)")
    for endpoint, payload in (
        (
            "/api/chat/graph/stream",
            {"primary_doc_id": "ml-doc-a", "related_doc_ids": ["ml-doc-b"], "messages": [{"role": "user", "content": "/a2ui"}]},
        ),
        (
            "/api/chat/compare/stream",
            {"doc_ids": ["ml-doc-a", "ml-doc-b"], "messages": [{"role": "user", "content": "/a2ui"}]},
        ),
    ):
        captured.clear()
        res = test_client.post(endpoint, json=payload)
        assert res.status_code == 200
        assert len(captured) == 2
        assert "Japanese (ja)" in captured[0][1][-1]["content"]
        assert "Japanese (ja)" in captured[1][1][-1]["content"]
        assert "Japanese (ja)" in captured[1][2]


def test_chat_stream_multilingual_chapter_trigger_uses_resolved_language(
    test_client, isolated_dirs, monkeypatch,
):
    isolated_dirs["db"].db_upsert_language_settings("testuser", "ja", "auto", "ja")
    _seed_doc(isolated_dirs, "ml-doc-ch", title="Chaptered Paper", text="Chapter 1 Introduction")
    chapters = [{"id": "ch1", "title": "Introduction", "start_page": 1, "end_page": 1, "source": "heading"}]
    monkeypatch.setattr("services.chapter_summaries.detect_chapters", lambda *_a, **_kw: {"status": "available", "chapters": chapters})

    seen_langs = []

    def fake_get_cached(_doc, _chap, lang):
        seen_langs.append(lang)
        return {"chapter": chapters[0], "summary": "Cached summary"}

    monkeypatch.setattr("services.chapter_summaries.get_cached_chapter_summary", fake_get_cached)

    async def fake_stream(*_a, **_kw):
        yield "ok"

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    res = test_client.post(
        "/api/chat/stream",
        json={"session_id": "ml-doc-ch", "messages": [{"role": "user", "content": "请总结第1章"}]},
    )
    assert res.status_code == 200
    assert seen_langs == ["ja"]

