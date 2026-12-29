"""Multilingual workspace AI, whiteboard, document overview, and knowledge gap tests."""

from __future__ import annotations

import json
import re

import pytest

_HANGUL_RE = re.compile(r"[가-힣]")


def _create_research_doc(isolated_dirs, doc_id: str, title: str, *, username: str = "testuser", metadata: dict | None = None):
    db = isolated_dirs["db"]
    meta = {"title": title, **(metadata or {})}
    db.db_save_document(doc_id, username, f"{doc_id}.pdf", f"/x/{doc_id}.pdf", 4, meta)


def _parse_sse_events(body: str) -> list[dict]:
    events = []
    for raw_line in body.splitlines():
        line = raw_line.strip()
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if payload:
            events.append(json.loads(payload))
    return events


@pytest.mark.asyncio
async def test_recommendations_and_insights_prompts_use_target_lang_and_separate_caches(
    isolated_dirs, monkeypatch
):
    import services.knowledge_graph as knowledge_graph
    import services.llm_client as llm_client
    import services.reference_linker as reference_linker

    db = isolated_dirs["db"]
    _create_research_doc(isolated_dirs, "doc-rec-ja-1", "Attention Is All You Need", metadata={"categories": ["NLP"]})
    _create_research_doc(isolated_dirs, "doc-rec-ja-2", "FlashAttention", metadata={"categories": ["Systems"]})

    rec_prompts: list[str] = []
    insight_prompts: list[str] = []

    async def fake_json_retry(prompt, **kwargs):
        label = kwargs.get("required_key")
        if label == "title":
            rec_prompts.append(prompt)
            return [{"title": f"Next Paper {len(rec_prompts)}", "reason": f"Reason {len(rec_prompts)}"}]
        if label == "message":
            insight_prompts.append(prompt)
            return [{"type": "perspective", "message": f"Insight {len(insight_prompts)}"}]
        return []

    async def fake_resolve(query_text):
        return {"title": query_text, "url": f"https://example.com/{query_text}", "year": 2024}

    monkeypatch.setattr(llm_client, "_llm_json_array_with_retry", fake_json_retry)
    monkeypatch.setattr(reference_linker, "resolve_reference", fake_resolve)

    # User prefers Japanese
    db.db_upsert_language_settings("testuser", "en", "auto", "ja")

    recs_ja = await knowledge_graph.get_reading_recommendations("testuser")
    insights_ja = await knowledge_graph.get_ai_insights("testuser")

    assert len(rec_prompts) == 1
    assert "Japanese (ja)" in rec_prompts[0]
    assert "in Korean" not in rec_prompts[0]
    assert "(없음)" not in rec_prompts[0] and "(알 수 없음)" not in rec_prompts[0]

    assert len(insight_prompts) == 1
    assert "Japanese (ja)" in insight_prompts[0]
    assert "in Korean" not in insight_prompts[0]
    assert "(없음)" not in insight_prompts[0] and "(알 수 없음)" not in insight_prompts[0]
    assert not _HANGUL_RE.search(insight_prompts[0])

    # Cached keys are language-scoped
    assert db.db_get_meta("reading_recommendations:testuser:ja") is not None
    assert db.db_get_meta("ai_insights:testuser:research:ja") is not None
    assert await knowledge_graph.get_cached_reading_recommendations("testuser") == recs_ja

    # Switching user target_language to zh-Hant uses distinct cache keys and calls LLM again
    db.db_upsert_language_settings("testuser", "en", "auto", "zh-Hant")
    assert await knowledge_graph.get_cached_reading_recommendations("testuser") is None

    recs_zht = await knowledge_graph.get_reading_recommendations("testuser")
    insights_zht = await knowledge_graph.get_ai_insights("testuser")

    assert len(rec_prompts) == 2
    assert "Traditional Chinese (zh-Hant)" in rec_prompts[1]
    assert "in Korean" not in rec_prompts[1]
    assert recs_zht != recs_ja

    assert len(insight_prompts) == 2
    assert "Traditional Chinese (zh-Hant)" in insight_prompts[1]
    assert "in Korean" not in insight_prompts[1]
    assert insights_zht != insights_ja

    assert db.db_get_meta("reading_recommendations:testuser:zh-Hant") is not None
    assert db.db_get_meta("ai_insights:testuser:research:zh-Hant") is not None


