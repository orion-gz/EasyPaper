import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isExplainableFigureTarget,
  isUnnumberedEquationTarget,
  collectDirectFigureTargets,
  figureTargetKey,
  createFigureExplanationController,
  renderFigureExplanations,
  renderFormattedInline,
} from '../src/figureExplanation.js'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const pending = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const ctx = { docId: 'doc-1', targetLang: 'ko' }

function setup(overrides = {}) {
  let latest = []
  const explainCalls = []
  const controller = createFigureExplanationController({
    fetchResult: async () => ({ status: 'not_analyzed' }),
    explain: async (context, target, force) => {
      explainCalls.push({ context, target, force })
      return { status: 'complete', explanation: `Explained ${target.label}` }
    },
    onChange: items => { latest = items },
    ...overrides,
  })
  return { controller, explainCalls, items: () => latest }
}

test('isExplainableFigureTarget accepts Figure, Table, named Equation, and unnumbered Equation with bbox', () => {
  assert.equal(isExplainableFigureTarget({ label: 'Figure 1', page: 2 }), true)
  assert.equal(isExplainableFigureTarget({ label: 'Table 2', page: 4 }), true)
  assert.equal(isExplainableFigureTarget({ label: 'Figure S1', page: 9 }), true)
  assert.equal(isExplainableFigureTarget({ label: 'Equation 3', page: 3 }), true)
  const unnum = { label: 'Equation', page: 3, left: 10.1, top: 40.2, width: 50, height: 5 }
  assert.equal(isUnnumberedEquationTarget(unnum), true)
  assert.equal(isExplainableFigureTarget(unnum), true)
  // A derivation can fill most of a page.
  assert.equal(isUnnumberedEquationTarget({ ...unnum, top: 6, height: 88 }), true)
  assert.equal(isUnnumberedEquationTarget({ ...unnum, height: 101 }), false)
  assert.equal(isExplainableFigureTarget({ label: 'Equation', page: 3 }), false)
  assert.equal(isExplainableFigureTarget({ label: '', page: 1 }), false)
  assert.equal(isExplainableFigureTarget(null), false)
  assert.equal(figureTargetKey({ label: 'Figure 1', page: 2 }), 'Figure 1#2')
  assert.equal(figureTargetKey({ label: 'Equation 3', page: 3 }), 'Equation 3#3')
  assert.equal(figureTargetKey(unnum), 'Equation@3:20:80:100:10')
})

test('cached targets render immediately and uncached targets wait debounce then run sequentially', async () => {
  const gate = pending()
  const started = []
  const state = setup({
    fetchResult: async (_, target) => (
      target.label === 'Figure 1'
        ? { status: 'complete', explanation: 'Cached fig 1' }
        : { status: 'not_analyzed' }
    ),
    explain: async (_, target) => {
      started.push(target.label)
      if (target.label === 'Figure 2') await gate.promise
      return { status: 'complete', explanation: `Fresh ${target.label}` }
    },
  })

  state.controller.open(ctx, [
    { label: 'Figure 1', page: 2 },
    { label: 'Figure 2', page: 3 },
    { label: 'Table 1', page: 4 },
  ], { delay: 15 })

  await flush()
  assert.equal(state.items()[0].state, 'complete')
  assert.equal(state.items()[0].result.explanation, 'Cached fig 1')
  assert.deepEqual(started, [])

  await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual(started, ['Figure 2'])

  gate.resolve()
  await flush()
  assert.deepEqual(started, ['Figure 2', 'Table 1'])
  assert.deepEqual(state.items().map(i => i.state), ['complete', 'complete', 'complete'])
  state.controller.close()
})

test('closing before hover dwell cancels auto-generation completely', async () => {
  const state = setup()
  state.controller.open(ctx, [{ label: 'Figure 1', page: 1 }], { delay: 15 })
  state.controller.close()
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(state.explainCalls.length, 0)
})

test('click trigger with delay 0 starts uncached generation immediately after cache miss', async () => {
  const state = setup()
  state.controller.open(ctx, [{ label: 'Table 2', page: 5 }], { delay: 0 })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(state.explainCalls.length, 1)
  assert.equal(state.explainCalls[0].target.label, 'Table 2')
  assert.equal(state.explainCalls[0].force, false)
  state.controller.close()
})

