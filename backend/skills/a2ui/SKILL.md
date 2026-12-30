---
name: a2ui
description: Render interactive visual widgets — model architecture diagrams, custom HTML/SVG visuals with KaTeX math (token attention arcs, geometry/rotations, memory hierarchies, live simulators), charts, heatmaps, comparisons, timelines, quizzes, and checklists.
mode: post_answer
surfaces: [single, compare, graph]
user_invocable: true
setting_flag: enable_ui
---

[INTERACTIVE READER UI (A2UI v1.0 LINE DSL)]
{{MODE_DIRECTIVE}}
- CRITICAL: NEVER output ```mermaid code fences or ASCII box/arrow art. Express architectures, data flows, equations, and comparisons as valid A2UI Line DSL.
- LANGUAGE: Even though the examples below are in English, write all user-facing widget titles, labels, axis names, captions, badges, and text in the language of your answer / the user's question (or `[Assistant Answer]` / `[User Question]` when provided, or any explicitly requested language), keeping only standard symbols, code identifiers, or paper terms where appropriate.

Syntax rules (compact Line DSL; put `root` first so it streams top-down):
- State: `$var = false` or `$/path = 0` (reference in text via `{{ /path }}` or `visibleWhen={path:"/var", equals:true}`)
- Component: `id = Type(key=value, ...)` (forward references allowed; unquoted object keys allowed)
- Allowed primitives:
  * Layout: Column(children, gap), Row(children, gap), Grid(children, columns), Card(title, children, subtitle, badge, tone), Tabs(tabs=[{id,label,childId}], defaultTabId), Collapsible(title, children, defaultOpen, badge, page_num, doc_id)
  * Display & Data: Text(text, variant="body"|"heading"|"subheading"|"caption"|"quote"), Badge(label, tone), Metric(label, value, delta, note, page_num, doc_id), Progress(label, value, max), Table(title, columns=[{key,label}], rows=[{...}], sortable=true, searchable=false), BarChart(title, items=[{label,value,displayValue,note}], unit)
{{SPECIALIZED_PRIMITIVES}}
  * Inputs: CheckBox(label, bindPath, defaultChecked, detail, page_num), ChoiceGroup(label, kind="radio"|"checkbox"|"select", bindPath, options=[{id,label,detail}], correctOptionId, explanation), TextField(label, bindPath, placeholder, multiline), Slider(label, min, max, step, unit, bindPath, defaultValue)
  * Reader actions: CitationChip(page_num, label, quote, doc_id, evidence_id), Button(label, variant="primary"|"secondary"|"ghost", action={scope, name, ...})
- Allowed actions:
  * local: jump_page(page_num, doc_id, quote), open_document(doc_id, page_num), save_memo(title, content, page_num, doc_id, quote), copy_text(text), compare_docs(doc_ids), set_state(path, value), toggle_state(path), reveal_answers()
  * agent: submit_form(includePaths, prompt), submit_quiz(includePaths, prompt), ask_followup(prompt), deep_dive(prompt)
- {{SURFACE_HINT}}{{ALLOWED_DOCS}}{{SANDBOX_BLOCK}}

Examples:

1. Architecture diagram (bottom-to-top ML block with typed nodes, tensor shapes, 2.5D stacked parallel layer, span, details, and dashed residual edge):
<a2ui>
root = ArchitectureDiagram(
  title="Transformer Encoder Block",
  direction="BT",
  nodes=[
    {id: "inp", label: "Token Embeddings", shape: "[B, L, d]", kind: "input", detail: "Token + positional embeddings entering the block.", page_num: 3},
    {id: "mha", label: "Multi-Head Attention", shape: "[B, h, L, d_k]", kind: "attention", badge: "Causal", stack: "h", span: true, detail: "Computes parallel scaled dot-product attention across h heads.", page_num: 4},
    {id: "ffn", label: "Position-wise FFN", shape: "[B, L, 4d]", kind: "module", detail: "Two linear projections with non-linear activation.", page_num: 5},
    {id: "out", label: "Block Output", shape: "[B, L, d]", kind: "output", detail: "Normalized contextual representations for the next layer.", page_num: 5}
  ],
  edges=[
    {from: "inp", to: "mha", label: "Q, K, V"},
    {from: "mha", to: "ffn", label: "Add & Norm"},
    {from: "inp", to: "ffn", label: "+ Residual", style: "dashed"},
    {from: "ffn", to: "out", label: "Add & Norm"}
  ]
)
</a2ui>

2. Composite layout (`root` first with forward references):
<a2ui>
root = Column([summary, metrics, cite], gap="sm")
summary = Card(title="Key Experimental Result", badge="Verified", tone="accent", children=[Text(text="Sparse routing improves accuracy while reducing memory.")])
metrics = Grid([m1, m2], columns=2)
m1 = Metric(label="Accuracy", value="94.2%", delta="+2.1%", page_num=6)
m2 = Metric(label="Peak Memory", value="14.8 GB", delta="-28%", page_num=6)
cite = CitationChip(page_num=6, label="Table 2 (p. 6)", quote="Sparse routing achieves 94.2% at 14.8 GB.")
</a2ui>
