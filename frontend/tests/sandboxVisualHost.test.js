import test from 'node:test'
import assert from 'node:assert/strict'
import katex from 'katex'
import {
  buildSandboxSrcdoc,
  isValidSandboxMessage,
  clampSandboxHeight,
  sanitizeSandboxBridgeAction,
  renderSandboxHtmlMath,
  extractKatexFontFaceSource,
} from '../src/a2ui/sandboxVisualHost.js'

test('buildSandboxSrcdoc injects strict offline meta CSP, head bridge before HTML, and #__ep_root__ wrapper', () => {
  const html = buildSandboxSrcdoc({
    html: '<div id="chart">Hello</div>',
    css: '#chart { color: var(--ep-accent); }',
    js: 'const s = "</script>"; window.easypaper.resize();',
    themeTokens: {
      '--ep-bg': '#111827',
      '--ep-accent': '#3b82f6',
      '--ep-bad': 'red; } body { display:none',
    },
    channelToken: 'tok_abc123',
  })

  assert.match(html, /http-equiv="Content-Security-Policy"/)
  assert.match(html, /default-src 'none'/)
  assert.match(html, /connect-src 'none'/)
  assert.match(html, /base-uri 'none'/)
  assert.match(html, /frame-src 'none'/)
  assert.match(html, /--ep-bg:\s*#111827;/)
  assert.match(html, /--ep-accent:\s*#3b82f6;/)
  // Unsafe CSS token injection should be sanitized out
  assert.doesNotMatch(html, /display:none/)
  assert.match(html, /tok_abc123/)
  // Escaped </script> in user JS must not terminate the script block early
  assert.match(html, /<\\\/script>/)
  // Bridge script must appear in <head> BEFORE user HTML in <body>
  assert.ok(html.indexOf('window.easypaper = Object.freeze') < html.indexOf('<div id="chart">Hello</div>'))
  // Height measurement uses #__ep_root__ wrapper to avoid ResizeObserver feedback loops
  assert.match(html, /id="__ep_root__"/)
  assert.match(html, /getBoundingClientRect/)
})

test('isValidSandboxMessage strictly requires opaque null origin, matching source window, and channel token', () => {
  const fakeWin = { id: 'frame-1' }
  const otherWin = { id: 'frame-2' }

  assert.equal(
    isValidSandboxMessage({ origin: 'null', source: fakeWin, data: { token: 't1', type: 'ep:resize', height: 320 } }, fakeWin, 't1'),
    true,
  )
  // Reject non-opaque origin (e.g. if frame navigated to an https:// origin)
  assert.equal(
    isValidSandboxMessage({ origin: 'https://evil.example', source: fakeWin, data: { token: 't1', type: 'ep:resize', height: 320 } }, fakeWin, 't1'),
    false,
  )
  assert.equal(
    isValidSandboxMessage({ origin: 'null', source: otherWin, data: { token: 't1', type: 'ep:resize', height: 320 } }, fakeWin, 't1'),
    false,
  )
  assert.equal(
    isValidSandboxMessage({ origin: 'null', source: fakeWin, data: { token: 'wrong', type: 'ep:resize', height: 320 } }, fakeWin, 't1'),
    false,
  )
  assert.equal(
    isValidSandboxMessage({ origin: 'null', source: fakeWin, data: null }, fakeWin, 't1'),
    false,
  )
})

test('sanitizeSandboxBridgeAction restricts actions, blocks prototype pollution, and enforces allowed doc/page bounds', () => {
  const ctx = {
    allowedDocIds: new Set(['doc1']),
    totalPagesByDoc: { doc1: 10 },
    defaultDocId: 'doc1',
  }
  assert.deepEqual(
    sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', page_num: 4 }, ctx),
    { scope: 'local', name: 'jump_page', doc_id: 'doc1', page_num: 4 },
  )
  // Out-of-bounds page or unowned doc rejected
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', page_num: 99 }, ctx), null)
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', doc_id: 'evil_doc', page_num: 1 }, ctx), null)
  // Disallowed mutating/exfiltration actions rejected from sandbox
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'local', name: 'save_memo', content: 'spam' }, ctx), null)
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'local', name: 'open_document', doc_id: 'doc1' }, ctx), null)
  // Prototype-polluting set_state blocked
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'local', name: 'set_state', path: '/__proto__/x', value: 1 }, ctx), null)
  assert.deepEqual(
    sanitizeSandboxBridgeAction({ scope: 'local', name: 'set_state', path: '/tau', value: 0.5 }, ctx),
    { scope: 'local', name: 'set_state', path: '/tau', value: 0.5 },
  )
  // Agent follow-up requires user activation
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'agent', name: 'ask_followup', prompt: 'hi' }, { ...ctx, userActive: false }), null)
  assert.deepEqual(
    sanitizeSandboxBridgeAction({ scope: 'agent', name: 'ask_followup', prompt: 'Explain attention' }, { ...ctx, userActive: true }),
    { scope: 'agent', name: 'ask_followup', prompt: 'Explain attention' },
  )
  // Empty allowedDocIds Set must strictly deny jump_page rather than bypassing allowlist
  assert.equal(
    sanitizeSandboxBridgeAction(
      { scope: 'local', name: 'jump_page', doc_id: 'any_doc', page_num: 1 },
      { allowedDocIds: new Set(), totalPagesByDoc: {}, defaultDocId: null },
    ),
    null,
  )
})

