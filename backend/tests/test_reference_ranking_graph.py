"""The research graph describes citation links with the stored reference rankings."""
import asyncio
import json
from unittest.mock import patch

import pytest

from services import reference_ranking as ranking
from services.knowledge_graph import get_graph_data
from test_reference_ranking import Model, grounded

PAGES = [{"page_num": 1, "text": "Introduction\nUnlike the parser of [1], we adopt attention [2]."},
         {"page_num": 2, "text": "References\n\n[1] A. Author. Neural grammar parsing baseline. 2019.\n\n"
                                 "[2] B. Writer. Scaled attention networks explained. 2020."}]


def stored(doc_id, lang, **changes):
    item = {"score": 88, "rank": 1, "relation": "uses", "reason": f"Reason in {lang}.", "concepts": ["attention"],
            "pages": [1], "entry_page": 2, "text": "Scaled attention networks explained", **changes}
    return {"status": "complete", "target_lang": lang, "top": ["2"], "items": {
        "2": item, "1": {"score": 20, "rank": None, "relation": None, "reason": "", "concepts": []}}}


@pytest.fixture
def library(isolated_dirs):
    db = isolated_dirs["db"]
    for doc_id, title in (("citing", "Our paper"), ("attention", "Scaled attention networks explained"),
                          ("parser", "Neural grammar parsing baseline")):
        db.db_save_document(doc_id, "testuser", f"{doc_id}.pdf", "/x/none.pdf", 2, {
            "title": title, "graph_synced_at": "2026-01-01T00:00:00+00:00"})
    return db


def save(db, doc_id, data):
    db.db_save_page_insight(doc_id, 0, ranking.KIND, json.dumps(data), suffix=f"v{ranking.VERSION}_{data['target_lang']}")


def graph():
    with patch("services.llm_client.stream_chat", side_effect=AssertionError("reading the graph must not call the AI")):
        data = asyncio.run(get_graph_data("testuser"))
    papers = {node["doc_id"]: node for node in data["nodes"] if node["type"] == "paper"}
    links = {(edge["source"][6:], edge["target"][6:]): edge for edge in data["edges"] if edge["type"] == "citation"}
    return papers, links


def test_ranked_citation_links_carry_the_evaluation(library):
    library.db_upsert_paper_edge("citing", "attention", "citation", {"ref_num": "2", "relation": "contrasts", "context": "Quote."})
    library.db_upsert_paper_edge("citing", "parser", "citation", {"ref_num": 1, "relation": "contrasts"})
    library.db_upsert_paper_edge("parser", "attention", "citation", {"ref_num": "2", "relation": "extends"})
    save(library, "citing", stored("citing", "ko"))
    papers, links = graph()
    edge = links["citing", "attention"]
    assert {key: edge[key] for key in ("relation", "relevance", "reason", "concepts", "evaluated", "context")} == {
        "relation": "uses", "relevance": 88, "reason": "Reason in ko.", "concepts": ["attention"], "evaluated": True, "context": "Quote."}
    # Outside the top ten only the relevance is known; the relation stays the guess from the sentence.
    lower = links["citing", "parser"]
    assert (lower["relevance"], lower["relation"], lower["evaluated"]) == (20, "contrasts", True) and "reason" not in lower
    assert links["parser", "attention"]["relation"] == "extends" and "evaluated" not in links["parser", "attention"]
    assert {doc_id: node["has_reference_ranking"] for doc_id, node in papers.items()} == {
        "citing": True, "attention": False, "parser": False}


def test_the_ranking_in_the_users_language_wins_over_a_newer_one(library):
    library.db_upsert_paper_edge("citing", "attention", "citation", {"ref_num": "2", "relation": "background"})
    for lang in ("en", "ko"):
        save(library, "citing", stored("citing", lang))
    # New user without language settings resolves to "en", beating the newer "ko" ranking.
    assert graph()[1]["citing", "attention"]["reason"] == "Reason in en."
    # Switching to an unranked language ("ja") falls back to the newest stored ranking ("ko").
    library.db_upsert_language_settings("testuser", "en", "auto", "ja")
    assert graph()[1]["citing", "attention"]["reason"] == "Reason in ko."


