from services.chunker import parse_tagged_translation, split_into_chunks, tag_source_text

CODE = "```\nfunc f() {\n    let a = 1\n\n    print(a)\n}\n```"


def test_fenced_code_passes_through_translation_verbatim():
    tagged, sentences = tag_source_text(f"Call it. Then stop.\n\n{CODE}\n\nDone.")
    assert sentences == ["Call it.", "Then stop.", "Done."]
    assert tagged == f"[S0] Call it. [S1] Then stop.\n\n{CODE}\n\n[S2] Done."
    assert any(CODE in chunk for chunk in split_into_chunks(tagged, max_chars=30))

    cleaned, pairs = parse_tagged_translation(f"[S0] 호출한다.  [S1] 멈춘다.\n\n{CODE}\n\n\n[S2] 끝.", sentences)
    assert cleaned.startswith(f"호출한다. 멈춘다.\n\n{CODE}\n\n")  # code keeps indentation and its blank line
    assert [pair["trans"] for pair in pairs] == ["호출한다.", "멈춘다.", "끝."]