@pytest.mark.asyncio
async def test_knowledge_gaps_localized_by_ui_locale(isolated_dirs):
    import services.knowledge_graph as knowledge_graph

    db = isolated_dirs["db"]
    _create_research_doc(
        isolated_dirs,
        "doc-gap-loc-1",
        "Diffusion Models",
        metadata={"read": True, "read_at": "2026-01-01T00:00:00+00:00"},
    )
    _create_research_doc(isolated_dirs, "doc-gap-loc-2", "Score Matching")
    concept_id = db.db_upsert_concept("Diffusion", "diffusion", "method")
    db.db_link_paper_concept("doc-gap-loc-1", concept_id)
    db.db_link_paper_concept("doc-gap-loc-2", concept_id)

    messages_by_locale = {}
    for locale in ("ko", "en", "ja", "zh-Hans", "hi"):
        gaps = await knowledge_graph.get_knowledge_gaps("testuser", ui_locale=locale)
        concept_gap = next(g for g in gaps if g["type"] == "low_question_concept")
        paper_gap = next(g for g in gaps if g["type"] == "no_notes_paper")

        assert concept_gap["message_code"] == "low_question_concept"
        assert concept_gap["params"] == {"name": "Diffusion"}
        assert "Diffusion" in concept_gap["message"]

        assert paper_gap["message_code"] == "no_notes_paper"
        assert paper_gap["params"] == {"title": "Diffusion Models"}
        assert "Diffusion Models" in paper_gap["message"]

        messages_by_locale[locale] = (concept_gap["message"], paper_gap["message"])
        if locale != "ko":
            assert not _HANGUL_RE.search(concept_gap["message"])
            assert not _HANGUL_RE.search(paper_gap["message"])

    # Four distinct UI locales produce distinct localized strings; unsupported "hi" falls back to "en"
    assert len({messages_by_locale[loc] for loc in ("ko", "en", "ja", "zh-Hans")}) == 4
    assert messages_by_locale["hi"] == messages_by_locale["en"]

    # Omitted ui_locale resolves via user.ui_locale -> "en"
    db.db_upsert_language_settings("testuser", "ja", "auto", "hi")
    ja_from_settings = await knowledge_graph.get_knowledge_gaps("testuser")
    assert (
        next(g for g in ja_from_settings if g["type"] == "low_question_concept")["message"],
        next(g for g in ja_from_settings if g["type"] == "no_notes_paper")["message"],
    ) == messages_by_locale["ja"]