test('opening new targets drops stale responses and stops queued items', async () => {
  const gate = pending()
  const started = []
  const state = setup({
    explain: async (_, target) => {
      started.push(target.label)
      if (target.label === 'Figure 1') await gate.promise
      return { status: 'complete', explanation: `Done ${target.label}` }
    },
  })

  state.controller.open(ctx, [{ label: 'Figure 1', page: 1 }, { label: 'Figure 2', page: 2 }], { delay: 0 })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(started, ['Figure 1'])

  state.controller.open({ docId: 'doc-2', targetLang: 'en' }, [{ label: 'Table 3', page: 6 }], { delay: 30 })
  await flush()
  gate.resolve()
  await flush()

  assert.deepEqual(started, ['Figure 1'])
  assert.equal(state.items().length, 1)
  assert.equal(state.items()[0].label, 'Table 3')
  assert.equal(state.items()[0].state, 'not_analyzed')
  state.controller.close()
})

test('partial failure preserves error code, does not block next item, and supports retry vs regenerate', async () => {
  let failFirst = true
  const seen = []
  const state = setup({
    explain: async (_, target, force) => {
      seen.push({ label: target.label, force })
      if (target.label === 'Figure 1' && failFirst) {
        const err = new Error('no vision')
        err.status = 502
        err.code = 'vision_unsupported'
        throw err
      }
      return { status: 'complete', explanation: `OK ${target.label}` }
    },
  })

  state.controller.open(ctx, [{ label: 'Figure 1', page: 1 }, { label: 'Table 1', page: 2 }], { delay: 0 })
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.deepEqual(state.items().map(i => i.state), ['error', 'complete'])
  assert.equal(state.items()[0].errorCode, 'vision_unsupported')

  failFirst = false
  await state.controller.run('Figure 1#1')
  assert.equal(seen.at(-1).force, false)
  assert.equal(state.items()[0].state, 'complete')

  await state.controller.run('Figure 1#1')
  assert.equal(seen.at(-1).force, true)
  state.controller.close()
})

test('independent per-panel controllers isolate pinned panel from transient hover panel', async () => {
  const pinnedGate = pending()
  const pinned = setup({
    explain: async (_, target) => {
      await pinnedGate.promise
      return { status: 'complete', explanation: `Pinned ${target.label}` }
    },
  })
  const transient = setup()

  pinned.controller.open(ctx, [{ label: 'Figure 1', page: 2 }], { delay: 0 })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(pinned.items()[0].state, 'loading')

  // User hovers another figure in transient tooltip and closes it
  transient.controller.open(ctx, [{ label: 'Figure 2', page: 3 }], { delay: 50 })
  transient.controller.close()

  // Pinned panel finishes cleanly without interference
  pinnedGate.resolve()
  await flush()
  assert.equal(pinned.items()[0].state, 'complete')
  assert.equal(pinned.items()[0].result.explanation, 'Pinned Figure 1')
  pinned.controller.close()
})

test('pauseAuto stops pending hover auto-generation during hide grace period and resumeAuto preserves remaining dwell', async () => {
  const state = setup()
  state.controller.open(ctx, [{ label: 'Figure 1', page: 2 }], { delay: 90 })
  await flush()
  state.controller.pauseAuto()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(state.explainCalls.length, 0)

  // Moving cursor into tooltip immediately after pause must NOT shorten remaining dwell
  state.controller.resumeAuto(10)
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(state.explainCalls.length, 0)

  // After remaining dwell elapses, generation starts
  await new Promise(resolve => setTimeout(resolve, 85))
  assert.equal(state.explainCalls.length, 1)

  // Resuming after close must be a no-op
  state.controller.close()
  state.controller.resumeAuto(0)
  await flush()
  assert.equal(state.explainCalls.length, 1)
})

