"""Library-wide passage search: the command palette and questions asked of the whole library."""

import json

import pytest

import config
import routers.chat as chat_module
from services import library_passages as passages
from services.context_retrieval import index_document_chunks
from tests.test_grounded_screen_context import _events


def _doc(dirs, doc_id, title, pages=(), *, user="testuser", mode="research", lang="en"):
    dirs["db"].db_save_document(doc_id, user, f"{doc_id}.pdf", f"/x/{doc_id}.pdf", max(1, len(pages)),
                                {"title": title}, document_mode=mode)
    dirs["db"].db_update_detected_source_language(doc_id, lang, 1.0)
    if pages:
        index_document_chunks(doc_id, [{"page_num": n, "text": text} for n, text in enumerate(pages, 1)])


def _translate(dirs, doc_id, page, text, src=""):
    dirs["db"].db_save_translation(doc_id, page, json.dumps(
        {"translation": text, "sentences": [{"src": src, "tgt": text}]}, ensure_ascii=False), "ko_academic")


def _passages(client, q, mode="research"):
    rows = client.get("/api/library/command-search", params={"q": q, "document_mode": mode}).json()["results"]
    return [row for row in rows if row["kind"] == "passage"]


def test_palette_finds_the_page_and_the_words_around_it(test_client, isolated_dirs):
    _doc(isolated_dirs, "p1", "Sparse Models", ["Intro only.", "We drop the learning\nrate warmup because it hurts recall."])
    _doc(isolated_dirs, "p2", "Other", ["The learning signal is weak."])
    hits = _passages(test_client, "learning rate")
    assert [(h["doc_id"], h["page"], h["title"]) for h in hits] == [("p1", 2, "Sparse Models")]
    assert "learning rate warmup" in hits[0]["text"] and "learning rate" in hits[0]["quote"]


def test_palette_keeps_to_the_users_own_live_documents_of_the_mode(test_client, isolated_dirs):
    text = ["quantized gradients"]
    _doc(isolated_dirs, "mine", "Mine", text)
    _doc(isolated_dirs, "other", "Other", text, user="someone")
    _doc(isolated_dirs, "general", "General", text, mode="general")
    _doc(isolated_dirs, "gone", "Gone", text)
    isolated_dirs["db"].db_soft_delete_document("gone")
    assert [h["doc_id"] for h in _passages(test_client, "quantized")] == ["mine"]


@pytest.mark.parametrize("text, query", [
    ("本研究では注意機構を用いる。", "注意機構"), ("我们使用注意力机制进行翻译。", "注意力机制"),
    ("어텐션 메커니즘을 제안한다.", "메커니즘"),
])
def test_palette_finds_words_inside_cjk_text(test_client, isolated_dirs, text, query):
    _doc(isolated_dirs, "p1", "Paper", [text])
    assert [h["page"] for h in _passages(test_client, query)] == [1]
    assert [d["id"] for d in isolated_dirs["library"].search_documents("testuser", query)] == ["p1"]


def test_palette_finds_translations_but_not_the_stored_json_keys(test_client, isolated_dirs):
    _doc(isolated_dirs, "p1", "Paper", ["We propose attention."])
    _translate(isolated_dirs, "p1", 1, "우리는 어텐션을 제안한다.", src="We propose attention.")
    assert [(h["page"], h["text"]) for h in _passages(test_client, "어텐션")] == [(1, "우리는 어텐션을 제안한다.")]
    assert _passages(test_client, "sentences") == []
    assert len(_passages(test_client, "attention")) == 1  # the original page, once


@pytest.mark.parametrize("query", ["%", "__", '"', "a", "* OR", "NEAR(", "{content}"])
def test_palette_survives_query_syntax(test_client, isolated_dirs, query):
    _doc(isolated_dirs, "p1", "Paper", ["Plain text."])
    assert _passages(test_client, query) == []


def test_other_users_matches_do_not_crowd_out_a_document(isolated_dirs):
    """The 200-document cap used to apply before the owner filter."""
    for i in range(205):
        _doc(isolated_dirs, f"o{i}", "Other", ["crowded topic"], user="someone")
    _doc(isolated_dirs, "zz", "Mine", ["crowded topic"])
    assert [d["id"] for d in isolated_dirs["library"].search_documents("testuser", "crowded")] == ["zz"]


