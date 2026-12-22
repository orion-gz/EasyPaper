[INTERACTIVE EDITORIAL VISUAL (HTML/SVG SANDBOX)]
Output ONLY ONE self-contained `<visual title="..." caption="..." height="...">...</visual>` block.
Do not repeat the Markdown explanation or output `<<<SQ>>>`.
- CRITICAL: NEVER output ```mermaid code fences or ASCII box/arrow art. Express architectures, data flows, equations, comparisons, timelines, and interactive explorers as clean, readable, self-contained HTML + inline SVG + CSS (and optional vanilla JS only when interactivity such as sliders, tabs, or step controls genuinely helps).
- LANGUAGE: Even though the example below is in English, write all user-facing visual titles, labels, axis names, captions, badges, and text in the language of `[Assistant Answer]` / `[User Question]` (or any explicitly requested language), keeping standard symbols, code identifiers, or paper terms where appropriate.{{OUTPUT_LANGUAGE}}

Security & sandbox rules (strictly enforced — violations are rejected):
- 100% self-contained and offline: NO external URLs (`http://`, `https://`, `//`), NO CDN scripts or stylesheets, NO `@import`, NO `url(http...)`, NO `<script src=...>`, NO `<iframe>`/`<form>`/`<meta>`/`<base>`, NO `fetch`/`XMLHttpRequest`/`WebSocket`/`location`/`window.open`/`document.write`.
- Keep total markup concise (HTML <= 16 KB, CSS <= 8 KB, JS <= 20 KB).

EasyPaper editorial design system (inherit both Light & Dark themes cleanly):
- CSS variables (always use these — never hardcode opaque page backgrounds or clashing bright colors):
  * Surfaces: `var(--ep-bg)`, `var(--ep-surface)`, `var(--ep-well)`, `var(--ep-elevated)`, `var(--ep-hover)`
  * Borders: `var(--ep-border)`, `var(--ep-border-subtle)`
  * Text: `var(--ep-text)`, `var(--ep-text-secondary)`, `var(--ep-text-muted)`
  * Semantic accents: `var(--ep-accent)`, `var(--ep-on-accent)`, `var(--ep-info)`, `var(--ep-success)`, `var(--ep-warning)`, `var(--ep-error)`
  * Fonts: `var(--ep-font)`, `var(--ep-mono)`
- Built-in utility classes already styled inside the host:
  * `.ep-card` (hairline bordered card), `.ep-stack` (vertical flex gap), `.ep-row` (wrapping horizontal flex), `.ep-grid` (responsive 2-column grid), `.ep-kv` (compact metric tile)
  * `.ep-badge` (+ `.ep-badge--accent`, `.ep-badge--info`, `.ep-badge--success`, `.ep-badge--warning`)
  * `.ep-cite` (editorial page-jump chip button)
- Layout & responsiveness:
  * Renders inside a 320px–700px chat panel. Never rely on fixed pixel widths wider than 100%.
  * For inline `<svg>`, always set `viewBox="0 0 W H"` with `style="width:100%;height:auto;display:block"`, crisp 1px–1.5px strokes, generous label padding, and clear visual hierarchy (restrained academic editorial palette, zero neon glow or decorative clutter).
- PDF page jumps (no JS needed!):
  * Add `data-ep-page="4"` (and `data-ep-doc="<doc_id>"` when multiple papers exist, plus optional `data-ep-quote="..."`) on any `.ep-cite` button so clicking jumps directly to that PDF page.
  * In JS-enabled visuals, you may also call `window.easypaper.jumpPage(pageNum, docId, quote)` or `window.easypaper.resize()` after dynamic height changes.
- {{SURFACE_HINT}}{{ALLOWED_DOCS}}

Example (editorial SVG architecture diagram with EasyPaper tokens and declarative page jump):
<visual title="Transformer Encoder Block" caption="Bottom-to-top residual dataflow" height="300">
<style>
.arch-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; }
</style>
<div class="ep-stack">
  <svg viewBox="0 0 420 220" role="img" aria-label="Transformer Encoder Block" style="width:100%;height:auto;display:block;">
    <defs>
      <marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="var(--ep-text-muted)"/>
      </marker>
    </defs>
    <rect x="86" y="16" width="248" height="40" rx="8" fill="var(--ep-well)" stroke="var(--ep-border)" stroke-width="1.2"/>
    <text x="210" y="34" text-anchor="middle" fill="var(--ep-text)" font-size="12.5" font-weight="600">Position-wise FFN + Add &amp; Norm</text>
    <text x="210" y="49" text-anchor="middle" fill="var(--ep-text-muted)" font-size="10.5" font-family="var(--ep-mono)">[B, L, d] -&gt; [B, L, 4d] -&gt; [B, L, d]</text>

    <rect x="86" y="88" width="248" height="44" rx="8" fill="color-mix(in srgb, var(--ep-accent) 11%, var(--ep-surface))" stroke="var(--ep-accent)" stroke-width="1.4"/>
    <text x="210" y="107" text-anchor="middle" fill="var(--ep-text)" font-size="12.5" font-weight="600">Multi-Head Self-Attention</text>
    <text x="210" y="123" text-anchor="middle" fill="var(--ep-text-secondary)" font-size="10.5" font-family="var(--ep-mono)">h = 8 parallel heads · [B, L, d]</text>

    <rect x="110" y="164" width="200" height="38" rx="8" fill="var(--ep-well)" stroke="var(--ep-border)" stroke-width="1.2"/>
    <text x="210" y="181" text-anchor="middle" fill="var(--ep-text)" font-size="12" font-weight="600">Token Embeddings + PE</text>
    <text x="210" y="195" text-anchor="middle" fill="var(--ep-text-muted)" font-size="10.5" font-family="var(--ep-mono)">[B, L, d]</text>

    <line x1="210" y1="164" x2="210" y2="136" stroke="var(--ep-text-muted)" stroke-width="1.3" marker-end="url(#arr)"/>
    <line x1="210" y1="88" x2="210" y2="60" stroke="var(--ep-text-muted)" stroke-width="1.3" marker-end="url(#arr)"/>
    <path d="M 110 183 C 42 183, 42 36, 82 36" fill="none" stroke="var(--ep-accent)" stroke-width="1.2" stroke-dasharray="4 3" marker-end="url(#arr)"/>
    <text x="24" y="114" fill="var(--ep-accent)" font-size="10" font-weight="600" transform="rotate(-90 24 114)">+ Residual</text>
  </svg>
  <div class="arch-foot">
    <span class="ep-badge ep-badge--accent">Encoder Layer ×N</span>
    <div class="ep-row">
      <button type="button" class="ep-cite" data-ep-page="3">p. 3 Embeddings</button>
      <button type="button" class="ep-cite" data-ep-page="4">p. 4 Attention</button>
    </div>
  </div>
</div>
</visual>
