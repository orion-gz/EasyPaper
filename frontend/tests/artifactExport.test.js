import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import {
  sanitizeArtifactFilename,
  buildStandaloneArtifactHtml,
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
    addEventListener() {},
    removeEventListener() {},
    querySelector(sel) { return this.body.querySelector(sel) },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel) },
  }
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
