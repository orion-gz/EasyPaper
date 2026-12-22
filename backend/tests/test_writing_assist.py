"""Writing assistant: evidence search, citation checks and related-work drafts."""
import json

import pytest

import services.llm_client as llm_client
import services.processing_policy as processing_policy
from services import writing_assist as wa
from tests.test_chat_compare import _sse_events

ATTENTION = "The Transformer relies entirely on attention mechanisms, dispensing with recurrence. It reaches 28.4 BLEU."
RECURRENT = "Recurrent networks remain necessary: removing recurrence lowers translation quality by 4 BLEU."


@pytest.fixture()
def library(isolated_dirs):
    from services.context_retrieval import index_document_chunks

    def add(doc_id, title, text, year=2017, author="Ashish Vaswani", username="testuser", index=True, **kwargs):
        pages = [{"page_num": n, "text": part} for n, part in enumerate(text if isinstance(text, list) else [text], 1)]
        isolated_dirs["db"].db_save_document(
            doc_id, username, f"{doc_id}.pdf", f"/x/{doc_id}.pdf", len(pages),
            {"title": title, "bibliography": {"title": title, "authors": [author], "year": year}},
            detected_source_language="en", **kwargs)
        if index:
            index_document_chunks(doc_id, pages)
    return add


@pytest.fixture()
def model(monkeypatch):
    """Scripted chat model. Records every prompt; `answers` maps a task to its reply."""
    calls = []
    answers = {"terms": "{}", "judge": "[]", "draft": ""}

    async def fake(system_prompt, history_messages, **kwargs):
        task = ("terms" if "search terms" in system_prompt else
                "judge" if "back up claims" in system_prompt else "draft")
        payload = history_messages[-1]["content"]
        calls.append((task, payload, kwargs))
        answer = answers[task](payload) if callable(answers[task]) else answers[task]
        if isinstance(answer, Exception):
            raise answer
        for start in range(0, len(answer), 7):
            yield answer[start:start + 7]

    monkeypatch.setattr(llm_client, "stream_chat", fake)
    return type("Model", (), {"calls": calls, "answers": answers})


def _verdicts(events):
    return {item["id"]: item for name, payload in events if name == "verdicts" for item in payload["items"]}


def _payload(events, name):
    return next(payload for event, payload in events if event == name)


def _post(client, path, body):
    response = client.post(f"/api/writing/{path}", json=body)
    assert response.status_code == 200, response.text
    return _sse_events(response)


# ── evidence ──────────────────────────────────────────────────────────────

def test_evidence_finds_supporting_and_opposing_papers(test_client, library, model):
    library("attn", "Attention Is All You Need", ["Abstract. We study translation.", ATTENTION])
    library("rnn", "Recurrence Matters", RECURRENT, author="Jane Doe", year=2019)
    library("cats", "A Survey of Cats", "Cats sleep most of the day.")
    model.answers["terms"] = '{"0": ["attention", "recurrence", "Transformer"]}'

    def judge(payload):
        return json.dumps([
            {"id": item["id"], "verdict": "supports", "passage": f"{item['id']}.1",
             "quote": "relies entirely on attention mechanisms", "reason": "States it."}
            if "Attention" in item["paper"] else
            {"id": item["id"], "verdict": "contradicts", "passage": f"{item['id']}.1",
             "quote": "Recurrent networks remain necessary", "reason": "Says the opposite."}
            for item in json.loads(payload)])
    model.answers["judge"] = judge

    events = _post(test_client, "evidence", {"claim": "번역에는 순환 구조가 필요 없다."})
    cards = {card["doc_id"]: card for card in _payload(events, "candidates")["items"]}
    assert set(cards) == {"attn", "rnn"}
    assert cards["attn"]["citekey"].startswith("vaswani2017")
    verdicts = _verdicts(events)
    attention = verdicts[cards["attn"]["id"]]
    assert (attention["verdict"], attention["page"]) == ("supports", 2)
    assert attention["quote"] == "relies entirely on attention mechanisms"
    assert verdicts[cards["rnn"]["id"]]["verdict"] == "contradicts"
    assert events[-1][0] == "done"


