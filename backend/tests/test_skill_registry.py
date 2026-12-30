import logging
import re
import sys
from pathlib import Path
from unittest.mock import patch

from services.a2ui_protocol import (
    build_a2ui_prompt_instructions,
    compile_and_validate_surface,
    compile_and_validate_surface_with_reason,
)
from services.skill_registry import (
    build_skills_catalog_prompt,
    compute_skills_catalog_version,
    discover_skills,
    get_skill,
    get_skills_root,
    list_enabled_skills,
    render_a2ui_skill_prompt,
)


def test_discovers_builtin_a2ui_skill_and_compiles_embedded_examples():
    skills = discover_skills(use_cache=False)
    assert list(skills.keys()) == ["a2ui"]
    a2ui = skills["a2ui"]
    assert a2ui.name == "a2ui"
    assert a2ui.mode == "post_answer"
    assert a2ui.surfaces == ("single", "compare", "graph")
    assert a2ui.user_invocable is True
    assert a2ui.setting_flag == "enable_ui"
    assert get_skill("a2ui") == a2ui
    assert get_skill("nonexistent") is None

    blocks = re.findall(r"<a2ui>([\s\S]*?)</a2ui>", a2ui.body, flags=re.IGNORECASE)
    assert len(blocks) >= 2
    for idx, block in enumerate(blocks):
        surface = compile_and_validate_surface(
            block,
            surface_id=f"example_{idx}",
            allowed_doc_ids={"doc1"},
            total_pages_by_doc={"doc1": 10},
            default_doc_id="doc1",
            allow_sandbox_visual=False,
        )
        assert surface is not None, f"SKILL.md example #{idx} failed compilation"


def test_list_enabled_skills_respects_surface_and_setting_flag():
    assert [s.name for s in list_enabled_skills("single", {"enable_ui": True})] == ["a2ui"]
    assert list_enabled_skills("single", {"enable_ui": False}) == []
    assert list_enabled_skills("whiteboard", {"enable_ui": True}) == []
    assert [s.name for s in list_enabled_skills("compare")] == ["a2ui"]


def test_catalog_prompt_is_compact_and_version_digest_is_deterministic():
    skills = list_enabled_skills("single", {"enable_ui": True})
    catalog_sq = build_skills_catalog_prompt(skills, include_sq_hint=True)
    catalog_plain = build_skills_catalog_prompt(skills, include_sq_hint=False)
    assert "[AVAILABLE SKILLS]" in catalog_sq
    assert "MUST append ONE marker line" in catalog_sq
    assert "instead of Mermaid (```mermaid), ASCII art or HTML code:" in catalog_sq
    assert "<<<SKILL:name|short focus>>>" in catalog_sq
    assert "KaTeX" in catalog_sq
    assert "<<<SQ>>>" in catalog_sq
    assert "<<<SQ>>>" not in catalog_plain
    assert len(catalog_sq) < 750
    v1 = compute_skills_catalog_version(skills)
    assert len(v1) == 8 and v1 == compute_skills_catalog_version(skills)
    assert compute_skills_catalog_version([]) == ""
    assert build_skills_catalog_prompt([]) == ""


