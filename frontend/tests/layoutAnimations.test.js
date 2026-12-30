import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { bindSlidingIndicator, flipChildrenMove } from '../src/interactiveUi.js'
import { createPanelVisibilityController } from '../src/aiPanel/panelState.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FRONTEND_DIR = resolve(__dirname, '..')
const readFrontend = (relPath) => readFileSync(resolve(FRONTEND_DIR, relPath), 'utf8')
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

function extractBalancedBlock(source, openBraceIndex) {
  let depth = 0
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return { body: source.slice(openBraceIndex + 1, i), endIndex: i }
    }
  }
  throw new Error(`Unbalanced brace starting at index ${openBraceIndex}`)
}

function extractRuleBodies(css, selectorPattern) {
  const clean = stripCssComments(css)
  const matches = []
  let i = 0
  while (i < clean.length) {
    const open = clean.indexOf('{', i)
    if (open === -1) break
    const header = clean.slice(i, open).trim()
    const { body, endIndex } = extractBalancedBlock(clean, open)
    if (header.startsWith('@media')) {
      matches.push(...extractRuleBodies(body, selectorPattern))
    } else if (selectorPattern.test(header)) {
      matches.push({ header, body })
    }
    i = endIndex + 1
  }
  return matches
}

function extractKeyframes(css) {
  const clean = stripCssComments(css)
  const frames = new Map()
  const re = /@keyframes\s+([\w-]+)\s*\{/g
  let match
  while ((match = re.exec(clean)) !== null) {
    const open = match.index + match[0].length - 1
    const { body } = extractBalancedBlock(clean, open)
    frames.set(match[1], body)
    re.lastIndex = open + body.length + 2
  }
  return frames
}

function extractMediaBlock(css, querySubstring) {
  const clean = stripCssComments(css)
  const blocks = []
  const re = /@media\s*([^{]+)\{/g
  let match
  while ((match = re.exec(clean)) !== null) {
    const open = match.index + match[0].length - 1
    const { body } = extractBalancedBlock(clean, open)
    if (match[1].includes(querySubstring)) blocks.push(body)
    re.lastIndex = open + body.length + 2
  }
  return blocks.join('\n')
}

function withStubbedGlobals(stubs, fn) {
  const previous = new Map()
  for (const [key, value] of Object.entries(stubs)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }
  try {
    return fn()
  } finally {
    for (const [key, desc] of previous.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  }
}

class MockHTMLElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.parentElement = null
    this.ownerDocument = null
    this.style = {}
    this.hidden = false
    this.scrollLeft = 0
    this.scrollTop = 0
    this.offsetLeft = 0
    this.offsetTop = 0
    this.clientLeft = 0
    this.clientTop = 0
    this.offsetWidth = 0
    this.offsetHeight = 0
    this.clientWidth = 0
    this.clientHeight = 0
    this.offsetParent = null
    this.dataset = {}
    this._attrs = new Map()
    const set = new Set()
    this.classList = {
      add: (...names) => names.forEach(n => set.add(n)),
      remove: (...names) => names.forEach(n => set.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (set.has(name)) { set.delete(name); return false }
          set.add(name); return true
        }
        if (force) set.add(name)
        else set.delete(name)
        return Boolean(force)
      },
      contains: name => set.has(name),
    }
  }
  setAttribute(name, value) { this._attrs.set(name, String(value)) }
  getAttribute(name) { return this._attrs.get(name) ?? null }
  prepend(child) {
    child.parentElement = this
    this.children.unshift(child)
  }
  remove() {
    if (!this.parentElement) return
    const idx = this.parentElement.children.indexOf(this)
    if (idx >= 0) this.parentElement.children.splice(idx, 1)
    this.parentElement = null
  }
  querySelectorAll() { return this.children }
  addEventListener() {}
  removeEventListener() {}
}

test('bindSlidingIndicator adapts geometry via --sliding-indicator-mode, skips hidden hosts, and re-syncs on data-ui-layout change', () => {
  let cssMode = 'pill'
  let hostDisplay = 'flex'
  const observers = []

  const doc = {
    documentElement: { style: { zoom: '' } },
    body: Object.assign(new MockHTMLElement('body'), { dataset: { uiLayout: 'dock', uiStyle: 'precision' } }),
    createElement(tag) {
      const el = new MockHTMLElement(tag)
      el.ownerDocument = doc
      return el
    },
  }
  const container = doc.createElement('div')
  container.offsetWidth = 320
  container.offsetHeight = 36

  const tab1 = doc.createElement('button')
  tab1.classList.add('active')
  tab1.offsetParent = container
  tab1.offsetLeft = 12
  tab1.offsetTop = 4
  tab1.offsetWidth = 84
  tab1.offsetHeight = 28
  container.children.push(tab1)
  tab1.parentElement = container

  const tab2 = doc.createElement('button')
  tab2.offsetParent = container
  tab2.offsetLeft = 104
  tab2.offsetTop = 4
  tab2.offsetWidth = 96
  tab2.offsetHeight = 28
  container.children.push(tab2)
  tab2.parentElement = container

  const rafQueue = []

  withStubbedGlobals({
    HTMLElement: MockHTMLElement,
    window: { matchMedia: () => ({ matches: false }) },
    document: doc,
    getComputedStyle: (el) => ({
      display: el === container ? hostDisplay : 'block',
      getPropertyValue: (prop) => (el === container && prop === '--sliding-indicator-mode' ? cssMode : ''),
    }),
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length },
    MutationObserver: class {
      constructor(cb) {
        this.cb = cb
        this.target = null
        observers.push(this)
      }
      observe(target, opts) {
        this.target = target
        this.opts = opts
      }
      disconnect() { this.disconnected = true }
    },
    ResizeObserver: class { observe() {} disconnect() {} },
  }, () => {
    const handle = bindSlidingIndicator(container, { itemSelector: 'button', variant: 'underline' })
    const indicator = container.children[0]
    const animateCalls = []
    indicator.animate = (keyframes, options) => {
      const anim = { keyframes, options, cancel() {} }
      animateCalls.push(anim)
      return anim
    }

    // Initial sync with --sliding-indicator-mode: pill on an underline-variant indicator
    rafQueue.shift()()
    assert.equal(indicator.classList.contains('is-mode-pill'), true)
    assert.equal(indicator.classList.contains('is-mode-underline'), false)
    assert.equal(indicator.style.width, '84px')
    assert.equal(indicator.style.height, '28px')
    assert.equal(indicator.style.transform, 'translate3d(12px, 4px, 0)')

    // Switch layout on document.body to classic with --sliding-indicator-mode: underline
    const bodyObserver = observers.find(o => o.target === doc.body)
    assert.ok(bodyObserver, 'expected shared MutationObserver watching document.body layout changes')
    doc.body.dataset.uiLayout = 'classic'
    cssMode = 'underline'
    bodyObserver.cb([{ type: 'attributes', attributeName: 'data-ui-layout', target: doc.body }])
    assert.equal(indicator.classList.contains('is-mode-underline'), true)
    assert.equal(indicator.classList.contains('is-mode-pill'), false)
    assert.equal(indicator.style.height, '2px')
    assert.equal(indicator.style.transform, 'translate3d(12px, 30px, 0)')

    // Hidden mountHost skips WAAPI animation and hides indicator cleanly
    hostDisplay = 'none'
    tab1.classList.remove('active')
    tab2.classList.add('active')
    handle.sync(true)
    assert.equal(indicator.style.opacity, '0')
    assert.equal(animateCalls.length, 0)

    handle.destroy()
  })
})

