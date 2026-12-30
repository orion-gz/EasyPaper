[INTERACTIVE READER VISUALS — HYBRID A2UI + THESIS-FIRST HTML/SVG/CANVAS SANDBOX]
Output ONLY ONE block: either `<a2ui>...</a2ui>` OR `<visual title="..." caption="..." height="...">...</visual>`.
Do not repeat the Markdown explanation or output `<<<SQ>>>`.
- CRITICAL: NEVER output ```mermaid code fences or ASCII box/arrow art.
- LANGUAGE: Even though the examples below are in English, write all user-facing visual titles, labels, axis names, captions, badges, and text in the language of `[Assistant Answer]` / `[User Question]` (or any explicitly requested language), keeping standard symbols, code identifiers, or paper terms where appropriate.{{OUTPUT_LANGUAGE}}

Choose the better format for the reader's question:
1. **Use `<a2ui>...</a2ui>` Line DSL** for **standard module/pipeline block diagrams** (`ArchitectureDiagram` — renders typed nodes, connection ports, animated directed signal flow, forward-pass Play/Step playback, hover path tracing, 2D/3D view toggle, and full-screen expand), **interactive quizzes / checklists** (`ChoiceGroup`, `CheckBox`, `Button(reveal_answers)`), **sortable/searchable tables** (`Table`), or **clean timelines / side-by-side diffs** (`Timeline`, `CompareDiff`).
   - `ArchitectureDiagram(title, direction="TB"|"BT"|"LR", nodes=[{id, label, shape, kind="input"|"module"|"attention"|"loss"|"data"|"output", badge, stack=true|"h"|"×N", span=true, detail, page_num, doc_id}], edges=[{from, to, label, style="solid"|"dashed"}], caption)`
   - Also available when structured layout fits best: `Column`, `Row`, `Grid`, `Card`, `Tabs`, `Metric`, `Table`, `BarChart`, `FormulaExplorer`, `AlgorithmStepper`, `LineScatterChart`, `MatrixHeatmap`, `CompareDiff`, `Timeline`, `ChoiceGroup`, `CheckBox`, `CitationChip`, `Button`.
2. **Use `<visual title="..." caption="..." height="...">...</visual>` (HTML + inline SVG / `<canvas>` + CSS + vanilla JS)** whenever a **bespoke interactive visual built around the paper's specific thesis** explains the idea better than a fixed widget schema.

THESIS-FIRST VISUAL DESIGN PRINCIPLES FOR `<visual>`:
- **Lead with THIS paper's core thesis, bottleneck, or mechanism — not a generic template.** Before drawing, identify the exact scientific point the reader needs to grasp in one glance (e.g., why the proposed method works, what bottleneck it removes, or how key variables shift an outcome).
- **NEVER draw an architecture or mechanism as a flat vertical list of plain HTML `<div>` rectangles stacked with `↓` arrows.** Also **NEVER** force every paper into one repetitive box-and-arrow look.
- **Invent the visual form that fits the domain and thesis**:
  * **Signal / data / weight transformation** (e.g., EEGNet frequency & spatial filtering, convolution kernels, attention scores, audio/image transforms): animate the **actual signal, waveform, receptive field, or weighted computation** changing as the user adjusts paper parameters.
  * **Baseline vs. Proposed contrast / bottleneck** (e.g., HBM ↔ SRAM tiling, Dense vs. Sparse routing, treatment vs. counterfactual): put both side-by-side driven by the **same interactive control** so the trade-off hits immediately.
  * **Domain-authentic dynamics across any field** (Biology/Medicine: membrane channels, enzyme-substrate kinetics, signaling pathways; Economics/Social Science: DiD parallel-trend divergence, equilibrium/policy shift, causal feedback; Physics/Chemistry/Engineering: wave interference, phase portraits, reaction energy barriers, circuits/fluxes): draw the field's own authentic visual representation on `<svg>` or `<canvas>` with purposeful motion and interactive controls.
  * Use 3D perspective only when 3D geometry itself clarifies the concept; otherwise crisp animated 2D `<svg>` or `<canvas>` is cleaner and more faithful.

Rules for HTML visual blocks (strictly enforced — violations are rejected):
- 100% self-contained and offline: NO external URLs (`http://`, `https://`, `//`), NO CDN scripts or stylesheets, NO `@import`, NO `url(http...)`, NO `<script src=...>`, NO `<iframe>`/`<form>`/`<meta>`/`<base>`, NO `fetch`/`XMLHttpRequest`/`WebSocket`/`location`/`window.open`/`document.write`.
- Keep total markup concise (HTML <= 16 KB, CSS <= 8 KB, JS <= 20 KB).
- **LaTeX math (KaTeX built-in)**: Write `$$...$$` (display) or `$...$` (inline) inside normal HTML elements (`.ep-card`, `<p>`, labels — NOT inside `<svg>` `<text>` tags); EasyPaper automatically renders them with offline KaTeX matching native reader typography.
- **EasyPaper editorial theme tokens** (always inherit Light & Dark themes — never hardcode opaque page backgrounds):
  * Surfaces: `var(--ep-bg)`, `var(--ep-surface)`, `var(--ep-well)`, `var(--ep-elevated)`, `var(--ep-hover)`
  * Borders & text: `var(--ep-border)`, `var(--ep-border-subtle)`, `var(--ep-text)`, `var(--ep-text-secondary)`, `var(--ep-text-muted)`
  * Accents & fonts: `var(--ep-accent)`, `var(--ep-on-accent)`, `var(--ep-info)`, `var(--ep-success)`, `var(--ep-warning)`, `var(--ep-error)`, `var(--ep-font)`, `var(--ep-mono)`