def test_skips_malformed_or_mismatched_skill_files_with_warning(tmp_path, caplog):
    (tmp_path / "good").mkdir()
    (tmp_path / "good" / "SKILL.md").write_text(
        "---\nname: good\ndescription: Valid skill.\nmode: pre_answer\nsurfaces: [single]\n---\nBody\n",
        encoding="utf-8",
    )
    (tmp_path / "multiline").mkdir()
    (tmp_path / "multiline" / "SKILL.md").write_text(
        "---\nname: multiline\ndescription: \"Quoted: skill\"\nuser_invocable: false\nsetting_flag: null\nsurfaces:\n  - compare\n  - graph\n---\nMulti body\n",
        encoding="utf-8",
    )
    (tmp_path / "mismatch").mkdir()
    (tmp_path / "mismatch" / "SKILL.md").write_text(
        "---\nname: other\ndescription: Wrong dir.\n---\nBody\n", encoding="utf-8",
    )
    (tmp_path / "unclosed").mkdir()
    (tmp_path / "unclosed" / "SKILL.md").write_text("---\nname: unclosed\ndescription: Missing end\n", encoding="utf-8")
    (tmp_path / "nodesc").mkdir()
    (tmp_path / "nodesc" / "SKILL.md").write_text("---\nname: nodesc\n---\nBody\n", encoding="utf-8")
    (tmp_path / "badmode").mkdir()
    (tmp_path / "badmode" / "SKILL.md").write_text(
        "---\nname: badmode\ndescription: Bad mode.\nmode: invalid_mode\n---\nBody\n",
        encoding="utf-8",
    )

    with caplog.at_level(logging.WARNING):
        found = discover_skills(tmp_path, use_cache=False)
    assert list(found.keys()) == ["good", "multiline"]
    assert found["good"].mode == "pre_answer"
    assert found["good"].surfaces == ("single",)
    assert found["multiline"].description == "Quoted: skill"
    assert found["multiline"].user_invocable is False
    assert found["multiline"].setting_flag is None
    assert found["multiline"].surfaces == ("compare", "graph")
    assert len(caplog.records) >= 4


def test_get_skills_root_resolves_env_and_frozen_meipass(tmp_path, monkeypatch):
    monkeypatch.setenv("EASYPAPER_SKILLS_DIR", str(tmp_path))
    assert get_skills_root() == tmp_path
    monkeypatch.delenv("EASYPAPER_SKILLS_DIR")
    with patch.object(sys, "frozen", True, create=True), patch.object(sys, "_MEIPASS", str(tmp_path), create=True):
        assert get_skills_root() == tmp_path / "skills"