function makeMiniElement(tag) {
  const listeners = new Map()
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    classList: {
      add(...names) {
        const current = new Set(String(el.className || '').split(/\s+/).filter(Boolean))
        names.forEach(name => current.add(name))
        el.className = [...current].join(' ')
      },
    },
    dataset: {},
    attributes: {},
    parentNode: null,
    children: [],
    textContent: '',
    disabled: false,
    hidden: false,
    type: '',
    setAttribute(name, val) {
      this.attributes[name] = String(val)
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
        this.dataset[key] = String(val)
      }
    },
    getAttribute(name) { return this.attributes[name] ?? null },
    append(...nodes) {
      for (const node of nodes) {
        if (node && typeof node === 'object') node.parentNode = this
        this.children.push(node)
      }
    },
    replaceChildren(...nodes) {
      for (const prev of this.children) {
        if (prev && typeof prev === 'object') prev.parentNode = null
      }
      this.children = []
      this.append(...nodes)
    },
    remove() {
      if (!this.parentNode) return
      this.parentNode.children = this.parentNode.children.filter(child => child !== this)
      this.parentNode = null
    },
    addEventListener(type, fn) { listeners.set(type, fn) },
    click() { listeners.get('click')?.({ preventDefault() {}, stopPropagation() {} }) },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null },
    querySelectorAll(selector) {
      const out = []
      const match = node => {
        if (!node.tagName) return false
        if (selector.startsWith('.')) {
          const cls = selector.slice(1).split('[')[0]
          if (!String(node.className || '').split(/\s+/).includes(cls)) return false
          const attrMatch = selector.match(/\[([^=]+)="([^"]+)"\]/)
          if (attrMatch && node.getAttribute(attrMatch[1]) !== attrMatch[2]) return false
          return true
        }
        return node.tagName.toLowerCase() === selector.toLowerCase()
      }
      const walk = node => {
        for (const child of node.children || []) {
          if (typeof child === 'object' && child) {
            if (match(child)) out.push(child)
            walk(child)
          }
        }
      }
      walk(this)
      return out
    },
  }
  return el
}

test('renderFigureExplanations renders formatted explanation, handles special error codes, and repositions', () => {
  const origDoc = globalThis.document
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  try {
    const root = makeMiniElement('div')
    const slot1 = makeMiniElement('div')
    slot1.className = 'figure-preview-ai-slot'
    slot1.setAttribute('data-figure-key', 'Figure 1#2')
    const slot2 = makeMiniElement('div')
    slot2.className = 'figure-preview-ai-slot'
    slot2.setAttribute('data-figure-key', 'Table 1#3')
    const slot3 = makeMiniElement('div')
    slot3.className = 'figure-preview-ai-slot'
    slot3.setAttribute('data-figure-key', 'Figure 2#4')
    root.append(slot1, slot2, slot3)

    const runCalls = []
    let repositioned = 0
    const t = key => key

    renderFigureExplanations(root, [
      { key: 'Figure 1#2', label: 'Figure 1', page: 2, state: 'complete', result: { status: 'complete', explanation: 'Lead **summary**.\n- First bullet\n- Second bullet' }, errorCode: null },
      { key: 'Table 1#3', label: 'Table 1', page: 3, state: 'error', result: null, errorCode: 'vision_unsupported' },
      { key: 'Figure 2#4', label: 'Figure 2', page: 4, state: 'error', result: null, errorCode: 'lab_cli_image_unsupported' },
    ], {
      t,
      run: key => runCalls.push(key),
      reposition: () => { repositioned++ },
    })

    assert.equal(repositioned, 1)
    const section1 = slot1.querySelector('.figure-preview-ai')
    assert.ok(section1)
    assert.equal(section1.querySelectorAll('li').length, 2)
    assert.equal(section1.querySelectorAll('strong').length, 1)
    const regenBtn = section1.querySelector('.figure-preview-ai-action')
    assert.equal(regenBtn.textContent, 'viewer:figureExplanation.regenerate')
    regenBtn.click()
    assert.deepEqual(runCalls, ['Figure 1#2'])

    const section2 = slot2.querySelector('.figure-preview-ai')
    const status2 = section2.querySelector('.figure-preview-ai-body').children[0]
    assert.equal(status2.children[1].textContent, 'viewer:figureExplanation.visionUnsupported')
    assert.equal(section2.querySelector('.figure-preview-ai-action').hidden, false)

    const section3 = slot3.querySelector('.figure-preview-ai')
    const status3 = section3.querySelector('.figure-preview-ai-body').children[0]
    assert.equal(status3.children[1].textContent, 'viewer:figureExplanation.labCliUnsupported')
    assert.equal(section3.querySelector('.figure-preview-ai-action').hidden, true)
  } finally {
    globalThis.document = origDoc
  }
})