def test_whiteboard_auto_build_and_synthesis_support_ja_and_hi(test_client, isolated_dirs, monkeypatch):
    import routers.upload as upload_router
    import services.llm_client as llm_client

    db = isolated_dirs["db"]
    _create_research_doc(isolated_dirs, "wb-doc-1", "Attention Is All You Need", metadata={"categories": ["NLP"], "summary": "Transformer."})
    _create_research_doc(isolated_dirs, "wb-doc-2", "FlashAttention", metadata={"categories": ["Systems"], "summary": "IO-aware attention."})

    # 1. Auto-build prompt for language="ja" says "Japanese (ja)" and never "Korean"
    captured_auto: list[tuple[str, str]] = []

    async def fake_auto_stream(system_prompt, history_messages, **_kwargs):
        captured_auto.append((system_prompt, history_messages[-1]["content"]))
        raise RuntimeError("trigger deterministic fallback")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "stream_chat", fake_auto_stream)

    res_ja = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"doc_ids": ["wb-doc-1", "wb-doc-2"], "language": "ja"},
    )
    assert res_ja.status_code == 200
    assert "Japanese (ja)" in captured_auto[-1][0]
    assert "Korean" not in captured_auto[-1][0]
    assert not _HANGUL_RE.search(captured_auto[-1][0])
    assert not _HANGUL_RE.search(captured_auto[-1][1])

    cmds_ja = [e["command"] for e in _parse_sse_events(res_ja.text) if e.get("type") == "command"]
    ja_text = json.dumps(cmds_ja, ensure_ascii=False)
    assert not _HANGUL_RE.search(ja_text)
    assert "구역" not in ja_text
    assert "논문 비교 매트릭스" not in ja_text
    matrix_ja = next(c for c in cmds_ja if c["op"] == "add_matrix")
    assert "マトリクス" in matrix_ja["title"] or "比較" in matrix_ja["title"]

    # 2. Auto-build for language="hi": LLM prompt says "Hindi (hi)"; deterministic fallback uses English headings
    res_hi = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"doc_ids": ["wb-doc-1", "wb-doc-2"], "language": "hi"},
    )
    assert res_hi.status_code == 200
    assert "Hindi (hi)" in captured_auto[-1][0]
    assert "Korean" not in captured_auto[-1][0]
    assert not _HANGUL_RE.search(captured_auto[-1][0])

    cmds_hi = [e["command"] for e in _parse_sse_events(res_hi.text) if e.get("type") == "command"]
    hi_text = json.dumps(cmds_hi, ensure_ascii=False)
    assert not _HANGUL_RE.search(hi_text)
    assert "구역" not in hi_text
    assert "논문 비교 매트릭스" not in hi_text
    matrix_hi = next(c for c in cmds_hi if c["op"] == "add_matrix")
    assert matrix_hi["title"] == "Paper Comparison Matrix"

    # 3. Omitting language resolves from user settings (workspace scope) instead of defaulting to "ko"
    db.db_upsert_language_settings("testuser", "en", "auto", "ja")
    res_omitted = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"doc_ids": ["wb-doc-1", "wb-doc-2"]},
    )
    assert res_omitted.status_code == 200
    assert "Japanese (ja)" in captured_auto[-1][0]

    # 4. stream_whiteboard_synthesis with language="zh-Hans" instructs "Simplified Chinese (zh-Hans)"
    upload_router.sessions["wb-doc-1"] = {"pages": [{"page_num": 1, "text": "Self-attention text."}]}
    monkeypatch.setattr(upload_router, "ensure_session", lambda doc_id: doc_id in upload_router.sessions)

    captured_synth: list[tuple[str, str]] = []

    async def fake_synth_stream(system_prompt, history_messages, **_kwargs):
        captured_synth.append((system_prompt, history_messages[-1]["content"]))
        yield "## 综合笔记"

    monkeypatch.setattr(llm_client, "stream_chat", fake_synth_stream)

    res_synth = test_client.post(
        "/api/whiteboards/ai-synthesize",
        json={
            "prompt": "",
            "docs": [{"doc_id": "wb-doc-1", "pages": [1]}],
            "notes": [],
            "language": "zh-Hans",
        },
    )
    assert res_synth.status_code == 200
    assert "Simplified Chinese (zh-Hans)" in captured_synth[0][0]
    assert not _HANGUL_RE.search(captured_synth[0][0])
    assert not _HANGUL_RE.search(captured_synth[0][1])