test('clampSandboxHeight keeps iframe height within safe bounds', () => {
  assert.equal(clampSandboxHeight(50), 140)
  assert.equal(clampSandboxHeight(320), 320)
  assert.equal(clampSandboxHeight(2000), 640)
  assert.equal(clampSandboxHeight(2000, 2400), 2000)
  assert.equal(clampSandboxHeight(9000, 2400), 2400)
  assert.equal(clampSandboxHeight('invalid'), 280)
})

test('buildSandboxSrcdoc injects editorial utility classes, jumpPage helper, and [data-ep-page] delegation before user CSS', () => {
  const html = buildSandboxSrcdoc({
    html: '<div class="ep-card"><button class="ep-cite" data-ep-page="4">p. 4</button></div>',
    css: '.ep-card { border-radius: 10px; }',
    js: '',
    themeTokens: {
      '--ep-well': 'rgba(148, 163, 184, 0.06)',
      '--ep-border-subtle': 'rgba(148, 163, 184, 0.14)',
      '--ep-hover': 'rgba(148, 163, 184, 0.1)',
      '--ep-info': '#0ea5e9',
      '--ep-mono': 'ui-monospace, monospace',
    },
    channelToken: 'tok_ed_1',
  })

  assert.match(html, /--ep-well:\s*rgba\(148, 163, 184, 0\.06\);/)
  assert.match(html, /--ep-border-subtle:\s*rgba\(148, 163, 184, 0\.14\);/)
  assert.match(html, /--ep-mono:\s*ui-monospace, monospace;/)
  assert.match(html, /\.ep-card\s*\{/)
  assert.match(html, /\.ep-cite\s*\{/)
  assert.match(html, /\.ep-badge\s*\{/)
  // User CSS must come AFTER built-in editorial utility classes so LLM overrides win
  assert.ok(html.indexOf('.ep-card {') < html.indexOf('.ep-card { border-radius: 10px; }'))
  // Bridge exposes jumpPage helper and delegates [data-ep-page] clicks without needing LLM JS
  assert.match(html, /function jumpPage\s*\(/)
  assert.match(html, /jumpPage\s*:\s*jumpPage/)
  assert.match(html, /data-ep-page/)
  // Root <html> must paint an opaque --ep-bg canvas + matching color-scheme so dark-mode iframes never flash white
  assert.match(html, /html\s*\{[\s\S]*color-scheme:\s*var\(--ep-color-scheme/)
  assert.match(html, /html\s*\{[\s\S]*background:\s*var\(--ep-bg/)
})

test('renderSandboxHtmlMath renders display/inline LaTeX via KaTeX while preserving currency, code, SVG, and attributes', () => {
  const input = [
    '<div class="ep-card" data-cost="$5">',
    '  $$\\sigma(x / \\tau) = \\frac{1}{1 + e^{-x/\\tau}}$$',
    '  <p>온도 $\\tau &gt; 0$ 와 복잡도 \\(O(N^2 d^2 M^{-1})\\), 비용은 $10에서 $20 사이.</p>',
    '  <span class="ep-math">\\mathrm{Re}(q k^* e^{i(m-n)\\theta})</span>',
    '  <code>$not_math$</code>',
    '  <svg viewBox="0 0 100 40"><text x="10" y="20">$svg_keep$</text></svg>',
    '</div>',
  ].join('\n')

  const { html, hasMath } = renderSandboxHtmlMath(input, { katexEngine: katex })
  assert.equal(hasMath, true)
  assert.match(html, /class="katex-display"/)
  assert.match(html, /class="katex"/)
  // Escaped &gt; inside inline math was unescaped for KaTeX
  assert.doesNotMatch(html, /&amp;gt;/)
  // Currency, code, SVG text, and HTML attributes must remain untouched
  assert.match(html, /data-cost="\$5"/)
  assert.match(html, /비용은 \$10에서 \$20 사이/)
  assert.match(html, /<code>\$not_math\$<\/code>/)
  assert.match(html, /<text x="10" y="20">\$svg_keep\$<\/text>/)

  // Plain HTML without math returns hasMath=false unchanged
  const plain = renderSandboxHtmlMath('<div>Costs $15 total</div>', { katexEngine: katex })
  assert.equal(plain.hasMath, false)
  assert.equal(plain.html, '<div>Costs $15 total</div>')

  // buildSandboxSrcdoc injects extraCss (KaTeX stylesheet) safely before user CSS
  const doc = buildSandboxSrcdoc({
    html,
    css: '.custom { color: red; }',
    extraCss: '.katex { font-size: 1.05em; }',
    themeTokens: {},
    channelToken: 'tok_katex',
  })
  assert.ok(doc.indexOf('.katex { font-size: 1.05em; }') > 0)
  assert.ok(doc.indexOf('.katex { font-size: 1.05em; }') < doc.indexOf('.custom { color: red; }'))
})

test('extractKatexFontFaceSource supports both Vite-inlined data: woff2 URIs (e.g. KaTeX_Size3) and bundled URLs', () => {
  const inlined = extractKatexFontFaceSource(
    '@font-face { font-family: KaTeX_Size3; src: url("data:font/woff2;base64,d09GMgAB") format("woff2"), url("/assets/KaTeX_Size3.woff") format("woff"); }',
  )
  assert.deepEqual(inlined, {
    kind: 'data',
    url: 'data:font/woff2;base64,d09GMgAB',
    format: 'woff2',
  })

  const fetched = extractKatexFontFaceSource(
    '@font-face { font-family: KaTeX_Main; src: url("/assets/KaTeX_Main-Regular-B22Nviop.woff2") format("woff2"); }',
  )
  assert.deepEqual(fetched, {
    kind: 'fetch',
    url: '/assets/KaTeX_Main-Regular-B22Nviop.woff2',
    format: 'woff2',
    mime: 'font/woff2',
  })

  const woffOnly = extractKatexFontFaceSource(
    '@font-face { font-family: KaTeX_Size3; src: url("/assets/KaTeX_Size3.woff") format("woff"); }',
  )
  assert.deepEqual(woffOnly, {
    kind: 'fetch',
    url: '/assets/KaTeX_Size3.woff',
    format: 'woff',
    mime: 'font/woff',
  })
})


