import json
import pytest

from services.bibtex import (
    STANDARD_ENTRY_TYPES,
    parse_bibtex,
    parse_bibtex_file_field,
    parse_csl_json,
    serialize_bibtex,
    serialize_csl_json,
    serialize_ris,
)


def test_standard_entry_types():
    assert STANDARD_ENTRY_TYPES == frozenset(
        {
            "article",
            "inproceedings",
            "incollection",
            "book",
            "phdthesis",
            "mastersthesis",
            "techreport",
            "misc",
        }
    )


def test_parse_bibtex_nested_braces_strings_concat_and_diacritics():
    bib = r"""
    @preamble{"\newcommand{\noopsort}[1]{}"}
    @comment{This comment block should be skipped completely, even with {nested} braces.}
    @string{nips = "Advances in Neural Information Processing Systems"}

    @inproceedings{vaswani2017,
      title={{Attention} Is All You Need},
      author={Vaswani, Ashish and M{\"u}ller, Jos{\'e}},
      booktitle=nips # " (NeurIPS)",
      year=2017,
      pages={5998--6008},
      doi={10.48550/arXiv.1706.03762},
      keywords={transformers, attention},
      file={Full Text:files/12/vaswani.pdf:application/pdf}
    }
    """
    entries = parse_bibtex(bib)
    assert len(entries) == 1
    entry = entries[0]

    assert entry["citekey"] == "vaswani2017"
    assert entry["entry_type"] == "inproceedings"
    assert entry["title"] == "Attention Is All You Need"
    assert entry["authors"] == ["Ashish Vaswani", "José Müller"]
    assert entry["booktitle"] == "Advances in Neural Information Processing Systems (NeurIPS)"
    assert entry["venue"] == "Advances in Neural Information Processing Systems (NeurIPS)"
    assert entry["journal"] is None
    assert entry["year"] == 2017
    assert entry["pages"] == "5998-6008"
    assert entry["doi"] == "10.48550/arXiv.1706.03762"
    assert entry["arxiv_id"] == "1706.03762"
    assert entry["tags"] == ["transformers", "attention"]
    assert entry["files"] == [
        {
            "description": "Full Text",
            "path": "files/12/vaswani.pdf",
            "mime": "application/pdf",
        }
    ]
    assert entry["volume"] is None
    assert entry["issue"] is None
    assert entry["publisher"] is None
    assert entry["url"] is None
    assert entry["note"] is None


def test_bibtex_roundtrip_escapes_special_chars_and_preserves_acronyms():
    original = [
        {
            "citekey": "smith2024llm",
            "entry_type": "article",
            "title": "Evaluating LLM & GPT-4 Accuracy at 100% on fast_eval Benchmarks",
            "authors": ["Alice Smith", "José Müller", "OpenAI, Inc."],
            "year": 2024,
            "venue": "Journal of AI & ML_Systems",
            "booktitle": None,
            "journal": "Journal of AI & ML_Systems",
            "volume": "12",
            "issue": "3",
            "pages": "45-67",
            "publisher": "A&B Press",
            "doi": "10.1000/llm_test.2024",
            "arxiv_id": "2401.12345",
            "url": "https://example.org/papers/gpt_4?a=1&b=2",
            "tags": ["LLM", "GPT-4", "R&D_eval"],
            "files": [
                {
                    "description": "Main: PDF",
                    "path": "files/1/a;b.pdf",
                    "mime": "application/pdf",
                }
            ],
            "note": "50% faster & 100% reproducible on gpu_0",
        }
    ]

    rendered = serialize_bibtex(original)
    # Must escape special TeX chars in prose fields and protect acronyms in title.
    assert r"\%" in rendered
    assert r"\&" in rendered
    assert r"\_" in rendered
    assert "{LLM}" in rendered
    assert "{GPT-4}" in rendered
    assert "pages = {45--67}" in rendered

    reparsed = parse_bibtex(rendered)
    assert reparsed == original


