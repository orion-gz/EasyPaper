[INTERACTIVE READER VISUALS — HYBRID A2UI + HTML/SVG/3D SANDBOX]
Output ONLY ONE block: either `<a2ui>...</a2ui>` OR `<visual title="..." caption="..." height="...">...</visual>`.
Do not repeat the Markdown explanation or output `<<<SQ>>>`.
- CRITICAL: NEVER output ```mermaid code fences or ASCII box/arrow art.
- LANGUAGE: Even though the examples below are in English, write all user-facing visual titles, labels, axis names, captions, badges, and text in the language of `[Assistant Answer]` / `[User Question]` (or any explicitly requested language), keeping standard symbols, code identifiers, or paper terms where appropriate.{{OUTPUT_LANGUAGE}}

Choose the better format for the reader's question:
1. **Use `<a2ui>...</a2ui>` Line DSL** for **standard model / pipeline architecture graphs** (`ArchitectureDiagram` — automatically renders concrete typed nodes, connection ports, animated directed signal pulses, forward-pass Play/Step playback, hover path tracing, 2D/3D isometric depth toggle, and full-screen expand), **interactive quizzes / checklists** (`ChoiceGroup`, `CheckBox`, `Button(reveal_answers)`), **sortable/searchable tables** (`Table`), or **clean timelines / side-by-side diffs** (`Timeline`, `CompareDiff`).
   - `ArchitectureDiagram(title, direction="TB"|"BT"|"LR", nodes=[{id, label, shape, kind="input"|"module"|"attention"|"loss"|"data"|"output", badge, stack=true|"h"|"×N", span=true, detail, page_num, doc_id}], edges=[{from, to, label, style="solid"|"dashed"}], caption)`
   - Always make `ArchitectureDiagram` concrete: give every node its semantic `kind`, exact tensor `shape`, `stack` for parallel heads/channels/repeated layers, concise `detail`, `page_num`, and labeled `edges` (`style="dashed"` for residual/skip paths).
   - Also available when structured layout fits best: `Column`, `Row`, `Grid`, `Card`, `Tabs`, `Metric`, `Table`, `BarChart`, `FormulaExplorer`, `AlgorithmStepper`, `LineScatterChart`, `MatrixHeatmap`, `CompareDiff`, `Timeline`, `ChoiceGroup`, `CheckBox`, `CitationChip`, `Button`.
2. **Use `<visual title="..." caption="..." height="...">...</visual>` (HTML + SVG / 3D Canvas + CSS + vanilla JS)** whenever a **rich interactive 2D/3D visual simulator or bespoke explanation** communicates better than a static block schema:
   - **Interactive model architectures with live hyperparameter sliders** (e.g., changing channels `C`, time `T`, filters `F1`, heads `h`, or kernel size to reshape 3D tensor volumes, feature-map stacks, and signal flow live)
   - **3D volumetric tensor / CNN / Transformer visualizations** (rotatable 3D slabs + animated signal packets along directed edges via `window.easypaper.viz.create3DStage`)
   - Token-to-token attention arcs over real example sentences
   - Geometric / vector intuition (e.g., RoPE rotation, projections, decision boundaries, latent clusters)
   - Hardware / memory-hierarchy & tiling walkthroughs (e.g., FlashAttention HBM ↔ SRAM, KV-cache estimators)

CRITICAL DESIGN RULE FOR MODEL ARCHITECTURES & DOMAIN DIAGRAMS IN `<visual>`:
- **NEVER draw a model architecture or system diagram as a flat vertical list of plain HTML `<div>` rectangles stacked with `↓` arrows.** That looks too abstract and wastes the visual medium.
- Instead, ALWAYS render **concrete visual nodes, directed edges, and live computation/flow animation + rich interactivity**:
  * **AI / ML Model Architectures (`window.easypaper.viz.create3DStage`)**: draw each layer as a 3D volumetric prism/slab stack (`slices` reflecting feature maps / heads, `w/h/d` scaling live with sliders!) AND animate the **actual weight computation** — use `stage.kernelScan(...)` for sliding convolution / receptive-field projection rays (`Σ w·x`) and `stage.weightLinks(...)` for signed attention/dense synaptic weights (`+w` / `−w`), paired with drag-to-rotate camera, Play/Pause forward-pass stepping, and live multiply-accumulate readout.
  * **Non-AI Domains (Biology/Medicine, Physics/Chemistry, Economics/Finance, Climate/Systems)**: adapt the same concrete 3D/2D primitives to authentic domain entities — e.g., `stage.sphere(...)` for cells, receptors, molecules, or economic hubs; `stage.box(..., { fillRatio })` for volumetric reservoirs, liquidity pools, or energy tanks; `stage.weightLinks(...)` for signed causal elasticities (`+` / `−` policy shocks); and `stage.edge(...)` / `animateSvgFlow(svg)` for animated signaling cascades, ion/flux transport, or feedback loops with live parameter sliders.
  * **2D Animated Node-Edge SVG (`window.easypaper.viz.animateSvgFlow(svg)`)**: draw explicit typed SVG graph nodes, curved directed `<path data-ep-flow ...>` edges with arrowheads and animated `.ep-edge-flow` / pulse packets, hover path highlighting, and interactive Play/Step controls.

Rules for HTML visual blocks (strictly enforced — violations are rejected):
- 100% self-contained and offline: NO external URLs (`http://`, `https://`, `//`), NO CDN scripts or stylesheets, NO `@import`, NO `url(http...)`, NO `<script src=...>`, NO `<iframe>`/`<form>`/`<meta>`/`<base>`, NO `fetch`/`XMLHttpRequest`/`WebSocket`/`location`/`window.open`/`document.write`.
- Keep total markup concise (HTML <= 16 KB, CSS <= 8 KB, JS <= 20 KB).
- **LaTeX math (KaTeX built-in)**: Write `$$...$$` (display) or `$...$` (inline) inside normal HTML elements (`.ep-card`, `<p>`, labels — NOT inside `<svg>` `<text>` tags); EasyPaper automatically renders them with offline KaTeX matching native reader typography.
- **EasyPaper editorial theme tokens** (always inherit Light & Dark themes — never hardcode opaque page backgrounds):
  * Surfaces: `var(--ep-bg)`, `var(--ep-surface)`, `var(--ep-well)`, `var(--ep-elevated)`, `var(--ep-hover)`
  * Borders & text: `var(--ep-border)`, `var(--ep-border-subtle)`, `var(--ep-text)`, `var(--ep-text-secondary)`, `var(--ep-text-muted)`
  * Accents & fonts: `var(--ep-accent)`, `var(--ep-on-accent)`, `var(--ep-info)`, `var(--ep-success)`, `var(--ep-warning)`, `var(--ep-error)`, `var(--ep-font)`, `var(--ep-mono)`
