import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import {
  sanitizeArtifactFilename,
  buildStandaloneArtifactHtml,
  captureArtifactPngDataUrl,
} from '../src/a2ui/artifactExport.js'
import { buildSandboxSrcdoc } from '../src/a2ui/sandboxVisualHost.js'

// Stub CSS imports so a2uiRenderer.js can be imported directly under node --test
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) {
      return { url: 'data:text/javascript,export default ""', shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

function createMiniDom() {
  class FakeClassList {
    constructor() { this._set = new Set() }
    _sync(str) { this._set = new Set(String(str || '').split(/\s+/).filter(Boolean)) }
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

  function escapeAttr(val) {
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }

  function escapeText(val) {
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }

  const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase()
      this.children = []
      this.parentNode = null
      this.attributes = new Map()
      this.dataset = {}
      this.style = {
        setProperty(k, v) { this[k] = v },
        getPropertyValue(k) { return this[k] || '' },
      }
      this.listeners = new Map()
      this.classList = new FakeClassList()
      this._textContent = ''
      this._innerHTML = ''
      this.disabled = false
      this.hidden = false
      this.value = ''
      this.contentWindow = this.tagName === 'IFRAME' ? { id: `w_${Math.random()}`, postMessage() {} } : null
    }
    get className() { return this.classList._toString() }
    set className(val) {
      this.classList._sync(val)
      this.attributes.set('class', this.classList._toString())
    }
    get textContent() { return this._textContent }
    set textContent(val) {
      this._textContent = String(val ?? '')
      this.children = []
      this._innerHTML = ''
    }
    get innerHTML() {
      if (this.children.length) return this.children.map(c => c.outerHTML).join('')
      return this._innerHTML || escapeText(this._textContent)
    }
    set innerHTML(val) {
      this._innerHTML = String(val ?? '')
      this._textContent = this._innerHTML.replace(/<[^>]*>/g, '')
      this.children = []
    }
    get srcdoc() { return this.attributes.get('srcdoc') || '' }
    set srcdoc(val) { this.attributes.set('srcdoc', String(val ?? '')) }
    get outerHTML() {
      const tag = this.tagName.toLowerCase()
      const attrs = new Map(this.attributes)
      if (this.className) attrs.set('class', this.className)
      for (const [k, v] of Object.entries(this.dataset)) {
        const kebab = k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)
        attrs.set(`data-${kebab}`, String(v))
      }
      if (this.disabled) attrs.set('disabled', '')
      if (this.hidden) attrs.set('hidden', '')
      const stylePairs = Object.entries(this.style)
        .filter(([k, v]) => typeof v !== 'function' && v !== '' && v !== undefined && v !== null)
        .map(([k, v]) => `${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}:${v}`)
      if (stylePairs.length) attrs.set('style', stylePairs.join(';'))
      const attrStr = [...attrs.entries()]
        .map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`))
        .join('')
      if (VOID_TAGS.has(tag)) return `<${tag}${attrStr}>`
      const inner = this.children.length
        ? this.children.map(c => c.outerHTML).join('')
        : (this._innerHTML || escapeText(this._textContent))
      return `<${tag}${attrStr}>${inner}</${tag}>`
    }
    get isConnected() {
      let cur = this
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true
        cur = cur.parentNode
      }
      return false
    }
    append(...nodes) { nodes.forEach(n => this.appendChild(n)) }
    appendChild(node) {
      if (!node) return node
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
    replaceChild(nextNode, prevNode) {
      const idx = this.children.indexOf(prevNode)
      if (idx === -1) return prevNode
      if (nextNode.parentNode) nextNode.parentNode.removeChild(nextNode)
      this.children[idx] = nextNode
      nextNode.parentNode = this
      prevNode.parentNode = null
      return prevNode
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this) }
    setAttribute(k, v) {
      const val = String(v)
      this.attributes.set(k, val)
      if (k === 'class') this.classList._sync(val)
      if (k === 'disabled') this.disabled = true
      if (k === 'hidden') this.hidden = true
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
        this.dataset[camel] = val
      }
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null }
    hasAttribute(k) { return this.attributes.has(k) }
    removeAttribute(k) {
      this.attributes.delete(k)
      if (k === 'disabled') this.disabled = false
      if (k === 'hidden') this.hidden = false
    }
    contains(target) {
      let cur = target
      while (cur) {
        if (cur === this) return true
        cur = cur.parentNode
      }
      return false
    }
    cloneNode(deep = false) {
      const copy = new FakeElement(this.tagName)
      copy.attributes = new Map(this.attributes)
      copy.dataset = { ...this.dataset }
      copy.classList._sync(this.className)
      copy._textContent = this._textContent
      copy._innerHTML = this._innerHTML
      copy.disabled = this.disabled
      copy.hidden = this.hidden
      copy.value = this.value
      for (const [k, v] of Object.entries(this.style)) {
        if (typeof v !== 'function') copy.style[k] = v
      }
      if (deep) {
        for (const ch of this.children) copy.appendChild(ch.cloneNode(true))
      }
      return copy
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(fn)
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) }
    dispatchEvent(ev) {
      const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev }
      for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event)
      return true
    }
    click() {
      if (this.disabled) return
      this.dispatchEvent({ type: 'click', target: this })
    }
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
    closest(selector) {
      let cur = this
      while (cur && cur.tagName) {
        if (matchesSimpleSelector(cur, selector)) return cur
        cur = cur.parentNode
      }
      return null
    }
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

  const doc = {
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    styleSheets: [
      {
        href: 'http://localhost/app.css',
        cssRules: [
          { type: 1, selectorText: '.a2ui-surface', cssText: '.a2ui-surface { display: flex; flex-direction: column; }' },
          { type: 1, selectorText: '.a2ui-metric', cssText: '.a2ui-metric { padding: 10px; }' },
          { type: 1, selectorText: '.unrelated-page', cssText: '.unrelated-page { color: red; }' },
        ],
      },
    ],
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
    dispatchEvent(ev) {
      const event = { target: this.body, preventDefault() {}, stopPropagation() {}, ...ev }
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event)
    },
    querySelector(sel) { return this.body.querySelector(sel) },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel) },
  }
  const docListeners = new Map()
  doc.documentElement.appendChild(doc.body)

  const winListeners = new Map()
  const win = {
    location: { origin: 'http://localhost', href: 'http://localhost/#chats', hash: '#chats' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev)
    },
    katex: {
      renderToString: (formula) => `<span class="katex">${formula}</span>`,
    },
  }
  return { doc, win }
}

test('sanitizeArtifactFilename strips unsafe filesystem chars, preserves Korean/CJK/alphanumerics, and falls back to artifact', () => {
  assert.equal(sanitizeArtifactFilename('EEGNet 핵심 요약: Block 1 / 2?', 'html'), 'EEGNet-핵심-요약-Block-1-2.html')
  assert.equal(sanitizeArtifactFilename('日本語テスト 論文*2026', 'png'), '日本語テスト-論文-2026.png')
  assert.equal(sanitizeArtifactFilename('中文可视化<>|"', 'html'), '中文可视化.html')
  assert.equal(sanitizeArtifactFilename('...///:::***', 'html'), 'artifact.html')
  assert.equal(sanitizeArtifactFilename('', 'png'), 'artifact.png')
  assert.equal(sanitizeArtifactFilename('   ', 'html'), 'artifact.html')
  assert.equal(sanitizeArtifactFilename('CON', 'html'), 'artifact-CON.html')
})

test('buildStandaloneArtifactHtml exports pure SandboxVisual with viz runtime, theme tokens, standalone CSS, and KaTeX CSS when math is present', async () => {
  const { doc, win } = createMiniDom()
  doc.styleSheets.push({
    href: 'http://localhost/katex.css',
    cssRules: [
      { type: 1, selectorText: '.katex', cssText: '.katex { font-size: 1.05em; }' },
    ],
  })
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevCssRule = globalThis.CSSRule
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.CSSRule = { STYLE_RULE: 1, FONT_FACE_RULE: 5 }
  globalThis.MutationObserver = undefined

  try {
    const html = await buildStandaloneArtifactHtml({
      title: 'Attention Formula',
      surface: {
        version: '1.0',
        surfaceId: 's_pure_sb',
        rootId: 'root',
        dataModel: {},
        components: [
          {
            id: 'root',
            type: 'SandboxVisual',
            title: 'Attention Formula',
            html: '<div class="ep-card">$$\\text{softmax}(QK^T)$$</div>',
            css: '.ep-card > p { color: var(--ep-accent); }',
            js: 'window.easypaper.viz.theme();',
          },
        ],
      },
    })
    assert.match(html, /<title>Attention Formula<\/title>/)
    assert.match(html, /window\.easypaper\.viz/)
    assert.match(html, /data-ep-standalone="true"/)
    assert.match(html, /--ep-accent:/)
    assert.match(html, /\.katex\s*\{\s*font-size:\s*1\.05em;/)
    assert.match(html, /class="katex"/)
    assert.match(html, /max-width:\s*1120px/)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.CSSRule = prevCssRule
    globalThis.MutationObserver = prevMut
  }
})

test('buildStandaloneArtifactHtml exports declarative A2UI surface with .a2ui styles and offline Tabs/Collapsible/Stepper script', async () => {
  const { doc, win } = createMiniDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevCssRule = globalThis.CSSRule
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.CSSRule = { STYLE_RULE: 1, FONT_FACE_RULE: 5 }
  globalThis.MutationObserver = undefined

  try {
    const html = await buildStandaloneArtifactHtml({
      title: 'Declarative Summary',
      surface: {
        version: '1.0',
        surfaceId: 's_decl',
        rootId: 'root',
        dataModel: {},
        components: [
          { id: 'root', type: 'Column', children: ['tabs', 'details'] },
          {
            id: 'tabs',
            type: 'Tabs',
            tabs: [
              { id: 't1', label: 'Overview', childId: 'm1' },
              { id: 't2', label: 'Latency', childId: 'm2' },
            ],
          },
          { id: 'm1', type: 'Metric', label: 'Accuracy', value: '94.2%' },
          { id: 'm2', type: 'Metric', label: 'Latency', value: '3.1 ms' },
          { id: 'details', type: 'Collapsible', title: 'Notes', children: ['noteText'] },
          { id: 'noteText', type: 'Text', text: 'Offline detail' },
        ],
      },
    })
    assert.match(html, /<title>Declarative Summary<\/title>/)
    assert.match(html, /a2ui-surface/)
    assert.match(html, /\.a2ui-metric\s*\{\s*padding:\s*10px;/)
    assert.doesNotMatch(html, /\.unrelated-page/)
    assert.match(html, /role="tab"/)
    assert.match(html, /role="tabpanel"/)
    assert.match(html, /a2ui-algo-nav-btn/)
    assert.match(html, /94\.2%/)
    assert.match(html, /Offline detail/)
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    assert.ok(scriptMatches.length >= 1, 'Expected offline interaction <script>')
    scriptMatches.forEach((m) => {
      assert.doesNotThrow(() => new Function(m[1]), 'Offline interaction script must parse cleanly')
    })
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.CSSRule = prevCssRule
    globalThis.MutationObserver = prevMut
  }
})

test('buildStandaloneArtifactHtml exports hybrid surface preserving both declarative sibling and nested SandboxVisual iframe', async () => {
  const { doc, win } = createMiniDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevCssRule = globalThis.CSSRule
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.CSSRule = { STYLE_RULE: 1, FONT_FACE_RULE: 5 }
  globalThis.MutationObserver = undefined

  try {
    const html = await buildStandaloneArtifactHtml({
      title: 'Hybrid Surface',
      surface: {
        version: '1.0',
        surfaceId: 's_hybrid',
        rootId: 'root',
        dataModel: {},
        components: [
          { id: 'root', type: 'Column', children: ['metric', 'vis'] },
          { id: 'metric', type: 'Metric', label: 'Top-1', value: '88.5%' },
          {
            id: 'vis',
            type: 'SandboxVisual',
            title: 'Nested Chart',
            html: '<div id="nested-vis">Chart Body</div>',
            css: '#nested-vis { font-weight: 600; }',
            js: 'console.log("nested")',
          },
        ],
      },
    })
    assert.match(html, /<title>Hybrid Surface<\/title>/)
    assert.match(html, /a2ui-metric/)
    assert.match(html, /88\.5%/)
    assert.match(html, /<iframe[^>]*sandbox="allow-scripts"[^>]*srcdoc="/)
    assert.match(html, /nested-vis/)
    assert.match(html, /data-ep-standalone=&quot;true&quot;/)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.CSSRule = prevCssRule
    globalThis.MutationObserver = prevMut
  }
})

test('renderA2uiSurface with disableAgentActions disables agent-scoped buttons instead of leaving dead clickable controls', async () => {
  const { doc, win } = createMiniDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.MutationObserver = undefined

  try {
    const { renderA2uiSurface } = await import('../src/a2ui/a2uiRenderer.js')
    const agentCalls = []
    const localCalls = []
    const surfaceEl = renderA2uiSurface(
      {
        version: '1.0',
        surfaceId: 's_disable_agent',
        rootId: 'root',
        dataModel: {},
        components: [
          { id: 'root', type: 'Row', children: ['agentBtn', 'localBtn'] },
          {
            id: 'agentBtn',
            type: 'Button',
            label: 'Ask Followup',
            action: { scope: 'agent', name: 'ask_followup', prompt: 'More detail' },
          },
          {
            id: 'localBtn',
            type: 'Button',
            label: 'Copy',
            action: { scope: 'local', name: 'copy_text', text: 'copied' },
          },
        ],
      },
      {
        disableAgentActions: true,
        onAgentAction: (a) => agentCalls.push(a),
        onLocalAction: (a) => localCalls.push(a),
        t: (k) => k,
      },
    )

    const buttons = surfaceEl.querySelectorAll('button.a2ui-btn')
    assert.equal(buttons.length, 2)
    assert.equal(buttons[0].disabled, true)
    assert.equal(buttons[0].getAttribute('aria-disabled'), 'true')
    assert.equal(buttons[1].disabled, false)
    buttons[0].click()
    buttons[1].click()
    assert.equal(agentCalls.length, 0)
    assert.equal(localCalls.length, 1)
    assert.equal(localCalls[0].name, 'copy_text')
    surfaceEl._a2uiCleanup()
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.MutationObserver = prevMut
  }
})

test('buildSandboxSrcdoc standalone mode keeps bridge JS syntactically valid and escapes ]]> inside CDATA helper', () => {
  const doc = buildSandboxSrcdoc({
    html: '<div class="ep-card">Demo</div>',
    css: '.ep-card > span { content: "]]>"; }',
    js: '',
    standalone: true,
    title: 'EEGNet',
    channelToken: 'tok_st_1',
  })
  assert.match(doc, /<title>EEGNet<\/title>/)
  assert.match(doc, /ep:capture-png/)
  assert.match(doc, /<!\[CDATA\[/)
  assert.match(doc, /\]\]\]\]><!\[CDATA\[>/)
  const headScriptMatch = doc.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/)
  assert.ok(headScriptMatch)
  assert.doesNotThrow(() => new Function(headScriptMatch[1]))
})

function makeFakePngDataUrl(width, height) {
  const buf = new Uint8Array(24)
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(buf.buffer)
  view.setUint32(8, 13, false)
  buf.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return `data:image/png;base64,${Buffer.from(buf).toString('base64')}`
}

test('captureArtifactPngDataUrl expands hybrid SVG height for taller nested SandboxVisual PNG and preserves body layout/theme selectors', async () => {
  const { doc, win } = createMiniDom()
  doc.body.dataset.uiLayout = 'arc'
  doc.body.dataset.uiStyle = 'minimal'
  doc.body.classList.add('light-theme')
  doc.body.classList.add('minimal-ui')
  doc.styleSheets.push({
    href: 'http://localhost/layout.css',
    cssRules: [
      {
        type: 1,
        selectorText: 'body[data-ui-layout="arc"]:not(.minimal-ui) .a2ui-card',
        cssText: 'body[data-ui-layout="arc"]:not(.minimal-ui) .a2ui-card { border-radius: 10px; }',
      },
      {
        type: 1,
        selectorText: 'body.light-theme .a2ui-surface',
        cssText: 'body.light-theme .a2ui-surface { color: #17181a; }',
      },
    ],
  })

  const surfaceEl = doc.createElement('div')
  surfaceEl.className = 'a2ui-surface'
  surfaceEl.getBoundingClientRect = () => ({ width: 600, height: 300 })
  surfaceEl.scrollWidth = 600
  surfaceEl.scrollHeight = 300

  const wrap = doc.createElement('section')
  wrap.className = 'a2ui-sandbox-wrap'
  wrap.dataset.a2uiComponent = 'vis_tall'
  const frame = doc.createElement('iframe')
  frame.className = 'a2ui-sandbox-frame'
  frame.getBoundingClientRect = () => ({ width: 600, height: 200 })
  wrap.appendChild(frame)
  // Live captured PNG is 1200x1000 -> at width 600, rendered height is 500px (+300px over initial 200px iframe)
  wrap._a2uiCapturePng = async () => makeFakePngDataUrl(1200, 1000)
  surfaceEl.appendChild(wrap)
  doc.body.appendChild(surfaceEl)

  let capturedSvgMarkup = ''
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevCssRule = globalThis.CSSRule
  const prevXMLSerializer = globalThis.XMLSerializer
  const prevImage = globalThis.Image
  globalThis.document = doc
  globalThis.window = win
  globalThis.CSSRule = { STYLE_RULE: 1, FONT_FACE_RULE: 5 }
  globalThis.XMLSerializer = class {
    serializeToString(node) { return node.outerHTML }
  }
  globalThis.Image = class {
    set src(val) {
      capturedSvgMarkup = decodeURIComponent(String(val).replace(/^data:image\/svg\+xml;charset=utf-8,/, ''))
      queueMicrotask(() => this.onload?.())
    }
  }
  const origCreateElement = doc.createElement.bind(doc)
  doc.createElement = (tag) => {
    const el = origCreateElement(tag)
    if (tag.toLowerCase() === 'canvas') {
      el.getContext = () => ({ scale() {}, fillRect() {}, drawImage() {}, fillStyle: '' })
      el.toDataURL = () => makeFakePngDataUrl(1248, 1248)
    }
    return el
  }

  try {
    const out = await captureArtifactPngDataUrl({
      title: 'Tall Hybrid',
      rootEl: surfaceEl,
      surface: {
        version: '1.0',
        surfaceId: 's_tall_hybrid',
        rootId: 'root',
        dataModel: {},
        components: [
          { id: 'root', type: 'Column', children: ['vis_tall'] },
          { id: 'vis_tall', type: 'SandboxVisual', height: 200, html: '<div>Tall</div>', css: '', js: '' },
        ],
      },
      scale: 2,
    })
    assert.ok(out.startsWith('data:image/png;base64,'))

    // Height must include +300px delta (300 + 300 + 24 padding = 624px)
    assert.match(capturedSvgMarkup, /height="624"/)
    assert.match(capturedSvgMarkup, /<foreignObject x="0" y="0" width="624" height="624">/)

    // Wrapper must carry layout/style/theme attributes & classes and CSS must rewrite leading body selectors
    assert.match(capturedSvgMarkup, /class="ep-export-body light-theme minimal-ui"/)
    assert.match(capturedSvgMarkup, /data-ui-layout="arc"/)
    assert.match(capturedSvgMarkup, /data-ui-style="minimal"/)
    assert.match(capturedSvgMarkup, /\.ep-export-body\[data-ui-layout="arc"\]:not\(\.minimal-ui\) \.a2ui-card/)
    assert.match(capturedSvgMarkup, /\.ep-export-body\.light-theme \.a2ui-surface/)
    assert.doesNotMatch(capturedSvgMarkup, /(?:^|[\s,{])body\[data-ui-layout="arc"\]/)
    assert.doesNotMatch(capturedSvgMarkup, /(?:^|[\s,{])body\.light-theme/)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.CSSRule = prevCssRule
    globalThis.XMLSerializer = prevXMLSerializer
    globalThis.Image = prevImage
  }
})

test('standalone Tabs offline script does not corrupt nested Tabs or AlgorithmStepper controls', async () => {
  const { doc, win } = createMiniDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevCssRule = globalThis.CSSRule
  const prevMut = globalThis.MutationObserver
  globalThis.document = doc
  globalThis.window = win
  globalThis.CSSRule = { STYLE_RULE: 1, FONT_FACE_RULE: 5 }
  globalThis.MutationObserver = undefined

  try {
    const html = await buildStandaloneArtifactHtml({
      title: 'Nested Tabs',
      surface: {
        version: '1.0',
        surfaceId: 's_nested_tabs',
        rootId: 'outer_tabs',
        dataModel: {},
        components: [
          {
            id: 'outer_tabs',
            type: 'Tabs',
            tabs: [
              { id: 'o1', label: 'Outer 1', childId: 'inner_col' },
              { id: 'o2', label: 'Outer 2', childId: 'o2_text' },
            ],
          },
          { id: 'inner_col', type: 'Column', children: ['inner_tabs', 'algo'] },
          {
            id: 'inner_tabs',
            type: 'Tabs',
            tabs: [
              { id: 'i1', label: 'Inner 1', childId: 'i1_text' },
              { id: 'i2', label: 'Inner 2', childId: 'i2_text' },
            ],
          },
          { id: 'i1_text', type: 'Text', text: 'Inner panel 1' },
          { id: 'i2_text', type: 'Text', text: 'Inner panel 2' },
          {
            id: 'algo',
            type: 'AlgorithmStepper',
            title: 'Steps',
            steps: [
              { title: 'Step 1', detail: 'First' },
              { title: 'Step 2', detail: 'Second' },
            ],
          },
          { id: 'o2_text', type: 'Text', text: 'Outer panel 2' },
        ],
      },
    })

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch)

    // Build real nested DOM mirroring rendered structure and execute the emitted script
    const outerTabs = doc.createElement('div')
    outerTabs.className = 'a2ui-tabs'
    const outerBtn1 = doc.createElement('button')
    outerBtn1.className = 'a2ui-tab-btn active'
    outerBtn1.setAttribute('role', 'tab')
    outerBtn1.setAttribute('aria-selected', 'true')
    outerBtn1.setAttribute('aria-controls', 'outer_p1')
    const outerBtn2 = doc.createElement('button')
    outerBtn2.className = 'a2ui-tab-btn'
    outerBtn2.setAttribute('role', 'tab')
    outerBtn2.setAttribute('aria-selected', 'false')
    outerBtn2.setAttribute('aria-controls', 'outer_p2')
    const outerP1 = doc.createElement('div')
    outerP1.id = 'outer_p1'
    outerP1.className = 'a2ui-tabpanel'
    outerP1.setAttribute('role', 'tabpanel')
    const outerP2 = doc.createElement('div')
    outerP2.id = 'outer_p2'
    outerP2.className = 'a2ui-tabpanel'
    outerP2.setAttribute('role', 'tabpanel')
    outerP2.hidden = true

    const innerTabs = doc.createElement('div')
    innerTabs.className = 'a2ui-tabs'
    const innerBtn1 = doc.createElement('button')
    innerBtn1.className = 'a2ui-tab-btn active'
    innerBtn1.setAttribute('role', 'tab')
    innerBtn1.setAttribute('aria-selected', 'true')
    innerBtn1.setAttribute('aria-controls', 'inner_p1')
    const innerP1 = doc.createElement('div')
    innerP1.id = 'inner_p1'
    innerP1.className = 'a2ui-tabpanel'
    innerP1.setAttribute('role', 'tabpanel')
    innerTabs.append(innerBtn1, innerP1)

    const algo = doc.createElement('div')
    algo.className = 'a2ui-algo'
    const algoPill = doc.createElement('button')
    algoPill.className = 'a2ui-algo-step-pill is-active'
    algoPill.setAttribute('role', 'tab')
    algoPill.setAttribute('aria-selected', 'true')
    const algoBody = doc.createElement('div')
    algoBody.className = 'a2ui-algo-body'
    algoBody.setAttribute('role', 'tabpanel')
    algo.append(algoPill, algoBody)

    outerP1.append(innerTabs, algo)
    outerTabs.append(outerBtn1, outerBtn2, outerP1, outerP2)
    doc.body.appendChild(outerTabs)

    new Function(scriptMatch[1])()

    // Click outer tab 2
    doc.dispatchEvent({ type: 'click', target: outerBtn2 })

    assert.equal(outerBtn1.getAttribute('aria-selected'), 'false')
    assert.equal(outerBtn2.getAttribute('aria-selected'), 'true')
    assert.equal(outerP1.hidden, true)
    assert.equal(outerP2.hidden, false)

    // Nested Tabs and AlgorithmStepper MUST remain untouched
    assert.equal(innerBtn1.getAttribute('aria-selected'), 'true')
    assert.equal(innerBtn1.classList.contains('active'), true)
    assert.equal(innerP1.hidden, false)
    assert.equal(algoPill.getAttribute('aria-selected'), 'true')
    assert.equal(algoPill.classList.contains('is-active'), true)
    assert.equal(algoBody.hidden, false)
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.CSSRule = prevCssRule
    globalThis.MutationObserver = prevMut
  }
})