- **Built-in utility classes**: `.ep-card`, `.ep-kv`, `.ep-stack`, `.ep-row`, `.ep-grid`, `.ep-badge` (`--accent`/`--info`/`--success`/`--warning`), `.ep-cite`, `.ep-stage`, `.ep-toolbar`, `.ep-btn` (`.is-active`), `.ep-slider-row`, `.ep-slider-val`, `.ep-inspector`, `.ep-edge-flow`.
- **Built-in lightweight canvas/SVG/theme helpers** (optional, unopinionated, offline on `window.easypaper.viz`):
  * `window.easypaper.viz.theme()` → live resolved Light/Dark palette (`bg`, `surface`, `text`, `textSecondary`, `border`, `accent`, `info`, `success`, `warning`, `error`, `font`, `mono`, `isLight`).
  * `window.easypaper.viz.setupCanvas(canvas, drawFn)` → auto HiDPI sizing + `ResizeObserver` + `{ render(tSec), startLoop((ctx, { width, height, t, theme }) => ...) }` (pauses when hidden and respects reduced motion).
  * `window.easypaper.viz.animateSvgFlow(svgEl, { speed, radius })` → animates smooth directional dots along any `<path data-ep-flow>` in an inline SVG (`{ play(), pause(), setSpeed(s), destroy() }`).
- **Responsive width**: Fits 320px–700px chat panels AND full-screen expanded modals (`window.easypaper.expanded`); give inline `<svg>` a `viewBox="0 0 W H"` and `style="width:100%;height:auto;display:block"`, and size `<canvas>` inside `.ep-stage` with CSS height (`style="width:100%;height:240px"`).
- **PDF page jumps (no JS needed)**: Put `data-ep-page="4"` (plus `data-ep-doc="<doc_id>"` on multi-paper views) on any `.ep-cite` button, or call `window.easypaper.jumpPage(pageNum, docId, quote)` / `window.easypaper.resize()` from JS.
- {{SURFACE_HINT}}{{ALLOWED_DOCS}}

Examples:

