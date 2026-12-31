import test from 'node:test'
import assert from 'node:assert/strict'
import katex from 'katex'
import {
  buildSandboxSrcdoc,
  createSandboxVisualElement,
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

function createMiniDom() {
  class FakeClassList {
    constructor(el) { this._el = el; this._set = new Set() }
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean))
    }
    _toString() { return [...this._set].join(' ') }
    add(...names) { names.forEach(n => this._set.add(n)) }
    remove(...names) { names.forEach(n => this._set.delete(n)) }
    contains(name) { return this._set.has(name) }
    toggle(name, force) {
      const next = force === undefined ? !this._set.has(name) : Boolean(force)
      if (next) this._set.add(name)
      else this._set.delete(name)
      return next
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase()
      this.children = []
      this.parentNode = null
      this.attributes = new Map()
      this.dataset = {}
      this.style = {}
      this.listeners = new Map()
      this.classList = new FakeClassList(this)
      this._textContent = ''
      this.srcdoc = ''
      this.focused = false
      this.contentWindow = this.tagName === 'IFRAME' ? { id: `win_${Math.random()}`, postMessage() {} } : null
    }
    get className() { return this.classList._toString() }
    set className(val) { this.classList._syncFromString(val) }
    get textContent() { return this._textContent }
    set textContent(val) { this._textContent = String(val ?? '') }
    get isConnected() {
      let cur = this
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true
        cur = cur.parentNode
      }
      return false
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(n)
    }
    appendChild(node) {
      if (node.parentNode) node.parentNode.removeChild(node)
      node.parentNode = this
      this.children.push(node)
      return node
    }
    removeChild(node) {
      const idx = this.children.indexOf(node)
      if (idx !== -1) {
        this.children.splice(idx, 1)
        node.parentNode = null
      }
      return node
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this)
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v))
      if (k === 'class') this.className = String(v)
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null }
    hasAttribute(k) { return this.attributes.has(k) }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(fn)
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn)
    }
    dispatchEvent(ev) {
      const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...ev }
      for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event)
      return true
    }
    click() { this.dispatchEvent({ type: 'click', target: this }) }
    focus() { this.focused = true }
    querySelectorAll(selector) {
      const out = []
      const visit = (node) => {
        for (const ch of node.children) {
          if (matchesSimpleSelector(ch, selector)) out.push(ch)
          visit(ch)
        }
      }
      visit(this)
      return out
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  }

  function matchesSimpleSelector(el, selector) {
    const parts = selector.trim().split(/\s+/)
    const last = parts[parts.length - 1]
    const tokens = last.match(/(?:^[a-z0-9-]+|\.[a-z0-9_-]+|\[[^\]]+\])/gi) || []
    for (const tok of tokens) {
      if (tok.startsWith('.')) {
        if (!el.classList.contains(tok.slice(1))) return false
      } else if (tok.startsWith('[')) {
        const m = tok.match(/^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/)
        if (!m) return false
        const val = el.getAttribute(m[1])
        if (m[2] !== undefined ? val !== m[2] : val === null) return false
      } else if (el.tagName !== tok.toUpperCase()) {
        return false
      }
    }
    return tokens.length > 0
  }

  const docListeners = new Map()
  const winListeners = new Map()
  const doc = {
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    createElement: (tag) => new FakeElement(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
    dispatchEvent(ev) {
      const event = { preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...ev }
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event)
    },
    querySelector(sel) { return this.body.querySelector(sel) },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel) },
  }
  doc.documentElement.appendChild(doc.body)

  const win = {
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev)
    },
    _listenerCount: (type) => winListeners.get(type)?.size || 0,
  }
  return { doc, win }
}

test('buildSandboxSrcdoc marks expanded visuals with data-ep-expanded and window.easypaper.expanded', () => {
  const inlineDoc = buildSandboxSrcdoc({ html: '<div>A</div>', channelToken: 'tok_inline' })
  assert.doesNotMatch(inlineDoc, /<html[^>]*data-ep-expanded="true"/)
  assert.match(inlineDoc, /expanded:\s*false/)

  const expandedDoc = buildSandboxSrcdoc({ html: '<div>A</div>', channelToken: 'tok_exp', expanded: true })
  assert.match(expandedDoc, /<html[^>]*data-ep-expanded="true"/)
  assert.match(expandedDoc, /expanded:\s*true/)
})