def test_whiteboard_separates_board_content_language_from_ui_chrome_locale(test_client, isolated_dirs, monkeypatch):
    import routers.upload as upload_router
    import services.llm_client as llm_client

    db = isolated_dirs["db"]
    _create_research_doc(isolated_dirs, "wb-sep-1", "Attention Is All You Need", metadata={"categories": ["NLP"], "summary": "Transformer."})
    _create_research_doc(isolated_dirs, "wb-sep-2", "FlashAttention", metadata={"categories": ["NLP"], "summary": "IO-aware attention."})
    db.db_upsert_paper_edge("wb-sep-1", "wb-sep-2", "citation", {"label": ""})

    captured_auto: list[tuple[str, str]] = []

    async def fake_auto_stream(system_prompt, history_messages, **_kwargs):
        captured_auto.append((system_prompt, history_messages[-1]["content"]))
        raise RuntimeError("trigger deterministic fallback")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "stream_chat", fake_auto_stream)

    # (a) ui_locale="ko", target_language="hi" with omitted language:
    # LLM prompt targets Hindi (hi), board content commands fall back to English (zero Hangul),
    # while UI chrome (SSE stage/warning) remains in user's ui_locale ("ko").
    db.db_upsert_language_settings("testuser", "ko", "auto", "hi")
    res_hi_omitted = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"doc_ids": ["wb-sep-1", "wb-sep-2"]},
    )
    assert res_hi_omitted.status_code == 200
    assert "Hindi (hi)" in captured_auto[-1][0]
    assert not _HANGUL_RE.search(captured_auto[-1][0])
    assert not _HANGUL_RE.search(captured_auto[-1][1])

    events_hi = _parse_sse_events(res_hi_omitted.text)
    cmds_hi = [e["command"] for e in events_hi if e.get("type") == "command"]
    cmds_hi_text = json.dumps(cmds_hi, ensure_ascii=False)
    assert not _HANGUL_RE.search(cmds_hi_text)
    assert next(c for c in cmds_hi if c["op"] == "add_matrix")["title"] == "Paper Comparison Matrix"
    assert next(c for c in cmds_hi if c["op"] == "set_title")["title"].startswith("AI Research Board")

    # Seed mode with omitted language under ui_locale="ko", target_language="hi" also emits English board content (no Hangul)
    res_hi_seed = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "seed", "seed_doc_id": "wb-sep-1", "skeleton": True},
    )
    assert res_hi_seed.status_code == 200
    seed_cmds = [e["command"] for e in _parse_sse_events(res_hi_seed.text) if e.get("type") == "command"]
    assert not _HANGUL_RE.search(json.dumps(seed_cmds, ensure_ascii=False))
    assert next(c for c in seed_cmds if c["op"] == "create_zone")["title"] == "1. Anchor Paper"

    # (b) ui_locale="ja", target_language="en" with omitted language:
    # UI chrome (empty_selection 400, candidate cluster/seed labels, manual error, SSE stages) uses "ja",
    # while LLM synthesis & auto-build prompts target English (en).
    db.db_upsert_language_settings("testuser", "ja", "auto", "en")

    bad_synth = test_client.post(
        "/api/whiteboards/ai-synthesize",
        json={"prompt": "", "docs": [], "notes": []},
    )
    assert bad_synth.status_code == 400
    assert "統合ノート" in bad_synth.json()["detail"]

    bad_manual = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "manual", "doc_ids": []},
    )
    assert bad_manual.status_code == 400
    assert "ホワイトボード" in bad_manual.json()["detail"]

    cand_res = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "wb-sep-1"},
    )
    assert cand_res.status_code == 200
    cand_data = cand_res.json()
    assert any("件" in g["reason"] for g in cand_data["recommended_groups"])
    seed_rel = cand_data["seed_related"]["related_papers"]
    assert seed_rel and "基準論文が直接引用" in seed_rel[0]["reason"]

    upload_router.sessions["wb-sep-1"] = {"pages": [{"page_num": 1, "text": "Self-attention text."}]}
    monkeypatch.setattr(upload_router, "ensure_session", lambda doc_id: doc_id in upload_router.sessions)

    captured_synth: list[tuple[str, str]] = []

    async def fake_synth_stream(system_prompt, history_messages, **_kwargs):
        captured_synth.append((system_prompt, history_messages[-1]["content"]))
        yield "## Synthesis"

    monkeypatch.setattr(llm_client, "stream_chat", fake_synth_stream)
    ok_synth = test_client.post(
        "/api/whiteboards/ai-synthesize",
        json={"prompt": "", "docs": [{"doc_id": "wb-sep-1", "pages": [1]}], "notes": []},
    )
    assert ok_synth.status_code == 200
    assert "English (en)" in captured_synth[0][0]
    assert "Synthesize the selected papers" in captured_synth[0][1]

    monkeypatch.setattr(llm_client, "stream_chat", fake_auto_stream)
    res_en_auto = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"doc_ids": ["wb-sep-1", "wb-sep-2"]},
    )
    assert res_en_auto.status_code == 200
    assert "English (en)" in captured_auto[-1][0]
    events_en = _parse_sse_events(res_en_auto.text)
    stage_msgs = [e["message"] for e in events_en if e.get("type") == "stage"]
    assert stage_msgs and all("論文" in msg for msg in stage_msgs)
    cmds_en = [e["command"] for e in events_en if e.get("type") == "command"]
    assert next(c for c in cmds_en if c["op"] == "add_matrix")["title"] == "Paper Comparison Matrix"