test('renderFigureExplanations updates duplicate slots and safely formats inline code and bold', () => {
  const origDoc = globalThis.document
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  try {
    const root = makeMiniElement('div')
    const slotA = makeMiniElement('div')
    slotA.className = 'figure-preview-ai-slot'
    slotA.setAttribute('data-figure-key', 'Figure 1#2')
    const slotB = makeMiniElement('div')
    slotB.className = 'figure-preview-ai-slot'
    slotB.setAttribute('data-figure-key', 'Figure 1#2')
    root.append(slotA, slotB)

    renderFigureExplanations(root, [
      {
        key: 'Figure 1#2',
        label: 'Figure 1',
        page: 2,
        state: 'complete',
        result: { status: 'complete', explanation: 'Uses `AdamW` with **cosine** decay and <script>alert(1)</script>.' },
        errorCode: null,
      },
    ], { t: key => key, run: () => {}, reposition: () => {} })

    for (const slot of [slotA, slotB]) {
      const section = slot.querySelector('.figure-preview-ai')
      assert.ok(section)
      assert.equal(section.querySelectorAll('code').length, 1)
      assert.equal(section.querySelectorAll('code')[0].textContent, 'AdamW')
      assert.equal(section.querySelectorAll('strong').length, 1)
      assert.equal(section.querySelectorAll('strong')[0].textContent, 'cosine')
      assert.equal(section.querySelectorAll('script').length, 0)
    }
  } finally {
    globalThis.document = origDoc
  }
})

test('renderFigureExplanations renders inline and display LaTeX via KaTeX or safe math-pending fallback', () => {
  const origDoc = globalThis.document
  const origWin = globalThis.window
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  try {
    // 1. Without window.katex -> creates safe .math-pending code nodes
    globalThis.window = {}
    const rootPending = makeMiniElement('div')
    const slotPending = makeMiniElement('div')
    slotPending.className = 'figure-preview-ai-slot'
    slotPending.setAttribute('data-figure-key', 'Equation 3#2')
    rootPending.append(slotPending)

    renderFigureExplanations(rootPending, [
      {
        key: 'Equation 3#2',
        label: 'Equation 3',
        page: 2,
        state: 'complete',
        result: { status: 'complete', explanation: 'Computes $s / \\tau$.\n- $\\tau$: temperature' },
        errorCode: null,
      },
    ], { t: key => key, run: () => {}, reposition: () => {} })

    const pendingNodes = slotPending.querySelectorAll('.math-pending')
    assert.equal(pendingNodes.length, 2)
    assert.equal(pendingNodes[0].textContent, '$s / \\tau$')
    assert.equal(pendingNodes[1].textContent, '$\\tau$')

    // 2. With window.katex -> renders .katex-inline-wrap and .katex-display-wrap
    const renderedFormulas = []
    globalThis.window = {
      katex: {
        renderToString: (formula, opts) => {
          renderedFormulas.push({ formula, displayMode: opts.displayMode })
          return `<span class="katex">${formula}</span>`
        },
      },
    }
    const rootKatex = makeMiniElement('div')
    const slotKatex = makeMiniElement('div')
    slotKatex.className = 'figure-preview-ai-slot'
    slotKatex.setAttribute('data-figure-key', 'Equation 3#2')
    rootKatex.append(slotKatex)

    renderFigureExplanations(rootKatex, [
      {
        key: 'Equation 3#2',
        label: 'Equation 3',
        page: 2,
        state: 'complete',
        result: { status: 'complete', explanation: 'Loss with $s$:\n$$L = -\\log p$$' },
        errorCode: null,
      },
    ], { t: key => key, run: () => {}, reposition: () => {} })

    assert.equal(slotKatex.querySelectorAll('.katex-inline-wrap').length, 1)
    assert.equal(slotKatex.querySelectorAll('.katex-display-wrap').length, 1)
    assert.deepEqual(renderedFormulas, [
      { formula: 's', displayMode: false },
      { formula: 'L = -\\log p', displayMode: true },
    ])

    // 3. Bold math with *, nested parens in \(...\), brackets in \[...\], and $ inside inline code
    renderedFormulas.length = 0
    const rootEdge = makeMiniElement('div')
    const slotEdge = makeMiniElement('div')
    slotEdge.className = 'figure-preview-ai-slot'
    slotEdge.setAttribute('data-figure-key', 'Equation 4#2')
    rootEdge.append(slotEdge)

    renderFigureExplanations(rootEdge, [
      {
        key: 'Equation 4#2',
        label: 'Equation 4',
        page: 2,
        state: 'complete',
        result: {
          status: 'complete',
          explanation: '- **$x^*$**: optimal value via \\(f(x) = (a + b) / 2\\) and `$VAR`\n\\[A[i, j] = 0\\]',
        },
        errorCode: null,
      },
    ], { t: key => key, run: () => {}, reposition: () => {} })

    assert.equal(slotEdge.querySelectorAll('strong').length, 1)
    assert.equal(slotEdge.querySelector('strong').querySelectorAll('.katex-inline-wrap').length, 1)
    assert.equal(slotEdge.querySelectorAll('code').length, 1)
    assert.equal(slotEdge.querySelectorAll('code')[0].textContent, '$VAR')
    assert.equal(slotEdge.querySelectorAll('.katex-display-wrap').length, 1)
    assert.deepEqual(renderedFormulas, [
      { formula: 'x^*', displayMode: false },
      { formula: 'f(x) = (a + b) / 2', displayMode: false },
      { formula: 'A[i, j] = 0', displayMode: true },
    ])
  } finally {
    globalThis.document = origDoc
    globalThis.window = origWin
  }
})