test('SandboxVisual expand button opens a viewport lightbox modal on document.body and cleans up on close/Escape/cleanup', () => {
  const { doc, win } = createMiniDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = undefined

  try {
    const actions = []
    const host = doc.createElement('div')
    host.className = 'chat-a2ui-host'
    doc.body.appendChild(host)

    const wrap = createSandboxVisualElement(
      {
        id: 'vis_eeg',
        type: 'SandboxVisual',
        title: 'EEGNet Architecture',
        caption: 'Interactive layer diagram',
        height: 580,
        html: '<div id="graph">EEGNet</div>',
        css: '#graph { color: var(--ep-text); }',
        js: 'console.log("ok")',
      },
      {
        bridgeContext: { allowedDocIds: new Set(['doc1']), totalPagesByDoc: { doc1: 10 }, defaultDocId: 'doc1' },
        onAction: (act) => actions.push(act),
        t: (k) => ({
          'chat:a2ui.sandboxReset': '초기화',
          'chat:a2ui.sandboxExpand': '크게 보기',
          'chat:a2ui.sandboxCollapse': '작게 보기',
        }[k] || k),
      },
    )
    host.appendChild(wrap)

    const buttons = wrap.querySelectorAll('.a2ui-sandbox-btn')
    const expandBtn = buttons[1]
    assert.equal(expandBtn.textContent, '크게 보기')
    assert.equal(expandBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(doc.querySelector('.a2ui-expand-overlay'), null)

    // 1. Clicking Expand opens viewport modal appended directly to document.body (outside .chat-a2ui-host)
    expandBtn.click()
    const overlay = doc.querySelector('.a2ui-expand-overlay')
    assert.ok(overlay, 'Expected viewport expand modal overlay on document.body')
    assert.equal(overlay.parentNode, doc.body)
    assert.equal(overlay.classList.contains('modal-overlay'), true)
    assert.equal(overlay.classList.contains('is-visible'), true)
    assert.equal(overlay.getAttribute('role'), 'dialog')
    assert.equal(overlay.getAttribute('aria-modal'), 'true')
    assert.equal(expandBtn.getAttribute('aria-expanded'), 'true')
    assert.equal(expandBtn.textContent, '작게 보기')

    const modalFrame = overlay.querySelector('iframe.a2ui-sandbox-frame--expanded')
    assert.ok(modalFrame, 'Expected expanded iframe inside modal')
    assert.equal(modalFrame.getAttribute('sandbox'), 'allow-scripts')
    assert.match(modalFrame.srcdoc, /data-ep-expanded="true"/)
    assert.match(modalFrame.srcdoc, /EEGNet/)

    // 2. Pressing Escape closes modal, removes overlay from body, restores button state and focus
    doc.dispatchEvent({ type: 'keydown', key: 'Escape' })
    assert.equal(doc.querySelector('.a2ui-expand-overlay'), null)
    assert.equal(expandBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(expandBtn.textContent, '크게 보기')
    assert.equal(expandBtn.focused, true)

    // 3. Clicking backdrop closes modal too
    expandBtn.click()
    const overlay2 = doc.querySelector('.a2ui-expand-overlay')
    assert.ok(overlay2)
    overlay2.dispatchEvent({ type: 'click', target: overlay2 })
    assert.equal(doc.querySelector('.a2ui-expand-overlay'), null)

    // 4. Jump-page action dispatched inside modal closes modal and forwards sanitized action
    expandBtn.click()
    const overlay3 = doc.querySelector('.a2ui-expand-overlay')
    const modalFrame3 = overlay3.querySelector('iframe.a2ui-sandbox-frame--expanded')
    const tokenMatch = modalFrame3.srcdoc.match(/var TOKEN = "([^"]+)"/)
    assert.ok(tokenMatch)
    win.dispatchEvent({
      type: 'message',
      origin: 'null',
      source: modalFrame3.contentWindow,
      data: { token: tokenMatch[1], type: 'ep:action', action: { scope: 'local', name: 'jump_page', page_num: 3 } },
    })
    assert.equal(actions.length, 1)
    assert.deepEqual(actions[0], { scope: 'local', name: 'jump_page', doc_id: 'doc1', page_num: 3 })
    assert.equal(doc.querySelector('.a2ui-expand-overlay'), null)

    // 5. Cleanup while modal is open removes modal and leaks no window message listeners
    expandBtn.click()
    assert.ok(doc.querySelector('.a2ui-expand-overlay'))
    wrap._a2uiCleanup()
    assert.equal(doc.querySelector('.a2ui-expand-overlay'), null)
    assert.equal(win._listenerCount('message'), 0)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
  }
})

test('SandboxVisual renders viewport expand button even with maxHeight (Brief mode) and tracks active focus inside modal', () => {
  const { doc, win } = createMiniDom()
  // Add minimal contains() support on FakeElement prototype for activeElement focus checks
  const proto = Object.getPrototypeOf(doc.body)
  if (typeof proto.contains !== 'function') {
    proto.contains = function (target) {
      let cur = target
      while (cur) {
        if (cur === this) return true
        cur = cur.parentNode
      }
      return false
    }
  }
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = undefined

  try {
    const wrap = createSandboxVisualElement(
      {
        id: 'brief_vis_1',
        type: 'SandboxVisual',
        title: 'Brief Thesis Visual',
        height: 420,
        html: '<div class="ep-card"><p>Brief visual content</p></div>',
        css: '',
        js: 'console.log("brief")',
      },
      {
        maxHeight: 2400,
        bridgeContext: { allowedDocIds: new Set(['doc1']), totalPagesByDoc: { doc1: 10 }, defaultDocId: 'doc1' },
        t: (k) => ({
          'chat:a2ui.sandboxReset': '초기화',
          'chat:a2ui.sandboxExpand': '크게 보기',
          'chat:a2ui.sandboxCollapse': '작게 보기',
        }[k] || k),
      },
    )
    doc.body.appendChild(wrap)

    const expandBtn = wrap.querySelector('.a2ui-sandbox-btn[aria-expanded]')
    assert.ok(expandBtn, 'Expected Expand button even when maxHeight is set for Brief')
    assert.equal(expandBtn.textContent, '크게 보기')

    // Unfocused / external activeElement returns false
    doc.activeElement = doc.body
    assert.equal(typeof wrap._a2uiContainsActiveElement, 'function')
    assert.equal(wrap._a2uiContainsActiveElement(), false)

    // Focus inside inline iframe returns true
    const inlineIframe = wrap.querySelector('iframe.a2ui-sandbox-frame')
    doc.activeElement = inlineIframe
    assert.equal(wrap._a2uiContainsActiveElement(), true)

    // Focus inside expanded lightbox iframe also returns true
    expandBtn.click()
    const overlay = doc.querySelector('.a2ui-expand-overlay')
    assert.ok(overlay)
    const modalIframe = overlay.querySelector('iframe.a2ui-sandbox-frame--expanded')
    doc.activeElement = modalIframe
    assert.equal(wrap._a2uiContainsActiveElement(), true)

    wrap._a2uiCleanup()
    doc.activeElement = modalIframe
    assert.equal(wrap._a2uiContainsActiveElement(), false)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
  }
})

test('SandboxVisual theme observer watches data-ui-layout and data-ui-style for live 3-design switching', () => {
  const { doc, win } = createMiniDom()
  const observedFilters = []
  class FakeMutationObserver {
    observe(_target, opts) { observedFilters.push(opts?.attributeFilter || []) }
    disconnect() {}
  }
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = FakeMutationObserver

  try {
    const wrap = createSandboxVisualElement(
      { id: 'v_layout', type: 'SandboxVisual', title: 'Layout sync', height: 220, html: '<div>Hi</div>', css: '', js: '' },
      { bridgeContext: { allowedDocIds: new Set(['d1']), defaultDocId: 'd1' } },
    )
    doc.body.appendChild(wrap)
    assert.ok(observedFilters.length >= 1)
    assert.ok(observedFilters[0].includes('data-ui-layout'), 'Expected MutationObserver to watch data-ui-layout')
    assert.ok(observedFilters[0].includes('data-ui-style'), 'Expected MutationObserver to watch data-ui-style')
    wrap._a2uiCleanup()
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
  }
})

test('buildSandboxSrcdoc standalone mode emits title, centered CSS, safe no-op bridge actions, and ep:capture-png CDATA escaping', () => {
  const doc = buildSandboxSrcdoc({
    html: '<div class="ep-card"><span>EEG</span></div>',
    css: '.ep-card > span { color: var(--ep-accent); }',
    js: 'console.log("standalone")',
    themeTokens: { '--ep-accent': '#264b8a' },
    standalone: true,
    title: 'EEGNet <v2>',
    channelToken: '',
  })

  assert.match(doc, /<title>EEGNet &lt;v2&gt;<\/title>/)
  assert.match(doc, /data-ep-standalone="true"/)
  assert.match(doc, /max-width:\s*1120px/)
  assert.match(doc, /margin:\s*0 auto/)
  assert.match(doc, /padding:\s*24px/)
  assert.match(doc, /var IS_STANDALONE = true;/)
  assert.match(doc, /ep:capture-png/)
  assert.match(doc, /ep:loaded/)
  assert.match(doc, /<!\[CDATA\[/)
  assert.match(doc, /\]\]\]\]><!\[CDATA\[>/)

  const headScriptMatch = doc.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/)
  assert.ok(headScriptMatch, 'Expected bridge <script> in <head>')
  assert.doesNotThrow(() => new Function(headScriptMatch[1]), 'Bridge script must parse cleanly as valid JS')
})