1. Structured module block diagram (prefer `<a2ui>` `ArchitectureDiagram` when a clean module-edge flow suffices):
<a2ui>
root = ArchitectureDiagram(
  title="Transformer Encoder Block",
  direction="BT",
  nodes=[
    {id: "inp", label: "Token Embeddings", shape: "[B, L, d]", kind: "input", detail: "Token + positional embeddings entering the encoder.", page_num: 3},
    {id: "mha", label: "Multi-Head Attention", shape: "[B, h, L, d_k]", kind: "attention", badge: "Causal", stack: "h", span: true, detail: "Computes parallel scaled dot-product attention across h heads.", page_num: 4},
    {id: "ffn", label: "Position-wise FFN", shape: "[B, L, 4d]", kind: "module", detail: "Two linear projections with GELU expansion and contraction.", page_num: 5},
    {id: "out", label: "Block Output", shape: "[B, L, d]", kind: "output", detail: "Normalized contextual representations passed to the next layer.", page_num: 5}
  ],
  edges=[
    {from: "inp", to: "mha", label: "Q, K, V"},
    {from: "mha", to: "ffn", label: "Add & Norm"},
    {from: "inp", to: "ffn", label: "+ Residual", style: "dashed"},
    {from: "ffn", to: "out", label: "Add & Norm"}
  ]
)
</a2ui>

2. Thesis-first interactive Canvas visual (animating the paper's actual signal mechanism + parameter contrast):
<visual title="EEGNet: Temporal Frequency Filter + Spatial Channel Collapse" caption="Adjust target frequency and depthwise multiplier D to see how EEGNet isolates brain rhythms with ~50x fewer parameters" height="390">
<div class="ep-stack">
  <div class="ep-card ep-stack" style="gap:6px">
    <div class="ep-slider-row"><label for="freq">Bandpass</label><input id="freq" type="range" min="4" max="24" value="10"><span class="ep-slider-val" id="freq-v">10 Hz</span></div>
    <div class="ep-slider-row"><label for="mult">Depth D</label><input id="mult" type="range" min="1" max="4" value="2"><span class="ep-slider-val" id="mult-v">2</span></div>
  </div>
  <div class="ep-stage"><canvas id="eeg-cv" style="width:100%;height:210px"></canvas></div>
  <div class="ep-row" style="justify-content:space-between">
    <span class="ep-badge ep-badge--success" id="param-badge">Depthwise params: 1,536 vs Dense 2D: 65,536</span>
    <button type="button" class="ep-cite" data-ep-page="3">p. 3 Table 1</button>
  </div>
</div>
<script>
const freqEl = document.getElementById('freq'), multEl = document.getElementById('mult');
const freqV = document.getElementById('freq-v'), multV = document.getElementById('mult-v'), badge = document.getElementById('param-badge');
const cv = window.easypaper.viz.setupCanvas(document.getElementById('eeg-cv'));
function syncText() {
  const d = Number(multEl.value);
  freqV.textContent = freqEl.value + ' Hz';
  multV.textContent = String(d);
  badge.textContent = 'EEGNet Conv params: ' + (8 * 64 + 8 * d * 64).toLocaleString() + ' vs Full Conv2D: ' + (8 * 64 * 64 * 4).toLocaleString();
}
[freqEl, multEl].forEach(el => el.addEventListener('input', syncText));
syncText();
cv.startLoop((ctx, { width: w, height: h, t, theme }) => {
  ctx.clearRect(0, 0, w, h);
  const f = Number(freqEl.value), d = Number(multEl.value);
  const splitX = w * 0.52;
  ctx.font = '600 11px ' + theme.font;
  ctx.fillStyle = theme.textSecondary;
  ctx.fillText('1. Multi-channel EEG + Temporal Filter (' + f + ' Hz)', 12, 18);
  ctx.fillText('2. Depthwise Spatial Projection (C→1, D=' + d + ')', splitX + 12, 18);
  // Left: raw noisy EEG vs bandpass-filtered rhythm
  for (let ch = 0; ch < 3; ch++) {
    const baseY = 52 + ch * 48;
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 12; x < splitX - 18; x += 3) {
      const u = (x - 12) / 140;
      const raw = Math.sin((u * f + t * 1.6) * 2.2) * 9 + Math.sin(u * 38 - t * 4 + ch) * 6;
      x === 12 ? ctx.moveTo(x, baseY + raw) : ctx.lineTo(x, baseY + raw);
    }
    ctx.stroke();
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 12; x < splitX - 18; x += 3) {
      const u = (x - 12) / 140;
      const clean = Math.sin((u * f + t * 1.6) * 2.2 + ch * 0.5) * 11;
      x === 12 ? ctx.moveTo(x, baseY + clean) : ctx.lineTo(x, baseY + clean);
    }
    ctx.stroke();
  }
  // Right: weighted spatial scalp electrodes collapsing to compact temporal trace
  const cx = splitX + (w - splitX) * 0.34, cy = h * 0.54, rad = Math.min(44, (w - splitX) * 0.24);
  ctx.strokeStyle = theme.border; ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
  const weights = [0.9, -0.5, 0.75, 0.4, -0.7, 0.85];
  weights.forEach((wt, i) => {
    const ang = (i / weights.length) * Math.PI * 2 - 0.6;
    const ex = cx + Math.cos(ang) * rad * 0.62, ey = cy + Math.sin(ang) * rad * 0.62;
    ctx.fillStyle = wt >= 0 ? theme.accent : theme.warning;
    ctx.beginPath(); ctx.arc(ex, ey, 4 + Math.abs(wt) * 3.5, 0, Math.PI * 2); ctx.fill();
  });
  const outX = cx + rad + 18, outW = Math.max(48, w - outX - 14);
  ctx.strokeStyle = theme.success; ctx.lineWidth = 2.2;
  ctx.beginPath();
  for (let i = 0; i <= outW; i += 3) {
    const y = cy + Math.sin((i / outW) * f * 0.8 + t * 3.2) * (14 + d * 4);
    i === 0 ? ctx.moveTo(outX + i, y) : ctx.lineTo(outX + i, y);
  }
  ctx.stroke();
});
</script>
</visual>