def test_invented_quote_is_never_shown_as_evidence(test_client, library, model):
    library("attn", "Attention Is All You Need", ATTENTION)
    model.answers["judge"] = json.dumps([{"id": "1", "verdict": "supports", "passage": "1.1",
                                          "quote": "Attention beats every known architecture", "reason": "Yes."}])
    verdict = _verdicts(_post(test_client, "evidence", {"claim": "Attention mechanisms suffice"}))["1"]
    assert (verdict["verdict"], verdict["why"], verdict["quote"]) == ("unverified", "quote_not_found", "")


def test_quotes_lose_their_pdf_line_breaks():
    assert wa._readable("limited percep-\ntual \ufb01eld of\nCNNs\n\nNext") == "limited percep-tual field of CNNs\n\nNext"


def test_a_quote_comes_with_the_text_around_it():
    text = "Another paragraph.\n\n" + "word " * 60 + "mem-\nory " * 14 + "Before it. Recurrence is\nneeded here. After it.\n\nNext paragraph."
    around = wa._surroundings(text, "Recurrence is\nneeded")
    assert around["before"].startswith("…mem-ory ") and around["before"].endswith("mem-ory Before it. ")
    assert around["after"] == " here. After it."


def test_evidence_keeps_passages_when_the_model_fails(test_client, library, model):
    library("attn", "Attention Is All You Need", ATTENTION)
    model.answers["terms"] = model.answers["judge"] = RuntimeError("provider down")
    events = _post(test_client, "evidence", {"claim": "Attention mechanisms suffice"})
    assert _payload(events, "candidates")["items"][0]["passages"][0]["text"] == ATTENTION
    assert _verdicts(events)["1"]["why"] == "ai_failed"
    assert [p["code"] for name, p in events if name == "notice"] == ["terms_failed", "ai_failed"]
    assert events[-1][0] == "done"


def test_local_only_paper_is_found_but_never_sent(test_client, library, model, monkeypatch):
    monkeypatch.setattr(processing_policy, "provider_for_operation", lambda _operation: "claude")
    library("secret", "Internal Attention Report", "Our secret attention mechanism works.", processing_policy="local_only")
    events = _post(test_client, "evidence", {"claim": "attention mechanism"})
    assert _payload(events, "candidates")["items"][0]["doc_id"] == "secret"
    assert _verdicts(events)["1"]["why"] == "local_only"
    assert not any("secret attention" in payload or "Internal" in payload for _, payload, _ in model.calls)


def test_evidence_ignores_other_users_trash_general_documents_and_bibliographies(test_client, library, model, isolated_dirs):
    library("other", "Other", ATTENTION, username="someone")
    library("general", "Manual", ATTENTION, document_mode="general")
    library("trashed", "Trashed", ATTENTION)
    isolated_dirs["db"].db_soft_delete_document("trashed")
    library("refs", "Only References", "\n".join(f"[{n}] A. Author. Attention mechanisms {n}. arXiv, 2017." for n in range(1, 8)))
    events = _post(test_client, "evidence", {"claim": "attention mechanisms"})
    assert _payload(events, "candidates")["items"] == []


def test_unopened_paper_is_searchable_without_a_full_parse(test_client, library, model, monkeypatch, tmp_path):
    import fitz
    import services.pdf_parser as pdf_parser
    monkeypatch.setattr(pdf_parser, "extract_pages", lambda *_args, **_kw: pytest.fail("a search must not parse the PDF"))
    path = tmp_path / "unopened.pdf"
    with fitz.open() as pdf:
        pdf.new_page().insert_text((72, 72), "Title page")
        pdf.new_page().insert_text((72, 72), "Attention mechanisms suffice for translation.")
        pdf.save(path)
    library("new", "Unopened Paper", "", index=False)
    library("lost", "File Is Gone", "", index=False)
    from services.db import get_db
    with get_db() as conn:
        conn.execute("UPDATE documents SET pdf_path = ? WHERE id = 'new'", (str(path),))
        conn.commit()
    events = _post(test_client, "evidence", {"claim": "attention mechanisms"})
    (found,) = _payload(events, "candidates")["items"]
    assert (found["doc_id"], found["passages"][0]["page"]) == ("new", 2)
    assert events[0] == ("status", {"stage": "index", "done": 0, "total": 2})