def test_documents_without_an_index_are_caught_up_from_cached_pages(test_client, isolated_dirs, monkeypatch):
    import services.cache as cache
    monkeypatch.setattr(passages, "_unindexable", set())
    _doc(isolated_dirs, "synced", "Synced")
    _doc(isolated_dirs, "uncached", "Uncached")
    monkeypatch.setattr(cache, "get_cached_pages", lambda doc_id, *_a: (
        [{"page_num": 1, "text": "arrived by sync"}] if doc_id == "synced" else None))
    assert _passages(test_client, "arrived") == []
    test_client.get("/api/library/command-search")  # opening the palette
    assert [h["doc_id"] for h in _passages(test_client, "arrived")] == ["synced"]
    assert passages.index_missing_documents("testuser") == 0


def test_question_terms_drop_request_words():
    assert passages.question_terms("내 문서를 주제별로 정리해줘") == []
    assert passages.question_terms("Group my documents by topic") == []
    assert passages.question_terms("LoRA는 GPT4와 어떻게 달라?")[:2] == ["lora", "gpt4"]
    assert passages.question_terms("다음에 읽을 논문과 먼저 읽어야 할 논문을 추천해줘") == []
    assert passages.question_terms("Suggest what to read next and what to read first") == []
    assert {"bert", "어텐션"} <= set(passages.question_terms("BERT의 어텐션은 어떤 논문에서 봤지?"))


def test_retrieval_spreads_over_documents_and_reaches_pages_through_translations(isolated_dirs):
    _doc(isolated_dirs, "p1", "Long", [f"dropout regularization variant {i}" for i in range(9)])
    _doc(isolated_dirs, "p2", "Short", ["nothing here", "dropout once"])
    _doc(isolated_dirs, "p3", "Translated", ["unrelated", "Weights are tied."])
    _translate(isolated_dirs, "p3", 2, "가중치를 공유한다.")
    found = passages.retrieve_library_passages("testuser", "research", ["dropout"])
    assert {i["doc_id"] for i in found} == {"p1", "p2"} and sum(i["doc_id"] == "p1" for i in found) == 3
    [item] = passages.retrieve_library_passages("testuser", "research", passages.question_terms("가중치는 어디서 공유하지?"))
    assert (item["doc_id"], item["page_num"], item["quote"], item["section"]) == ("p3", 2, "Weights are tied.", "Translated")
    assert passages.retrieve_library_passages("testuser", "research", ["dropout"], doc_ids=["p2"])[0]["doc_id"] == "p2"


def _ask(client, question, **body):
    return _events(client.post("/api/chat/page/stream", json={
        "kind": "library", "mode": "research", "messages": [{"role": "user", "content": question}], **body}))


def _answer_with(monkeypatch, make_tokens):
    seen = {}

    async def fake(system_prompt, history_messages, turn_header="", turn_evidence=(), **_kw):
        seen.update(header=turn_header, evidence=list(turn_evidence))
        for token in make_tokens(seen["evidence"]):
            yield token

    monkeypatch.setattr(chat_module, "stream_chat", fake)
    monkeypatch.setattr(config, "get_chat_provider", lambda: "openai")
    return seen


def test_library_answer_links_each_claim_to_its_document_and_page(test_client, isolated_dirs, monkeypatch):
    _doc(isolated_dirs, "p1", "Sparse Models", ["Intro.", "Warmup hurts recall in sparse models."])

    def tokens(evidence):
        label = f"[E:{evidence[0]['evidence_id']}]"
        # split inside the label, after leading blank space, with one label nobody supplied
        return ["\n", "**[Paper: Sparse Models]** 😀 says so ", label[:1], label[1:9], label[9:], ". Else [E:made_up] [1]"]

    seen = _answer_with(monkeypatch, tokens)
    events = _ask(test_client, "Does warmup hurt recall?", new_conversation=True)
    text = "".join(p["delta"] for n, p in events if n == "answer")
    assert text == "**[Paper: Sparse Models]** 😀 says so [p.2]. Else [unverified citation removed] [1]"
    payloads = dict(events)
    [item] = payloads["evidence"]["items"]
    assert (item["doc_id"], item["page_num"], item["quote"]) == ("p1", 2, "Warmup hurts recall in sparse models.")
    [(offset, label)] = payloads["verification"]["citation_links"].items()
    assert text[int(offset):].startswith("[p.2]") and label == item["evidence_id"]
    assert payloads["verification"]["risks"] == ["invalid_evidence_id"]
    assert passages.PASSAGE_RULE in seen["header"]

    saved = test_client.get(f"/api/conversations/{events[0][1]['id']}/messages").json()["messages"][-1]
    assert saved["content"] == text and saved["evidence"][0]["doc_id"] == "p1"
    assert saved["verification"]["citation_links"] == {str(offset): label}