test('renderFigureExplanations handles real LLM equation LaTeX edge cases without corruption', () => {
  const origDoc = globalThis.document
  const origWin = globalThis.window
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  const rendered = []
  globalThis.window = {
    katex: {
      renderToString: (formula, opts) => {
        rendered.push({ formula, displayMode: opts.displayMode, strict: opts.strict, trust: opts.trust })
        return `<span class="katex">${formula}</span>`
      },
    },
  }
  try {
    const root = makeMiniElement('div')
    const slot = makeMiniElement('div')
    slot.className = 'figure-preview-ai-slot'
    slot.setAttribute('data-figure-key', 'Equation 7#3')
    root.append(slot)

    const explanation = [
      '이 식은 $ x^{**} $를 계산하며 **핵심** 역할을 하고 Costs $10 and $20, $10$배 입니다.',
      '- `$\\alpha$`와 `\\mathcal{L}(\\theta)`는 학습 파라미터이며 `AdamW` 및 `$VAR`는 코드입니다.',
      '- $$L = -\\log p$$: 교차 엔트로피 손실',
      '```latex',
      'E = mc^2',
      '```',
      '\\begin{aligned}',
      'y &= ax + b \\\\ % linear term',
      'z &= cx + d',
      '\\end{aligned}',
      '\\begin{eqnarray*} a &=& b \\end{eqnarray*}',
    ].join('\n')

    renderFigureExplanations(root, [
      {
        key: 'Equation 7#3',
        label: 'Equation 7',
        page: 3,
        state: 'complete',
        result: { status: 'complete', explanation },
        errorCode: null,
      },
    ], { t: key => key, run: () => {}, reposition: () => {} })

    const section = slot.querySelector('.figure-preview-ai')
    // Non-math code stays <code>, while backtick-wrapped LaTeX renders as KaTeX
    const codeTexts = section.querySelectorAll('code').map(node => node.textContent)
    assert.deepEqual(codeTexts, ['AdamW', '$VAR'])

    // Bold does not collide with ** inside $ x^{**} $
    const strongTexts = section.querySelectorAll('strong').map(node => {
      const collect = n => (n.children?.length ? n.children.map(collect).join('') : (n.textContent || ''))
      return collect(node)
    })
    assert.deepEqual(strongTexts, ['핵심'])

    // Bullet containing display math stays inside <li> with no orphan "-" paragraph
    const paragraphs = section.querySelectorAll('p').map(p => p.children.map(c => c.textContent || '').join(''))
    assert.equal(paragraphs.some(text => text.trim() === '-'), false)
    assert.equal(section.querySelectorAll('li').length, 2)
    assert.equal(section.querySelectorAll('li')[1].querySelectorAll('.katex-display-wrap').length, 1)

    // Currency "$10 and $20" stays plain text, while "$10$배" renders 10 as math
    assert.ok(paragraphs[0].includes('Costs $10 and $20'))

    // Verify all expected formulas rendered with strict:'ignore' and trust:false
    assert.ok(rendered.every(item => item.strict === 'ignore' && item.trust === false))
    assert.deepEqual(
      rendered.map(({ formula, displayMode }) => ({ formula, displayMode })),
      [
        { formula: 'x^{**}', displayMode: false },
        { formula: '10', displayMode: false },
        { formula: '\\alpha', displayMode: false },
        { formula: '\\mathcal{L}(\\theta)', displayMode: false },
        { formula: 'L = -\\log p', displayMode: true },
        { formula: 'E = mc^2', displayMode: true },
        { formula: '\\begin{aligned}\ny &= ax + b \\\\ % linear term\nz &= cx + d\n\\end{aligned}', displayMode: true },
        { formula: '\\begin{aligned} a &=& b \\end{aligned}', displayMode: true },
      ],
    )
  } finally {
    globalThis.document = origDoc
    globalThis.window = origWin
  }
})