test('SandboxVisual _a2uiCapturePng validates origin/source/token/dataUrl and renders export controls with distinct class', async () => {
  const { doc, win } = createMiniDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = undefined

  try {
    const opened = []
    const wrap = createSandboxVisualElement(
      {
        id: 'vis_png_1',
        type: 'SandboxVisual',
        title: 'Capture Test',
        height: 300,
        html: '<div id="box">PNG</div>',
        css: '',
        js: '',
      },
      {
        artifactId: 'art_123',
        onOpenArtifact: (id) => opened.push(id),
        t: (k) => k,
      },
    )
    doc.body.appendChild(wrap)

    // Inline export buttons must use .a2ui-sandbox-export-btn, NOT .a2ui-sandbox-btn
    assert.equal(wrap.querySelectorAll('.a2ui-sandbox-btn').length, 1)
    const exportBtns = wrap.querySelectorAll('.a2ui-sandbox-export-btn')
    assert.equal(exportBtns.length, 3)
    assert.equal(exportBtns[0].textContent, 'PNG')
    assert.equal(exportBtns[1].textContent, 'HTML')
    assert.equal(exportBtns[2].textContent, 'Artifacts')
    exportBtns[2].click()
    assert.deepEqual(opened, ['art_123'])

    const iframe = wrap.querySelector('iframe.a2ui-sandbox-frame')
    const posted = []
    iframe.contentWindow.postMessage = (msg) => posted.push(msg)
    const tokenMatch = iframe.srcdoc.match(/var TOKEN = "([^"]+)"/)
    assert.ok(tokenMatch)
    const validToken = tokenMatch[1]

    // Start PNG capture
    const capturePromise = wrap._a2uiCapturePng({ scale: 2, timeoutMs: 200 })
    assert.equal(posted.length, 1)
    assert.equal(posted[0].type, 'ep:capture-png')
    assert.equal(posted[0].token, validToken)
    assert.equal(posted[0].scale, 2)
    const reqId = posted[0].requestId
    assert.ok(reqId)

    let settled = false
    capturePromise.then(() => { settled = true }, () => { settled = true })

    // Spoofed origin must be ignored
    win.dispatchEvent({
      type: 'message',
      origin: 'https://evil.example',
      source: iframe.contentWindow,
      data: { token: validToken, type: 'ep:png', requestId: reqId, dataUrl: 'data:image/png;base64,SPOOF' },
    })
    // Wrong token must be ignored
    win.dispatchEvent({
      type: 'message',
      origin: 'null',
      source: iframe.contentWindow,
      data: { token: 'wrong_tok', type: 'ep:png', requestId: reqId, dataUrl: 'data:image/png;base64,WRONG' },
    })
    // Wrong source window must be ignored
    win.dispatchEvent({
      type: 'message',
      origin: 'null',
      source: { id: 'other' },
      data: { token: validToken, type: 'ep:png', requestId: reqId, dataUrl: 'data:image/png;base64,OTHER' },
    })
    await Promise.resolve()
    assert.equal(settled, false, 'Invalid origin/token/source messages must not resolve capture promise')

    // Valid message resolves with exact PNG data URL
    const goodDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
    win.dispatchEvent({
      type: 'message',
      origin: 'null',
      source: iframe.contentWindow,
      data: { token: validToken, type: 'ep:png', requestId: reqId, dataUrl: goodDataUrl },
    })
    assert.equal(await capturePromise, goodDataUrl)

    // Non-PNG dataUrl with valid token must reject
    const badPromise = wrap._a2uiCapturePng({ scale: 2, timeoutMs: 200 })
    const badReqId = posted[1].requestId
    win.dispatchEvent({
      type: 'message',
      origin: 'null',
      source: iframe.contentWindow,
      data: { token: validToken, type: 'ep:png', requestId: badReqId, dataUrl: 'data:image/svg+xml,<svg/>' },
    })
    await assert.rejects(badPromise, /PNG/i)

    // Cleanup rejects any in-flight capture cleanly
    const cleanupPromise = wrap._a2uiCapturePng({ scale: 2, timeoutMs: 5000 })
    wrap._a2uiCleanup()
    await assert.rejects(cleanupPromise)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
  }
})

