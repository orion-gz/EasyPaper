"""LLM 비용 점검(2026-12) 수정: 인용 검증 오탐, CLI 격리, 부가 호출 축소."""

import services.llm_client as llm_client
from services.context_retrieval import validate_evidence_citations
from test_claude_code_session_control import FakeProcess, cli_env, collect, install_fake_cli  # noqa: F401

_EV = [{"evidence_id": "ev_a", "page_num": 1, "content_revision": 1}]


def _risks(answer):
    return validate_evidence_citations(answer, _EV)[2]["risks"]


def test_fully_cited_numbered_list_has_no_citation_risk():
    answer = (
        "## 1. Method\n"
        "The method has three parts [E:ev_a].\n\n"
        "1. The encoder reads the whole input sequence [E:ev_a].\n"
        "2. The decoder writes the output sequence [E:ev_a].\n"
        "- Training uses $x_1$ and $W^2$ as inputs [E:ev_a]. Each step then reuses $h_2$ unchanged."
    )
    assert _risks(answer) == []


def test_paragraph_cited_once_at_the_end_counts_as_covered():
    answer = (
        "This paper proposes a new retrieval model for documents. "
        "It improves recall on standard benchmarks over baselines [E:ev_a].\n\n"
        "The authors also analyze the failure cases in detail [E:ev_a].\n\n"
        "Overall the approach is simple and quite effective [E:ev_a]."
    )
    assert _risks(answer) == []


def test_citation_after_the_full_stop_belongs_to_that_sentence():
    # 실제 Claude Code(haiku) 답변 형식.
    answer = "It improves recall@10 by 7 points over BM25. [E:ev_a] It was trained on 2M papers.[E:ev_a]"
    assert _risks(answer) == []
    assert _risks("Recall rose 7 points. [E:ev_a] Precision rose 3 points.") == ["uncited_numeric_claim"]
    assert _risks("Unlike BM25, GPT-4 and ResNet50 are not compared here.") == []


def test_real_citation_gaps_are_still_flagged():
    uncited = (
        "The model reaches 94.2% accuracy on the test set.\n\n"
        "It was trained on a large corpus of scientific papers.\n\n"
        "The authors compare against several strong baselines."
    )
    assert _risks(uncited) == ["uncited_numeric_claim", "insufficient_citation_coverage"]
    # 제목·코드 블록을 걷어내도 그 뒤 본문은 그대로 검사한다.
    assert _risks("## Results\n```\nx = 1\n```\n" + uncited) == ["uncited_numeric_claim", "insufficient_citation_coverage"]


def test_code_blocks_are_not_numeric_claims():
    answer = "The loop follows the paper's update rule [E:ev_a].\n```python\nfor i in range(10):\n    x = x * 0.5\n```"
    assert _risks(answer) == []


def test_claude_code_runs_without_user_hooks_language_or_coding_prompt(cli_env, monkeypatch):
    import json

    calls = install_fake_cli(monkeypatch, [FakeProcess(chunks=[b"ok"])])
    assert "".join(collect(None)) == "ok"
    args = list(calls[0]["args"])
    for flag in ("--disable-slash-commands", "--strict-mcp-config"):
        assert flag in args
    assert args[args.index("--system-prompt") + 1] == llm_client._CLI_OUTPUT_GUIDE
    assert "\n" not in llm_client._CLI_OUTPUT_GUIDE  # Windows cmd.exe가 개행 뒤를 자른다
    with open(args[args.index("--settings") + 1], encoding="utf-8") as f:
        assert json.load(f) == {"disableAllHooks": True, "language": ""}
    # 출력 지침은 system prompt로만 가고 대화 턴에는 쌓이지 않는다.
    assert calls[0]["process"].stdin.data == b"hello"


def test_codex_replaces_agent_instructions_and_disables_user_hooks(isolated_dirs, monkeypatch):
    from test_cli_session_regroup import _install_fake_codex, _run_codex

    calls = _install_fake_codex(monkeypatch)
    assert _run_codex(None) == "ok"
    args = list(calls[0]["args"])
    assert "features.hooks=false" in args
    path = next(a for a in args if a.startswith("model_instructions_file=")).split("=", 1)[1]
    with open(path, encoding="utf-8") as f:
        assert f.read() == llm_client._CLI_OUTPUT_GUIDE


async def test_new_concepts_are_linked_to_synonyms_in_one_call(isolated_dirs, monkeypatch):
    from services.knowledge_graph import sync_document_for_graph

    db = isolated_dirs["db"]
    pdf = isolated_dirs["library_dir"] / "doc-sim" / "document.pdf"
    pdf.parent.mkdir(parents=True)
    pdf.write_bytes(b"%PDF-1.4 fake")
    db.db_save_document("doc-sim", "testuser", "sim.pdf", str(pdf), 1, {"title": "Sim"})
    db.db_upsert_concept("Large Language Model", "large language model", "method")
    db.db_upsert_concept("Retrieval", "retrieval", "task")
    calls = []

    async def fake_extract(*_args, **_kwargs):
        return [{"concept": "LLM", "kind": "method"}, {"concept": "RAG", "kind": "method"},
                {"concept": "Retrieval", "kind": "task"}]

    async def fake_similar(new_names, existing_names, session_id=None):
        calls.append((new_names, existing_names))
        return [{"concept": "llm", "same_as": "Large Language Model"}, {"concept": "RAG", "same_as": "Unknown"}]

    monkeypatch.setattr(llm_client, "extract_paper_concepts", fake_extract)
    monkeypatch.setattr(llm_client, "find_similar_concepts", fake_similar)
    await sync_document_for_graph("doc-sim", [{"page_num": 1, "text": "LLM RAG retrieval"}], "Sim")

    assert len(calls) == 1 and calls[0][0] == ["LLM", "RAG"]  # 기존 개념(Retrieval)은 비교하지 않는다
    assert set(calls[0][1]) == {"Large Language Model", "Retrieval"}
    edges = db.db_get_concept_edges_for_concepts([c["id"] for c in db.db_get_all_concepts()])
    names = {c["id"]: c["name"] for c in db.db_get_all_concepts()}
    assert {frozenset((names[e["concept_id_a"]], names[e["concept_id_b"]])) for e in edges} == {
        frozenset(("LLM", "Large Language Model")),
    }