def test_search_terms_use_the_language_of_unopened_papers(isolated_dirs, library):
    library("ko1", "한국어 논문", "이 논문은 어텐션 기반 번역 모델을 제안하고 순환 구조와 비교한다.")
    from services.db import db_list_documents, get_db
    with get_db() as conn:
        conn.execute("UPDATE documents SET detected_source_language = 'und'")
        conn.commit()
    assert wa._document_languages(db_list_documents("testuser")) == ["ko"]


# ── citation check ────────────────────────────────────────────────────────

def test_extract_cited_claims():
    text = r"""% \cite{comment} is ignored
Attention works well \cite{a, b}. Fig. 2 of Kim et al. \citep[see][p.~3]{c} shows a 5% gain.
RNNs are slow.\cite{d} \citet{e} disagree, but \emph{others} \textcite{f} do not. No citation here.

Pandoc works too [@g; @h, p. 4]. \nocite{*}"""
    claims = wa.extract_cited_claims(text)
    assert [claim["key"] for claim in claims] == ["a", "b", "c", "d", "e", "f", "g", "h"]
    by_key = {claim["key"]: claim for claim in claims}
    assert by_key["a"]["claim"] == "Attention works well [CITED]."
    assert by_key["c"]["claim"] == "Fig. 2 of Kim et al. [CITED] shows a 5% gain."
    assert by_key["d"]["sentence"] == r"RNNs are slow\cite{d}."
    assert by_key["e"]["claim"] == "[CITED] disagree, but others [other] do not."


def test_check_reports_support_missing_keys_and_reads_the_abstract(test_client, library, model):
    library("attn", "Attention Is All You Need", ["We introduce a new sequence model.", ATTENTION])
    events_key = _payload(_post(test_client, "evidence", {"claim": "attention mechanisms"}), "candidates")["items"][0]["citekey"]
    model.calls.clear()

    def judge(payload):
        (item,) = json.loads(payload)
        assert any("new sequence model" in passage["text"] for passage in item["passages"])
        return json.dumps([{"id": item["id"], "verdict": "partial", "passage": f"{item['id']}.1",
                            "quote": "It reaches 28.4 BLEU", "reason": "Only one score."}])
    model.answers["judge"] = judge
    events = _post(test_client, "check", {
        "text": rf"Attention reaches state-of-the-art BLEU \cite{{{events_key.upper()}}}. Others agree \cite{{nobody2020}}."})
    known, missing = _payload(events, "claims")["items"]
    assert known["doc_id"] == "attn" and missing["doc_id"] is None and missing["key"] == "nobody2020"
    assert list(_verdicts(events)) == [known["id"]]
    assert _verdicts(events)[known["id"]]["page"] == 2


def test_check_reports_citations_over_the_limit(test_client, library, model):
    text = " ".join(rf"Claim {n} holds \cite{{k{n}}}." for n in range(wa.MAX_CHECKED_CITATIONS + 3))
    events = _post(test_client, "check", {"text": text})
    claims = _payload(events, "claims")
    assert len(claims["items"]) == wa.MAX_CHECKED_CITATIONS and claims["skipped"] == 3
    assert model.calls == []