def test_ris_and_csl_json_roundtrip():
    entries = [
        {
            "citekey": "vaswani2017attention",
            "entry_type": "inproceedings",
            "title": "Attention Is All You Need",
            "authors": ["Ashish Vaswani", "José Müller"],
            "year": 2017,
            "venue": "NeurIPS",
            "booktitle": "NeurIPS",
            "journal": None,
            "volume": "30",
            "issue": "1",
            "pages": "5998-6008",
            "publisher": "Curran Associates",
            "doi": "10.48550/arXiv.1706.03762",
            "arxiv_id": "1706.03762",
            "url": "https://arxiv.org/abs/1706.03762",
            "tags": ["transformers", "attention"],
            "files": [],
            "note": "Seminal paper",
        },
        {
            "citekey": "lecun2015deep",
            "entry_type": "article",
            "title": "Deep learning",
            "authors": ["Yann LeCun", "Yoshua Bengio", "Geoffrey Hinton"],
            "year": 2015,
            "venue": "Nature",
            "booktitle": None,
            "journal": "Nature",
            "volume": "521",
            "issue": "7553",
            "pages": "436-444",
            "publisher": "Nature Publishing Group",
            "doi": "10.1038/nature14539",
            "arxiv_id": None,
            "url": "https://doi.org/10.1038/nature14539",
            "tags": ["deep learning"],
            "files": [],
            "note": None,
        },
    ]

    ris = serialize_ris(entries)
    assert "TY  - CONF" in ris
    assert "TY  - JOUR" in ris
    assert "AU  - Vaswani, Ashish" in ris
    assert "AU  - Müller, José" in ris
    assert "TI  - Attention Is All You Need" in ris
    assert "PY  - 2017" in ris
    assert "T2  - NeurIPS" in ris
    assert "JO  - Nature" in ris
    assert "VL  - 30" in ris
    assert "IS  - 1" in ris
    assert "SP  - 5998" in ris
    assert "EP  - 6008" in ris
    assert "PB  - Curran Associates" in ris
    assert "DO  - 10.48550/arXiv.1706.03762" in ris
    assert "UR  - https://arxiv.org/abs/1706.03762" in ris
    assert "KW  - transformers" in ris
    assert "ER  -" in ris

    csl = serialize_csl_json(entries)
    assert len(csl) == 2
    assert csl[0]["id"] == "vaswani2017attention"
    assert csl[0]["type"] == "paper-conference"
    assert csl[0]["author"] == [
        {"family": "Vaswani", "given": "Ashish"},
        {"family": "Müller", "given": "José"},
    ]
    assert csl[0]["issued"] == {"date-parts": [[2017]]}
    assert csl[0]["container-title"] == "NeurIPS"
    assert csl[0]["DOI"] == "10.48550/arXiv.1706.03762"

    # Round-trip both as list[dict] and as JSON string
    parsed_from_list = parse_csl_json(csl)
    parsed_from_str = parse_csl_json(json.dumps(csl))
    assert parsed_from_list == parsed_from_str
    assert parsed_from_list == entries


def test_latex_diacritics_commands_and_utf8_preserved():
    bib = r"""
    @article{diacritics2020,
      author = {Fran\c{c}ois, Ch\^ateau and S{\o}ren, {\AA}ngstr{\"o}m and Stra{\ss}e, G\`{a}bor and N\~{u}nez, P{\'e}ter and Erd\H{o}s, P{\'a}l and {\'\i}ris, D\v{z}enita and G{\aa}rd, {\O}yvind},
      title = {A -- B --- C with 한국어 and 日本語 and "quoted" text},
      journal = "Proc. of \"Special\" Reviews",
      year = 2020
    }
    """
    entries = parse_bibtex(bib)
    assert len(entries) == 1
    entry = entries[0]
    assert entry["authors"] == [
        "Château François",
        "Ångström Søren",
        "Gàbor Straße",
        "Péter Nũnez",
        "Pál Erdős",
        "Dženita íris",
        "Øyvind Gård",
    ]
    assert entry["title"] == 'A – B — C with 한국어 and 日本語 and "quoted" text'
    assert entry["journal"] == 'Proc. of "Special" Reviews'


def test_parse_bibtex_file_field_variants():
    assert parse_bibtex_file_field("") == []
    assert parse_bibtex_file_field("   ") == []

    multi = (
        r"Paper\: Main:files/12/a\;b.pdf:application/pdf;"
        r":files/12/supp\\1.pdf:application/pdf;"
        r"WinPDF:C\:/Users/alice/paper.pdf:application/pdf"
    )
    parsed = parse_bibtex_file_field(multi)
    assert parsed == [
        {
            "description": "Paper: Main",
            "path": "files/12/a;b.pdf",
            "mime": "application/pdf",
        },
        {
            "description": "",
            "path": r"files/12/supp\1.pdf",
            "mime": "application/pdf",
        },
        {
            "description": "WinPDF",
            "path": "C:/Users/alice/paper.pdf",
            "mime": "application/pdf",
        },
    ]


