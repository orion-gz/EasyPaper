"""services/reference_parser.py 테스트 - References/참고문헌 섹션 파싱."""

import pytest
from test_reference_analysis import collect_contexts
from services.citation_matching import citation_matches, resolve_key
from services.reference_parser import extract_citation_context, extract_reference_list, parse_references


def test_parses_bracket_style_numbered_references():
    pages = [
        {"page_num": 1, "text": "Title\n\nAbstract\n\nBody text..."},
        {"page_num": 9, "text": (
            "Conclusion\n\nWe presented the Transformer.\n\n"
            "References\n\n"
            "[1] Dzmitry Bahdanau, Kyunghyun Cho, and Yoshua Bengio. Neural machine "
            "translation by jointly learning to align and translate. CoRR, 2014.\n\n"
            "[2] Jianpeng Cheng, Li Dong, and Mirella Lapata. Long short-term "
            "memory-networks for machine reading. In EMNLP, 2016."
        )},
    ]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"1", "2"}
    assert "Bahdanau" in refs["1"]
    assert "Cheng" in refs["2"]


def test_parses_plain_numbered_references_with_korean_header():
    pages = [
        {"page_num": 1, "text": "논문 제목\n\n초록\n\n본문 내용..."},
        {"page_num": 5, "text": (
            "결론\n\n참고문헌\n\n"
            "1. Smith, J. Deep Learning Basics. NeurIPS 2020.\n\n"
            "2. Lee, K. Attention Mechanisms Survey. ICML 2021."
        )},
    ]
    refs = extract_reference_list(pages)
    assert refs == {
        "1": "Smith, J. Deep Learning Basics. NeurIPS 2020.",
        "2": "Lee, K. Attention Mechanisms Survey. ICML 2021.",
    }


def test_returns_empty_dict_when_no_references_section():
    pages = [{"page_num": 1, "text": "그냥 본문 텍스트입니다. 참고문헌 섹션 없음."}]
    assert extract_reference_list(pages) == {}


def test_returns_empty_dict_for_empty_input():
    assert extract_reference_list([]) == {}


def test_merges_multiline_entries():
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "[1] A very long author list that continues\n"
        "onto a second physical line before the year\n"
        "and publisher information. 2021."
    )}]
    refs = extract_reference_list(pages)
    assert "continues" in refs["1"]
    assert "publisher information" in refs["1"]


def test_truncates_excessively_long_entries():
    long_text = "A. Author. " + ("Very long title words. " * 100)
    pages = [{"page_num": 1, "text": f"References\n\n[1] {long_text}"}]
    refs = extract_reference_list(pages)
    assert len(refs["1"]) <= 500


def test_does_not_crash_on_malformed_page_data():
    """text 키가 없거나 None이어도 예외 없이 빈 결과를 반환해야 한다."""
    assert extract_reference_list([{"page_num": 1}]) == {}
    assert extract_reference_list([{"page_num": 1, "text": None}]) == {}


def test_parses_paren_numbered_references():
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "1) Smith, J. Deep Learning Basics. NeurIPS 2020.\n\n"
        "2) Lee, K. Attention Mechanisms Survey. ICML 2021."
    )}]
    refs = extract_reference_list(pages)
    assert refs == {
        "1": "Smith, J. Deep Learning Basics. NeurIPS 2020.",
        "2": "Lee, K. Attention Mechanisms Survey. ICML 2021.",
    }


def test_parses_author_year_style_references():
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Vaswani, A., Shazeer, N., Parmar, N., Uszkoreit, J., Jones, L., Gomez, "
        "A. N., Kaiser, L., & Polosukhin, I. (2017). Attention is all you need. "
        "Advances in Neural Information Processing Systems, 30.\n\n"
        "Devlin, J., Chang, M. W., Lee, K., & Toutanova, K. (2019). BERT: "
        "Pre-training of deep bidirectional transformers for language "
        "understanding. NAACL."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"vaswani2017", "devlin2019"}
    assert "Attention is all you need" in refs["vaswani2017"]
    assert "BERT" in refs["devlin2019"]


def test_author_year_entry_spans_multiple_lines():
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Cheng, J., Dong, L., & Lapata, M. Long short-term memory-networks\n"
        "for machine reading. In Proceedings of EMNLP (2016)."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"cheng2016"}
    assert "machine reading" in refs["cheng2016"]