- **Built-in utility classes**: `.ep-card`, `.ep-kv`, `.ep-stack`, `.ep-row`, `.ep-grid`, `.ep-badge` (`--accent`/`--info`/`--success`/`--warning`), `.ep-cite`, `.ep-stage`, `.ep-toolbar`, `.ep-btn` (`.is-active`), `.ep-slider-row`, `.ep-slider-val`, `.ep-inspector`, `.ep-edge-flow`.
- **Built-in offline 2D/3D animation helpers** (pre-loaded on `window.easypaper.viz`, zero CDN needed):
  * `window.easypaper.viz.create3DStage(canvas, { yaw, pitch, zoom, worldWidth, grid, onHover, onPick })` → returns `{ begin(), box({ id, x, y, z, w, h, d, color, label, sublabel, slices, fillRatio, active, dimmed }), sphere({ id, x, y, z, r, color, label, sublabel, active, dimmed }), edge({ from, to, color, dashed, label, active, dimmed, pulse, curve }), kernelScan({ from, to, u, v, kw, kh, color, label }), weightLinks({ from, to, weights, activeIdx, posColor, negColor, pulse, showValues, dimmed }), render(tSec), setView(yaw, pitch, zoom), resetView(), startLoop(tSec => ...) }`. Supports drag-to-orbit, double-click reset, depth-sorted 3D tensor slabs & volumetric reservoirs (`fillRatio`), 3D spheres, sliding receptive-field weight rays (`kernelScan`), signed weighted synaptic/causal fans (`weightLinks`), animated 3D signal pulses, and 3D node hit-testing.
  * `window.easypaper.viz.animateSvgFlow(svgEl, { speed, radius })` → animates glowing signal dots along every `<path data-ep-flow>` in an inline SVG (`{ play(), pause(), setSpeed(s), destroy() }`).