test('nested SandboxVisual modal export builds a single-component SandboxVisual surface instead of parent hybrid surface', async () => {
  const { doc, win } = createMiniDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = undefined

  try {
    const pngCalls = []
    const htmlCalls = []
    const parentHybridSurface = {
      version: '1.0',
      surfaceId: 's_hybrid_parent',
      rootId: 'col_root',
      dataModel: {},
      components: [
        { id: 'col_root', type: 'Column', children: ['metric_1', 'child_vis'] },
        { id: 'metric_1', type: 'Metric', label: 'Acc', value: '91%' },
        { id: 'child_vis', type: 'SandboxVisual', title: 'Child Visual', html: '<div id="c">V</div>', css: '', js: 'console.log(1)' },
      ],
    }

    const wrap = createSandboxVisualElement(
      parentHybridSurface.components[2],
      {
        artifactId: 'art_hybrid_1',
        surfacePayload: parentHybridSurface,
        showExportControls: false,
        onExportPng: (args) => pngCalls.push(args),
        onExportHtml: (args) => htmlCalls.push(args),
        t: (k) => k,
      },
    )
    doc.body.appendChild(wrap)

    // Inline controls hidden for nested child inside hybrid surface
    assert.equal(wrap.querySelectorAll('.a2ui-sandbox-export-btn').length, 0)

    // Open expand modal and click PNG and HTML
    const expandBtn = wrap.querySelector('.a2ui-sandbox-btn[aria-expanded]')
    expandBtn.click()
    const overlay = doc.querySelector('.a2ui-expand-overlay')
    const modalExportBtns = overlay.querySelectorAll('.a2ui-sandbox-export-btn')
    assert.equal(modalExportBtns.length, 3)

    modalExportBtns[0].click()
    modalExportBtns[1].click()
    await Promise.resolve()

    assert.equal(pngCalls.length, 1)
    assert.equal(htmlCalls.length, 1)
    for (const call of [pngCalls[0], htmlCalls[0]]) {
      assert.equal(call.rootEl, wrap)
      assert.equal(call.title, 'Child Visual')
      assert.equal(call.surface.rootId, 'child_vis')
      assert.equal(call.surface.components.length, 1)
      assert.equal(call.surface.components[0].type, 'SandboxVisual')
      assert.equal(call.surface.components[0].id, 'child_vis')
    }

    wrap._a2uiCleanup()
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
  }
})