def test_author_year_ignores_non_reference_sentences_without_year():
    """대문자로 시작하고 쉼표가 있어도 연도가 없으면 참고문헌 항목으로 오인하지 않는다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Note, this section intentionally left without a proper citation list."
    )}]
    assert extract_reference_list(pages) == {}


def test_parses_header_with_drop_cap_bold_split():
    """일부 논문 템플릿은 섹션 제목 첫 글자를 드롭캡으로 렌더링해서, 텍스트
    추출 시 "**R****EFERENCES**"처럼 단어 중간에 마크다운 볼드(**)가 끼어드는
    경우가 있다(실제 UniFormer 논문에서 재현된 케이스)."""
    pages = [{"page_num": 1, "text": (
        "some conclusion text.\n\n"
        "**R****EFERENCES**\n\n"
        "[1] A. Arnab, M. Dehghani. Vivit: A video vision transformer. ICCV, 2021.\n\n"
        "[2] Jimmy Ba, Jamie Ryan Kiros. Layer normalization. ArXiv, 2016."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"1", "2"}
    assert "Vivit" in refs["1"]


def test_parses_header_with_space_separated_drop_cap():
    """드롭캡 뒤에 공백까지 끼는 "**R** **EFERENCES**" 형태도 지원한다."""
    pages = [{"page_num": 1, "text": (
        "**R** **EFERENCES**\n\n"
        "[1] Some Author. A paper title. 2020."
    )}]
    refs = extract_reference_list(pages)
    assert refs == {"1": "Some Author. A paper title. 2020."}


def test_parses_entries_packed_on_one_line_without_separators():
    """2단 레이아웃 PDF의 블록 추출 결과, 서로 다른 여러 항목이 줄바꿈 없이
    한 줄에 이어 붙는 경우가 실제로 관찰된다(예: 실제 EEG Conformer 논문의
    참고문헌 목록). 항목 경계가 줄바꿈이 아니라 "[N]" 표기 자체로 판정되어야
    이런 경우에도 각 항목이 올바르게 분리된다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "[1] J. Jin et al., “A novel framework,” IEEE Trans., vol. 30, "
        "pp. 20–29, 2022. [2] B. Liu et al., “Improving SSVEP-BCI,” "
        "IEEE Trans., vol. 29, pp. 1998–2007, 2021. [3] J. W. Li et al., "
        "“Single-channel selection,” J. Biomed., vol. 26, 2022."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"1", "2", "3"}
    assert "Jin" in refs["1"] and "Liu" not in refs["1"]
    assert "Liu" in refs["2"] and "Single-channel" not in refs["2"]
    assert "Single-channel" in refs["3"]


def test_parses_entry_split_across_hanging_indent_continuation_line():
    """hanging indent 서식(첫 줄은 안 들여쓰고 이어지는 줄만 들여쓰는 참고문헌
    표기)에서, 실제 pdf_parser.py가 들여쓰기된 이어지는 줄 앞에 내부 마커
    (_INDENT_SENTINEL)를 붙여 반환한다 - 참고문헌 파싱 결과에는 이 마커가
    노출되지 않아야 하고, 항목도 하나로 정상 병합되어야 한다."""
    from services.pdf_parser import _INDENT_SENTINEL
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "[1] J. Jin et al., “A novel classification framework using the graph\n\n"
        f"{_INDENT_SENTINEL}representations of electroencephalogram,” IEEE Trans., 2022. "
        "[2] B. Liu et al., “Second entry,” 2021."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"1", "2"}
    assert _INDENT_SENTINEL not in refs["1"]
    assert "representations of electroencephalogram" in refs["1"]


def test_bracket_bibliographic_medium_marker_is_not_treated_as_new_entry():
    """"[Online]", "[Internet]" 같은 서지 매체 표기 대괄호는 참고문헌 항목
    안에 실제로 흔히 등장하는데, 숫자가 없는 순수 알파벳 키라 새 항목의
    시작으로 오인되면 안 된다(오인되면 그 뒤 진짜 항목이 전부 잘못 흡수됨)."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "[22] Y. Song et al., “Transformer-based learning,” Jun. 2021. "
        "[Online]. Available: https://arxiv.org/abs/2106.11170 "
        "[23] S. Bagchi and D. Bathula, “EEG-ConvTransformer,” 2022."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"22", "23"}
    assert "Online" in refs["22"]  # 항목 텍스트 안에는 그대로 남아 있어야 함
    assert "Bagchi" in refs["23"]


def test_parses_keyword_style_bracket_references():
    """일부 논문(특히 VAE류)은 저자 이니셜+연도 키워드를 대괄호 키로 쓴다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "[BCV13] Y. Bengio, A. Courville, and P. Vincent. Representation "
        "learning: A review and new perspectives. 2013.\n\n"
        "[Dev86] G. E. Deville. Some early paper. 1986."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"BCV13", "Dev86"}
    assert "Bengio" in refs["BCV13"]
    assert "Deville" in refs["Dev86"]


def test_author_year_keeps_the_letters_that_tell_two_papers_apart():
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Kim, S. (2020a). First paper title.\n\n"
        "Kim, S. (2020b). Second paper title."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"kim2020a", "kim2020b"}
    assert "First paper title" in refs["kim2020a"]


def test_author_year_citation_means_the_first_entry_when_nothing_tells_two_papers_apart():
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Kim, S. (2020). First paper title.\n\n"
        "Kim, H. (2020). Second paper title."
    )}]
    parsed = parse_references(pages)
    assert list(parsed.entries) == ["kim2020", "kim2020~1"]
    assert "First paper title" in parsed.entries["kim2020"]
    assert parsed.ambiguous == {"kim2020"}