- **Responsive width**: Fits 320px–700px chat panels AND full-screen expanded modals (`window.easypaper.expanded`); give inline `<svg>` a `viewBox="0 0 W H"` and `style="width:100%;height:auto;display:block"`, and size `<canvas>` inside `.ep-stage` with CSS height (`style="width:100%;height:260px"`).
- **PDF page jumps (no JS needed)**: Put `data-ep-page="4"` (plus `data-ep-doc="<doc_id>"` on multi-paper views) on any `.ep-cite` button, or call `window.easypaper.jumpPage(pageNum, docId, quote)` / `window.easypaper.resize()` from JS.
- {{SURFACE_HINT}}{{ALLOWED_DOCS}}

Examples:

1. Concrete model architecture block diagram (prefer `<a2ui>` `ArchitectureDiagram` when no custom hyperparameter simulator is needed):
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

2. Interactive 3D animated model architecture with live tensor sliders, drag-to-orbit camera, and forward-pass playback:
<visual title="3D ConvNet Tensor Flow Simulator" caption="Drag to rotate 3D tensors, adjust filters/time with sliders, or play forward-pass flow" height="440">
<div class="ep-stack">
  <div class="ep-toolbar">
    <button id="play-btn" type="button" class="ep-btn is-active">❚❚ Pause</button>
    <button id="view-3d" type="button" class="ep-btn is-active">3D</button>
    <button id="view-2d" type="button" class="ep-btn">2D</button>
    <span class="ep-badge ep-badge--info" id="step-badge">Stage 1 / 4</span>
  </div>
  <div class="ep-card ep-stack" style="gap:6px">
    <div class="ep-slider-row"><label for="sl-f">Filters F1</label><input id="sl-f" type="range" min="2" max="8" value="4"><span class="ep-slider-val" id="val-f">4</span></div>
    <div class="ep-slider-row"><label for="sl-t">Time T</label><input id="sl-t" type="range" min="64" max="256" step="32" value="128"><span class="ep-slider-val" id="val-t">128</span></div>
  </div>
  <div class="ep-stage">
    <canvas id="net-3d" style="width:100%;height:250px"></canvas>
  </div>
  <div class="ep-inspector" id="net-info">
    <div class="ep-row" style="justify-content:space-between">
      <strong id="info-title">Input Signal</strong>
      <button type="button" class="ep-cite" data-ep-page="3">p. 3 Table 1</button>
    </div>
    <p id="info-desc">Click or hover any 3D tensor node to inspect kernel size and output shape.</p>
  </div>
</div>
<script>
const canvas = document.getElementById('net-3d');
const slF = document.getElementById('sl-f');
const slT = document.getElementById('sl-t');
const valF = document.getElementById('val-f');
const valT = document.getElementById('val-t');
const playBtn = document.getElementById('play-btn');
const stepBadge = document.getElementById('step-badge');
const infoTitle = document.getElementById('info-title');
const infoDesc = document.getElementById('info-desc');
let playing = true, activeIdx = 0, selectedId = null, hoveredId = null, lastStep = 0;

function getLayers() {
  const f1 = Number(slF.value), t = Number(slT.value);
  const tScale = 22 + (t / 256) * 28;
  return [
    { id: 'in', x: -175, y: 0, z: 0, w: tScale, h: 66, d: 12, slices: 1, color: 'muted', label: 'Input', sublabel: '(1, 64, ' + t + ')', desc: 'Raw multi-channel signal entering Temporal Conv2D.' },
    { id: 'conv', x: -60, y: 0, z: 0, w: tScale, h: 66, d: 14 + f1 * 6, slices: Math.min(6, f1), color: 'accent', label: 'Temporal Conv', sublabel: '(' + f1 + ', 64, ' + t + ')', desc: 'Extracts frequency filters across time with ' + f1 + ' feature maps.' },
    { id: 'pool', x: 65, y: 0, z: 0, w: tScale * 0.55, h: 36, d: 18 + f1 * 7, slices: Math.min(6, f1), color: 'info', label: 'Depthwise + Pool', sublabel: '(' + (f1 * 2) + ', 1, ' + (t / 4) + ')', desc: 'Spatial filtering collapses channel axis and pools time by 4x.' },
    { id: 'out', x: 175, y: 0, z: 0, w: 22, h: 48, d: 16, slices: 1, color: 'success', label: 'Classifier', sublabel: '(4 classes)', desc: 'Dense softmax produces final class probabilities.' }
  ];
}

