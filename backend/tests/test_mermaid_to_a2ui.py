from services.a2ui_protocol import MAX_ARCH_EDGES, MAX_ARCH_NODES
from services.mermaid_to_a2ui import (
    _clean_label,
    convert_mermaid_to_a2ui,
    extract_first_mermaid_flowchart,
    strip_mermaid_block,
)


def test_converts_flowchart_with_labels_dashed_edges_chains_and_subgraphs():
    md = (
        "Here is the model structure:\n\n"
        "```mermaid\n"
        "flowchart TD\n"
        "  %% comment line\n"
        "  subgraph Vision Encoder\n"
        '    A["Input Image<br/>[B, 3, H, W]"] --> B(Multi-Head Attention)\n'
        "  end\n"
        "  B -->|Fused features| C[FFN Module] --> D([Output Logits])\n"
        "  A -. residual .-> C\n"
        "  C -.-> E{Cross-Entropy Loss}\n"
        "```\n\n"
        "Summary paragraph."
    )
    res = convert_mermaid_to_a2ui(
        md,
        surface_id="m_1",
        allowed_doc_ids={"doc1"},
        total_pages_by_doc={"doc1": 5},
        default_doc_id="doc1",
    )
    assert res is not None
    surface, span = res
    arch = surface["components"][0]
    assert arch["type"] == "ArchitectureDiagram"
    assert arch["direction"] == "TB"
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert set(by_id) == {"A", "B", "C", "D", "E"}
    assert "<br" not in by_id["A"]["label"]
    assert by_id["A"]["kind"] == "input"
    assert by_id["B"]["kind"] == "attention"
    assert by_id["B"].get("badge") == "Vision Encoder"
    assert by_id["D"]["kind"] == "output"
    assert by_id["E"]["kind"] == "loss"
    edges = {(e["from"], e["to"]): e for e in arch["edges"]}
    assert edges[("B", "C")]["label"] == "Fused features"
    assert edges[("B", "C")]["style"] == "solid"
    assert edges[("A", "C")]["style"] == "dashed"
    assert edges[("A", "C")]["label"] == "residual"
    assert edges[("C", "E")]["style"] == "dashed"

    stripped = strip_mermaid_block(md, *span)
    assert "```mermaid" not in stripped
    assert "Here is the model structure:" in stripped
    assert "Summary paragraph." in stripped


def test_maps_bt_and_lr_directions_and_supports_graph_keyword():
    md_bt = "```mermaid\ngraph BT\n  X[Token Embed] -- QKV --> Y[Decoder Head]\n```"
    surface_bt, _ = convert_mermaid_to_a2ui(
        md_bt, surface_id="m_bt", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    )
    assert surface_bt["components"][0]["direction"] == "BT"

    md_rl = "```mermaid\nflowchart RL\n  X[Encoder] ==> Y[Output]\n```"
    surface_rl, _ = convert_mermaid_to_a2ui(
        md_rl, surface_id="m_rl", allowed_doc_ids={"d"}, total_pages_by_doc={"d": 1},
    )
    assert surface_rl["components"][0]["direction"] == "LR"