def test_whiteboard_explicit_language_never_overrides_user_ui_locale(test_client, isolated_dirs, monkeypatch):
    import services.llm_client as llm_client
    from services.whiteboard_ai_builder import get_auto_build_candidates

    db = isolated_dirs["db"]
    _create_research_doc(isolated_dirs, "wb-exp-1", "Attention Is All You Need", metadata={"categories": ["NLP"], "summary": "Transformer."})
    _create_research_doc(isolated_dirs, "wb-exp-2", "FlashAttention", metadata={"categories": ["NLP"], "summary": "IO-aware attention."})
    db.db_upsert_paper_edge("wb-exp-1", "wb-exp-2", "citation", {"label": ""})

    captured_auto: list[str] = []

    async def fake_auto_stream(system_prompt, history_messages, **_kwargs):
        captured_auto.append(system_prompt)
        raise RuntimeError("trigger deterministic fallback")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "stream_chat", fake_auto_stream)

    # (a) ui_locale="en" + explicit body.language="ko":
    # UI chrome (400 errors, candidate reasons, SSE stages) stays English (zero Hangul),
    # while LLM prompt and deterministic board content follow explicit content language="ko".
    db.db_upsert_language_settings("testuser", "en", "auto", "ko")

    bad_synth = test_client.post(
        "/api/whiteboards/ai-synthesize",
        json={"prompt": "", "docs": [], "notes": [], "language": "ko"},
    )
    assert bad_synth.status_code == 400
    assert not _HANGUL_RE.search(bad_synth.json()["detail"])

    bad_manual = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"scope": "manual", "doc_ids": [], "language": "ko"},
    )
    assert bad_manual.status_code == 400
    assert not _HANGUL_RE.search(bad_manual.json()["detail"])

    cand_res = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "wb-exp-1", "language": "ko"},
    )
    assert cand_res.status_code == 200
    cand_data = cand_res.json()
    assert not _HANGUL_RE.search(json.dumps(cand_data["recommended_groups"], ensure_ascii=False))
    assert not _HANGUL_RE.search(json.dumps(cand_data["seed_related"], ensure_ascii=False))

    # Direct service call with ui_locale=None and language="ko" also respects user.ui_locale="en"
    direct_cand = get_auto_build_candidates("testuser", seed_doc_id="wb-exp-1", language="ko")
    assert not _HANGUL_RE.search(json.dumps(direct_cand["recommended_groups"], ensure_ascii=False))
    assert not _HANGUL_RE.search(json.dumps(direct_cand["seed_related"], ensure_ascii=False))

    res_ko = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"doc_ids": ["wb-exp-1", "wb-exp-2"], "language": "ko"},
    )
    assert res_ko.status_code == 200
    assert "Korean (ko)" in captured_auto[-1]
    events_ko = _parse_sse_events(res_ko.text)
    stage_msgs_en = [e["message"] for e in events_ko if e.get("type") == "stage"]
    assert stage_msgs_en and all(not _HANGUL_RE.search(msg) for msg in stage_msgs_en)
    cmds_ko = [e["command"] for e in events_ko if e.get("type") == "command"]
    assert next(c for c in cmds_ko if c["op"] == "add_matrix")["title"] == "논문 비교 매트릭스"

    # (b) ui_locale="ja" + explicit body.language="en":
    # UI chrome stays Japanese while LLM prompt and board prose target English (en).
    db.db_upsert_language_settings("testuser", "ja", "auto", "en")

    bad_synth_ja = test_client.post(
        "/api/whiteboards/ai-synthesize",
        json={"prompt": "", "docs": [], "notes": [], "language": "en"},
    )
    assert bad_synth_ja.status_code == 400
    assert "統合ノート" in bad_synth_ja.json()["detail"]

    cand_ja = test_client.post(
        "/api/whiteboards/ai-auto-build/candidates",
        json={"seed_doc_id": "wb-exp-1", "language": "en"},
    )
    assert cand_ja.status_code == 200
    assert any("件" in g["reason"] for g in cand_ja.json()["recommended_groups"])

    res_en = test_client.post(
        "/api/whiteboards/ai-auto-build",
        json={"doc_ids": ["wb-exp-1", "wb-exp-2"], "language": "en"},
    )
    assert res_en.status_code == 200
    assert "English (en)" in captured_auto[-1]
    events_en2 = _parse_sse_events(res_en.text)
    stage_msgs_ja = [e["message"] for e in events_en2 if e.get("type") == "stage"]
    assert stage_msgs_ja and all("論文" in msg for msg in stage_msgs_ja)
    cmds_en2 = [e["command"] for e in events_en2 if e.get("type") == "command"]
    assert next(c for c in cmds_en2 if c["op"] == "add_matrix")["title"] == "Paper Comparison Matrix"