def test_local_only_text_never_reaches_an_external_provider(test_client, isolated_dirs, monkeypatch):
    _doc(isolated_dirs, "p1", "Secret", ["The warmup recipe is secret."])
    isolated_dirs["db"].db_update_processing_policy("p1", "local_only")
    seen = _answer_with(monkeypatch, lambda _e: ["No."])
    events = _ask(test_client, "What is the warmup recipe?", new_conversation=True)
    assert seen["evidence"] == [] and "secret" not in seen["header"].lower()
    assert not {"evidence", "verification"} & {n for n, _ in events}


def test_the_selection_limits_which_text_is_read(test_client, isolated_dirs, monkeypatch):
    for doc_id in ("p1", "p2"):
        _doc(isolated_dirs, doc_id, doc_id, ["warmup schedule"])
    seen = _answer_with(monkeypatch, lambda _e: ["ok"])
    _ask(test_client, "warmup schedule?", new_conversation=True, selected_doc_ids=["p2"], visible_doc_ids=["p1", "p2"])
    assert [i["doc_id"] for i in seen["evidence"]] == ["p2"]
    _ask(test_client, "warmup schedule?", new_conversation=True, kind="notes")
    assert seen["evidence"] == []


def test_a_korean_question_searches_english_papers_by_translated_keywords(test_client, isolated_dirs, monkeypatch):
    import services.context_retrieval as retrieval
    _doc(isolated_dirs, "p1", "Sparse Models", ["Learning rate warmup hurts recall."])
    calls, reply = [], ["learning rate warmup"]

    async def expand(question, language, **kwargs):
        calls.append(language)
        return list(reply)

    monkeypatch.setattr(retrieval, "expand_query_keywords", expand)
    seen = _answer_with(monkeypatch, lambda _e: ["ok"])
    _ask(test_client, "학습률 예열은 어떤 논문에서 다뤘지?", new_conversation=True)
    assert calls == ["en"] and [i["doc_id"] for i in seen["evidence"]] == ["p1"]
    _ask(test_client, "learning rate warmup 다룬 논문?", new_conversation=True)
    _ask(test_client, "다음에 읽을 논문을 추천해줘", new_conversation=True)
    assert calls == ["en"]  # English terms are there already; a request for advice has no topic
    reply[:] = ["NONE"]
    _ask(test_client, "학습률 폴더로 묶어줘", new_conversation=True)
    assert calls == ["en", "en"] and seen["evidence"] == []


def test_a_resumed_cli_session_may_cite_an_earlier_turn(test_client, isolated_dirs, monkeypatch):
    import services.llm_client as llm
    _doc(isolated_dirs, "p1", "Sparse Models", ["Warmup hurts recall."])
    [item] = passages.retrieve_library_passages("testuser", "research", ["warmup"])
    monkeypatch.setattr(llm, "get_sent_evidence", lambda *_a: {item["evidence_id"]: 1})
    _answer_with(monkeypatch, lambda _e: [f"As said [E:{item['evidence_id']}]"])
    events = dict(_ask(test_client, "Tell me more", new_conversation=True))
    assert events["evidence"]["items"][0]["doc_id"] == "p1" and events["verification"]["risks"] == []


def test_a_failing_search_still_answers(test_client, isolated_dirs, monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("boom")
    monkeypatch.setattr(passages, "retrieve_library_passages", boom)
    _answer_with(monkeypatch, lambda _e: ["Answer"])
    events = _ask(test_client, "warmup schedule?", new_conversation=True)
    assert events[-1][0] == "done" and "error" not in dict(events)


def test_an_answer_the_model_starts_again_keeps_only_its_own_citations():
    import asyncio
    from services.library_passages import CitedAnswer
    from services.llm_client import AnswerRestart
    evidence = [{"evidence_id": f"ev_{digit * 20}", "page_num": page, "quote": "q", "doc_id": "d"}
                for digit, page in (("a", 1), ("b", 2))]

    async def tokens():
        for token in [f"Old [E:ev_{'a' * 20}] and [E:ev_", AnswerRestart(" New"), f" claim [E:ev_{'b' * 20}]."]:
            yield token

    async def run():
        answer, shown = CitedAnswer(evidence, None), ""
        async for token in answer.stream(tokens()):
            shown = token if isinstance(token, AnswerRestart) else shown + token
        return shown, answer.result()

    shown, (cited, verification) = asyncio.run(run())
    assert shown == "New claim [p.2]."
    assert [item["page_num"] for item in cited] == [2] and verification["risks"] == []