def test_doi_and_arxiv_extraction_sources():
    bib = """
    @misc{from_eprint,
      title = {Eprint Paper},
      eprint = {2305.10403v2},
      archivePrefix = {arXiv},
      doi = {https://doi.org/10.1234/example.1}
    }
    @misc{from_arxiv_field,
      title = {Arxiv Field Paper},
      arxiv = {arXiv:2103.00020},
      doi = {doi: 10.5555/test}
    }
    @misc{from_url,
      title = {URL Paper},
      url = {https://arxiv.org/pdf/1910.10683.pdf},
      doi = {http://dx.doi.org/10.9999/abc}
    }
    @misc{non_arxiv_eprint,
      title = {HAL Paper},
      eprint = {hal-01234567},
      archivePrefix = {HAL}
    }
    """
    entries = parse_bibtex(bib)
    assert len(entries) == 4

    assert entries[0]["doi"] == "10.1234/example.1"
    assert entries[0]["arxiv_id"] == "2305.10403v2"

    assert entries[1]["doi"] == "10.5555/test"
    assert entries[1]["arxiv_id"] == "2103.00020"

    assert entries[2]["doi"] == "10.9999/abc"
    assert entries[2]["arxiv_id"] == "1910.10683"

    assert entries[3]["arxiv_id"] is None


def test_parentheses_entry_chained_strings_and_corporate_authors():
    bib = """
    @string(base = "Proceedings of ")
    @string(icml = base # "ICML")
    @conference(corp2023,
      author = {{Research and Development Lab} and van der Waals, Johannes and Ford, Jr., Henry},
      title = "Corporate \\"Quoted\\" Study",
      booktitle = icml,
      year = 2023
    )
    """
    entries = parse_bibtex(bib)
    assert len(entries) == 1
    entry = entries[0]
    assert entry["entry_type"] == "inproceedings"
    assert entry["citekey"] == "corp2023"
    assert entry["authors"] == [
        "Research and Development Lab",
        "Johannes van der Waals",
        "Henry Ford, Jr.",
    ]
    assert entry["title"] == 'Corporate "Quoted" Study'
    assert entry["booktitle"] == "Proceedings of ICML"


def test_malformed_and_deeply_nested_bibtex_handled_gracefully():
    deep_open = "{" * 5000
    deep_close = "}" * 5000
    bib = f"""
    stray text @@@ not an entry
    @article{{valid1, title = {{First Good}}, year = 2021}}
    @article{{deep, title = {{{deep_open}Deep{deep_close}}}, year = 2022}}
    @article{{broken_missing_eq, foo bar, title = {{Still Parsed}}, year = 2023}}
    @article{{unclosed, title = {{Never closed
    """
    entries = parse_bibtex(bib)
    keys = [e["citekey"] for e in entries]
    assert "valid1" in keys
    assert "deep" in keys
    deep_entry = next(e for e in entries if e["citekey"] == "deep")
    assert deep_entry["title"] == "Deep"
    broken_entry = next(e for e in entries if e["citekey"] == "broken_missing_eq")
    assert broken_entry["title"] == "Still Parsed"


def test_csl_json_all_entry_types_and_edge_cases():
    assert parse_csl_json("") == []
    assert parse_csl_json([]) == []
    assert serialize_bibtex([]) == ""
    assert serialize_ris([]) == ""
    assert serialize_csl_json([]) == []

    with pytest.raises(ValueError):
        parse_csl_json("{not valid json")

    all_types = [
        {
            "citekey": f"key_{etype}",
            "entry_type": etype,
            "title": f"Title for {etype}",
            "authors": ["Ada Lovelace"],
            "year": 2020,
            "venue": "Venue" if etype in {"article", "inproceedings", "incollection"} else None,
            "booktitle": "Venue" if etype in {"inproceedings", "incollection"} else None,
            "journal": "Venue" if etype == "article" else None,
            "volume": None,
            "issue": None,
            "pages": None,
            "publisher": "Pub",
            "doi": None,
            "arxiv_id": None,
            "url": None,
            "tags": [],
            "files": [],
            "note": None,
        }
        for etype in sorted(STANDARD_ENTRY_TYPES)
    ]
    roundtripped = parse_csl_json(serialize_csl_json(all_types))
    assert [e["entry_type"] for e in roundtripped] == sorted(STANDARD_ENTRY_TYPES)


def test_percent_comments_tilde_spaces_and_special_roundtrip():
    bib = r"""
    % @article{commented_out, title = {Ignored}, year = 1999}
    @article{active2025,
      author = {J.~R. Smith and {Barnes and Noble}},
      % old comment without comma
      title = {Using \emph{Fast} \{LLM\} on C:\textbackslash{}data with ~50\% gain & $O(n)$ #1 ^2},
      url = {https://arxiv.org/abs/hep-th/9901001/},
      year = 2025
    }
    """
    entries = parse_bibtex(bib)
    assert len(entries) == 1
    entry = entries[0]
    assert entry["citekey"] == "active2025"
    assert entry["authors"] == ["J. R. Smith", "Barnes and Noble"]
    assert entry["title"] == r"Using Fast {LLM} on C:\data with 50% gain & $O(n)$ #1 ^2"
    assert entry["arxiv_id"] == "hep-th/9901001"
    assert entry["year"] == 2025

    # Round-trip entry with literal ~, ^, #, $, {}, and \
    entry["title"] = r"Approx ~50% of {LLM} & C:\path #1 $x^2$"
    reparsed = parse_bibtex(serialize_bibtex([entry]))
    assert reparsed == [entry]