async def test_per_question_concept_matching_runs_at_low_effort(monkeypatch):
    seen = []

    async def fake_json(prompt, **kwargs):
        seen.append(kwargs.get("effort"))
        return []

    monkeypatch.setattr(llm_client, "_llm_json_array_with_retry", fake_json)
    await llm_client.match_question_to_concepts("q", ["c"])
    await llm_client.find_similar_concepts(["n"], ["e"])
    assert seen == ["low", "low"]


async def test_parser_change_restarts_cli_conversations(isolated_dirs, monkeypatch):
    from services import library
    from services.library import save_document
    from services.reparse import reset_document_parser_cache

    monkeypatch.setattr(library, "delete_chat_sessions", lambda key: None)
    pdf = isolated_dirs["library_dir"] / "doc-rp.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    save_document("doc-rp", "rp.pdf", str(pdf), 1, {}, "testuser")
    from services.conversations import create_conversation
    conversation = create_conversation("testuser", "document", "doc-rp", "q")
    p2c_conversation = create_conversation("testuser", "paper2code", "doc-rp", "q")
    assert p2c_conversation["session_key"] == f"doc-rp/conv/{p2c_conversation['id']}"
    keys = ["doc-rp", llm_client.translation_session_id("doc-rp"), "doc-rp/paper2code", conversation["session_key"],
            p2c_conversation["session_key"]]
    for key in keys:
        llm_client._mark_chat_context_sent(key, "claude_code")

    await reset_document_parser_cache("doc-rp", "pymupdf", "1", {})  # 같은 엔진: 본문 그대로
    assert all(llm_client._chat_context_already_sent(key, "claude_code") for key in keys)
    await reset_document_parser_cache("doc-rp", "other-engine", "1", {})
    assert [llm_client._session_generation(key) for key in keys] == [1, 1, 1, 1, 1]
    assert not any(llm_client._chat_context_already_sent(key, "claude_code") for key in keys)


def test_api_history_window_moves_in_steps_and_starts_with_user():
    def history(n):
        return [{"role": "user" if i % 2 == 0 else "assistant", "content": f"m{i}"} for i in range(n)]

    assert llm_client._recent_history(history(40)) == history(40)
    window = llm_client._recent_history(history(41))
    assert window[0]["content"] == "m20" and window[0]["role"] == "user"
    # 41~60개 동안 시작점이 그대로라 이전 턴의 prefix cache가 계속 맞는다.
    assert llm_client._recent_history(history(60))[0]["content"] == "m20"
    assert llm_client._recent_history(history(61))[0]["content"] == "m40"
    odd = history(41)[1:]  # 창 시작이 assistant면 건너뛴다
    assert llm_client._recent_history(odd)[0]["role"] == "user"


def test_api_chat_sends_only_the_recent_window(isolated_dirs, monkeypatch):
    import asyncio
    sent = []

    async def fake_claude(messages, model=None, temperature=0.5, cache_prompt=False):
        sent.append(messages)
        yield "ok"

    monkeypatch.setattr(llm_client, "stream_claude", fake_claude)
    monkeypatch.setattr(llm_client, "get_chat_provider", lambda: "claude")
    monkeypatch.setattr(llm_client, "get_chat_model", lambda: "claude-sonnet-4-5")
    history = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"m{i}"} for i in range(51)]

    async def run():
        return [t async for t in llm_client.stream_chat("SYS", history, session_id="doc")]
    asyncio.run(run())
    assert sent[0][0]["content"] == "SYS" and sent[0][1]["content"] == "m20" and len(sent[0]) == 1 + 31


def test_sent_markers_need_a_resumable_conversation(isolated_dirs):
    # agy 초기화가 대화 id를 못 얻으면 다음 호출도 새 임시 대화라 전체 프롬프트가 필요하다.
    llm_client._mark_chat_context_sent("doc", "antigravity")
    llm_client._record_sent_evidence("doc", "codex", [{"evidence_id": "ev_a", "page_num": 1}])
    assert not llm_client._chat_context_already_sent("doc", "antigravity")
    assert llm_client.get_sent_evidence("doc", "codex") == {}
    llm_client.save_provider_session_meta("doc", provider="codex", conversation_id="thread")
    llm_client._record_sent_evidence("doc", "codex", [{"evidence_id": "ev_a", "page_num": 1}])
    assert llm_client.get_sent_evidence("doc", "codex") == {"ev_a": 1}
    llm_client._mark_chat_context_sent("doc", "claude_code")
    assert llm_client._chat_context_already_sent("doc", "claude_code")
