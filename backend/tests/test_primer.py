"""services/primer.py의 순수 로직(참고문헌 매칭 검증, 관련 논문 추천 검증)에 대한
테스트. 외부 API(resolve_reference) 호출은 모킹해 로직만 검증한다.
"""

from unittest.mock import AsyncMock, patch

import pytest

import services.primer as primer_module
from services.primer import _is_plausible_match, _normalize_words, _resolve_recommended_titles


def test_normalize_words_strips_stopwords_and_short_tokens():
    words = _normalize_words("A Study of the Attention Mechanism for NLP")
    assert "study" in words
    assert "attention" in words
    assert "mechanism" in words
    # 불용어와 2글자 이하 토큰은 제외
    assert "a" not in words
    assert "of" not in words
    assert "the" not in words
    assert "for" not in words


def test_is_plausible_match_accepts_year_match():
    resolved = {"title": "Completely Unrelated Words Here", "year": 2019}
    assert _is_plausible_match("... published in 2019 ...", resolved) is True


def test_is_plausible_match_accepts_title_overlap():
    resolved = {"title": "Attention Is All You Need", "year": 2017}
    assert _is_plausible_match("Vaswani et al. Attention Is All You Need. 2020", resolved) is True


def test_is_plausible_match_rejects_unrelated_result():
    resolved = {"title": "Postoperative Endophthalmitis Analysis", "year": 2020}
    assert _is_plausible_match("Zheng et al. Identifying stable EEG patterns. 2019", resolved) is False


def test_is_plausible_match_rejects_when_no_title():
    assert _is_plausible_match("some query", {"title": "", "year": None}) is False


@pytest.mark.asyncio
async def test_resolve_recommended_titles_keeps_plausible_results():
    async def fake_resolve(title):
        return {"title": title, "url": f"https://example.com/{title}", "year": 2021}

    with patch("services.reference_linker.resolve_reference", new=AsyncMock(side_effect=fake_resolve)):
        results = await _resolve_recommended_titles(["Attention Is All You Need"], [])

    assert len(results) == 1
    assert results[0]["title"] == "Attention Is All You Need"


@pytest.mark.asyncio
async def test_resolve_recommended_titles_drops_unresolved_and_implausible():
    async def fake_resolve(title):
        if title == "Real Paper":
            return {"title": "Real Paper", "url": "https://example.com/real", "year": 2020}
        if title == "Hallucinated Paper":
            # 검색은 되지만 완전히 무관한 논문이 반환된 경우
            return {"title": "Totally Different Topic", "url": "https://example.com/x", "year": 1999}
        return None  # 검색 결과 없음

    with patch("services.reference_linker.resolve_reference", new=AsyncMock(side_effect=fake_resolve)):
        results = await _resolve_recommended_titles(
            ["Real Paper", "Hallucinated Paper", "Nonexistent Paper", ""], []
        )

    assert len(results) == 1
    assert results[0]["title"] == "Real Paper"


@pytest.mark.asyncio
async def test_resolve_recommended_titles_deduplicates_against_library_matches():
    async def fake_resolve(title):
        return {"title": "Attention Is All You Need", "url": "https://example.com/a", "year": 2017}

    already_in_library = [_normalize_words("Attention Is All You Need")]
    with patch("services.reference_linker.resolve_reference", new=AsyncMock(side_effect=fake_resolve)):
        results = await _resolve_recommended_titles(["Attention Is All You Need"], already_in_library)

    assert results == []


@pytest.mark.asyncio
async def test_resolve_recommended_titles_respects_limit():
    call_count = 0

    async def fake_resolve(title):
        nonlocal call_count
        call_count += 1
        return {"title": title, "url": f"https://example.com/{call_count}", "year": 2020}

    titles = [
        "Convolutional Neural Networks for Image Classification",
        "Recurrent Sequence Models for Machine Translation",
        "Graph Attention Networks for Node Embeddings",
        "Variational Autoencoders for Generative Modeling",
        "Reinforcement Learning for Robotic Control",
        "Transformer Architectures for Language Understanding",
        "Contrastive Learning for Visual Representations",
        "Diffusion Models for Image Synthesis",
        "Federated Learning for Privacy Preservation",
        "Meta Learning for Few Shot Classification",
    ]
    with patch("services.reference_linker.resolve_reference", new=AsyncMock(side_effect=fake_resolve)):
        results = await _resolve_recommended_titles(titles, [])

    assert call_count == 5
    assert len(results) == 5