test('bindSlidingIndicator cross-fades across separate groups when --sliding-cross-group: fade is set, and slides within a group', () => {
  const doc = {
    documentElement: { style: { zoom: '' } },
    body: Object.assign(new MockHTMLElement('body'), { dataset: { uiLayout: 'dock' } }),
    createElement(tag) {
      const el = new MockHTMLElement(tag)
      el.ownerDocument = doc
      return el
    },
  }
  const nav = doc.createElement('div')
  nav.offsetWidth = 500
  nav.offsetHeight = 40
  const group1 = doc.createElement('div')
  const group2 = doc.createElement('div')
  nav.children.push(group1, group2)
  group1.parentElement = nav
  group2.parentElement = nav

  const makeTab = (parent, left, active = false) => {
    const b = doc.createElement('button')
    if (active) b.classList.add('active')
    b.offsetParent = nav
    b.offsetLeft = left
    b.offsetTop = 4
    b.offsetWidth = 60
    b.offsetHeight = 28
    b.parentElement = parent
    parent.children.push(b)
    return b
  }
  const t1 = makeTab(group1, 10, true)
  const t2 = makeTab(group1, 80, false)
  const t3 = makeTab(group2, 200, false)
  nav.querySelectorAll = () => [t1, t2, t3]

  const rafQueue = []
  withStubbedGlobals({
    HTMLElement: MockHTMLElement,
    window: { matchMedia: () => ({ matches: false }) },
    document: doc,
    getComputedStyle: (el) => ({
      display: 'flex',
      getPropertyValue: (prop) => (el === nav && prop === '--sliding-cross-group' ? 'fade' : ''),
    }),
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length },
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
  }, () => {
    const handle = bindSlidingIndicator(nav, { itemSelector: 'button', variant: 'pill' })
    const indicator = nav.children[0]
    const calls = []
    indicator.animate = (keyframes, options) => {
      const anim = { keyframes, options, cancel() {} }
      calls.push(anim)
      return anim
    }
    rafQueue.shift()()

    // Intra-group switch (group1 -> group1): horizontal FLIP glide
    t1.classList.remove('active')
    t2.classList.add('active')
    handle.sync(true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].keyframes[0].transform, 'translate3d(10px, 4px, 0)')
    assert.equal(calls[0].keyframes[1].transform, 'translate3d(80px, 4px, 0)')
    assert.equal(calls[0].keyframes[0].opacity, undefined)

    // Cross-group switch (group1 -> group2): in-place opacity+scale arrival without bridging gap
    t2.classList.remove('active')
    t3.classList.add('active')
    handle.sync(true)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].options.duration, 160)
    assert.equal(calls[1].keyframes[0].opacity, 0)
    assert.match(calls[1].keyframes[0].transform, /^translate3d\(200px, 4px, 0\)/)
    assert.equal(calls[1].keyframes[1].opacity, 1)
    assert.match(calls[1].keyframes[1].transform, /^translate3d\(200px, 4px, 0\)/)

    handle.destroy()
  })
})