def test_citekey_sanitization_strips_percent_hash_tilde():
    """Important #9: %, #, and ~ must be stripped from citekeys in both bibtex and bibliography."""
    from services.bibliography import normalize_bibliography

    dirty_key = "smith%2024#draft~v1"
    serialized = serialize_bibtex([{"citekey": dirty_key, "entry_type": "article", "title": "Clean Key", "year": 2024}])
    reparsed = parse_bibtex(serialized)
    assert len(reparsed) == 1
    assert reparsed[0]["citekey"] == "smith2024draftv1"
    assert all(ch not in reparsed[0]["citekey"] for ch in "%#~")

    norm = normalize_bibliography({"citekey": dirty_key, "title": "Clean Key", "year": 2024})
    assert norm["citekey"] == "smith2024draftv1"
    assert all(ch not in norm["citekey"] for ch in "%#~")


def test_verbatim_fields_roundtrip_with_braces_and_backslashes():
    entries = [
        {
            "citekey": "braces_url_2025",
            "entry_type": "misc",
            "title": "URL and File Braces",
            "authors": ["Ada Lovelace"],
            "year": 2025,
            "venue": None,
            "booktitle": None,
            "journal": None,
            "volume": None,
            "issue": None,
            "pages": None,
            "publisher": None,
            "doi": "10.1000/a{b}c",
            "arxiv_id": None,
            "url": "https://example.org/items/{id}",
            "tags": [],
            "files": [
                {
                    "description": "Draft {v1}",
                    "path": "files/{id}/paper.pdf",
                    "mime": "application/pdf",
                }
            ],
            "note": "First note survives",
        },
        {
            "citekey": "backslash_brace_2025",
            "entry_type": "article",
            "title": "Adversarial Backslash Brace",
            "authors": ["Alan Turing"],
            "year": 2025,
            "venue": "Journal",
            "booktitle": None,
            "journal": "Journal",
            "volume": None,
            "issue": None,
            "pages": None,
            "publisher": None,
            "doi": r"10.1000/a\}b\\",
            "arxiv_id": None,
            "url": r"https://example.org/a\}b\c",
            "tags": [],
            "files": [
                {
                    "description": r"Draft {v1} \}",
                    "path": r"files/a\}b\c.pdf",
                    "mime": "application/pdf",
                }
            ],
            "note": "Trailing note must survive",
        },
    ]

    rendered = serialize_bibtex(entries)
    reparsed = parse_bibtex(rendered)
    assert reparsed == entries

    # Third-party BibTeX files that escape _, %, &, # in doi/url still unescape cleanly.
    external = r"""
    @misc{ext_esc,
      title = {External},
      doi = {10.1000/a\_b},
      url = {https://example.org/a\_b\%20c\&d\#e}
    }
    """
    ext_parsed = parse_bibtex(external)
    assert ext_parsed[0]["doi"] == "10.1000/a_b"
    assert ext_parsed[0]["url"] == "https://example.org/a_b%20c&d#e"


def test_deeply_nested_latex_accents_do_not_overflow_recursion():
    nested_closed = r'\"{' * 1500 + "u" + "}" * 1500
    nested_unclosed = r'\"{' * 1500 + "u"
    bib = (
        f"@article{{deep_accents, title = {{{nested_closed}}}, year = 2024}}\n"
        f"@article{{multi_accent, title = {{\\d{{\\^{{e}}}} \\'{{\\i}} \\~{{}}}}, year = 2024}}\n"
        f"@article{{unclosed_accents, title = {{{nested_unclosed}}}}}\n"
    )
    entries = parse_bibtex(bib)
    assert len(entries) == 3
    assert entries[0]["citekey"] == "deep_accents"
    assert entries[0]["year"] == 2024
    assert entries[0]["title"]  # non-empty, did not raise RecursionError
    assert entries[1]["title"] == "ệ í ~"
    assert entries[2]["citekey"] == "unclosed_accents"
    assert entries[2]["title"]


def test_string_macro_dotted_names_and_percent_comments():
    bib = """
    @string{
      % comment before dotted macro name
      proc.icml = % comment before macro value
        "Proceedings of " # "ICML" % trailing comment
    }
    @inproceedings{icml2024,
      title = {Dotted Macro Test},
      booktitle = proc.icml # " 2024",
      year = 2024%inline comment
    }
    """
    entries = parse_bibtex(bib)
    assert len(entries) == 1
    assert entries[0]["citekey"] == "icml2024"
    assert entries[0]["booktitle"] == "Proceedings of ICML 2024"
    assert entries[0]["venue"] == "Proceedings of ICML 2024"
    assert entries[0]["year"] == 2024