@pytest.mark.asyncio
async def test_generate_primer_propagates_llm_failure_without_caching():
    """LLM 생성이 실패하면 예외가 그대로 전파되어야 하고, 빈 값으로 대체한
    결과가 "정상 완료"인 것처럼 캐시에 저장되어서는 안 된다 - 예전에는 실패를
    삼켜 빈 브리핑을 캐시에 영구 저장해버려, 재생성을 눌러도 계속 개요 탭만
    남는 문제가 있었다."""

    async def fake_generate_reading_primer(*args, **kwargs):
        raise RuntimeError("Antigravity CLI 실행 실패 (code=1): timeout waiting for response")

    with patch.object(primer_module, "detect_sections", return_value={}), \
         patch.object(primer_module, "extract_candidate_terms", return_value=[]), \
         patch.object(primer_module, "generate_reading_primer", fake_generate_reading_primer), \
         patch.object(primer_module, "save_page_insight") as mock_save:
        with pytest.raises(RuntimeError):
            await primer_module.generate_primer(
                doc_id="doc1",
                pages=[],
                metadata={"title": "Test Paper"},
                username="tester",
                pdf_path="/nonexistent.pdf",
                target_lang="한국어",
                session_id="doc1",
            )

    mock_save.assert_not_called()


def test_document_overview_cache_defaults_to_english(isolated_dirs):
    from services.primer import (
        _OVERVIEW_CACHE_KIND,
        _overview_cache_suffix,
        get_cached_document_overview,
        invalidate_document_overview,
    )

    isolated_dirs["db"].db_save_document("doc-ov-en", "testuser", "report.pdf", "/x/report.pdf", 1, {})
    isolated_dirs["library"].save_page_insight(
        "doc-ov-en", 0, _OVERVIEW_CACHE_KIND, '{"hook": "English overview"}',
        suffix=_overview_cache_suffix("auto", "en", "report"),
    )
    assert get_cached_document_overview("doc-ov-en", "report") == {"hook": "English overview"}
    invalidate_document_overview("doc-ov-en", "report")
    assert get_cached_document_overview("doc-ov-en", "report") is None


# ── related papers of the briefing ──

REFERENCES = {
    "barron2022": "Barron, J., Mildenhall, B. Mip-NeRF 360: Unbounded anti-aliased neural radiance fields. CVPR, 2022.",
    "kim2021": "Kim, S. Sparse point rendering for large scenes. ICCV, 2021.",
    "snavely2006": "Snavely, N., Seitz, S. Photo tourism: exploring photo collections in 3D. SIGGRAPH, 2006.",
}