test('buildSandboxSrcdoc handles null/empty capture scale and CSS Color 4 slash-zero opacity without breaking rgb(0, 0, 0)', () => {
  const html = buildSandboxSrcdoc({ html: '<p>Opacity</p>', css: '', js: '', channelToken: 'tok_scale' })
  assert.match(html, /rawScale === '' \|\| rawScale == null \? NaN : Number\(rawScale\)/)
  const opacityMatch = html.match(/function isOpaque\(c\) \{[\s\S]*?\n    \}/)
  assert.ok(opacityMatch)
  const isOpaque = new Function(`return (${opacityMatch[0]})`)()
  assert.equal(isOpaque('rgb(0, 0, 0)'), true)
  assert.equal(isOpaque('rgb(255, 255, 255)'), true)
  assert.equal(isOpaque('rgba(0, 0, 0, 0.5)'), true)
  assert.equal(isOpaque('rgba(0, 0, 0, 0)'), false)
  assert.equal(isOpaque('rgb(0 0 0 / 0)'), false)
  assert.equal(isOpaque('rgb(255 255 255 / 0%)'), false)
  assert.equal(isOpaque('color(srgb 0 0 0 / 0.0)'), false)
  assert.equal(isOpaque('color(srgb 1 1 1 / 0.8)'), true)
})