test('renderFigureExplanations upgrades math-pending once window.katex becomes available and renderFormattedInline renders caption LaTeX', () => {
  const origDoc = globalThis.document
  const origWin = globalThis.window
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  try {
    globalThis.window = {}
    const root = makeMiniElement('div')
    const slot = makeMiniElement('div')
    slot.className = 'figure-preview-ai-slot'
    slot.setAttribute('data-figure-key', 'Equation 1#1')
    root.append(slot)

    const items = [
      {
        key: 'Equation 1#1',
        label: 'Equation 1',
        page: 1,
        state: 'complete',
        result: { status: 'complete', explanation: 'Computes $\\theta + \\lambda$.' },
        errorCode: null,
      },
    ]
    renderFigureExplanations(root, items, { t: key => key, run: () => {}, reposition: () => {} })
    assert.equal(slot.querySelectorAll('.math-pending').length, 1)
    assert.equal(slot.querySelectorAll('.katex-inline-wrap').length, 0)

    // KaTeX becomes available -> same items must upgrade .math-pending to KaTeX
    globalThis.window = {
      katex: {
        renderToString: formula => `<span class="katex">${formula}</span>`,
      },
    }
    renderFigureExplanations(root, items, { t: key => key, run: () => {}, reposition: () => {} })
    assert.equal(slot.querySelectorAll('.math-pending').length, 0)
    assert.equal(slot.querySelectorAll('.katex-inline-wrap').length, 1)

    // Caption formatting supports bold + inline LaTeX safely
    const captionEl = makeMiniElement('div')
    renderFormattedInline(captionEl, '**Figure 1**: Loss $\\mathcal{L}(\\theta)$ and <script>x</script>')
    assert.equal(captionEl.querySelectorAll('strong').length, 1)
    assert.equal(captionEl.querySelectorAll('.katex-inline-wrap').length, 1)
    assert.equal(captionEl.querySelectorAll('script').length, 0)
  } finally {
    globalThis.document = origDoc
    globalThis.window = origWin
  }
})

