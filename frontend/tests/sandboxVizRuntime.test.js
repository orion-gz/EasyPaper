import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSandboxSrcdoc } from '../src/a2ui/sandboxVisualHost.js'

test('buildSandboxSrcdoc injects unopinionated canvas/SVG/theme viz helpers and valid bridge JS', () => {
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