function updateInspector(layers) {
  const target = layers.find(l => l.id === (hoveredId || selectedId)) || layers[activeIdx];
  if (!target) return;
  infoTitle.textContent = target.label + ' · ' + target.sublabel;
  infoDesc.textContent = target.desc;
  stepBadge.textContent = 'Stage ' + (activeIdx + 1) + ' / ' + layers.length;
}

const stage = window.easypaper.viz.create3DStage(canvas, {
  yaw: -0.45, pitch: 0.34, worldWidth: 480,
  onHover: (id) => { hoveredId = id; updateInspector(getLayers()); },
  onPick: (id) => { selectedId = (selectedId === id ? null : id); playing = false; playBtn.classList.remove('is-active'); playBtn.textContent = '▶ Play'; updateInspector(getLayers()); }
});

playBtn.addEventListener('click', () => {
  playing = !playing;
  playBtn.classList.toggle('is-active', playing);
  playBtn.textContent = playing ? '❚❚ Pause' : '▶ Play';
});
document.getElementById('view-3d').addEventListener('click', (e) => {
  e.target.classList.add('is-active'); document.getElementById('view-2d').classList.remove('is-active');
  stage.setView(-0.45, 0.34, 1.0);
});
document.getElementById('view-2d').addEventListener('click', (e) => {
  e.target.classList.add('is-active'); document.getElementById('view-3d').classList.remove('is-active');
  stage.setView(0, 0, 1.05);
});
[slF, slT].forEach(el => el.addEventListener('input', () => {
  valF.textContent = slF.value; valT.textContent = slT.value;
  updateInspector(getLayers());
}));

stage.startLoop((tSec) => {
  const layers = getLayers();
  if (playing && tSec - lastStep > 1.5) {
    lastStep = tSec;
    activeIdx = (activeIdx + 1) % layers.length;
    updateInspector(layers);
  }
  const focusId = hoveredId || selectedId || layers[activeIdx].id;
  stage.begin();
  layers.forEach((l) => {
    stage.box(Object.assign({}, l, { active: l.id === focusId, dimmed: Boolean(hoveredId || selectedId) && l.id !== focusId }));
  });
  stage.edge({ from: 'in', to: 'conv', color: 'accent', label: '1×64', active: focusId === 'in' || focusId === 'conv' });
  stage.edge({ from: 'conv', to: 'pool', color: 'info', label: 'DW + Pool', active: focusId === 'conv' || focusId === 'pool' });
  stage.edge({ from: 'in', to: 'pool', color: 'warning', dashed: true, curve: 118, label: 'Skip', active: focusId === 'pool' });
  const scanU = 0.2 + ((Math.sin(tSec * 1.4) + 1) * 0.3);
  const scanV = 0.25 + ((Math.cos(tSec * 1.1) + 1) * 0.25);
  const dotVal = (0.72 * Math.sin(tSec * 1.4) + 0.58 * Math.cos(tSec * 1.1)).toFixed(2);
  stage.kernelScan({ from: 'in', to: 'conv', u: scanU, v: scanV, kw: 0.38, kh: 0.36, color: 'warning', label: 'Σ w·x = ' + (Number(dotVal) >= 0 ? '+' : '') + dotVal });
  stage.weightLinks({ from: 'pool', to: 'out', weights: [0.86, -0.44, 0.62, -0.28], posColor: 'success', negColor: 'warning', showValues: true, activeIdx: Math.floor(tSec * 1.5) % 4 });
  stage.render(tSec);
});
updateInspector(getLayers());
</script>
</visual>

3. Bespoke 2D conceptual / interactive SVG visual with KaTeX math and animated edge flow:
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