test('cacheOnly mode displays cached explanations without triggering explain calls or empty spinners', async () => {
  const origDoc = globalThis.document
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  try {
    const root = makeMiniElement('div')
    const slotCached = makeMiniElement('div')
    slotCached.className = 'figure-preview-ai-slot'
    slotCached.setAttribute('data-figure-key', 'Figure 1#2')
    const slotMissing = makeMiniElement('div')
    slotMissing.className = 'figure-preview-ai-slot'
    slotMissing.setAttribute('data-figure-key', 'Table 1#3')
    root.append(slotCached, slotMissing)

    const explainCalls = []
    let latestItems = []
    const controller = createFigureExplanationController({
      fetchResult: async (_, target) => (
        target.label === 'Figure 1'
          ? { status: 'complete', explanation: 'Pre-generated summary of Figure 1.' }
          : { status: 'not_analyzed' }
      ),
      explain: async (_, target, force) => {
        explainCalls.push({ label: target.label, force })
        return { status: 'complete', explanation: `Regenerated ${target.label}` }
      },
      onChange: items => {
        latestItems = items
        renderFigureExplanations(root, items, { t: key => key, run: (k, f) => controller.run(k, f), reposition: () => {} })
      },
    })

    controller.open(
      ctx,
      [{ label: 'Figure 1', page: 2 }, { label: 'Table 1', page: 3 }],
      { delay: 0, cacheOnly: true },
    )
    // While checking, cacheOnly must not render loading sections
    assert.equal(slotCached.querySelectorAll('.figure-preview-ai').length, 0)
    assert.equal(slotMissing.querySelectorAll('.figure-preview-ai').length, 0)

    await flush()
    await new Promise(resolve => setTimeout(resolve, 15))
    controller.resumeAuto(0)
    await flush()

    assert.equal(explainCalls.length, 0)
    assert.equal(latestItems[0].state, 'complete')
    assert.equal(latestItems[1].state, 'not_analyzed')
    assert.equal(slotCached.querySelectorAll('.figure-preview-ai').length, 1)
    assert.equal(slotMissing.querySelectorAll('.figure-preview-ai').length, 0)

    // Manual regenerate on a displayed cached explanation still works
    await controller.run('Figure 1#2')
    assert.equal(explainCalls.length, 1)
    assert.equal(explainCalls[0].force, true)
    assert.equal(latestItems[0].result.explanation, 'Regenerated Figure 1')
    controller.close()
  } finally {
    globalThis.document = origDoc
  }
})

test('collectDirectFigureTargets keeps valid labeled Figure and Table targets on the page and deduplicates them', () => {
  const images = [
    { page: 2, label: 'Figure 1', left: 10, top: 12, width: 80, height: 30, caption: 'Overview' },
    { page: 2, label: 'Figure 1', left: 10, top: 12, width: 80, height: 30, caption: 'Duplicate' },
    { page: 2, label: 'Table S2', left: 15, top: 50, width: 70, height: 22, caption: 'Metrics' },
    { page: 2, label: 'Equation 3', left: 20, top: 80, width: 40, height: 5 },
    { page: 2, label: '', left: 5, top: 5, width: 30, height: 20 },
    { page: 2, label: 'Figure 2', left: 10, top: 20, width: 0.2, height: 10 },
    { page: 3, label: 'Figure 3', left: 10, top: 20, width: 60, height: 25 },
  ]
  const page2 = collectDirectFigureTargets(images, 2)
  assert.deepEqual(
    page2.map(item => item.label),
    ['Figure 1', 'Table S2'],
  )
  assert.equal(page2[0].caption, 'Overview')
  assert.notEqual(page2[0], images[0])
})