test('SandboxVisual inline iframe uses loading="eager" and defers initial srcdoc mount until connected', () => {
  const { doc, win } = createMiniDom()
  const rafQueue = new Map()
  let nextRafId = 1
  const fakeRaf = (cb) => {
    const id = nextRafId++
    rafQueue.set(id, cb)
    return id
  }
  const fakeCancelRaf = (id) => { rafQueue.delete(id) }
  const flushRaf = () => {
    const batch = [...rafQueue.entries()]
    rafQueue.clear()
    for (const [, cb] of batch) cb(16)
  }

  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancelRaf = globalThis.cancelAnimationFrame
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = undefined
  globalThis.requestAnimationFrame = fakeRaf
  globalThis.cancelAnimationFrame = fakeCancelRaf

  try {
    const wrap = createSandboxVisualElement(
      { id: 'v_eager', type: 'SandboxVisual', title: 'EEGNet', height: 420, html: '<div id="ok">Ready</div>', css: '', js: '' },
      { bridgeContext: { allowedDocIds: new Set(['d1']), defaultDocId: 'd1' } },
    )
    const iframe = wrap.querySelector('iframe.a2ui-sandbox-frame')
    assert.equal(iframe.getAttribute('loading'), 'eager', 'Inline srcdoc iframe must use loading="eager"')
    assert.equal(iframe.srcdoc, '', 'Initial srcdoc assignment must wait until iframe is connected to DOM')

    // Flushing rAF while still detached must not mount prematurely
    flushRaf()
    assert.equal(iframe.srcdoc, '')

    // Once connected, the next animation frame mounts srcdoc cleanly
    doc.body.appendChild(wrap)
    flushRaf()
    assert.match(iframe.srcdoc, /<div id="ok">Ready<\/div>/)
    wrap._a2uiCleanup()

    // Disposing a never-connected visual cancels its pending rAF and never populates srcdoc
    const orphaned = createSandboxVisualElement(
      { id: 'v_orphan', type: 'SandboxVisual', title: 'Orphan', height: 220, html: '<div>Gone</div>', css: '', js: '' },
      { bridgeContext: { allowedDocIds: new Set(['d1']), defaultDocId: 'd1' } },
    )
    const orphanFrame = orphaned.querySelector('iframe.a2ui-sandbox-frame')
    orphaned._a2uiCleanup()
    doc.body.appendChild(orphaned)
    flushRaf()
    assert.equal(orphanFrame.srcdoc, '')
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
    globalThis.requestAnimationFrame = prevRaf
    globalThis.cancelAnimationFrame = prevCancelRaf
  }
})

test('SandboxVisual survives unrelated window messages and theme mutations before initial DOM connection, then cleans up after detach', () => {
  const { doc, win } = createMiniDom()
  const rafQueue = []
  const fakeRaf = (cb) => { rafQueue.push(cb); return rafQueue.length }
  const fakeCancelRaf = () => {}
  const observerCallbacks = []
  class FakeMutationObserver {
    constructor(cb) { observerCallbacks.push(cb) }
    observe() {}
    disconnect() { this.disconnected = true }
  }

  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancelRaf = globalThis.cancelAnimationFrame
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.requestAnimationFrame = fakeRaf
  globalThis.cancelAnimationFrame = fakeCancelRaf

  try {
    const wrap = createSandboxVisualElement(
      { id: 'v_preconn', type: 'SandboxVisual', title: 'Preconnect', height: 320, html: '<div>Live</div>', css: '', js: 'void 0' },
      { bridgeContext: { allowedDocIds: new Set(['d1']), defaultDocId: 'd1' } },
    )
    const iframe = wrap.querySelector('iframe.a2ui-sandbox-frame')

    // Unrelated message + theme mutation while wrap is still detached must NOT dispose controller
    win.dispatchEvent({ type: 'message', origin: 'https://other.example', source: {}, data: { type: 'unrelated' } })
    observerCallbacks.forEach(cb => cb([]))

    // Connect wrap and mount via rAF
    doc.body.appendChild(wrap)
    while (rafQueue.length) rafQueue.shift()(16)
    assert.match(iframe.srcdoc, /<div>Live<\/div>/)

    // Controller must still be alive and respond to valid ep:resize messages
    const tokenMatch = iframe.srcdoc.match(/var TOKEN = "([^"]+)"/)
    assert.ok(tokenMatch)
    win.dispatchEvent({
      type: 'message',
      origin: 'null',
      source: iframe.contentWindow,
      data: { token: tokenMatch[1], type: 'ep:resize', height: 480 },
    })
    assert.equal(iframe.style.height, '480px')

    // After being connected once, removing from DOM and receiving an event cleans up listeners
    wrap.remove()
    win.dispatchEvent({ type: 'message', origin: 'null', source: {}, data: {} })
    assert.equal(win._listenerCount('message'), 0)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
    globalThis.requestAnimationFrame = prevRaf
    globalThis.cancelAnimationFrame = prevCancelRaf
  }
})