def test_a_repeated_citation_sync_keeps_the_evaluation(library):
    from services.knowledge_graph import _sync_bidirectional_citations
    save(library, "citing", stored("citing", "ko"))
    for _ in range(2):
        _sync_bidirectional_citations("citing", PAGES, library.db_get_document("citing"), "testuser")
    assert graph()[1]["citing", "attention"]["relation"] == "uses"


def test_the_language_of_a_paper_comes_before_the_setting(library):
    library.db_upsert_paper_edge("citing", "attention", "citation", {"ref_num": "2", "relation": "background"})
    for lang in ("en", "ko"):
        save(library, "citing", stored("citing", lang))
    library.db_update_document_languages("citing", "auto", "en")
    papers, links = graph()
    assert links["citing", "attention"]["reason"] == "Reason in en."
    assert papers["citing"]["target_lang"] == "en" and papers["parser"]["target_lang"] is None


def test_a_link_that_no_reference_supports_is_removed(library):
    from services.knowledge_graph import sync_forward_citations
    library.db_save_document("wrong", "testuser", "w.pdf", "/x/w.pdf", 2, {"title": "Attention Is All You Need"})
    for kind in ("citation", "user_link"):
        library.db_upsert_paper_edge("citing", "wrong", kind, {"ref_num": "2"})
    library.db_upsert_paper_edge("wrong", "citing", "citation", {"ref_num": "1"})
    sync_forward_citations("citing", [], "testuser")  # an unreadable list proves nothing
    assert ("citing", "wrong") in graph()[1]
    sync_forward_citations("citing", PAGES, "testuser")
    assert set(graph()[1]) == {("citing", "attention"), ("citing", "parser"), ("wrong", "citing")}
    edges = library.db_get_paper_edges_for_docs(["citing", "wrong"])
    assert ("citing", "wrong", "user_link") in {(edge["doc_id_a"], edge["doc_id_b"], edge["edge_type"]) for edge in edges}


def test_the_bibliographies_of_the_library_are_parsed_once(library):
    from services import reference_parser
    from services.knowledge_graph import _sync_bidirectional_citations
    with patch("services.library.get_pdf_path", return_value="/x/a.pdf"), \
         patch("services.cache.get_cached_pages", return_value=PAGES), \
         patch("services.reparse.load_document_pages", return_value=PAGES), \
         patch("services.reference_parser.parse_references", wraps=reference_parser.parse_references) as parse:
        _sync_bidirectional_citations("attention", PAGES[:1], library.db_get_document("attention"), "testuser")
        first = parse.call_count
        _sync_bidirectional_citations("attention", PAGES[:1], library.db_get_document("attention"), "testuser")
    assert (first, parse.call_count) == (4, 6)  # its own list twice, the other two only the first time
    assert {("citing", "attention"), ("parser", "attention")} <= set(graph()[1])


@pytest.mark.parametrize("doc_id", ("citing", None))
def test_citations_are_synced_outside_the_event_loop(library, doc_id):
    import threading
    from services.knowledge_graph import resync_graph_documents
    threads = []
    async def idle(*args, **kwargs):
        return []
    with patch("services.library.get_pdf_path", return_value="/x/a.pdf"), \
         patch("services.cache.get_cached_pages", return_value=PAGES), \
         patch("services.reparse.load_document_pages", return_value=PAGES), \
         patch("services.llm_client.extract_paper_concepts", new=idle), \
         patch("services.paper_tags.classify_and_store_paper_tags", new=idle), \
         patch("services.knowledge_graph._backfill_one", new=idle), \
         patch("services.knowledge_graph._backfill_paper_tags", new=idle), \
         patch("services.knowledge_graph._sync_bidirectional_citations",
               side_effect=lambda *args: threads.append(threading.current_thread())):
        asyncio.run(resync_graph_documents("testuser", doc_id=doc_id))
    assert threads and threading.main_thread() not in threads