test('manual mode makes zero requests on open and renders per-item explain button that runs on click', async () => {
  const origDoc = globalThis.document
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  try {
    const root = makeMiniElement('div')
    const slotFig = makeMiniElement('div')
    slotFig.className = 'figure-preview-ai-slot'
    slotFig.setAttribute('data-figure-key', 'Figure 1#2')
    const slotTab = makeMiniElement('div')
    slotTab.className = 'figure-preview-ai-slot'
    slotTab.setAttribute('data-figure-key', 'Table 1#3')
    root.append(slotFig, slotTab)

    const fetchCalls = []
    const explainCalls = []
    let repositioned = 0
    const controller = createFigureExplanationController({
      fetchResult: async (_, target) => {
        fetchCalls.push(target.label)
        return { status: 'not_analyzed' }
      },
      explain: async (_, target, force) => {
        explainCalls.push({ label: target.label, force })
        return { status: 'complete', explanation: `Explained ${target.label}` }
      },
      onChange: items => {
        renderFigureExplanations(root, items, {
          t: key => key,
          run: (key, force) => controller.run(key, force),
          reposition: () => { repositioned++ },
        })
      },
    })

    controller.open(
      ctx,
      [{ label: 'Figure 1', page: 2 }, { label: 'Table 1', page: 3 }],
      { delay: 0, manual: true },
    )
    await flush()
    controller.resumeAuto(0)
    await new Promise(resolve => setTimeout(resolve, 15))

    assert.equal(fetchCalls.length, 0)
    assert.equal(explainCalls.length, 0)
    assert.equal(slotFig.querySelectorAll('.figure-preview-ai').length, 0)
    assert.equal(slotTab.querySelectorAll('.figure-preview-ai').length, 0)
    assert.equal(slotFig.querySelectorAll('.figure-preview-ai-trigger').length, 1)
    assert.equal(slotTab.querySelectorAll('.figure-preview-ai-trigger').length, 1)

    // Clicking Table 1's manual button requests only Table 1 with force:false
    slotTab.querySelector('.figure-preview-ai-trigger').click()
    await flush()

    assert.deepEqual(explainCalls, [{ label: 'Table 1', force: false }])
    assert.equal(slotTab.querySelectorAll('.figure-preview-ai-trigger').length, 0)
    assert.equal(slotTab.querySelectorAll('.figure-preview-ai').length, 1)
    assert.equal(slotFig.querySelectorAll('.figure-preview-ai-trigger').length, 1)
    assert.equal(slotFig.querySelectorAll('.figure-preview-ai').length, 0)
    assert.ok(repositioned >= 2)
    controller.close()
  } finally {
    globalThis.document = origDoc
  }
})

test('cacheOnly mode shows manual trigger button for uncached targets and loads on click', async () => {
  const origDoc = globalThis.document
  globalThis.document = {
    createElement: tag => makeMiniElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  }
  try {
    const root = makeMiniElement('div')
    const slotCached = makeMiniElement('div')
    slotCached.className = 'figure-preview-ai-slot'
    slotCached.setAttribute('data-figure-key', 'Figure 1#2')
    const slotMissing = makeMiniElement('div')
    slotMissing.className = 'figure-preview-ai-slot'
    slotMissing.setAttribute('data-figure-key', 'Table 1#3')
    root.append(slotCached, slotMissing)

    const explainCalls = []
    const controller = createFigureExplanationController({
      fetchResult: async (_, target) => (
        target.label === 'Figure 1'
          ? { status: 'complete', explanation: 'Cached fig 1' }
          : { status: 'not_analyzed' }
      ),
      explain: async (_, target, force) => {
        explainCalls.push({ label: target.label, force })
        return { status: 'complete', explanation: `Manual ${target.label}` }
      },
      onChange: items => {
        renderFigureExplanations(root, items, {
          t: key => key,
          run: (key, force) => controller.run(key, force),
          reposition: () => {},
        })
      },
    })

    controller.open(
      ctx,
      [{ label: 'Figure 1', page: 2 }, { label: 'Table 1', page: 3 }],
      { delay: 0, cacheOnly: true },
    )
    // While checking, render neither AI section nor trigger button
    assert.equal(slotCached.querySelectorAll('.figure-preview-ai-trigger').length, 0)
    assert.equal(slotMissing.querySelectorAll('.figure-preview-ai-trigger').length, 0)

    await flush()
    assert.equal(explainCalls.length, 0)
    assert.equal(slotCached.querySelectorAll('.figure-preview-ai').length, 1)
    assert.equal(slotCached.querySelectorAll('.figure-preview-ai-trigger').length, 0)
    assert.equal(slotMissing.querySelectorAll('.figure-preview-ai').length, 0)
    assert.equal(slotMissing.querySelectorAll('.figure-preview-ai-trigger').length, 1)

    // Clicking uncached target's manual button triggers POST with force:false
    slotMissing.querySelector('.figure-preview-ai-trigger').click()
    await flush()
    assert.deepEqual(explainCalls, [{ label: 'Table 1', force: false }])
    assert.equal(slotMissing.querySelectorAll('.figure-preview-ai-trigger').length, 0)
    assert.equal(slotMissing.querySelectorAll('.figure-preview-ai').length, 1)
    controller.close()
  } finally {
    globalThis.document = origDoc
  }
})