def test_author_year_entries_merged_into_single_block_without_line_breaks():
    """2단 레이아웃 논문에서 실제로 관찰된 문제: pdf_parser.py가 여러(때로는
    거의 대부분의) 참고문헌 항목 사이에 줄바꿈을 전혀 남기지 않고 하나의
    블록으로 통째로 추출하는 경우가 있다(실제 논문에서 재현됨). 줄 기반
    판별이었다면 첫 항목만 인식되고 나머지 전부가 거기 흡수됐을 것이다.
    또한 이 케이스는 AAAI/IJCAI류 서식(연도가 괄호 없이 "... 2022. Title"
    형태로 저자 목록 바로 뒤에 옴)도 함께 검증한다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Gifford, A. T.; Dwivedi, K.; Roig, G.; and Cichy, R. M. 2022. A large "
        "and rich EEG dataset for modeling human visual object recognition. "
        "NeuroImage, 264: 119754. Grill-Spector, K.; and Malach, R. 2004. The "
        "human visual cortex. Annu. Rev. Neurosci., 27(1): 649-677. Hansen, "
        "K. A.; Kay, K. N.; and Gallant, J. L. 2007. Topographic organization "
        "in and near human visual area V4. Journal of Neuroscience, 27(44): "
        "11896-11911."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"gifford2022", "grill-spector2004", "hansen2007"}
    assert "EEG dataset" in refs["gifford2022"]
    assert "human visual cortex" in refs["grill-spector2004"]
    assert "Topographic organization" in refs["hansen2007"]


def test_author_year_supports_plain_year_without_parentheses():
    """APA류("(2020)")뿐 아니라 AAAI/IJCAI류처럼 연도가 괄호 없이 오는
    서식("... 2020. Title")도 지원해야 한다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Smith, J.; and Lee, K. 2020. A paper without parenthesized year. "
        "Some Venue, 1: 1-10."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"smith2020"}
    assert "without parenthesized year" in refs["smith2020"]


def test_author_year_supports_multi_word_organization_author():
    """"Inception Labs, Khanna, S., ..."처럼 첫 저자가 여러 단어로 된 기관명인
    항목도 독립된 항목으로 인식해야 한다(실제 The Flexibility Trap 논문에서
    재현된 케이스). 키는 프론트엔드(main.js의 extractAuthorYearClauses)와
    맞춰 첫 단어만 사용한다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Huang, Z., Chen, Z., and Li, T. Reinforcing the diffusion chain. "
        "In NeurIPS, 2025.\n\n"
        "Inception Labs, Khanna, S., and Kharbanda, S. Mercury: Ultra-fast "
        "language models based on diffusion. arXiv preprint arXiv:2506.17298, 2025."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"huang2025", "inception2025"}
    assert "Mercury" in refs["inception2025"]
    assert "Mercury" not in refs["huang2025"]


def test_author_year_boundary_tolerates_backref_cited_page_numbers():
    """backref 패키지를 쓰는 논문은 각 항목 끝에 "이 문헌이 인용된 페이지
    번호" 목록을 덧붙인다(예: "... 2023. 1" 또는 "... 2025. 8, 9, 10"). 이
    숫자 목록이 마침표와 다음 항목의 "Surname," 사이에 끼면 경계를 놓쳐
    뒤따르는 항목 전부가 앞 항목 하나에 흡수되던 문제가 실제로 있었다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Achiam, J., Adler, S. GPT-4 technical report. arXiv preprint "
        "arXiv:2303.08774, 2023. 1\n\n"
        "Ben-Hamu, H., Gat, I. Accelerated sampling from masked diffusion "
        "models. In NeurIPS, 2025. 8, 9, 10"
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"achiam2023", "ben-hamu2025"}
    assert "Ben-Hamu" not in refs["achiam2023"]