test('SandboxVisual ignores pre-mount about:blank loads during async KaTeX mount, tolerates a stale pre-ready load, and still blocks self-navigation', async () => {
  const { doc, win } = createMiniDom()
  win.katex = katex
  win.location = { origin: 'http://localhost', href: 'http://localhost/' }
  doc.styleSheets = []

  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancelRaf = globalThis.cancelAnimationFrame
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = undefined
  globalThis.requestAnimationFrame = undefined
  globalThis.cancelAnimationFrame = undefined

  try {
    const wrap = createSandboxVisualElement(
      {
        id: 'v_math_race',
        type: 'SandboxVisual',
        title: 'Math Visual',
        height: 360,
        html: '<div class="ep-card">$$\\sigma(x) = \\frac{1}{1 + e^{-x}}$$</div>',
        css: '',
        js: 'void 0',
      },
      { bridgeContext: { allowedDocIds: new Set(['d1']), defaultDocId: 'd1' } },
    )
    const iframe = wrap.querySelector('iframe.a2ui-sandbox-frame')
    const errorBanner = wrap.querySelector('.a2ui-sandbox-error')

    // Connect iframe BEFORE async loadOfflineKatexCss().then(applySrcdoc) resolves
    doc.body.appendChild(wrap)

    // 1. Browser fires initial about:blank load before srcdoc is ever assigned -> must NOT trigger kill-switch
    iframe.dispatchEvent({ type: 'load' })
    assert.equal(errorBanner.classList.contains('hidden'), true, 'Pre-mount about:blank load must not show error banner')

    // Wait for loadOfflineKatexCss().then(applySrcdoc) microtask(s)
    await new Promise((r) => setTimeout(r, 10))
    assert.match(iframe.srcdoc, /ep-math-display/, 'Async math srcdoc must populate cleanly')
    assert.equal(errorBanner.classList.contains('hidden'), true)

    // 2. Simulate WebKit stale about:blank load arriving AFTER applySrcdoc but BEFORE ep:ready
    const tokenMatch = iframe.srcdoc.match(/var TOKEN = "([^"]+)"/)
    assert.ok(tokenMatch, 'Expected channel token in srcdoc')
    iframe.dispatchEvent({ type: 'load' })
    assert.equal(errorBanner.classList.contains('hidden'), true)
    assert.match(iframe.srcdoc, /ep-math-display/)

    // Now our real srcdoc runs its bridge and posts ep:ready, then finishes loading
    win.dispatchEvent({
      type: 'message',
      origin: 'null',
      source: iframe.contentWindow,
      data: { token: tokenMatch[1], type: 'ep:ready' },
    })
    iframe.dispatchEvent({ type: 'load' })
    assert.equal(errorBanner.classList.contains('hidden'), true, 'Real srcdoc load after stale about:blank load must succeed')
    assert.match(iframe.srcdoc, /ep-math-display/)

    // 3. Genuine unexpected self-navigation AFTER real load must STILL fire the kill-switch
    iframe.dispatchEvent({ type: 'load' })
    assert.equal(iframe.srcdoc, '', 'Unexpected post-load navigation must wipe iframe.srcdoc')
    assert.equal(errorBanner.classList.contains('hidden'), false, 'Kill-switch must display error banner on genuine self-navigation')

    // Kill-switch's own empty-srcdoc load must not loop or break Reset
    iframe.dispatchEvent({ type: 'load' })
    const resetBtn = wrap.querySelectorAll('.a2ui-sandbox-btn')[0]
    resetBtn.click()
    await new Promise((r) => setTimeout(r, 10))
    assert.match(iframe.srcdoc, /ep-math-display/, 'Reset must recover cleanly after kill-switch')
    assert.equal(errorBanner.classList.contains('hidden'), true)

    wrap._a2uiCleanup()
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
    globalThis.requestAnimationFrame = prevRaf
    globalThis.cancelAnimationFrame = prevCancelRaf
  }
})