@pytest.fixture
def paper_with_references(isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    db.db_save_document("paper", "testuser", "paper.pdf", "/x/paper.pdf", 9, {"title": "Gaussian Splatting"})
    db.db_save_document("mip", "testuser", "mip.pdf", "/x/mip.pdf", 9,
                        {"title": "Mip-NeRF 360: Unbounded Anti-Aliased Neural Radiance Fields"})
    state = {"references": REFERENCES}
    monkeypatch.setattr("services.reference_parser.load_reference_list", lambda doc, cached_only=False: state)
    return state


def _related(*items):
    return {"schema_version": 3, "headline": "h", "sections": [
        {"id": "limitations", "kind": "bullets", "items": ["memory"]},
        {"id": "related_papers", "kind": "citation_graph", "content": "", "items": list(items)},
    ]}


def _linked(*items):
    return primer_module.link_related_papers(_related(*items), "paper", "testuser")["sections"][1]["items"]


def test_related_papers_lead_to_the_library_or_to_their_reference(paper_with_references):
    assert _linked(
        {"ref": "Barron et al., 2022", "title": "Mip-NeRF 360", "relation": "The quality to beat"},
        {"ref": "(Kim, 2021)", "title": "Sparse points", "relation": "Point rendering"},
        {"ref": "Nobody et al., 1999", "title": "Unknown", "relation": "Not in the list"},
    ) == [
        {"name": "Mip-NeRF 360", "cite": "Barron et al., 2022", "relation": "The quality to beat",
         "links": [{"key": "barron2022", "doc_id": "mip"}]},
        {"name": "Sparse points", "cite": "(Kim, 2021)", "relation": "Point rendering", "links": [{"key": "kim2021"}]},
        {"name": "Unknown", "cite": "Nobody et al., 1999", "relation": "Not in the list", "links": []},
    ]


def test_related_papers_of_stored_briefings_are_linked_too(paper_with_references):
    first, second, third, fourth = _linked(
        {"citation": "Barron et al. 2022 (Mip-NeRF360); Snavely et al. 2006", "context": "Baselines"},
        {"paper": "Photo tourism: exploring photo collections in 3D", "role": "Camera poses"},
        "Kim et al. (2021)", {"unexpected": 3},
    )
    assert first == {"name": "Barron et al. 2022 (Mip-NeRF360); Snavely et al. 2006", "cite": "", "relation": "Baselines",
                     "links": [{"key": "barron2022", "doc_id": "mip"}, {"key": "snavely2006"}]}
    assert second["links"] == [{"key": "snavely2006"}] and second["relation"] == "Camera poses"
    assert third == {"name": "Kim et al. (2021)", "cite": "", "relation": "", "links": [{"key": "kim2021"}]}
    assert fourth == {"name": "3", "cite": "", "relation": "", "links": []}


def test_numbered_references_are_found(paper_with_references):
    paper_with_references["references"] = {"7": REFERENCES["kim2021"], "12": REFERENCES["barron2022"]}
    assert [item["links"] for item in _linked({"ref": "[12]", "title": "Mip"}, {"ref": "7", "title": "Points"})] == [
        [{"key": "12", "doc_id": "mip"}], [{"key": "7"}]]


def test_an_author_and_year_find_their_entry_in_a_numbered_list(paper_with_references):
    paper_with_references["references"] = {
        "19": "Kelvin Guu, Tatsunori B. Hashimoto, and Percy Liang. Generating sentences by editing prototypes. 2018.",
        "20": "Kelvin Guu, Kenton Lee, and Ming-Wei Chang. REALM: Retrieval-augmented language models. 2020.",
        "31": "Kenton Lee, Ming-Wei Chang, and Kristina Toutanova. Latent retrieval. 2019.",
        "40": "Müller, T., Evans, A. Instant neural graphics primitives. ACM Trans. Graph., 2022.",
        "41": "T. Müller and C. Schied. A second paper of the same author and year. 2022.",
    }
    assert [item["links"] for item in _linked(
        {"title": "REALM (Guu et al., 2020)"}, {"title": "ORQA (Lee et al., 2019)"},
        {"title": "Lee et al., 2020"}, {"title": "Lee, 2020"},  # only a co-author of an entry from that year
        {"title": "Müller et al., 2022"},  # two entries fit, so neither is claimed
    )] == [[{"key": "20"}], [{"key": "31"}], [], [], []]


def test_a_local_only_document_links_to_the_library_but_offers_no_outside_lookup(paper_with_references, isolated_dirs):
    with patch("services.processing_policy.has_local_only", return_value=True):
        assert [item["links"] for item in _linked({"ref": "Barron et al., 2022"}, {"ref": "Kim, 2021"})] == [
            [{"doc_id": "mip"}], []]


def test_a_briefing_survives_an_unreadable_reference_list(isolated_dirs, monkeypatch):
    isolated_dirs["db"].db_save_document("paper", "testuser", "paper.pdf", "/x/paper.pdf", 9, {"title": "T"})

    def broken(doc, cached_only=False):
        raise RuntimeError("parser failed")
    monkeypatch.setattr("services.reference_parser.load_reference_list", broken)
    assert _linked({"ref": "Kim, 2021", "title": "Points"})[0]["links"] == []
    briefing = {"schema_version": 3, "sections": [{"id": "limitations", "kind": "bullets", "items": []}]}
    assert primer_module.link_related_papers(briefing, "paper", "testuser") is briefing