def test_rankings_are_read_with_one_query(library):
    save(library, "citing", stored("citing", "ko"))
    with patch("services.db.db_list_page_insights_for_docs", wraps=library.db_list_page_insights_for_docs) as query:
        graph()
    assert query.call_count == 1


@pytest.mark.parametrize("broken", (False, True))
def test_ranking_a_paper_links_the_papers_it_cites(library, broken):
    model = Model(grounded({"2": 90, "1": 30}))
    failure = patch("services.knowledge_graph.sync_forward_citations", side_effect=RuntimeError("database is locked"))
    with patch("services.library.get_pdf_path", return_value="/x/citing.pdf"), \
         patch("services.reparse.load_document_pages", return_value=PAGES), \
         patch("services.llm_client.stream_chat", new=model.stream):
        assert graph()[1] == {}
        if broken:
            with failure:
                result = asyncio.run(ranking.request_ranking(library.db_get_document("citing"), "ko"))
        else:
            result = asyncio.run(ranking.request_ranking(library.db_get_document("citing"), "ko"))
    assert result["top"] == ["2", "1"]
    links = graph()[1]
    assert set(links) == (set() if broken else {("citing", "attention"), ("citing", "parser")})
    assert broken or links["citing", "attention"]["relevance"] == 90


IVANOV = 'Andrei Ivanov and Torsten Hoefler. "Data Movement is All You Need: A Case Study on Optimizing Transformers". 2021.'
VASWANI = 'Ashish Vaswani and Illia Polosukhin. "Attention Is All You Need". NeurIPS, 2017.'


@pytest.mark.parametrize('references,expected', [
    ({'ivanov2021': IVANOV, 'vaswani2017': VASWANI}, ['vaswani2017']),
    ({'ivanov2021': IVANOV}, []),
    # A longer title that contains the whole one is second choice.
    ({'1': 'C. Subakan. "Attention Is All You Need in Speech Separation". 2021.', '2': VASWANI}, ['2']),
])
def test_a_library_paper_is_matched_to_its_own_reference(references, expected):
    from services.primer import _match_library_references
    library = [{'id': 'attention', 'metadata': {'title': 'Attention Is All You Need'}}]
    with patch('services.db.db_list_documents', return_value=library):
        assert [match['ref_num'] for match in _match_library_references(references, 'mamba', 'alice')] == expected


def test_a_paper_added_later_is_linked_from_its_own_reference(isolated_dirs):
    from services.knowledge_graph import _sync_bidirectional_citations
    pages = [{'page_num': 1, 'text': 'As in (Ivanov and Hoefler, 2021) and (Vaswani and Polosukhin, 2017).'},
             {'page_num': 2, 'text': f'References\n{IVANOV}\n{VASWANI}'}]
    added = {'id': 'attention', 'username': 'alice', 'filename': 'a.pdf', 'metadata': {'title': 'Attention Is All You Need'}}
    with patch('services.db.db_list_documents', side_effect=lambda username, document_mode=None: [added, {'id': 'mamba'}] if document_mode else []), \
         patch('services.library.get_pdf_path', return_value='x.pdf'), \
         patch('services.library.patch_document_metadata'), \
         patch('services.cache.get_cached_pages', return_value=pages), \
         patch('services.db.db_upsert_paper_edge') as upsert:
        _sync_bidirectional_citations('attention', [{'page_num': 1, 'text': 'Attention'}], added, 'alice')
    assert [(call.args[:3], call.args[3]['ref_num']) for call in upsert.call_args_list] == [
        (('mamba', 'attention', 'citation'), 'vaswani2017')]