@pytest.mark.asyncio
async def test_document_overview_has_no_korean_prefixes_for_non_ko(monkeypatch):
    import services.primer as primer

    sample_json = json.dumps({
        "purpose": "Guide operators through initial installation.",
        "audience": "Site reliability engineers",
        "structure": ["Prerequisites", "Installation"],
        "key_points": ["Verify permissions first"],
        "prerequisites": ["Admin access"],
        "warnings": ["Back up configuration files"],
        "metrics": ["Startup takes under 30 seconds"],
        "glossary": [{"term": "bootstrap", "definition": "Initial setup"}],
    })

    for lang in ("ja", "en", "hi", "zh-Hans"):
        parsed = primer._parse_document_overview(sample_json, target_lang=lang)
        combined = "\n".join([parsed["hook"], *parsed["checklist"]])
        assert "예상 독자:" not in combined
        assert "주의:" not in combined
        assert "핵심 지표·결론:" not in combined
        assert not _HANGUL_RE.search(combined)

    parsed_ko = primer._parse_document_overview(sample_json, target_lang="ko")
    assert "예상 독자:" in parsed_ko["hook"]
    assert any(item.startswith("주의:") for item in parsed_ko["checklist"])
    assert any(item.startswith("핵심 지표·결론:") for item in parsed_ko["checklist"])

    async def fake_stream(kind, *args, **kwargs):
        yield sample_json

    monkeypatch.setattr(primer, "stream_page_insight", fake_stream)
    monkeypatch.setattr(primer, "save_page_insight", lambda *args, **kwargs: None)

    for lang in ("ja", "en", "hi", "zh-Hans"):
        overview = await primer.generate_document_overview(
            "manual-1",
            [{"page_num": 1, "text": "Install the package after verifying prerequisites."}],
            {"title": "Setup Guide"},
            "manual",
            target_lang=lang,
            session_id="manual-1",
        )
        assert overview["questions"]
        for question in overview["questions"]:
            assert "을 문서 근거와 함께 설명해 주세요." not in question
            assert not _HANGUL_RE.search(question)