def test_author_year_venue_citation_is_not_mistaken_for_new_entry():
    """"In NeurIPS, 2020."처럼 항목 안에 등장하는 학회명 인용구는(두 단어 다
    대문자로 시작해 다중 단어 기관 저자 패턴과 겉보기 형태가 같음) 새 항목의
    시작으로 오인되면 안 된다 - 콤마 뒤에 곧장 연도가 오는지로 구분한다."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Ho, J., Jain, A., and Abbeel, P. Denoising diffusion probabilistic "
        "models. In NeurIPS, 2020. Some further description continues here."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"ho2020"}
    assert "NeurIPS" in refs["ho2020"]


def test_author_year_stops_before_appendix_section():
    """References 섹션 바로 뒤에 Appendix가 페이지 구분 없이 이어 붙는 논문이
    흔하다. Appendix 표제를 걷어내지 않으면 부록 본문 전체가 마지막 참고문헌
    항목 하나에 통째로 흡수된다(실제 The Flexibility Trap 논문에서 재현된
    케이스 - 부록 안의 일반 문장이 "Surname," 패턴에 우연히 걸려 경계로
    오인되는 경우까지 있어 더 위험함)."""
    pages = [{"page_num": 1, "text": (
        "References\n\n"
        "Zhu, F., Wang, R. LLaDA 1.5: Variance-reduced preference optimization. "
        "arXiv preprint arXiv:2505.19223, 2025. 1, 4, 8\n"
        "**Appendix**\n\n"
        "**A. Experimental Details**\n\n"
        "Notably, even under these optimized settings, the arbitrary order mode "
        "does not recover the same coverage."
    )}]
    refs = extract_reference_list(pages)
    assert set(refs.keys()) == {"zhu2025"}
    assert "Notably" not in refs["zhu2025"]
    assert "Appendix" not in refs["zhu2025"]


# ── 본문 인용과 가장 잘 맞는 해석 고르기 ──────────────────────────────────

def test_given_name_first_list_is_keyed_by_cited_surname():
    pages = [{"page_num": 1, "text": "GPT-4 (Achiam et al., 2023) and EEG (An et al., 2023) matter."},
             {"page_num": 2, "text": "REFERENCES\nJosh Achiam, Steven Adler, et al. Gpt-4 technical report. arXiv, 2023.\n"
                                     "**542** **543** Sion An, Soopil Kim, and Sang Hyun Park. Dual attention network. IEEE, 2023."}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {"achiam2023", "an2023"}
    assert parsed.style == "author-year"
    assert "542" not in parsed.entries["achiam2023"]
    assert parsed.entry_pages == {"achiam2023": 2, "an2023": 2}
    assert parsed.start_page == 2


def test_year_after_authors_list():
    pages = [{"page_num": 1, "text": "Judges have artifacts (Bagaria et al., 2026). Prices are public (Anthropic, 2026)."},
             {"page_num": 2, "text": "References\n\nAnthropic. 2026. Claude API pricing. Accessed 21 September 2026 (UTC).\n\n"
                                     "Anshul Bagaria, Sowmya S. Sundaram, and B. Ravindran. 2026. Judging LLM-as-a-judge. "
                                     "Preprint, arXiv:2609.02942."}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {"bagaria2026", "anthropic2026"}
    assert "pricing" in parsed.entries["anthropic2026"] and "Judging" not in parsed.entries["anthropic2026"]


def test_initials_without_commas_list():
    """Annual Review style: "LITERATURE CITED" heading and "Surname AB, Surname CD. Year." entries on one line."""
    pages = [{"page_num": 1, "text": "Shape is hard (Todd 2004, Tong 2018) for infants (Teller 1998)."},
             {"page_num": 2, "text": "**LITERATURE CITED**\n\nTeller DY. 1998. Spatial aspects of infant vision. Vis. Res. 38:3275–82 "
                                     "Todd JT. 2004. The visual perception of 3D shape. Trends Cogn. Sci. 8:115–21 "
                                     "Tong F. 2018. Foundations of vision. In Handbook, ed. J Serences, pp. 1–61"}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {"teller1998", "todd2004", "tong2018"}
    assert parsed.entries["todd2004"].startswith("Todd JT. 2004.") and "Tong" not in parsed.entries["todd2004"]


def test_two_word_surname_is_keyed_the_way_the_body_cites_it():
    pages = [{"page_num": 1, "text": "Code models (Ben Allal et al., 2024), sound (van den Oord et al., 2017) and maps (Van der Maaten & Hinton, 2008)."},
             {"page_num": 2, "text": "References\n\nBen Allal, L., Li, R., and Kocetkov, D. SantaCoder. In DL4C, 2024.\n\n"
                                     "van den Oord, A., Vinyals, O., and Kavukcuoglu, K. Neural discrete representation learning. "
                                     "In NeurIPS, 2017. Van der Maaten, L. and Hinton, G. Visualizing data using t-SNE. JMLR, 2008."}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {"allal2024", "oord2017", "maaten2008"}


def test_an_entry_starts_at_a_name_with_any_letter_or_apostrophe():
    # An accent can stand as a character of its own, as in "Marˆcelja".
    pages = [{"page_num": 1, "text": (
        "Gated units (Chung et al., 2014) and committees (Cireşan et al., 2012) learn features (Marˆcelja, 1980), "
        "as do reservoirs (Lukoševičius & Jaeger, 2009) and spiking networks (O’Connor & Welling, 2016)."
    )}, {"page_num": 2, "text": (
        "References\n\nChung, J., & Bengio, Y. (2014). Evaluation of gated networks. arXiv:1412.3555. "
        "Cireşan, D., & Meier, U. (2012). Multi-column networks. In CVPR (pp. 3642–3649). "
        "Lukoševičius, M., & Jaeger, H. (2009). Reservoir computing. Computer Science Review, 3, 127–149. "
        "Marˆcelja, S. (1980). Responses of simple cells. JOSA, 70, 1297–1300. "
        "O’Connor, P., & Welling, M. (2016). Deep spiking networks. arXiv:1602.08323."
    )}]
    entries = parse_references(pages).entries
    assert [entry.split(",")[0] for entry in entries.values()] == ["Chung", "Cireşan", "Lukoševičius", "Marˆcelja", "O’Connor"]
    cited = [key for _, _, keys in citation_matches(pages[0]["text"], "author-year") for key in keys]
    assert len(cited) == 5 and all(resolve_key(key, entries) for key in cited)


def test_stray_numbered_marker_does_not_replace_author_year_list():
    pages = [{"page_num": 1, "text": "We tune (Akiba et al., 2019) on chips (Akopyan et al., 2015; Bal & Sengupta, 2024)."},
             {"page_num": 2, "text": "References\n\nAkiba, T., Sano, S., and Koyama, M. Optuna: a framework. In KDD, 2019.\n\n"
                                     "Akopyan, F., Sawada, J., and Modha, D. Truenorth: a chip. IEEE Trans., 2015. 1. Supplement\n\n"
                                     "Bal, M. and Sengupta, A. P-spikessm: spiking state space models. In ICLR, 2024."}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {"akiba2019", "akopyan2015", "bal2024"}


PLAIN_LIST = ("References 1. Gold, J. & Sekuler, A. Signal but not noise. Nature 402, 176–178 (1999). "
              "2. Lu, Z. L. & Dosher, B. A. External noise. Vis. Res. 38, 1183–1198 (1998). "
              "3. Kwon, M. & Legge, G. E. Spatial cutoffs. Vis. Res. 51, 1995–2007 (2011).")


def test_superscript_style_is_detected_for_plain_numbered_list():
    pages = [{"page_num": 1, "text": "Learning changes signal1 and noise is filtered by attention2,3."},
             {"page_num": 2, "text": PLAIN_LIST}]
    parsed = parse_references(pages)
    assert parsed.style == "superscript" and len(parsed.entries) == 3


def test_plain_numbered_list_cited_with_brackets_stays_bracket():
    pages = [{"page_num": 1, "text": "Learning changes signal [1] and noise is filtered [2, 3] after conv1 and conv2."},
             {"page_num": 2, "text": PLAIN_LIST}]
    assert parse_references(pages).style == "bracket"


def test_split_numbered_sections_are_merged_and_body_resumes():
    pages = [{"page_num": 1, "text": "Introduction\nBrains age1 and models learn2,3."},
             {"page_num": 2, "text": PLAIN_LIST},
             {"page_num": 3, "text": "**Methods**\n\nWe train on the ABCD dataset4 and on OASIS5 scans."},
             {"page_num": 4, "text": "**References** 4. Haist, F. & Jernigan, T. L. ABCD release. (2023). "
                                     "5. LaMontagne, P. J. et al. OASIS-3. Preprint (2019)."}]
    parsed = parse_references(pages)
    assert list(parsed.entries) == ["1", "2", "3", "4", "5"]
    assert parsed.entry_pages["3"] == 2 and parsed.entry_pages["4"] == 4
    assert parsed.start_page == 2
    contexts = collect_contexts(pages, "4", style="superscript")
    assert [(c["page_num"], c["section"]) for c in contexts] == [(3, "method")]
    assert "ABCD dataset" in extract_citation_context(pages, "4", style="superscript")


def test_headerless_list_after_body_is_found():
    entries = [f"[{n}] A. Author{n} and B. Writer. Paper number {n}. In ICML, 20{10 + n}." for n in range(1, 7)]
    pages = [{"page_num": 1, "text": "We follow [1] and [2]."}, {"page_num": 2, "text": "As shown in [3-6], it works."},
             {"page_num": 3, "text": "\n\n".join(entries)}]
    parsed = parse_references(pages)
    assert len(parsed.entries) == 6 and parsed.start_page == 3
    assert [c["page_num"] for c in collect_contexts(pages, "3")] == [2]


def test_headerless_author_year_list_after_body_is_found():
    names = ("Smith", "Jones", "Brown", "Clark", "Davis", "Evans")
    entries = [f"{name}, A., and Moore, B. A study of topic {n}. Journal of Things, 20{10 + n}." for n, name in enumerate(names)]
    pages = [{"page_num": 1, "text": "Prior work (Smith & Moore, 2010) exists."}, {"page_num": 2, "text": "We close here."},
             {"page_num": 3, "text": "\n\n".join(entries)}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {f"{name.lower()}20{10 + n}" for n, name in enumerate(names)}
    assert parsed.start_page == 3 and parsed.style == "author-year"


def test_documents_without_references_stay_empty():
    slides = [{"page_num": 1, "text": "Chapter 1"}, {"page_num": 2, "text": (
        "1. Introduction\n2. Packet switching\n3. Circuit switching\n4. Delay\n5. Throughput\n6. Security")}]
    report = [{"page_num": 1, "text": "Annual report"}, {"page_num": 2, "text": (
        "Sales rose in 2021. However, Asia fell in 2022. Moreover, Europe grew in 2023. In June 2024, we opened an office. "
        "Finally, costs fell in 2025. Next, the board met in 2026.")}]
    for pages in (slides, report):
        parsed = parse_references(pages)
        assert (parsed.entries, parsed.style, parsed.start_page) == ({}, None, None)


def test_uncited_reference_is_kept_with_its_entry_page():
    pages = [{"page_num": 1, "text": "We follow [1]."},
             {"page_num": 2, "text": "References\n\n[1] A. Author. Cited paper. 2020."},
             {"page_num": 3, "text": "[2] B. Writer. Never cited paper. 2021."}]
    parsed = parse_references(pages)
    assert parsed.entry_pages == {"1": 2, "2": 3}
    assert collect_contexts(pages, "2") == []


def test_lettered_appendix_after_references_is_body_again():
    pages = [{"page_num": 1, "text": "We follow [1]."},
             {"page_num": 2, "text": "References\n\n[1] A. Author. Cited paper. 2020.\n\n**A** **Data and prompts**\n\nThe data follows [1]."}]
    assert parse_references(pages).entries == {"1": "A. Author. Cited paper. 2020."}
    assert [c["section"] for c in collect_contexts(pages, "1")] == ["unknown", "appendix"]


def test_title_that_looks_like_an_author_does_not_split_an_entry():
    """"Old Optimizer, New Norm" has the shape of "Surname, Name", and the first half would lose its year."""
    pages = [{"page_num": 1, "text": "Norms matter (Bernstein and Newhouse 2024) as do others (Bi et al. 2024)."},
             {"page_num": 2, "text": "References\n\nBernstein, Jeremy and Laker Newhouse. Old Optimizer, New Norm: An Anthology. 2024. "
                                     "arXiv: 2409.20325.\n\nBi, Xiao et al. Deepseek llm. 2024. arXiv: 2401.02954."}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {"bernstein2024", "bi2024"}
    assert "Old Optimizer, New Norm" in parsed.entries["bernstein2024"]


def test_prose_after_an_author_year_list_is_not_a_reference():
    pages = [{"page_num": 1, "text": "Conformers (Song et al. 2022) and ATM (Zhou et al. 2024) decode EEG."},
             {"page_num": 2, "text": "References\n\nSong, Y.; and Gao, X. 2022. Eeg conformer. IEEE Trans. "
                                     "Zhou, Q.; and He, H. 2024. Clip-mused. In ICLR."},
             {"page_num": 3, "text": "Below, we provide details of (Song et al. 2022).\n\n"
                                     "Thus, ViEEG gains come from segmentation (Zhou et al. 2024). "
                                     "Notably, ViEEG stays fast (Song et al. 2022)."}]
    assert set(parse_references(pages).entries) == {"song2022", "zhou2024"}


@pytest.mark.parametrize("heads", [
    ["Under review as a conference paper at ICLR 2025"] * 3,
    ["A. Glorot et al. / Neural Networks 111 (2019) 47–63 59", "60 A. Glorot et al. / Neural Networks 111 (2019) 47–63",
     "A. Glorot et al. / Neural Networks 111 (2019) 47–63 61"],
], ids=["alone", "with the page number"])
def test_running_heads_stay_out_of_entries(heads):
    pages = [{"page_num": 1, "text": f"{heads[0]}\nGiven (Glorot et al., 2011) and (Grootswagers & Hebart, 2022)."},
             {"page_num": 2, "text": f"{heads[1]}\nReferences\n\nXavier Glorot, Antoine Bordes, and Yoshua Bengio. Deep sparse rectifiers. "
                                     "In AISTATS, pp. 315–323. JMLR Workshop and Conference Proceedings, 2011."},
             {"page_num": 3, "text": f"{heads[2]}\n\nTijl Grootswagers and Martin N Hebart. Human eeg recordings. Scientific Data, 2022."}]
    parsed = parse_references(pages)
    assert set(parsed.entries) == {"glorot2011", "grootswagers2022"}
    assert not any("Under review" in text or "Neural Networks" in text for text in parsed.entries.values())


def test_organisation_is_keyed_by_the_word_next_to_the_year():
    pages = [{"page_num": 1, "text": "Prices (TypeSafe AI, 2026a) and models (TypeSafe AI, 2026b) are public."},
             {"page_num": 2, "text": "References\n\nTypeSafe AI. 2026a. Pricing. Accessed 20 September 2026.\n\n"
                                     "TypeSafe AI. 2026b. Models. Accessed 20 September 2026."}]
    assert set(parse_references(pages).entries) == {"ai2026a", "ai2026b"}


def test_a_cited_organisation_without_a_comma_starts_an_entry():
    # "Mamba" and "Agents" are cited like authors in a table, but they are titles in the list.
    body = {"page_num": 1, "text": "Models (Anthropic, 2024; OpenAI, 2023; Google DeepMind, 2025) plan (Cheng et al., 2026; Gu & Dao, 2024; "
                                   "Wu et al., 2024) better than Mamba (2024) and Agents (2024)."}
    lists = {
        "surname first": "Anthropic. Claude 3 model card, 2024.\n\nCheng, S., and Ho, J. Reasoning. In AAAI, 2026. 2, 6\n\n"
                         "Google DeepMind. Gemini Diffusion, 2025. URL https://deepmind.google. 1\n\n"
                         "Gu, A. and Dao, T. Mamba: Linear-time sequence modeling. In COLM, 2024.\n\n"
                         "OpenAI. GPT-4 technical report. arXiv:2303.08774, 2023. Wu, Q., and Li, R. Agents. Nature. A preprint, 2024.",
        "given name first": "Anthropic. Claude 3 model card, 2024.\n\nShan Cheng and Jo Ho. Reasoning. In AAAI, 2026.\n\n"
                            "Google DeepMind. Gemini Diffusion, 2025. URL https://deepmind.google.\n\n"
                            "Albert Gu and Tri Dao. Mamba: Linear-time sequence modeling. In COLM, 2024.\n\n"
                            "OpenAI. GPT-4 technical report. arXiv:2303.08774, 2023.\n\nQi Wu and Rui Li. Agents. Nature. A preprint, 2024.",
    }
    for name, text in lists.items():
        entries = parse_references([body, {"page_num": 2, "text": "References\n\n" + text}]).entries
        assert list(entries) == ["anthropic2024", "cheng2026", "deepmind2025", "gu2024", "openai2023", "wu2024"], name
        assert entries["openai2023"].endswith("2023.") and entries["wu2024"].endswith("Agents. Nature. A preprint, 2024."), name


def test_numbered_list_cited_by_author_and_year():
    pages = [{"page_num": 1, "text": "SSMs (Gu, Goel, and Ré 2022; Vaswani et al. 2017) and Kalman (1960) [0, 1]."},
             {"page_num": 2, "text": "References\n\n"
              "[1] Albert Gu, Karan Goel, and Christopher Ré. “Efficiently Modeling Long Sequences”. In: ICLR. 2022.\n\n"
              "[2] Rudolph Emil Kalman. “A New Approach to Linear Filtering”. In: (1960).\n\n"
              "[3] Ashish Vaswani, Noam Shazeer, and Niki Parmar. “Attention Is All You Need”. In: NeurIPS. 2017."}]
    parsed = parse_references(pages)
    assert parsed.style == "author-year"
    assert list(parsed.entries) == ["gu2022", "kalman1960", "vaswani2017"]
    assert parsed.entries["kalman1960"].startswith("Rudolph Emil Kalman")


def test_papers_of_one_author_and_year_are_told_apart_by_the_second_author():
    body = "S4 (Gu, Goel, and Ré 2022), S4D (Gu, Gupta, et al. 2022), both by Gu et al. (2022)."
    entries = ["Gu, A., Goel, K., and Ré, C. Efficiently modeling long sequences. ICLR, 2022.",
               "Gu, A., Gupta, A., Goel, K., and Ré, C. On the parameterization of S4D. NeurIPS, 2022.",
               "Gu, A., Johnson, I., and Ré, C. How to train your HiPPO. arXiv, 2022."]
    parsed = parse_references([{"page_num": 1, "text": body}, {"page_num": 2, "text": "References\n\n" + "\n\n".join(entries)}])
    assert parsed.entries == {"gu+goel2022": entries[0], "gu+gupta2022": entries[1], "gu2022": entries[2]}
    assert not parsed.ambiguous


def test_a_reference_that_cannot_be_told_apart_stays_in_the_list():
    entries = ["Gu, A. First paper. ICLR, 2022.", "Gu, A. Second paper. NeurIPS, 2022."]
    parsed = parse_references([{"page_num": 1, "text": "As shown (Gu, 2022)."},
                               {"page_num": 2, "text": "References\n\n" + "\n\n".join(entries)}])
    assert list(parsed.entries.values()) == entries
    assert list(parsed.entries)[0] == "gu2022" and parsed.ambiguous == {"gu2022"}


def test_numbering_continues_after_an_unusual_name():
    names = ["Adams, A.", "Šali, A.", "wwPDB Consortium.", "van der Maaten, L.", "\u2217Unusual, B.", "Zhang, Y."]
    text = " ".join(f"{n}. {name} Title of paper {n}. 20{10 + n}." for n, name in enumerate(names, 1))
    parsed = parse_references([{"page_num": 1, "text": "We follow [1] and [6]."}, {"page_num": 2, "text": f"References\n\n{text}"}])
    assert list(parsed.entries) == ["1", "2", "3", "4", "6"]
    assert parsed.entries["6"] == "Zhang, Y. Title of paper 6. 2016."


def test_headerless_list_split_around_the_methods():
    entry = "{0}. Author{0}, A. & Writer, B. Study {0} of proteins. J. Things **{0}**, 1–9 (20{1})."
    first, second = (" ".join(entry.format(n, 10 + n % 10) for n in part) for part in (range(1, 21), range(21, 31)))
    pages = [{"page_num": 1, "text": "Proteins matter1,2 in biology20 a lot, and folding5–12 is hard."},
             {"page_num": 2, "text": f"We conclude3.\n\n**Online content**\n\nMore is available online.\n\n{first}\n\nPublisher’s note Springer."},
             {"page_num": 3, "text": "**Article** **Methods**\n\nWe trained a network21 and searched databases22 as in ref.4." + " The training set is large." * 40},
             {"page_num": 4, "text": f"Code is available at https://github.com/x. {second}\n\nAcknowledgements We thank our colleagues30."}]
    parsed = parse_references(pages)
    assert list(parsed.entries) == [str(n) for n in range(1, 31)] and parsed.style == "superscript"
    assert parsed.entries["20"].endswith("(2010).")
    assert (parsed.start_page, parsed.entry_pages["21"]) == (2, 4)
    assert [c["page_num"] for c in collect_contexts(pages, "21", style="superscript")] == [3]
    assert [c["page_num"] for c in collect_contexts(pages, "30", style="superscript")] == [4]


def test_a_long_author_index_does_not_stall_the_server():
    import time
    from itertools import product
    names = ["".join(letters).capitalize() for letters in product("abcde", repeat=5)][:2000]
    index = [f"{name}, {name[1].upper()}. {number % 300}, {number % 211}" for number, name in enumerate(names)]
    pages = [{"page_num": 1, "text": "Body"}, *({"page_num": page + 2, "text": "\n\n".join(index[page * 50:(page + 1) * 50])}
                                               for page in range(40))]
    started = time.perf_counter()
    assert parse_references(pages).entries == {}
    assert time.perf_counter() - started < 3


@pytest.mark.parametrize("sentence", ["Table Lookup. The value is read. ", "OpenAI. The value of 2019 is read. "])
def test_a_long_text_after_the_heading_does_not_stall_the_server(sentence):
    import time
    pages = [{"page_num": 1, "text": "We follow Smith et al. (2020) and OpenAI (2023)."},
             {"page_num": 2, "text": "References\n\nFoundation. " + sentence * 4000}]
    started = time.perf_counter()
    parse_references(pages)
    assert time.perf_counter() - started < 3


@pytest.mark.parametrize("heading", ["♢参 考 文 献♢", "参考文献", "参考文献(References)", "References:", "引用文献"])
def test_a_japanese_list_with_names_as_keys(heading):
    pages = [{"page_num": 1, "text": "要約手法[Lei 16,奥村12]がある．"},
             {"page_num": 2, "text": heading + "\n\n[Lei 16] Lei, T.: Rationalizing neural predictions, in Proc. of EMNLP (2016)\n\n"
                                     "[奥村12] 奥村 学：トピックモデル (2012)\n\n著 者 紹 介\n\n奥村 学は東京の研究者である．"}]
    parsed = parse_references(pages)
    assert parsed.entries == {"Lei 16": "Lei, T.: Rationalizing neural predictions, in Proc. of EMNLP (2016)", "奥村12": "奥村 学:トピックモデル (2012)"}
    assert parsed.style == "bracket"
    assert [c["page_num"] for c in collect_contexts(pages, "奥村12", style="bracket")] == [1]


@pytest.mark.parametrize("heading", ["附录 A 证明", "作者简介"])
def test_a_chinese_list_in_full_width_letters(heading):
    pages = [{"page_num": 1, "text": "深度学习［１－２］得到广泛应用．"},
             {"page_num": 2, "text": f"参考文献\n\n［１］ Ｈｉｎｔｏｎ Ｇ Ｅ．Ｎａｔｕｒｅ，２００６．\n\n［２］ 张荣．计算机学报，２０１８．\n\n{heading}\n\n定理１的证明．"}]
    parsed = parse_references(pages)
    assert parsed.entries == {"1": "Hinton G E.Nature,2006.", "2": "张荣.计算机学报,2018."} and parsed.style == "bracket"


def test_a_sentence_about_references_is_no_heading():
    pages = [{"page_num": 1, "text": "参考文献の数は次のとおり．\n\n[Lei 16] を参照．"}]
    assert parse_references(pages).entries == {}


@pytest.mark.parametrize("heading", ["부록-A: 크리깅 모델", "♢付 録♢", "저자 소개"])
def test_a_korean_list_with_numbers_in_parentheses(heading):
    pages = [{"page_num": 1, "text": "크리깅 모델은 널리 쓰인다.(1)"},
             {"page_num": 2, "text": f"참고문헌\n\n(1) Kim, M. S., 2008, “Basic Theory,” FunctionBay, Inc. (2) 이재훈, 2003, “최적 설계,” Vol. 16, No. 4\n\n{heading}\n\n이 논문의 모델이다."}]
    assert parse_references(pages).entries == {"1": "Kim, M. S., 2008, “Basic Theory,” FunctionBay, Inc.", "2": "이재훈, 2003, “최적 설계,” Vol. 16, No. 4"}


def test_raised_numbers_in_round_brackets_cite_a_list_numbered_in_the_same_way():
    """Journals of the Korean Society of Mechanical Engineers."""
    pages = [{"page_num": 1, "text": "매체의 거동을 해석하는 방법이 제안되었다.(1) 제어기의 이득 값을 찾는 연구가 있다.(2,3) 종이는 다음 식 (4)와 같다."},
             {"page_num": 2, "text": "참고문헌\n\n(1) Simpson, T. W., 2001, Kriging Models, Vol. 39. (2) Lee, J. H., 2003, Optimum Design, Vol. 16. "
                                     "(3) Cha, H. Y., 2007, Paper Feeding."}]
    parsed = parse_references(pages)
    assert parsed.style == "superscript" and list(parsed.entries) == ["1", "2", "3"]