def test_render_a2ui_skill_prompt_and_compile_reasons():
    from services.a2ui_protocol import compile_html_visual_surface_with_reason

    prompt = build_a2ui_prompt_instructions("single", document_mode="research", allow_sandbox_visual=False)
    assert '"BT"' in prompt and "stack" in prompt and "SandboxVisual" not in prompt
    prompt_with_sb = build_a2ui_prompt_instructions("single", document_mode="research", allow_sandbox_visual=True)
    assert "SandboxVisual" in prompt_with_sb
    assert "window.easypaper.viz" in prompt_with_sb
    general = build_a2ui_prompt_instructions("single", document_mode="general", allow_sandbox_visual=False)
    assert "MatrixHeatmap" not in general

    # Compare, graph, and general chat surfaces also get thesis-first canvas/SVG guidance
    for skind, dmode in (("compare", "research"), ("graph", "research"), ("single", "general")):
        rendered = render_a2ui_skill_prompt(
            skind,
            document_mode=dmode,
            allow_sandbox_visual=True,
            ephemeral=True,
        )
        assert "THESIS-FIRST VISUAL DESIGN PRINCIPLES" in rendered
        assert "setupCanvas" in rendered and "animateSvgFlow" in rendered
        # Verify the surface-specific hint (tail line) also guides thesis-first interactive visuals
        hint_tail = rendered.split("Rules for HTML visual blocks", 1)[1].split("Examples:", 1)[0]
        assert "setupCanvas" in hint_tail and "animateSvgFlow" in hint_tail
        assert "thesis-first" in hint_tail.lower() or "interactive" in hint_tail.lower()
        assert "flat vertical" in rendered.lower()
        assert "create3DStage" not in rendered

    # Ephemeral + allow_sandbox_visual=False stays on declarative A2UI Line DSL
    eph_decl = render_a2ui_skill_prompt(
        "single",
        allow_sandbox_visual=False,
        allowed_docs=[{"doc_id": "doc1", "title": "Attention Is All You Need", "total_pages": 15}],
        ephemeral=True,
    )
    assert "Output ONLY ONE valid `<a2ui>...</a2ui>` block" in eph_decl
    assert "SandboxVisual" not in eph_decl
    assert 'doc_id="doc1"' in eph_decl

    # Ephemeral + allow_sandbox_visual=True switches to HTML-first visual template with verified example
    eph_html = render_a2ui_skill_prompt(
        "single",
        allow_sandbox_visual=True,
        allowed_docs=[{"doc_id": "doc1", "title": "Attention Is All You Need", "total_pages": 15}],
        ephemeral=True,
        output_language="ko",
    )
    assert "<visual" in eph_html
    assert "ArchitectureDiagram" in eph_html
    assert "KaTeX" in eph_html
    assert "var(--ep-accent)" in eph_html
    assert "data-ep-page" in eph_html
    assert "window.easypaper.jumpPage" in eph_html
    assert "window.easypaper.viz.setupCanvas" in eph_html
    assert "animateSvgFlow" in eph_html
    assert ".ep-segmented" in eph_html and ".ep-select" in eph_html and ".ep-input" in eph_html
    assert ".ep-check" in eph_html and ".ep-table" in eph_html and ".ep-bar" in eph_html
    assert "create3DStage" not in eph_html
    assert 'doc_id="doc1"' in eph_html
    assert "Korean (ko)" in eph_html
    assert "titles" in eph_html and "labels" in eph_html and "captions" in eph_html
    assert "[Assistant Answer]" in eph_html and "[User Question]" in eph_html

    visual_blocks = re.findall(r"^<visual\b[\s\S]*?^</visual>", eph_html, flags=re.IGNORECASE | re.MULTILINE)
    assert len(visual_blocks) >= 2
    assert any("setupCanvas" in vb for vb in visual_blocks)
    # Examples themselves should demonstrate diverse I/O components beyond sliders alone
    all_examples = "\n".join(visual_blocks)
    assert "<select" in all_examples or 'type="checkbox"' in all_examples
    assert "<output" in all_examples or ".ep-bar" in all_examples or "ep-bar" in all_examples
    for idx, vblock in enumerate(visual_blocks):
        vsurf, vreason = compile_html_visual_surface_with_reason(
            vblock,
            surface_id=f"html_example_{idx}",
            allow_sandbox_visual=True,
        )
        assert vreason is None and vsurf is not None, f"HTML_VISUAL.md example #{idx} failed validation: {vreason}"
        assert vsurf["components"][0]["type"] == "SandboxVisual"

    a2ui_blocks = re.findall(r"^<a2ui>([\s\S]*?)^</a2ui>", eph_html, flags=re.IGNORECASE | re.MULTILINE)
    assert len(a2ui_blocks) >= 1
    for idx, ablock in enumerate(a2ui_blocks):
        asurf = compile_and_validate_surface(
            ablock,
            surface_id=f"hybrid_a2ui_example_{idx}",
            allowed_doc_ids={"doc1"},
            total_pages_by_doc={"doc1": 10},
            default_doc_id="doc1",
            allow_sandbox_visual=True,
        )
        assert asurf is not None, f"HTML_VISUAL.md <a2ui> example #{idx} failed compilation"

    assert compile_and_validate_surface_with_reason(
        "", surface_id="s", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    ) == (None, "empty")
    assert compile_and_validate_surface_with_reason(
        "not valid dsl {{{", surface_id="s", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    ) == (None, "parse_failed")
    assert compile_and_validate_surface_with_reason(
        'root = UnknownWidget(title="x")', surface_id="s", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    ) == (None, "validation_rejected")


def test_pyinstaller_spec_bundles_skills_directory():
    spec_text = (Path(__file__).resolve().parent.parent / "packaging" / "easypaper-backend.spec").read_text(encoding="utf-8")
    assert '"skills"), "skills")' in spec_text
