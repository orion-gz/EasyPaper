import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSandboxSrcdoc } from '../src/a2ui/sandboxVisualHost.js'

test('buildSandboxSrcdoc injects interactive 2D/3D visual utility classes and window.easypaper.viz runtime', () => {
  const doc = buildSandboxSrcdoc({
    html: '<div class="ep-stage"><canvas id="c"></canvas></div>',
    css: '.ep-stage { min-height: 260px; }',
    js: 'const s = window.easypaper.viz.create3DStage(document.getElementById("c"));',
    themeTokens: { '--ep-accent': '#264b8a' },
    channelToken: 'tok_viz_1',
  })

  // Built-in visual stage/toolbar/animation CSS utilities injected before user CSS
  assert.match(doc, /\.ep-stage\s*\{/)
  assert.match(doc, /\.ep-toolbar\s*\{/)
  assert.match(doc, /\.ep-btn\s*\{/)
  assert.match(doc, /\.ep-edge-flow\s*\{/)
  assert.match(doc, /@keyframes\s+ep-dash-flow/)
  assert.ok(doc.indexOf('.ep-stage {') < doc.indexOf('.ep-stage { min-height: 260px; }'))

  // Built-in offline 2D/3D visualization helpers exposed on window.easypaper.viz
  assert.match(doc, /create3DStage\s*:/)
  assert.match(doc, /animateSvgFlow\s*:/)
  assert.match(doc, /viz\s*:/)
  // Weight-computation & cross-domain 3D primitives (kernelScan, weightLinks, sphere, fillRatio)
  assert.match(doc, /kernelScan\s*:/)
  assert.match(doc, /weightLinks\s*:/)
  assert.match(doc, /sphere\s*:/)
  assert.match(doc, /fillRatio/)
  // Head bridge <script> must be syntactically valid JS (no eaten template-literal regex escapes)
  const headScriptMatch = doc.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/)
  assert.ok(headScriptMatch, 'Expected bridge <script> in <head>')
  assert.doesNotThrow(() => new Function(headScriptMatch[1]), 'Bridge script must parse cleanly as valid JS')
  // Still maintains strict offline CSP (no external CDN scripts)
  assert.match(doc, /connect-src 'none'/)
  assert.match(doc, /script-src 'unsafe-inline'/)
})
