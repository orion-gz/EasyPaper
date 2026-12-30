import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSandboxSrcdoc, resolveLayoutPrimitiveTokens } from '../src/a2ui/sandboxVisualHost.js'

test('resolveLayoutPrimitiveTokens maps EasyPaper 3 design layouts (dock, arc, classic) faithfully', () => {
  const dockDark = resolveLayoutPrimitiveTokens('dock', {
    isLight: false, surface: '#15171a', elevated: '#1d2025', hover: '#252930',
    text: '#eceef0', textSecondary: '#9ea4ae', border: 'rgba(236,238,240,0.14)',
    borderStrong: 'rgba(236,238,240,0.22)', accent: '#6b96e6', onAccent: '#ffffff',
    inkBg: '#eceef0', inkFg: '#0e0f11',
  })
  assert.equal(dockDark['--ep-btn-radius'], '999px')
  assert.equal(dockDark['--ep-seg-radius'], '999px')
  assert.equal(dockDark['--ep-seg-active-bg'], '#eceef0')
  assert.equal(dockDark['--ep-seg-active-fg'], '#0e0f11')
  assert.equal(dockDark['--ep-chip-radius'], '999px')
  assert.equal(dockDark['--ep-field-radius'], '12px')
  assert.equal(dockDark['--ep-check-radius'], '6px')
  assert.equal(dockDark['--ep-slider-track-h'], '5px')
  assert.equal(dockDark['--ep-slider-thumb-w'], '16px')
  assert.equal(dockDark['--ep-slider-thumb-radius'], '999px')

  const arcLight = resolveLayoutPrimitiveTokens('arc', {
    isLight: true, surface: '#ffffff', elevated: '#f6f6f3', hover: '#eaeae4',
    text: '#17181a', textSecondary: '#52565e', border: 'rgba(23,24,26,0.12)',
    borderStrong: 'rgba(23,24,26,0.2)', accent: '#264b8a', onAccent: '#ffffff',
    inkBg: '#17181a', inkFg: '#ffffff',
  })
  assert.equal(arcLight['--ep-btn-radius'], '6px')
  assert.equal(arcLight['--ep-seg-radius'], '8px')
  assert.equal(arcLight['--ep-seg-item-radius'], '6px')
  assert.equal(arcLight['--ep-chip-radius'], '5px')
  assert.equal(arcLight['--ep-field-radius'], '6px')
  assert.equal(arcLight['--ep-check-radius'], '4px')
  assert.equal(arcLight['--ep-slider-track-h'], '4px')
  assert.equal(arcLight['--ep-slider-thumb-w'], '11px')
  assert.equal(arcLight['--ep-slider-thumb-h'], '16px')
  assert.equal(arcLight['--ep-slider-thumb-radius'], '4px')

  const classicDark = resolveLayoutPrimitiveTokens('classic', {
    isLight: false, surface: '#15171a', elevated: '#1d2025', hover: '#252930',
    text: '#eceef0', textSecondary: '#9ea4ae', border: 'rgba(236,238,240,0.14)',
    borderStrong: 'rgba(236,238,240,0.22)', accent: '#6b96e6', onAccent: '#ffffff',
    inkBg: '#eceef0', inkFg: '#0e0f11',
  })
  assert.equal(classicDark['--ep-btn-radius'], '4px')
  assert.equal(classicDark['--ep-seg-radius'], '5px')
  assert.equal(classicDark['--ep-seg-item-radius'], '4px')
  assert.equal(classicDark['--ep-seg-bg'], 'transparent')
  assert.equal(classicDark['--ep-chip-radius'], '3px')
  assert.equal(classicDark['--ep-field-radius'], '4px')
  assert.equal(classicDark['--ep-check-radius'], '3px')
  assert.equal(classicDark['--ep-slider-track-h'], '3px')
  assert.equal(classicDark['--ep-slider-track-radius'], '2px')
  assert.equal(classicDark['--ep-slider-thumb-w'], '13px')
  assert.equal(classicDark['--ep-slider-thumb-h'], '13px')
  assert.equal(classicDark['--ep-slider-thumb-radius'], '3px')
})

test('buildSandboxSrcdoc injects unopinionated canvas/SVG/theme viz helpers, 3-design control primitives, and valid bridge JS', () => {
  const doc = buildSandboxSrcdoc({
    html: '<div class="ep-stage"><canvas id="c"></canvas></div>',
    css: '.ep-stage { min-height: 240px; }',
    js: 'const s = window.easypaper.viz.setupCanvas(document.getElementById("c"));',
    themeTokens: { '--ep-accent': '#264b8a' },
    channelToken: 'tok_viz_1',
  })

  // Built-in neutral stage/toolbar/I-O/animation CSS utilities injected before user CSS
  assert.match(doc, /\.ep-stage\s*\{/)
  assert.match(doc, /\.ep-toolbar\s*\{/)
  assert.match(doc, /\.ep-btn\s*\{/)
  assert.match(doc, /\.ep-segmented\s*\{/)
  assert.match(doc, /\.ep-select\s*\{/)
  assert.match(doc, /\.ep-input\s*\{/)
  assert.match(doc, /\.ep-check\s*\{/)
  assert.match(doc, /\.ep-kpi\s*\{/)
  assert.match(doc, /\.ep-bar\s*\{/)
  assert.match(doc, /\.ep-bar-fill\s*\{/)
  assert.match(doc, /\.ep-table\s*\{/)
  assert.match(doc, /\.ep-log\s*\{/)
  assert.match(doc, /\.ep-edge-flow\s*\{/)
  assert.match(doc, /@keyframes\s+ep-dash-flow/)
  assert.ok(doc.indexOf('.ep-stage {') < doc.indexOf('.ep-stage { min-height: 240px; }'))

  // Custom 3-design slider, checkbox/radio, borderless tonal fields, and --range-pct live sync
  assert.match(doc, /input\[type="range"\]::-webkit-slider-runnable-track/)
  assert.match(doc, /var\(--ep-slider-thumb-w/)
  assert.match(doc, /input\[type="checkbox"\][\s\S]*appearance:\s*none/)
  assert.match(doc, /var\(--ep-field-bg/)
  assert.match(doc, /var\(--ep-btn-radius/)
  assert.match(doc, /var\(--ep-chip-radius/)
  assert.match(doc, /--range-pct/)
  assert.match(doc, /word-break:\s*keep-all/)
  assert.match(doc, /::selection/)

  // Built-in unopinionated helpers exposed on window.easypaper.viz (no rigid 3D box template)
  assert.match(doc, /setupCanvas\s*:/)
  assert.match(doc, /animateSvgFlow\s*:/)
  assert.match(doc, /theme\s*:/)
  assert.match(doc, /ctx\.save\(\)/)
  assert.match(doc, /ep:themechange/)
  assert.doesNotMatch(doc, /create3DStage/)
  // Head bridge <script> must be syntactically valid JS (no eaten template-literal regex escapes)
  const headScriptMatch = doc.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/)
  assert.ok(headScriptMatch, 'Expected bridge <script> in <head>')
  assert.doesNotThrow(() => new Function(headScriptMatch[1]), 'Bridge script must parse cleanly as valid JS')
  // Still maintains strict offline CSP (no external CDN scripts)
  assert.match(doc, /connect-src 'none'/)
  assert.match(doc, /script-src 'unsafe-inline'/)
})