def test_returns_none_for_non_flowchart_single_node_or_malformed_mermaid():
    seq = "```mermaid\nsequenceDiagram\n  Alice->>Bob: Hello\n```"
    assert extract_first_mermaid_flowchart(seq) is None
    assert convert_mermaid_to_a2ui(seq, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    pie = '```mermaid\npie\n  "A" : 60\n  "B" : 40\n```'
    assert convert_mermaid_to_a2ui(pie, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    single_node = "```mermaid\nflowchart TD\n  A[Only One Node]\n```"
    assert convert_mermaid_to_a2ui(single_node, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    self_loop = "```mermaid\nflowchart TD\n  A[Self] --> A\n```"
    assert convert_mermaid_to_a2ui(self_loop, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None


def test_extract_skips_non_flowchart_and_handles_case_and_leading_comments():
    md = (
        "Diagram 1 (ignored):\n\n"
        "```MERMAID\n"
        "sequenceDiagram\n"
        "  A->>B: ping\n"
        "```\n\n"
        "Diagram 2 (picked):\n\n"
        "```Mermaid\n"
        "%%{init: {'theme': 'neutral'}}%%\n"
        "%% leading comment\n"
        "FLOWCHART lr\n"
        "  A[Raw Input] --> B[Final Output]\n"
        "```\n"
    )
    extracted = extract_first_mermaid_flowchart(md)
    assert extracted is not None
    start, end, body = extracted
    assert "FLOWCHART lr" in body
    assert "sequenceDiagram" not in body

    res = convert_mermaid_to_a2ui(
        md, surface_id="m_case", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, span = res
    assert span == (start, end)
    assert surface["components"][0]["direction"] == "LR"

    stripped = strip_mermaid_block(md, *span)
    assert "sequenceDiagram" in stripped
    assert "FLOWCHART lr" not in stripped


def test_handles_all_node_shapes_labels_br_and_upgrade_from_bare_id():
    md = (
        "```mermaid\n"
        "flowchart\n"
        "  A --> B\n"
        '  A("Input Prompt<br>Tokens")\n'
        "  B[[Subroutine Block]] --> C((Attention Core))\n"
        "  C --> D[(Vector Database)]\n"
        "  D --> E{Contrastive Loss}\n"
        "  E --> F([Model's Output])\n"
        '  F --> G["Shape [B, N]<br />Note --> ok"]\n'
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md, surface_id="m_shapes", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    assert arch["direction"] == "TB"
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert by_id["A"]["label"] == "Input Prompt — Tokens"
    assert by_id["A"]["kind"] == "input"
    assert by_id["B"]["label"] == "Subroutine Block"
    assert by_id["B"]["kind"] == "module"
    assert by_id["C"]["label"] == "Attention Core"
    assert by_id["C"]["kind"] == "attention"
    assert by_id["D"]["label"] == "Vector Database"
    assert by_id["D"]["kind"] == "data"
    assert by_id["E"]["label"] == "Contrastive Loss"
    assert by_id["E"]["kind"] == "loss"
    assert by_id["F"]["label"] == "Model's Output"
    assert by_id["F"]["kind"] == "output"
    assert by_id["G"]["label"] == "Shape [B, N] — Note --> ok"


def test_handles_nested_subgraph_forms_and_skips_styling_directives():
    md = (
        "```mermaid\n"
        "flowchart TB\n"
        "  classDef hl fill:#eef,stroke:#333\n"
        '  subgraph outer ["Outer Stage"]\n'
        "    direction LR\n"
        "    subgraph inner_id [Inner Block]\n"
        "      A[Encoder]:::hl --> B[Self-Attention]\n"
        "    end\n"
        "    B --> C[Projection]\n"
        "  end\n"
        "  end\n"
        "  C --> D[Logits]\n"
        "  style A fill:#f9f\n"
        "  class A,B hl\n"
        "  linkStyle 0 stroke:#00f\n"
        '  click A "https://example.com"\n'
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md, surface_id="m_sub", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert set(by_id) == {"A", "B", "C", "D"}
    assert by_id["A"]["badge"] == "Inner Block"
    assert by_id["B"]["badge"] == "Inner Block"
    assert by_id["C"]["badge"] == "Outer Stage"
    assert "badge" not in by_id["D"]


def test_handles_chained_dashed_thick_and_parallel_edges_with_semicolons():
    md = (
        "```mermaid\n"
        "flowchart LR\n"
        "  Q[Query Input] & K[Key Store] --> Attn[Cross-Attention]\n"
        "  Attn -.->|skip| Norm[LayerNorm] == heavy ==> Out[Final Logits]; Norm -. aux .-> Loss[MSE Loss]\n"
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md, surface_id="m_edges", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    edges = {(e["from"], e["to"]): e for e in arch["edges"]}
    assert edges[("Q", "Attn")]["style"] == "solid"
    assert edges[("K", "Attn")]["style"] == "solid"
    assert edges[("Attn", "Norm")] == {"from": "Attn", "to": "Norm", "style": "dashed", "label": "skip"}
    assert edges[("Norm", "Out")] == {"from": "Norm", "to": "Out", "style": "solid", "label": "heavy"}
    assert edges[("Norm", "Loss")] == {"from": "Norm", "to": "Loss", "style": "dashed", "label": "aux"}


def test_caps_nodes_and_edges_at_protocol_limits():
    lines = ["```mermaid", "flowchart TD"]
    total_nodes = MAX_ARCH_NODES + 6
    for i in range(total_nodes):
        lines.append(f"  N{i}[Layer {i}]")
    # Create more than MAX_ARCH_EDGES edges across the first MAX_ARCH_NODES nodes,
    # plus edges involving nodes beyond the cap.
    edge_count = 0
    for i in range(MAX_ARCH_NODES):
        for j in range(i + 1, min(i + 4, MAX_ARCH_NODES)):
            lines.append(f"  N{i} --> N{j}")
            edge_count += 1
    lines.append(f"  N0 --> N{MAX_ARCH_NODES}")
    lines.append(f"  N{MAX_ARCH_NODES} --> N{MAX_ARCH_NODES + 1}")
    lines.append("```")
    assert edge_count > MAX_ARCH_EDGES

    res = convert_mermaid_to_a2ui(
        "\n".join(lines),
        surface_id="m_cap",
        allowed_doc_ids=set(),
        total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    assert len(arch["nodes"]) == MAX_ARCH_NODES
    assert len(arch["edges"]) == MAX_ARCH_EDGES
    kept_ids = {n["id"] for n in arch["nodes"]}
    for edge in arch["edges"]:
        assert edge["from"] in kept_ids
        assert edge["to"] in kept_ids


def test_strict_fallback_for_disconnected_unclosed_empty_and_forbidden_keys():
    # Two nodes, zero edges
    no_edges = "```mermaid\nflowchart TD\n  A[Node A]\n  B[Node B]\n```"
    assert convert_mermaid_to_a2ui(no_edges, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    # Unclosed mermaid block
    unclosed = "```mermaid\nflowchart TD\n  A[One] --> B[Two]\n"
    assert extract_first_mermaid_flowchart(unclosed) is None
    assert convert_mermaid_to_a2ui(unclosed, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    # Empty flowchart
    empty_fc = "```mermaid\nflowchart TD\n  %% only a comment\n```"
    assert convert_mermaid_to_a2ui(empty_fc, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    # Forbidden node ID rejected by compile_and_validate_surface_dict -> < 2 valid nodes -> None
    forbidden = "```mermaid\nflowchart TD\n  __proto__[Bad] --> A[Good]\n```"
    assert convert_mermaid_to_a2ui(forbidden, surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None

    # Plain text without mermaid
    assert extract_first_mermaid_flowchart("Just plain markdown.") is None
    assert convert_mermaid_to_a2ui("", surface_id="s", allowed_doc_ids=set(), total_pages_by_doc={}) is None


def test_strip_mermaid_block_collapses_blank_lines_and_handles_edge_spans():
    only_block = "```mermaid\nflowchart TD\n  A --> B\n```"
    span = extract_first_mermaid_flowchart(only_block)[:2]
    assert strip_mermaid_block(only_block, *span) == ""

    surrounded = "Before\n\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\n\nAfter"
    span2 = extract_first_mermaid_flowchart(surrounded)[:2]
    assert strip_mermaid_block(surrounded, *span2) == "Before\n\nAfter"

    # Invalid span does not crash or corrupt content
    assert strip_mermaid_block("Keep me", -1, 5) == "Keep me"
    assert strip_mermaid_block("Keep me", 5, 2) == "Keep me"
    assert strip_mermaid_block("", 0, 0) == ""


def test_handles_circle_cross_arrowheads_inline_header_and_ignores_prose_lines():
    md = (
        "```mermaid\n"
        "flowchart TD; A[Input] --o B[Middle] --> C[Output]\n"
        "  B --x D[Auxiliary Loss]\n"
        "  this is malformed prose that should be ignored\n"
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md, surface_id="m_heads", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert set(by_id) == {"A", "B", "C", "D"}
    edges = {(e["from"], e["to"]): e for e in arch["edges"]}
    assert edges[("A", "B")] == {"from": "A", "to": "B", "style": "solid"}
    assert edges[("B", "C")] == {"from": "B", "to": "C", "style": "solid"}
    assert edges[("B", "D")] == {"from": "B", "to": "D", "style": "solid"}


def test_false_multichar_shape_prefix_does_not_swallow_across_nodes():
    md = (
        "```mermaid\n"
        "flowchart LR\n"
        "  A[(1) Input] --> B[Output (v2)]\n"
        "  C([B, C] Input) --> D(Output [1])\n"
        "  E[[1] Layer] --> F[[2] Head]\n"
        "  G((1) + (2)) --> H((3))\n"
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md, surface_id="m_prefix", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert set(by_id) == {"A", "B", "C", "D", "E", "F", "G", "H"}
    assert by_id["A"]["label"] == "(1) Input"
    assert by_id["A"]["kind"] == "input"
    assert by_id["B"]["label"] == "Output (v2)"
    assert by_id["B"]["kind"] == "output"
    assert by_id["C"]["label"] == "[B, C] Input"
    assert by_id["C"]["kind"] == "input"
    assert by_id["D"]["label"] == "Output [1]"
    assert by_id["E"]["label"] == "[1] Layer"
    assert by_id["F"]["label"] == "[2] Head"
    assert by_id["G"]["label"] == "(1) + (2)"
    assert by_id["H"]["label"] == "3"
    edges = {(e["from"], e["to"]) for e in arch["edges"]}
    assert edges == {("A", "B"), ("C", "D"), ("E", "F"), ("G", "H")}


def test_nested_brackets_inside_doubled_and_tripled_shapes():
    md = (
        "```mermaid\n"
        "flowchart TD\n"
        "  A((Attention (MHA))) --> B[[Layer [1]]]\n"
        "  B --> C{{Choice {x}}}\n"
        "  B --> D(((Core (v1))))\n"
        "  D --> E[(Vector DB (v2))]\n"
        "  E --> F([Output [B, V]])\n"
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md, surface_id="m_nested", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert set(by_id) == {"A", "B", "C", "D", "E", "F"}
    assert by_id["A"]["label"] == "Attention (MHA)"
    assert by_id["A"]["kind"] == "attention"
    assert by_id["B"]["label"] == "Layer [1]"
    assert by_id["C"]["label"] == "Choice {x}"
    assert by_id["D"]["label"] == "Core (v1)"
    assert by_id["E"]["label"] == "Vector DB (v2)"
    assert by_id["E"]["kind"] == "data"
    assert by_id["F"]["label"] == "Output [B, V]"
    assert by_id["F"]["kind"] == "output"
    edges = {(e["from"], e["to"]) for e in arch["edges"]}
    assert edges == {("A", "B"), ("B", "C"), ("B", "D"), ("D", "E"), ("E", "F")}


def test_shared_prefix_trapezoid_and_parallelogram_shapes_do_not_swallow():
    md = (
        "```mermaid\n"
        "flowchart LR\n"
        "  A[/Trapezoid\\] --> B[/Parallelogram/]\n"
        "  C[\\Alt Trapezoid/] --> D[\\Alt Parallelogram\\]\n"
        "  E[/path/to/file] --> F[/Other/]\n"
        "  G[/Trapezoid [1]\\] --> H[/Parallelogram [2]/]\n"
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md, surface_id="m_trap", allowed_doc_ids=set(), total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    arch = surface["components"][0]
    by_id = {n["id"]: n for n in arch["nodes"]}
    assert set(by_id) == {"A", "B", "C", "D", "E", "F", "G", "H"}
    assert by_id["A"]["label"] == "Trapezoid"
    assert by_id["B"]["label"] == "Parallelogram"
    assert by_id["C"]["label"] == "Alt Trapezoid"
    assert by_id["D"]["label"] == "Alt Parallelogram"
    assert by_id["E"]["label"] == "/path/to/file"
    assert by_id["F"]["label"] == "Other"
    assert by_id["G"]["label"] == "Trapezoid [1]"
    assert by_id["H"]["label"] == "Parallelogram [2]"
    edges = {(e["from"], e["to"]) for e in arch["edges"]}
    assert edges == {("A", "B"), ("C", "D"), ("E", "F"), ("G", "H")}


def test_unclosed_mermaid_fence_before_another_fenced_block_returns_none_and_preserves_markdown():
    md = (
        "Intro paragraph.\n\n"
        "```mermaid\n"
        "flowchart TD\n"
        "  A[Encoder] --> B[Decoder]\n\n"
        "Important prose explanation that must NOT be deleted.\n\n"
        "```python\n"
        "def forward(x):\n"
        "    return x + 1\n"
        "```\n\n"
        "Trailing paragraph."
    )
    assert extract_first_mermaid_flowchart(md) is None
    assert (
        convert_mermaid_to_a2ui(
            md,
            surface_id="m_unclosed",
            allowed_doc_ids=set(),
            total_pages_by_doc={},
        )
        is None
    )

    # Valid CRLF-delimited mermaid block still matches cleanly
    md_crlf = "Before\r\n\r\n```mermaid\r\nflowchart LR\r\n  A[Input] --> B[Output]\r\n```\r\n\r\nAfter"
    res_crlf = convert_mermaid_to_a2ui(
        md_crlf,
        surface_id="m_crlf",
        allowed_doc_ids=set(),
        total_pages_by_doc={},
    )
    assert res_crlf is not None
    surface_crlf, span_crlf = res_crlf
    assert len(surface_crlf["components"][0]["nodes"]) == 2
    stripped_crlf = strip_mermaid_block(md_crlf, *span_crlf)
    assert "Before" in stripped_crlf and "After" in stripped_crlf and "```mermaid" not in stripped_crlf

    # Unclosed mermaid before python block followed by a valid closed mermaid block skips the unclosed one
    md_with_later_valid = (
        md
        + "\n\n```mermaid\n"
        + "flowchart TD\n"
        + "  X[Input] --> Y[Output]\n"
        + "```\n"
    )
    res_later = convert_mermaid_to_a2ui(
        md_with_later_valid,
        surface_id="m_later",
        allowed_doc_ids=set(),
        total_pages_by_doc={},
    )
    assert res_later is not None
    surface_later, span_later = res_later
    assert {n["id"] for n in surface_later["components"][0]["nodes"]} == {"X", "Y"}
    stripped_later = strip_mermaid_block(md_with_later_valid, *span_later)
    assert "Important prose explanation that must NOT be deleted." in stripped_later
    assert "def forward(x):" in stripped_later


def test_label_newline_splitting_preserves_latex_commands_and_splits_breaks():
    # Direct _clean_label checks (including real newlines and CRLF)
    assert _clean_label(r"$\nabla \mathcal{L}$") == r"$\nabla \mathcal{L}$"
    assert _clean_label(r"$x \neq 0, \nu, \norm{x}, \neg p, \Norm{W}$") == r"$x \neq 0, \nu, \norm{x}, \neg p, \Norm{W}$"
    assert _clean_label("Line 1<br/>Line 2<BR>Line 3") == "Line 1 — Line 2 — Line 3"
    assert _clean_label("Real\nNewline\r\nSplit") == "Real — Newline — Split"
    assert _clean_label(r"Encoder\nLayer") == "Encoder — Layer"
    assert _clean_label(r"Input\n[B, L]") == "Input — [B, L]"

    # End-to-end flowchart conversion
    md = (
        "```mermaid\n"
        "flowchart TD\n"
        '  A["Input\\n[B, L]"] --> B["Encoder\\nLayer<br/>$\\\\nabla L$"]\n'
        '  B --> C["$x \\\\neq 0, \\\\nu, \\\\norm{x}, \\\\neg p, \\\\Norm{W}$"]\n'
        '  C --> D["Head<BR>Output"]\n'
        "```\n"
    )
    res = convert_mermaid_to_a2ui(
        md,
        surface_id="m_latex",
        allowed_doc_ids=set(),
        total_pages_by_doc={},
    )
    assert res is not None
    surface, _ = res
    by_id = {n["id"]: n for n in surface["components"][0]["nodes"]}
    assert by_id["A"]["label"] == "Input — [B, L]"
    assert by_id["B"]["label"] == r"Encoder — Layer — $\nabla L$"
    assert by_id["C"]["label"] == r"$x \neq 0, \nu, \norm{x}, \neg p, \Norm{W}$"
    assert by_id["D"]["label"] == "Head — Output"