def test_judge_batches_stay_small_and_repair_bad_output_once(test_client, library, model):
    for n in range(6):
        library(f"d{n}", f"Paper {n}", f"Attention mechanisms variant {n}.", year=2000 + n)
    replies = iter(["not json"])

    def judge(payload):
        reply = next(replies, None)
        if reply:
            return reply
        items = json.loads(payload[payload.index("[{"):])
        assert len(items) <= 4
        return json.dumps([{"id": item["id"], "verdict": "unrelated", "quote": "", "reason": ""} for item in items])
    model.answers["judge"] = judge
    events = _post(test_client, "evidence", {"claim": "attention mechanisms"})
    assert {item["verdict"] for item in _verdicts(events).values()} == {"unrelated"}
    assert len([call for call in model.calls if call[0] == "judge"]) == 3


def test_an_unusable_answer_costs_only_its_own_batch(test_client, library, model):
    for n in range(6):
        library(f"d{n}", f"Paper {n}", f"Attention mechanisms variant {n}.", year=2000 + n)

    def judge(payload):
        items = json.loads(payload[payload.index("[{"):])
        if len(items) == 4:
            return "not json"
        return json.dumps([{"id": item["id"], "verdict": "unrelated", "quote": "", "reason": ""} for item in items])
    model.answers["judge"] = judge
    events = _post(test_client, "evidence", {"claim": "attention mechanisms"})
    results = _verdicts(events).values()
    assert sorted((item["verdict"], item["why"]) for item in results) == [("unrelated", "")] * 2 + [("unverified", "no_answer")] * 4
    assert "ai_failed" not in [payload["code"] for name, payload in events if name == "notice"]


# ── related-work draft ────────────────────────────────────────────────────

def _draft_lines(payload):
    data = json.loads(payload)
    first, second = (paper["passages"][0]["id"] for paper in data["papers"])
    return "\n".join([
        "```json",
        json.dumps({"paragraph": 1, "text": "Attention replaced recurrence [P1].", "evidence": [first]}),
        json.dumps({"paragraph": 1, "text": "Later work disagrees.", "evidence": [second, "P99"]}),
        '{"paragraph": 2, "text": "broken',
        json.dumps({"paragraph": 2, "text": "The question is open.", "evidence": []}),
        "```"])


def test_draft_links_every_sentence_to_passages(test_client, library, model):
    library("attn", "Attention Is All You Need", ATTENTION)
    library("rnn", "Recurrence Matters", RECURRENT, author="Jane Doe", year=2019)
    model.answers["draft"] = _draft_lines
    events = _post(test_client, "draft", {"doc_ids": ["attn", "rnn"], "focus": "translation", "language": "en"})
    sentences = [payload for name, payload in events if name == "sentence"]
    assert [s["text"] for s in sentences] == ["Attention replaced recurrence.", "Later work disagrees.", "The question is open."]
    assert [[e["doc_id"] for e in s["evidence"]] for s in sentences] == [["attn"], ["rnn"], []]
    done = _payload(events, "done")
    assert done["cited_doc_ids"] == ["attn", "rnn"] and done["bibtex"].count("@") == 2
    assert ("notice", {"code": "sentences_lost", "detail": "1"}) in events


def test_draft_reports_an_unusable_answer(test_client, library, model):
    library("attn", "Attention Is All You Need", ATTENTION)
    library("rnn", "Recurrence Matters", RECURRENT)
    model.answers["draft"] = "I cannot help with that."
    events = _post(test_client, "draft", {"doc_ids": ["attn", "rnn"]})
    assert events[-1][0] == "error" and events[-1][1]["code"] == "bad_answer"


def test_draft_rejects_foreign_repeated_and_local_only_papers(test_client, library, model, monkeypatch):
    monkeypatch.setattr(processing_policy, "provider_for_operation", lambda _operation: "claude")
    library("attn", "Attention Is All You Need", ATTENTION)
    library("other", "Other", ATTENTION, username="someone")
    library("secret", "Secret", ATTENTION, processing_policy="local_only")
    for doc_ids, status in ((["attn", "other"], 404), (["attn", "attn"], 422), (["attn"], 422), (["attn", "secret"], 409)):
        assert test_client.post("/api/writing/draft", json={"doc_ids": doc_ids}).status_code == status
    assert model.calls == []