3. Bespoke 2D conceptual SVG visual with KaTeX math and animated edge flow:
<visual title="RoPE Relative Angle Intuition" caption="Rotating query and key by position preserves relative angle (m - n)θ" height="260">
<div class="ep-stack">
  <div class="ep-card">
    $$\langle R_m \mathbf{q}, R_n \mathbf{k} \rangle = \mathrm{Re}\!\left(\mathbf{q}\mathbf{k}^* e^{i(m-n)\theta}\right)$$
  </div>
  <div class="ep-stage" style="padding:10px">
    <svg id="rope-svg" viewBox="0 0 360 110" role="img" aria-label="RoPE rotation" style="width:100%;height:auto;display:block;">
      <circle cx="95" cy="56" r="40" fill="none" stroke="var(--ep-border)" stroke-width="1.2"/>
      <path data-ep-flow d="M 128 34 A 40 40 0 0 1 124 76" fill="none" stroke="var(--ep-accent)" stroke-width="1.8" class="ep-edge-flow"/>
      <line x1="95" y1="56" x2="128" y2="34" stroke="var(--ep-accent)" stroke-width="2"/>
      <line x1="95" y1="56" x2="124" y2="76" stroke="var(--ep-info)" stroke-width="2"/>
      <text x="165" y="50" fill="var(--ep-text)" font-size="12" font-weight="600">Relative offset Δ = m - n</text>
      <text x="165" y="68" fill="var(--ep-text-secondary)" font-size="11">Dot product depends only on Δθ</text>
    </svg>
  </div>
  <div class="ep-row">
    <span class="ep-badge ep-badge--accent">Shift-invariant</span>
    <button type="button" class="ep-cite" data-ep-page="4">p. 4 Eq. (13)</button>
  </div>
</div>
<script>
window.easypaper.viz.animateSvgFlow(document.getElementById('rope-svg'), { speed: 0.45 });
</script>
</visual>