test('flipChildrenMove animates vertical (dy) shifts for stacked rails like Arc open documents', () => {
  const doc = { documentElement: { style: { zoom: '' } }, body: { dataset: {} } }
  const makeRow = (key, top) => {
    const calls = []
    let currentTop = top
    return {
      offsetWidth: 200,
      calls,
      setTop(next) { currentTop = next },
      getAttribute: attr => (attr === 'data-arc-tab' ? key : null),
      getBoundingClientRect: () => ({ left: 10, top: currentTop, width: 200, height: 30 }),
      animate(keyframes, options) {
        const anim = { keyframes, options, cancel() {} }
        calls.push(anim)
        return anim
      },
    }
  }

  withStubbedGlobals({
    window: { matchMedia: () => ({ matches: false }) },
    document: doc,
  }, () => {
    let rows = []
    const container = { querySelectorAll: () => rows }
    const rowA = makeRow('doc:a', 0)
    const rowB = makeRow('doc:b', 32)
    flipChildrenMove(container, () => { rows = [rowA, rowB] }, { itemSelector: '.arc-doc-tab', keyAttr: 'data-arc-tab' })
    assert.equal(rowA.calls.length, 0)

    // Close rowA -> rowB glides smoothly upward by 32px
    flipChildrenMove(container, () => {
      rowB.setTop(0)
      rows = [rowB]
    }, { itemSelector: '.arc-doc-tab', keyAttr: 'data-arc-tab' })
    assert.equal(rowB.calls.length, 1)
    assert.equal(rowB.calls[0].keyframes[0].transform, 'translate3d(0, 32px, 0)')
    assert.equal(rowB.calls[0].keyframes[1].transform, 'translate3d(0, 0, 0)')
    assert.equal(rowB.calls[0].options.fill, 'none')
  })
})

test('panelState recognizes dock-slide-out-right as an active exit animation', () => {
  let playState = 'running'
  const classes = new Set()
  const root = {
    hidden: true,
    classList: {
      add: n => classes.add(n),
      remove: n => classes.delete(n),
      contains: n => classes.has(n),
    },
    addEventListener() {},
    removeEventListener() {},
    getAnimations: () => [{ animationName: 'dock-slide-out-right', playState }],
  }
  const scheduled = new Map()
  let nextId = 1
  const ctrl = createPanelVisibilityController({
    root,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: (fn, ms) => { const id = nextId++; scheduled.set(id, { id, fn, ms }); return id },
    clearTimer: id => scheduled.delete(id),
  })
  ctrl.setOpen(true)
  ctrl.setOpen(false)
  const runTick = () => {
    for (const entry of [...scheduled.values()]) {
      scheduled.delete(entry.id)
      entry.fn()
    }
  }
  runTick()
  assert.equal(root.hidden, false, 'active dock-slide-out-right must defer fallback hide')
  playState = 'finished'
  runTick()
  assert.equal(root.hidden, true)
})

