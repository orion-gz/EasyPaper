"""Tests for cross-lingual document RAG: tokenization, page refs, translation back-mapping, and query expansion."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest

import routers.chat as chat_module
import services.context_retrieval as cr
import services.llm_client as llm_client
import services.processing_policy as processing_policy
from services.document_policy import translation_cache_suffix


@pytest.fixture(autouse=True)
def _cleanup_sessions():
    yield
    for key in list(chat_module.sessions.keys()):
        if key.startswith("xrag-"):
            del chat_module.sessions[key]


def _three_page_english_pages() -> list[dict]:
    return [
        {"page_num": 1, "text": "# Introduction\n\nThis paper presents a neural sequence architecture."},
        {"page_num": 2, "text": "# Experiments\n\nWe evaluate benchmark accuracy across datasets."},
        {
            "page_num": 3,
            "text": "# Attention\n\nWe compute scaled dot-product attention using queries, keys, values, and softmax normalization.",
        },
    ]


def test_tokenize_multilingual_cjk_bigrams_and_devanagari():
    assert cr.tokenize_multilingual("注意力机制") == ["注意", "意力", "力机", "机制"]
    assert cr.tokenize_multilingual("アテンション機構") == [
        "アテ", "テン", "ンシ", "ショ", "ョン", "ン機", "機構",
    ]
    assert cr.tokenize_multilingual("ध्यान तंत्र") == ["ध्यान", "तंत्र"]
    assert cr.tokenize_multilingual("Attention") == ["attention"]
    # Indic combining marks (Mn/Mc) remain attached to base letters in spaced scripts.
    assert cr.tokenize_multilingual("हिन्दी और বাংলা भाषा") == ["हिन्दी", "और", "বাংলা", "भाषा"]
    # Thai contiguous runs produce overlapping 2-grams without crashing.
    thai_tokens = cr.tokenize_multilingual("สวัสดี")
    assert len(thai_tokens) >= 2 and all(len(tok) == 2 for tok in thai_tokens)


def test_multilingual_page_references():
    assert cr._requested_pages("请解释第3页", 10) == {3}
    assert cr._requested_pages("5页写了什么", 10) == {5}
    assert cr._requested_pages("4ページを説明してください", 10) == {4}
    assert cr._requested_pages("第2-4ページの内容", 10) == {2, 3, 4}
    assert cr._requested_pages("पृष्ठ 7 देखें", 10) == {7}
    assert cr._requested_pages("पेज 8 बताइए", 10) == {8}
    assert cr._requested_pages("See page 2 and pp. 5-6 or 페이지 9", 10) == {2, 5, 6, 9}
    assert cr._requested_pages("Explain step 3 carefully", 10) == set()


def test_dual_source_cached_translation_maps_back_to_english_evidence(isolated_dirs):
    db = isolated_dirs["db"]
    pages = _three_page_english_pages()
    doc_id = "xrag-dual"
    db.db_save_document(
        doc_id, "testuser", "attention.pdf", "/x/attention.pdf", 3, {"title": "Attention"},
        detected_source_language="en", preferred_target_language="ja",
    )
    ja_suffix = translation_cache_suffix(
        "research", "research_paper", "ja", "academic", False, True, False, source_lang="en",
    )
    db.db_save_translation(
        doc_id, 1,
        json.dumps({"translation": "これは導入部分です。", "sentences": [], "warnings": []}, ensure_ascii=False),
        suffix=ja_suffix,
    )
    db.db_save_translation(
        doc_id, 3,
        json.dumps({"translation": "スケール内積アテンションを計算する。", "sentences": [], "warnings": []}, ensure_ascii=False),
        suffix=ja_suffix,
    )
    # Different target language row and malformed JSON must not pollute or crash lookup.
    ko_suffix = translation_cache_suffix(
        "research", "research_paper", "ko", "academic", False, True, False, source_lang="en",
    )
    db.db_save_translation(doc_id, 2, "실험 결과 페이지", suffix=ko_suffix)
    db.db_save_translation(doc_id, 2, "{malformed-json", suffix=ja_suffix)

    result = cr.retrieve_context(doc_id, pages, "内積アテンション", target_lang="ja")
    assert 3 in result.evidence_pages
    assert "translated-page" in result.strategy
    page3_quotes = [item["quote"] for item in result.evidence if item["page_num"] == 3]
    assert page3_quotes
    assert any("scaled dot-product attention" in q for q in page3_quotes)
    assert all("スケール内積アテンション" not in q for q in page3_quotes)
    assert all(item["evidence_id"].startswith("ev_") for item in result.evidence)

    # Also verify plain-text legacy translation rows and non-dict JSON guard.
    doc_plain = "xrag-plain"
    db.db_save_document(
        doc_plain, "testuser", "plain.pdf", "/x/plain.pdf", 3, {"title": "Plain"},
        detected_source_language="en", preferred_target_language="ja",
    )
    plain_suffix = translation_cache_suffix(
        "research", "research_paper", "ja", "academic", False, True, False,
    )
    db.db_save_translation(doc_plain, 2, "[1, 2, 3]", suffix=plain_suffix)
    db.db_save_translation(doc_plain, 3, "スケール内積アテンション", suffix=plain_suffix)
    plain_res = cr.retrieve_context(doc_plain, pages, "内積アテンション", target_lang="ja")
    assert 3 in plain_res.evidence_pages
    assert "translated-page" in plain_res.strategy
    assert any(
        "scaled dot-product attention" in item["quote"]
        for item in plain_res.evidence if item["page_num"] == 3
    )


def test_query_expansion_runs_when_sparse_and_cross_lingual(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    pages = _three_page_english_pages()
    doc_id = "xrag-expand"
    db.db_save_document(
        doc_id, "testuser", "expand.pdf", "/x/expand.pdf", 3, {"title": "Expand"},
        detected_source_language="en", preferred_target_language="ja",
    )
    doc = db.db_get_document(doc_id)

    initial = cr.retrieve_context(doc_id, pages, "内積アテンション", current_page=1, doc=doc)
    assert initial.retrieval_count < 2
    assert 3 not in initial.evidence_pages

    expansion_calls = []

    async def fake_llm_stream(system_prompt, history_messages, session_id=None, effort_override=None, **_kw):
        expansion_calls.append({
            "session_id": session_id,
            "effort_override": effort_override,
            "prompt": history_messages[-1]["content"],
        })
        yield "attention, scaling, softmax"

    monkeypatch.setattr(llm_client, "stream_chat", fake_llm_stream)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    monkeypatch.setattr("config.get_chat_model", lambda: "gpt-4o")

    keywords = asyncio.run(cr.expand_query_keywords("内積アテンション", "en", doc=doc, session_id=doc_id))
    assert keywords == ["attention", "scaling", "softmax"]
    assert len(expansion_calls) == 1
    assert llm_client.is_ephemeral_session(expansion_calls[0]["session_id"])
    assert expansion_calls[0]["effort_override"] == "low"
    assert "English" in expansion_calls[0]["prompt"]

    expanded_result = cr.retrieve_context(
        doc_id, pages, "内積アテンション", current_page=1, doc=doc, extra_query_terms=keywords,
    )
    assert 3 in expanded_result.evidence_pages
    assert "query-expansion" in expanded_result.strategy
    assert any(
        "scaled dot-product attention" in item["quote"]
        for item in expanded_result.evidence if item["page_num"] == 3
    )

    # End-to-end chat_stream wiring: triggers expand_query_keywords and delivers English page-3 evidence.
    chat_module.sessions[doc_id] = {
        "pdf_path": "/x/expand.pdf",
        "filename": "expand.pdf",
        "pages": pages,
        "total_pages": 3,
        "metadata": {"title": "Expand"},
        "username": "testuser",
        "document_mode": "research",
        "document_type": "research_paper",
        "detected_source_language": "en",
        "preferred_target_language": "ja",
        "processing_policy": "inherit",
        "content_revision": 1,
    }
    captured_evidence = []

    async def fake_chat_stream(system_prompt, history_messages, turn_evidence=(), **_kw):
        captured_evidence.extend(turn_evidence)
        p3 = next(item for item in turn_evidence if item["page_num"] == 3)
        yield f"スケーリングされた内積アテンションです [E:{p3['evidence_id']}]."

    monkeypatch.setattr(chat_module, "stream_chat", fake_chat_stream)
    expansion_calls.clear()
    res = test_client.post(
        "/api/chat/stream",
        json={
            "session_id": doc_id,
            "messages": [{"role": "user", "content": "内積アテンションとは何ですか"}],
            "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
        },
    )
    assert res.status_code == 200
    assert len(expansion_calls) == 1
    assert any(item["page_num"] == 3 and "scaled dot-product attention" in item["quote"] for item in captured_evidence)


def test_query_expansion_blocked_for_local_only_with_external_provider(test_client, isolated_dirs, monkeypatch):
    called = []

    async def forbidden_stream(*_a, **_kw):
        called.append(True)
        yield "attention, scaling, softmax"

    monkeypatch.setattr(llm_client, "stream_chat", forbidden_stream)
    monkeypatch.setattr(processing_policy, "provider_is_local", lambda *_a, **_kw: False)
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")

    doc = {"processing_policy": "local_only", "detected_source_language": "en"}
    keywords = asyncio.run(cr.expand_query_keywords("内積アテンション", "en", doc=doc, session_id="xrag-local"))
    assert keywords == []
    assert called == []

    # Also verify chat_stream skips expansion when local_only uses ollama without an active local model.
    doc_id = "xrag-local-ollama"
    isolated_dirs["db"].db_save_document(
        doc_id, "testuser", "local.pdf", "/x/local.pdf", 3, {"title": "Local"},
        detected_source_language="en", processing_policy="local_only",
    )
    chat_module.sessions[doc_id] = {
        "pdf_path": "/x/local.pdf",
        "filename": "local.pdf",
        "pages": _three_page_english_pages(),
        "total_pages": 3,
        "metadata": {"title": "Local"},
        "username": "testuser",
        "document_mode": "research",
        "document_type": "research_paper",
        "detected_source_language": "en",
        "processing_policy": "local_only",
        "content_revision": 1,
    }
    monkeypatch.setattr(processing_policy, "provider_is_local", lambda *_a, **_kw: True)
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "")

    async def fake_chat_stream(system_prompt, history_messages, turn_evidence=(), **_kw):
        eid = turn_evidence[0]["evidence_id"]
        yield f"Answer [E:{eid}]."

    monkeypatch.setattr(chat_module, "stream_chat", fake_chat_stream)
    res = test_client.post(
        "/api/chat/stream",
        json={
            "session_id": doc_id,
            "messages": [{"role": "user", "content": "内積アテンションとは何ですか"}],
            "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
        },
    )
    assert res.status_code == 200
    assert called == []


def test_cjk_pdf_retrieval_and_revision_isolation(isolated_dirs):
    db = isolated_dirs["db"]
    zh_pages = [
        {"page_num": 1, "text": "# 简介\n\nTransformer 模型背景介绍。"},
        {"page_num": 2, "text": "# 实验\n\n基准数据集评测。"},
        {"page_num": 3, "text": "# 核心方法\n\n本文提出多头注意力机制与缩放点积。"},
    ]
    doc_id = "xrag-zh"
    db.db_save_document(
        doc_id, "testuser", "zh.pdf", "/x/zh.pdf", 3, {"title": "ZH"},
        detected_source_language="zh-Hans",
    )
    # Mixed English + Chinese query must still rank page 3 ahead of page 1.
    res = cr.retrieve_context(doc_id, zh_pages, "Transformer 注意力机制")
    assert 3 in res.evidence_pages
    assert res.evidence[0]["page_num"] == 3

    # Stale content_revision translations must not match newer content_revision queries.
    en_pages = _three_page_english_pages()
    rev_doc = "xrag-rev"
    db.db_save_document(
        rev_doc, "testuser", "rev.pdf", "/x/rev.pdf", 3, {"title": "Rev"},
        detected_source_language="en", preferred_target_language="ja",
    )
    ja_suffix = translation_cache_suffix("research", "research_paper", "ja", "academic", False, True, False)
    db.db_save_translation(rev_doc, 3, "スケール内積アテンション", suffix=ja_suffix, content_revision=1)
    stale_res = cr.retrieve_context(rev_doc, en_pages, "内積アテンション", content_revision=2, target_lang="ja")
    assert "translated-page" not in stale_res.strategy


def test_query_expansion_parsing_limits_and_error_resilience(monkeypatch):
    monkeypatch.setattr("config.get_chat_provider", lambda: "openai")
    doc = {"processing_policy": "inherit"}

    # Undetermined / special source language returns [] without calling stream_chat.
    called = []

    async def boom_or_list(*_a, **_kw):
        called.append(True)
        yield "Keywords: 1. alpha\n2. beta\n3. alpha\n4. gamma\n5. delta\n6. epsilon\n7. zeta\n8. eta\n9. theta\n10. iota"

    monkeypatch.setattr(llm_client, "stream_chat", boom_or_list)
    assert asyncio.run(cr.expand_query_keywords("注意", "und", doc=doc)) == []
    assert called == []

    # Capped at 8 deduplicated keywords, stripping prefixes/numbers.
    parsed = asyncio.run(cr.expand_query_keywords("注意", "en", doc=doc))
    assert parsed == ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"]

    # Errors/timeouts degrade gracefully to [].
    async def error_stream(*_a, **_kw):
        raise RuntimeError("transient error")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "stream_chat", error_stream)
    assert asyncio.run(cr.expand_query_keywords("注意", "en", doc=doc)) == []


def test_local_only_allows_expansion_when_local_ollama_active(test_client, isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    doc_id = "xrag-local-active"
    db.db_save_document(
        doc_id, "testuser", "local_ok.pdf", "/x/local_ok.pdf", 3, {"title": "Local OK"},
        detected_source_language="en", processing_policy="local_only",
    )
    chat_module.sessions[doc_id] = {
        "pdf_path": "/x/local_ok.pdf",
        "filename": "local_ok.pdf",
        "pages": _three_page_english_pages(),
        "total_pages": 3,
        "metadata": {"title": "Local OK"},
        "username": "testuser",
        "document_mode": "research",
        "document_type": "research_paper",
        "detected_source_language": "en",
        "processing_policy": "local_only",
        "content_revision": 1,
    }
    monkeypatch.setattr(processing_policy, "provider_is_local", lambda *_a, **_kw: True)
    monkeypatch.setattr("config.get_chat_provider", lambda: "ollama")
    monkeypatch.setattr("config.get_chat_model", lambda: "llama3")

    expansion_calls = []

    async def fake_local_expand(*_a, **_kw):
        expansion_calls.append(True)
        yield "scaled dot-product, attention, softmax"

    monkeypatch.setattr(llm_client, "stream_chat", fake_local_expand)
    captured_evidence = []

    async def fake_chat_stream(system_prompt, history_messages, turn_evidence=(), **_kw):
        captured_evidence.extend(turn_evidence)
        p3 = next(item for item in turn_evidence if item["page_num"] == 3)
        yield f"Local answer [E:{p3['evidence_id']}]."

    monkeypatch.setattr(chat_module, "stream_chat", fake_chat_stream)
    res = test_client.post(
        "/api/chat/stream",
        json={
            "session_id": doc_id,
            "messages": [{"role": "user", "content": "内積アテンションとは何ですか"}],
            "screen_context": {"mode": "viewer", "page_num": 1, "include_visual": False},
        },
    )
    assert res.status_code == 200
    assert len(expansion_calls) == 1
    assert any(item["page_num"] == 3 and "scaled dot-product attention" in item["quote"] for item in captured_evidence)
