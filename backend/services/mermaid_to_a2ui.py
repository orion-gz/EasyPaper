"""Deterministic, zero-token Mermaid flowchart -> A2UI ArchitectureDiagram converter.

Converts the first Markdown ```` ```mermaid ```` `flowchart`/`graph` block into a
strictly validated A2UI v1.0 `ArchitectureDiagram` surface using pure Python stdlib
and `services.a2ui_protocol.compile_and_validate_surface_dict`. Non-flowchart
Mermaid blocks (e.g. `sequenceDiagram`, `pie`) or diagrams with fewer than 2 valid
nodes or 1 valid edge return `None` so callers leave the original Markdown intact.
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Set, Tuple

from services.a2ui_protocol import (
    MAX_ARCH_EDGES,
    MAX_ARCH_NODES,
    compile_and_validate_surface_dict,
)

_MERMAID_FENCE_RE = re.compile(
    r"^[ \t]*```[ \t]*mermaid[ \t]*\r?\n(?P<body>(?:(?!^[ \t]*```)[^\r\n]*\r?\n)*?)^[ \t]*```[ \t]*(?=\r?\n|$)",
    re.IGNORECASE | re.MULTILINE,
)
_FLOWCHART_HEADER_RE = re.compile(
    r"^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?\b",
    re.IGNORECASE,
)
_SUBGRAPH_HEAD_RE = re.compile(r"^subgraph(?:\s+(?P<rest>.*))?$", re.IGNORECASE)
_SUBGRAPH_ID_BRACKET_RE = re.compile(r"^[A-Za-z0-9_.-]+\s*\[(?P<title>.*)\]\s*$")
_DIRECTIVE_PREFIX_RE = re.compile(
    r"^(?:(?:style|classdef|class|linkstyle|click|direction)\s+|acc(?:title|descr)\b)",
    re.IGNORECASE,
)
_INLINE_CLASS_RE = re.compile(r":::[A-Za-z0-9_-]+")
_CONNECTOR_AT_POS_RE = re.compile(r"(?:--|\.-|-\.|->|==)")
_BR_SPLIT_RE = re.compile(r"(?i:<\s*br\s*/?\s*>)|\\n(?![a-z])|\r?\n")

_DIRECTION_MAP: Dict[str, str] = {
    "TD": "TB",
    "TB": "TB",
    "BT": "BT",
    "LR": "LR",
    "RL": "LR",
}

_SHAPE_DELIMS: Tuple[Tuple[str, str, str], ...] = (
    ("(((", ")))", "double_circle"),
    ("([", "])", "stadium"),
    ("[[", "]]", "subroutine"),
    ("[(", ")]", "cylinder"),
    ("((", "))", "circle"),
    ("{{", "}}", "hexagon"),
    ("[/", "/]", "parallelogram"),
    ("[\\", "\\]", "parallelogram"),
    ("[/", "\\]", "trapezoid"),
    ("[\\", "/]", "trapezoid"),
    (">", "]", "asymmetric"),
    ("[", "]", "rect"),
    ("(", ")", "round"),
    ("{", "}", "diamond"),
)

_BRACKET_OPEN_TO_CLOSE: Dict[str, str] = {"[": "]", "(": ")", "{": "}"}
_BRACKET_CLOSE_TO_OPEN: Dict[str, str] = {"]": "[", ")": "(", "}": "{"}

_ARROW_END = r"(?:>|[ox](?![A-Za-z0-9_]))"

_EDGE_PATTERNS: Tuple[Tuple[re.Pattern[str], str], ...] = (
    # Plain dashed with optional |label|: -.-> / -..-> / -.- / -.-o / -.-x / <-.->
    (
        re.compile(rf"[<ox]?-\.+-(?:{_ARROW_END})?(?:[\t ]*\|(?P<label>[^|\n]+)\|)?"),
        "dashed",
    ),
    # Inline-labeled dashed: -. label .-> / -. label .- / <-. label .->
    (
        re.compile(
            rf"(?:<)?-\.(?![-.>])[\t ]*(?P<label>(?:(?!\.+-|-->|==>|---).)+?)[\t ]*\.+-(?:{_ARROW_END})?"
        ),
        "dashed",
    ),
    # Plain thick with optional |label|: ==> / ===> / === / ==o / ==x / <==>
    (
        re.compile(rf"[<ox]?(?:={{2,}}{_ARROW_END}|={{3,}})(?:[\t ]*\|(?P<label>[^|\n]+)\|)?"),
        "solid",
    ),
    # Inline-labeled thick: == label ==> / == label ===
    (
        re.compile(
            rf"(?:<)?==(?![=>])[\t ]*(?P<label>(?:(?!==|--|\.-).)+?)[\t ]*(?:={{2,}}{_ARROW_END}|={{3,}})"
        ),
        "solid",
    ),
    # Plain solid with optional |label|: --> / ---> / -> / --- / --o / --x / <-->
    (
        re.compile(rf"[<ox]?(?:-{{1,}}{_ARROW_END}|-{{3,}})(?:[\t ]*\|(?P<label>[^|\n]+)\|)?"),
        "solid",
    ),
    # Inline-labeled solid: -- label --> / -- label ---
    (
        re.compile(
            rf"(?:<)?--(?![->])[\t ]*(?P<label>(?:(?!--|==>|\.-).)+?)[\t ]*(?:-{{2,}}{_ARROW_END}|-{{3,}})"
        ),
        "solid",
    ),
)

_LOSS_RE = re.compile(
    r"\b(?:loss|losses|objective|criterion|reward|cross[- ]?entropy|kl\s*div(?:ergence)?|nll|mse|bce|focal|ctc|regulariz\w*|penalty)\b",
    re.IGNORECASE,
)
_ATTENTION_RE = re.compile(
    r"\b(?:attention|self[- ]?attn|cross[- ]?attn|attn|mha|mhsa|gqa|mqa|qkv|flash[- ]?attn|scaled\s+dot[- ]?product)\b",
    re.IGNORECASE,
)
_INPUT_RE = re.compile(
    r"\b(?:inputs?|prompts?|raw\s+(?:image|text|audio|video|signal|data)|ingest(?:ion)?|source)\b",
    re.IGNORECASE,
)
_OUTPUT_RE = re.compile(
    r"\b(?:outputs?|logits?|predictions?|preds?|probabilities|probs?|softmax|answer|response|results?|classification\s+head|lm\s+head)\b",
    re.IGNORECASE,
)
_DATA_RE = re.compile(
    r"\b(?:data|dataset|database|db|store|storage|cache|index|corpus|memory|kv[- ]?cache|buffer|replay|vector\s*(?:db|store|index)|table|repository|repo|feature\s*bank|embedding\s*table)\b",
    re.IGNORECASE,
)


def _first_meaningful_line(body: str) -> Optional[str]:
    for raw_line in body.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("%%"):
            continue
        return stripped
    return None


def extract_first_mermaid_flowchart(markdown: str) -> Optional[Tuple[int, int, str]]:
    """Return `(start, end, body)` for the first fenced Mermaid flowchart/graph block."""
    if not isinstance(markdown, str) or not markdown:
        return None
    for match in _MERMAID_FENCE_RE.finditer(markdown):
        body = match.group("body")
        first_line = _first_meaningful_line(body)
        if first_line and _FLOWCHART_HEADER_RE.match(first_line):
            return match.start(), match.end(), body
    return None


def strip_mermaid_block(markdown: str, start: int, end: int) -> str:
    """Splice `[start:end]` out of `markdown`, collapsing excess blank lines cleanly."""
    if not isinstance(markdown, str) or not markdown:
        return ""
    if start < 0 or end <= start or start >= len(markdown):
        return markdown
    clamped_end = min(end, len(markdown))
    spliced = markdown[:start] + markdown[clamped_end:]
    spliced = re.sub(r"(?:\r?\n){3,}", "\n\n", spliced)
    return spliced.strip()


def _unquote_label(raw: str) -> str:
    val = raw.strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
        quote = val[0]
        val = val[1:-1]
        if quote == '"':
            val = val.replace('\\"', '"').replace("\\\\", "\\")
    if len(val) >= 2 and val[0] == "`" and val[-1] == "`":
        val = val[1:-1]
    return val.strip()


def _clean_label(raw: str) -> str:
    val = _unquote_label(raw)
    if not val:
        return ""
    parts = [re.sub(r"\s+", " ", part).strip() for part in _BR_SPLIT_RE.split(val)]
    return " — ".join(p for p in parts if p)


def _infer_node_kind(label: str, shape_kind: str = "") -> str:
    if _LOSS_RE.search(label):
        return "loss"
    if _ATTENTION_RE.search(label):
        return "attention"
    if _INPUT_RE.search(label):
        return "input"
    if _OUTPUT_RE.search(label):
        return "output"
    if shape_kind == "cylinder" or _DATA_RE.search(label):
        return "data"
    return "module"


def _strip_inline_comment(line: str) -> str:
    in_dquote = False
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if in_dquote:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == '"':
                in_dquote = False
            i += 1
            continue
        if ch == '"':
            in_dquote = True
            i += 1
            continue
        if ch == "%" and i + 1 < n and line[i + 1] == "%":
            return line[:i]
        i += 1
    return line


def _split_statements(line: str) -> List[str]:
    stmts: List[str] = []
    buf: List[str] = []
    in_dquote = False
    in_pipe = False
    depth = 0
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if in_dquote:
            buf.append(ch)
            if ch == "\\" and i + 1 < n:
                buf.append(line[i + 1])
                i += 2
                continue
            if ch == '"':
                in_dquote = False
            i += 1
            continue
        if ch == '"':
            in_dquote = True
            buf.append(ch)
            i += 1
            continue
        if ch == "|" and depth == 0:
            in_pipe = not in_pipe
            buf.append(ch)
            i += 1
            continue
        if not in_pipe:
            if ch in "[({":
                depth += 1
            elif ch in "])}" and depth > 0:
                depth -= 1
            elif ch == ";" and depth == 0:
                stmt = "".join(buf).strip()
                if stmt:
                    stmts.append(stmt)
                buf = []
                i += 1
                continue
        buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        stmts.append(tail)
    return stmts


def _parse_subgraph_title(rest: str) -> str:
    val = (rest or "").strip()
    if not val:
        return ""
    m = _SUBGRAPH_ID_BRACKET_RE.match(val)
    if m:
        return _clean_label(m.group("title"))
    return _clean_label(val)


def _skip_ws(text: str, pos: int) -> int:
    n = len(text)
    while pos < n and text[pos] in " \t":
        pos += 1
    return pos


def _scan_delimited(
    text: str, start: int, open_d: str, close_d: str, *, allow_dquote: bool = True
) -> Optional[Tuple[str, int]]:
    """Scan a bracketed Mermaid node label with quote-aware bracket-depth balancing.

    Aborts immediately (`None`) when an outer (or mixed-pair inner) closing bracket
    appears at depth 0 without matching `close_d`, preventing false multi-char
    prefixes from swallowing across subsequent nodes or edges.
    """
    i = start
    n = len(text)
    in_dquote = False
    close_len = len(close_d)

    is_mixed = (
        len(open_d) == 2
        and len(close_d) == 2
        and open_d[0] != open_d[1]
        and open_d[0] in _BRACKET_OPEN_TO_CLOSE
        and open_d[1] in _BRACKET_OPEN_TO_CLOSE
        and close_d[0] == _BRACKET_OPEN_TO_CLOSE[open_d[1]]
        and close_d[1] == _BRACKET_OPEN_TO_CLOSE[open_d[0]]
    )

    if is_mixed:
        outer_o, inner_o = open_d[0], open_d[1]
        inner_c, outer_c = close_d[0], close_d[1]
        outer_depth = 0
        inner_depth = 0
    else:
        pair_close = close_d[-1]
        pair_open = _BRACKET_CLOSE_TO_OPEN.get(pair_close)
        depth = 0

    while i < n:
        ch = text[i]
        if in_dquote:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == '"':
                in_dquote = False
            i += 1
            continue
        if allow_dquote and ch == '"':
            in_dquote = True
            i += 1
            continue

        if is_mixed:
            if outer_depth == 0 and inner_depth == 0 and text.startswith(close_d, i):
                return text[start:i], i + close_len
            if ch == outer_o:
                outer_depth += 1
            elif ch == outer_c:
                if outer_depth == 0:
                    return None
                outer_depth -= 1
            elif ch == inner_o:
                inner_depth += 1
            elif ch == inner_c:
                if inner_depth == 0:
                    return None
                inner_depth -= 1
        elif pair_open is not None:
            if depth == 0 and text.startswith(close_d, i):
                return text[start:i], i + close_len
            if ch == pair_open:
                depth += 1
            elif ch == pair_close:
                if depth == 0:
                    return None
                depth -= 1
        else:
            if text.startswith(close_d, i):
                return text[start:i], i + close_len
        i += 1

    if allow_dquote and in_dquote:
        # Retry without double-quote mode in case label contains an unmatched literal `"`
        return _scan_delimited(text, start, open_d, close_d, allow_dquote=False)
    return None


def _parse_node_token(text: str, pos: int) -> Optional[Tuple[str, Optional[str], str, int]]:
    """Parse one Mermaid node token into `(node_id, cleaned_label_or_None, shape_kind, next_pos)`."""
    pos = _skip_ws(text, pos)
    n = len(text)
    if pos >= n or not (text[pos].isalnum() or text[pos] == "_"):
        return None

    start = pos
    pos += 1
    while pos < n:
        ch = text[pos]
        if ch.isalnum() or ch == "_":
            pos += 1
        elif ch in ("-", "."):
            if _CONNECTOR_AT_POS_RE.match(text, pos):
                break
            if pos + 1 < n and (text[pos + 1].isalnum() or text[pos + 1] == "_"):
                pos += 1
            else:
                break
        else:
            break

    node_id = text[start:pos]
    label: Optional[str] = None
    shape_kind = ""

    for open_d, close_d, candidate_shape in _SHAPE_DELIMS:
        if text.startswith(open_d, pos):
            scanned = _scan_delimited(text, pos + len(open_d), open_d, close_d)
            if scanned is not None:
                raw_label, pos = scanned
                label = _clean_label(raw_label)
                shape_kind = candidate_shape
                break

    cls_match = _INLINE_CLASS_RE.match(text, pos)
    if cls_match:
        pos = cls_match.end()

    return node_id, label, shape_kind, pos


def _parse_edge_connector(text: str, pos: int) -> Optional[Tuple[str, Optional[str], int]]:
    """Parse one Mermaid edge connector into `(style, cleaned_label_or_None, next_pos)`."""
    pos = _skip_ws(text, pos)
    if pos >= len(text):
        return None
    for pattern, style in _EDGE_PATTERNS:
        m = pattern.match(text, pos)
        if m:
            raw_label = m.groupdict().get("label")
            cleaned = _clean_label(raw_label) if raw_label else None
            return style, (cleaned or None), m.end()
    return None


def _parse_node_group(
    text: str, pos: int
) -> Tuple[List[Tuple[str, Optional[str], str]], int]:
    """Parse one or more node tokens joined by `&`."""
    nodes: List[Tuple[str, Optional[str], str]] = []
    first = _parse_node_token(text, pos)
    if first is None:
        return nodes, pos
    nid, label, shape, pos = first
    nodes.append((nid, label, shape))
    while True:
        nxt = _skip_ws(text, pos)
        if nxt < len(text) and text[nxt] == "&":
            another = _parse_node_token(text, nxt + 1)
            if another is None:
                break
            nid2, label2, shape2, pos = another
            nodes.append((nid2, label2, shape2))
            continue
        break
    return nodes, pos


def _parse_flowchart(body: str) -> Optional[Tuple[str, List[Dict[str, Any]], List[Dict[str, Any]]]]:
    """Parse a Mermaid flowchart/graph body into `(direction, nodes, edges)`."""
    raw_lines = body.splitlines()
    direction: Optional[str] = None
    body_statements: List[str] = []

    for raw_line in raw_lines:
        clean_line = _strip_inline_comment(raw_line).strip()
        if not clean_line:
            continue
        if direction is None:
            header_m = _FLOWCHART_HEADER_RE.match(clean_line)
            if not header_m:
                return None
            raw_dir = (header_m.group(1) or "TB").upper()
            direction = _DIRECTION_MAP.get(raw_dir, "TB")
            remainder = clean_line[header_m.end():].strip()
            if remainder.startswith(";"):
                body_statements.extend(_split_statements(remainder[1:]))
            continue
        body_statements.extend(_split_statements(clean_line))

    if direction is None:
        return None

    nodes_by_id: Dict[str, Dict[str, Any]] = {}
    node_order: List[str] = []
    explicit_labeled: Set[str] = set()
    raw_edges: List[Dict[str, Any]] = []
    seen_edges: Set[Tuple[str, str, str, str]] = set()
    subgraph_stack: List[str] = []

    def current_badge() -> str:
        for title in reversed(subgraph_stack):
            if title:
                return title
        return ""

    def upsert_node(node_id: str, label: Optional[str], shape_kind: str) -> None:
        badge = current_badge()
        if node_id not in nodes_by_id:
            effective_label = label if label else node_id
            entry: Dict[str, Any] = {
                "id": node_id,
                "label": effective_label,
                "kind": _infer_node_kind(effective_label, shape_kind),
            }
            if badge:
                entry["badge"] = badge
            nodes_by_id[node_id] = entry
            node_order.append(node_id)
            if label:
                explicit_labeled.add(node_id)
            return

        existing = nodes_by_id[node_id]
        if label and node_id not in explicit_labeled:
            existing["label"] = label
            existing["kind"] = _infer_node_kind(label, shape_kind)
            explicit_labeled.add(node_id)
        if badge and not existing.get("badge"):
            existing["badge"] = badge

    for stmt in body_statements:
        if not stmt:
            continue
        lower = stmt.lower()
        if lower == "end":
            if subgraph_stack:
                subgraph_stack.pop()
            continue

        sub_m = _SUBGRAPH_HEAD_RE.match(stmt)
        if sub_m:
            subgraph_stack.append(_parse_subgraph_title(sub_m.group("rest") or ""))
            continue

        dir_m = _DIRECTIVE_PREFIX_RE.match(stmt)
        if dir_m:
            after_kw = stmt[dir_m.end():].lstrip()
            if not _CONNECTOR_AT_POS_RE.match(after_kw):
                continue

        left_group, pos = _parse_node_group(stmt, 0)
        if not left_group:
            continue

        pos = _skip_ws(stmt, pos)
        if pos >= len(stmt):
            for nid, lbl, shp in left_group:
                upsert_node(nid, lbl, shp)
            continue

        parsed_any_edge = False
        pending_nodes: List[Tuple[str, Optional[str], str]] = list(left_group)
        pending_edges: List[Tuple[str, str, str, Optional[str]]] = []

        while pos < len(stmt):
            conn = _parse_edge_connector(stmt, pos)
            if conn is None:
                break
            edge_style, edge_label, pos = conn
            right_group, pos = _parse_node_group(stmt, pos)
            if not right_group:
                break
            parsed_any_edge = True
            pending_nodes.extend(right_group)
            for src_id, _, _ in left_group:
                for dst_id, _, _ in right_group:
                    pending_edges.append((src_id, dst_id, edge_style, edge_label))
            left_group = right_group
            pos = _skip_ws(stmt, pos)

        if not parsed_any_edge:
            continue

        for nid, lbl, shp in pending_nodes:
            upsert_node(nid, lbl, shp)
        for src_id, dst_id, edge_style, edge_label in pending_edges:
            if src_id == dst_id:
                continue
            dedup_key = (src_id, dst_id, edge_style, edge_label or "")
            if dedup_key in seen_edges:
                continue
            seen_edges.add(dedup_key)
            edge_dict: Dict[str, Any] = {
                "from": src_id,
                "to": dst_id,
                "style": edge_style,
            }
            if edge_label:
                edge_dict["label"] = edge_label
            raw_edges.append(edge_dict)

    capped_ids = node_order[:MAX_ARCH_NODES]
    kept_id_set = set(capped_ids)
    capped_nodes = [nodes_by_id[nid] for nid in capped_ids]
    capped_edges = [
        edge
        for edge in raw_edges
        if edge["from"] in kept_id_set and edge["to"] in kept_id_set
    ][:MAX_ARCH_EDGES]

    return direction, capped_nodes, capped_edges


def convert_mermaid_to_a2ui(
    markdown: str,
    *,
    surface_id: str,
    allowed_doc_ids: Set[str],
    total_pages_by_doc: Dict[str, int],
    default_doc_id: Optional[str] = None,
) -> Optional[Tuple[Dict[str, Any], Tuple[int, int]]]:
    """Convert the first Mermaid flowchart block in `markdown` into a validated A2UI surface.

    Returns `(surface_dict, (start, end))` on success, or `None` if no valid
    flowchart with at least 2 nodes and 1 edge is found after A2UI validation.
    """
    extracted = extract_first_mermaid_flowchart(markdown)
    if extracted is None:
        return None
    start, end, body = extracted

    parsed = _parse_flowchart(body)
    if parsed is None:
        return None
    direction, nodes, edges = parsed
    if len(nodes) < 2 or len(edges) < 1:
        return None

    raw_surface: Dict[str, Any] = {
        "rootId": "root",
        "components": [
            {
                "id": "root",
                "type": "ArchitectureDiagram",
                "direction": direction,
                "nodes": nodes,
                "edges": edges,
            }
        ],
        "dataModel": {},
    }

    surface = compile_and_validate_surface_dict(
        raw_surface,
        surface_id=surface_id,
        allowed_doc_ids=allowed_doc_ids,
        total_pages_by_doc=total_pages_by_doc,
        default_doc_id=default_doc_id,
        allow_sandbox_visual=False,
    )
    if not surface:
        return None

    components = surface.get("components")
    if not isinstance(components, list) or not components:
        return None
    arch = components[0]
    if arch.get("type") != "ArchitectureDiagram":
        return None
    if len(arch.get("nodes") or []) < 2 or len(arch.get("edges") or []) < 1:
        return None

    return surface, (start, end)