test('workspaceLayoutChrome.js binds Dock nav, Dock mode pill, and Arc open docs sliding indicators with FLIP', () => {
  const source = readFrontend('src/workspaceLayoutChrome.js')
  assert.match(source, /import\s*\{[^}]*\bbindSlidingIndicator\b[^}]*\}\s*from\s*['"]\.\/interactiveUi\.js['"]/)
  assert.match(source, /import\s*\{[^}]*\bflipChildrenMove\b[^}]*\}\s*from\s*['"]\.\/interactiveUi\.js['"]/)
  assert.match(source, /bindSlidingIndicator\(\s*dockNavCluster\b/)
  assert.match(source, /bindSlidingIndicator\([\s\S]*dock-mode-pill/)
  assert.match(source, /bindSlidingIndicator\([\s\S]*arc-open-docs-list[\s\S]*ui-sliding-arc-doc/)
  assert.match(source, /flipChildrenMove\(\s*arcList\b/)
})

test('writingPage.js binds sliding indicator on .wr-tabs and animates directional reveal on tool switch', () => {
  const source = readFrontend('src/pages/writingPage.js')
  assert.match(source, /import\s*\{[^}]*\bbindSlidingIndicator\b[^}]*\}\s*from\s*['"]\.\.\/interactiveUi\.js['"]/)
  assert.match(source, /import\s*\{[^}]*\banimateDirectionalReveal\b[^}]*\}\s*from\s*['"]\.\.\/interactiveUi\.js['"]/)
  assert.match(source, /bindSlidingIndicator\(\s*part\(['"]\.wr-tabs['"]\)/)
  assert.match(source, /animateDirectionalReveal\(/)
})

test('workspace-layouts.css restores all 6 sliding indicators, fixes Classic double underline, removes dockTabPop & overshoot bounce, and scopes Dock AI drawer keyframes', () => {
  const css = readFrontend('src/styles/workspace-layouts.css')
  const clean = stripCssComments(css)

  // 1. None of the 6 tab bars may hide their sliding indicator with display: none
  const hiddenIndicators = extractRuleBodies(css, /\.ui-sliding-(?:pill|underline)\b/).filter(
    rule =>
      /display\s*:\s*none\b/.test(rule.body) &&
      !rule.header.includes('.dock-has-doc-tabs'),
  )
  assert.equal(
    hiddenIndicators.length,
    0,
    `expected zero display:none rules on .ui-sliding-pill/.ui-sliding-underline outside .dock-has-doc-tabs, found: ${hiddenIndicators.map(r => r.header).join('; ')}`,
  )

  // 2. Layout-driven --sliding-indicator-mode declarations exist across all 3 layouts
  assert.match(clean, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+\.notes-tabs[\s\S]*?--sliding-indicator-mode\s*:\s*pill/)
  assert.match(clean, /body\.document-workspace-runtime\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+\.trans-tabs[\s\S]*?--sliding-indicator-mode\s*:\s*pill/)
  assert.match(clean, /body\.document-workspace-runtime\[data-ui-layout="arc"\]:not\(\.minimal-ui\)\s+\.trans-tabs[\s\S]*?--sliding-indicator-mode\s*:\s*pill/)
  assert.match(clean, /body\[data-ui-layout="classic"\]:not\(\.minimal-ui\)\s+\.lib-status-tabs[\s\S]*?--sliding-indicator-mode\s*:\s*underline/)

  // 3. Classic viewer .trans-tabs suppresses static active border-bottom when sliding underline is present
  assert.match(
    clean,
    /body\.document-workspace-runtime\[data-ui-layout="classic"\]:not\(\.minimal-ui\)\s+\.trans-tabs\.ui-sliding-host\s*>\s*\.trans-tab-btn\.active[\s\S]*?border-bottom-color\s*:\s*transparent/,
  )

  // 4. Arc & Classic sidebar active items stay transparent when .app-sidebar-nav.ui-sliding-host is active, and .ui-sliding-sidebar is tailored per layout
  assert.match(clean, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\)\s+\.app-sidebar-nav\.ui-sliding-host\s+\.sidebar-nav-item\.active[\s\S]*?background\s*:\s*transparent/)
  assert.match(clean, /body\[data-ui-layout="classic"\]:not\(\.minimal-ui\)\s+\.app-sidebar-nav\.ui-sliding-host\s+\.sidebar-nav-item\.active[\s\S]*?background\s*:\s*transparent/)
  assert.match(clean, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\)\s+\.ui-sliding-sidebar/)
  assert.match(clean, /body\[data-ui-layout="classic"\]:not\(\.minimal-ui\)\s+\.ui-sliding-sidebar/)

  // 5. No dockTabPop animation fighting WAAPI flipChildrenMove, and zero bouncy overshoot cubic-bezier curves (y2 > 1)
  assert.doesNotMatch(clean, /dockTabPop/)
  assert.doesNotMatch(clean, /cubic-bezier\(\s*[\d.]+\s*,\s*1\.\d+/)

  // 6. Dock Settings nav groups drop stacking context and cross-group switches fade cleanly without bridging gaps
  assert.match(clean, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+#settings-modal\s+\.settings-nav\.modal-tabs[\s\S]*?--sliding-cross-group\s*:\s*fade/)
  assert.match(clean, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+#settings-modal\s+\.settings-nav\.modal-tabs\s*>\s*\.settings-nav-group[\s\S]*?position\s*:\s*static/)
  // Dock tonal sliding hosts (.dock-mode-pill, .dock-nav-cluster, .settings-nav) stay excluded from inverted --ink-btn-fg rules
  assert.match(clean, /\.ui-sliding-host:not\(\.dock-mode-pill\):not\(\.dock-nav-cluster\):not\(\.settings-nav\):has\(>\s*\.ui-sliding-pill\)/)

  // 7. Dock AI panel drawer keyframes clear the right: 12px offset with opaque entrance (zero CTA bleed-through)
  const frames = extractKeyframes(css)
  assert.ok(frames.has('dock-drawer-in-right'), 'missing @keyframes dock-drawer-in-right')
  assert.ok(frames.has('dock-slide-out-right'), 'missing @keyframes dock-slide-out-right')
  assert.match(frames.get('dock-drawer-in-right'), /translate3d\(calc\(100%\s*\+\s*16px\),\s*0,\s*0\)/)
  assert.doesNotMatch(frames.get('dock-drawer-in-right'), /opacity\s*:\s*0\.\d+/, 'dock-drawer-in-right must stay opaque to avoid CTA bleed-through')
  assert.match(frames.get('dock-slide-out-right'), /translate3d\(calc\(100%\s*\+\s*16px\),\s*0,\s*0\)/)

  // 8. Tactile :active press preserved on Dock & Arc custom controls without hover hitbox jumps
  assert.match(clean, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+#ai-panel-toggle:active:not\(:disabled\)[\s\S]*?transform\s*:\s*scale\(/)
  assert.match(clean, /\.dock-util-btn:active:not\(:disabled\)[\s\S]*?transform\s*:\s*scale\(/)
  assert.match(clean, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\)\s+\.arc-cmd-btn:active:not\(:disabled\)[\s\S]*?transform\s*:\s*scale\(/)
  assert.match(clean, /\.arc-doc-tab:active[\s\S]*?transform\s*:\s*scale\(/)

  // 9. Comprehensive prefers-reduced-motion coverage (including Settings tabs & Graph tabs)
  const reduced = extractMediaBlock(css, 'prefers-reduced-motion: reduce')
  for (const selector of [
    '.dock-brand-logo',
    '.dock-util-btn',
    '#ai-panel-toggle',
    '.library-folder-card',
    '.lib-card-thumb',
    '.document-resource-memo',
    '.arc-cmd-btn',
    '.arc-doc-tab',
    '.ai-panel',
    '#settings-modal .settings-nav .tab-btn',
    '.rg-view-tabs .library-tab-btn',
  ]) {
    assert.ok(reduced.includes(selector), `expected ${selector} in workspace-layouts.css @media (prefers-reduced-motion: reduce)`)
  }
})

test('workspace-layouts.css and workspaceLayoutChrome.js style and wire multi-layout bound split pairs (Dock + Arc expanded/collapsed + context menu)', () => {
  const css = readFrontend('src/styles/workspace-layouts.css')
  const clean = stripCssComments(css)
  const chrome = readFrontend('src/workspaceLayoutChrome.js')

  assert.match(clean, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+\.workspace-split-pair\b/)
  assert.match(clean, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+\.workspace-split-half\b/)
  assert.match(clean, /\.arc-split-pair\b/)
  assert.match(clean, /\.app-sidebar\.collapsed\s+\.arc-split-pair\b/)
  assert.match(clean, /\.workspace-tab-context-menu\b/)
  assert.match(clean, /\.dock-studio-menu\.is-drag-hidden\b/)

  const reduced = extractMediaBlock(css, 'prefers-reduced-motion: reduce')
  for (const selector of ['.workspace-split-pair', '.workspace-split-half', '.arc-split-pair', '.arc-split-half']) {
    assert.ok(reduced.includes(selector), `expected ${selector} in @media (prefers-reduced-motion: reduce)`)
  }

  assert.match(chrome, /buildVisualTabEntries\(/)
  assert.match(chrome, /classifyVerticalTabDrop\(/)
  assert.match(chrome, /arc-split-pair/)
  assert.match(chrome, /is-drag-hidden/)

  // Critical XSS guard: never interpolate untrusted tab titles or IDs into close button innerHTML attributes.
  assert.doesNotMatch(chrome, /data-arc-close-tab="\$\{/)
  assert.doesNotMatch(chrome, /class="arc-doc-close"[^>]*aria-label="\$\{/)
  assert.match(chrome, /dataset\.arcCloseTab\s*=/)

  // Important Studio popover recovery: closeStudioMenu & toggleStudioMenu always clear is-drag-hidden.
  const closeStudioMatch = chrome.match(/function closeStudioMenu\([^)]*\)\s*\{[\s\S]*?\n  \}/)
  assert.ok(closeStudioMatch && /is-drag-hidden/.test(closeStudioMatch[0]), 'closeStudioMenu must clear is-drag-hidden')

  // Important collapsed Arc overflow guard: hide horizontal overflow & scrollbars and cap pair width cleanly.
  assert.match(clean, /\.arc-open-docs-list\s*\{[\s\S]*?overflow-x\s*:\s*hidden[\s\S]*?scrollbar-width\s*:\s*none/)
  assert.match(clean, /\.arc-open-docs-list::-webkit-scrollbar\s*\{[\s\S]*?display\s*:\s*none/)
  assert.match(clean, /\.app-sidebar\.collapsed\s+\.arc-split-pair\s*\{[\s\S]*?width\s*:\s*min\(44px,\s*100%\)/)

  // Deferred minor #1: hovering padding/gaps inside arcOpenDocsList clears any stale drop indicator.
  const arcDragOverMatch = chrome.match(/arcOpenDocsList\.addEventListener\('dragover',[\s\S]*?\n  \}\)/)
  assert.ok(arcDragOverMatch, 'expected arcOpenDocsList dragover listener')
  assert.match(
    arcDragOverMatch[0],
    /return\s*\n\s*\}\s*\n\s*clearArcDropIndicator\(\)\s*\n\s*\}\)/,
    'arcOpenDocsList dragover must clear stale drop indicator when hovering gaps/padding',
  )

  // Deferred minor #2: Arc drop handlers skip redundant synchronous render() before async splitWithTarget/reorderOrUnbindTab.
  const arcListDropMatch = chrome.match(/arcOpenDocsList\.addEventListener\('drop',[\s\S]*?\n  \}\)/)
  const sidebarNavDropMatch = chrome.match(/sidebarNav\.addEventListener\('drop',[\s\S]*?\n    \}\)/)
  assert.ok(arcListDropMatch && /endExternalDrag\?\.\(\{\s*render:\s*false\s*\}\)/.test(arcListDropMatch[0]), 'arcOpenDocsList drop must pass { render: false } to endExternalDrag')
  assert.ok(sidebarNavDropMatch && /endExternalDrag\?\.\(\{\s*render:\s*false\s*\}\)/.test(sidebarNavDropMatch[0]), 'sidebarNav drop must pass { render: false } to endExternalDrag')
})
