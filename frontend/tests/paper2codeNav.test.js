import test from 'node:test'
import assert from 'node:assert/strict'
import { WORKSPACE_PAGES, createTabsStore } from '../src/workspaceTabsStore.js'
import {
  PAPER2CODE_DOC_HANDOFF_KEY,
  buildPaper2CodeRoute,
  handlePaper2CodeRoute,
  navigateToPaper2Code,
  checkPaper2CodeEligibilityAndNotify,
} from '../src/paper2code/paper2codeNav.js'
import {
  getApiEffortTiers,
  normalizeApiEffort,
  formatEffortTierLabel,
  extractVariantEffort,
  findVariantForEffort,
} from '../src/paper2code/paper2codeEffort.js'
import { createToastController } from '../src/toastController.js'

function memoryStorage() {
  const map = new Map()
  return {
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  }
}

function createFakeElement(tagName = 'div') {
  const listeners = new Map()
  const el = {
    tagName: tagName.toUpperCase(),
    className: '',
    type: '',
    _textContent: '',
    children: [],
    dataset: {},
    attributes: new Map(),
    get textContent() {
      if (this.children.length === 0) return this._textContent
      return this.children.map(c => c.textContent).join('')
    },
    set textContent(value) {
      this._textContent = String(value ?? '')
      this.children = []
    },
    setAttribute(name, value) {
      this.attributes.set(name, String(value))
    },
    getAttribute(name) {
      return this.attributes.get(name) ?? null
    },
    replaceChildren(...nodes) {
      this._textContent = ''
      this.children = [...nodes]
    },
    append(...nodes) {
      this.children.push(...nodes)
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event)
    },
  }
  return el
}

test('paper2code is allowed in research mode and blocked in general mode', () => {
  assert.ok(WORKSPACE_PAGES.includes('paper2code'))

  const research = createTabsStore({ storage: memoryStorage(), key: 'r', mode: 'research' })
  research.restoreWorkspace()
  const tab = research.openTab('page', 'paper2code', 'Paper2Code')
  assert.equal(tab.id, 'page:paper2code')
  assert.equal(tab.target, 'paper2code')

  const general = createTabsStore({ storage: memoryStorage(), key: 'g', mode: 'general' })
  general.restoreWorkspace()
  assert.throws(() => general.openTab('page', 'paper2code', 'Paper2Code'), /Unsupported workspace tab/)

  const restoredGeneral = createTabsStore({
    storage: {
      getItem: () => JSON.stringify({
        version: 1,
        activeTabId: 'page:paper2code',
        tabs: [{ kind: 'page', target: 'paper2code', title: 'Paper2Code' }],
      }),
      setItem: () => {},
    },
    key: 'g2',
    mode: 'general',
  })
  restoredGeneral.restoreWorkspace()
  assert.equal(restoredGeneral.tabs.some(t => t.target === 'paper2code'), false)
  assert.equal(restoredGeneral.activeTabId, 'page:dashboard')
})

test('paper2code hash route with doc query passes validation and persists across restoreWorkspace', () => {
  const storage = memoryStorage()
  const store = createTabsStore({ storage, key: 'r', mode: 'research' })
  store.restoreWorkspace()
  const tab = store.openTab('page', 'paper2code', 'Paper2Code')
  store.update(tab.id, { route: '#paper2code?doc=doc_123' })

  const restored = createTabsStore({ storage, key: 'r', mode: 'research' })
  restored.restoreWorkspace()
  assert.equal(restored.tabs.find(t => t.target === 'paper2code')?.route, '#paper2code?doc=doc_123')

  const invalidStorage = {
    getItem: () => JSON.stringify({
      version: 1,
      activeTabId: 'page:paper2code',
      tabs: [{ kind: 'page', target: 'paper2code', title: 'Paper2Code', route: '#paper2codeevil' }],
    }),
    setItem: () => {},
  }
  const sanitized = createTabsStore({ storage: invalidStorage, key: 'r2', mode: 'research' })
  sanitized.restoreWorkspace()
  assert.equal(sanitized.tabs.find(t => t.target === 'paper2code')?.route, undefined)
})

test('handlePaper2CodeRoute stores handoff doc, clears initializedPages, and opens page without auto-generating (Review Focus #2)', async () => {
  const sessionStorage = memoryStorage()
  const initializedPages = new Set(['page:paper2code', 'page:library'])
  const opened = []

  const promise = handlePaper2CodeRoute('#paper2code?doc=doc%20123', {
    sessionStorage,
    initializedPages,
    openPage: async (page, opts) => {
      opened.push({ page, opts })
      return 'opened'
    },
    push: true,
  })

  assert.ok(promise)
  assert.equal(await promise, 'opened')
  assert.equal(sessionStorage.getItem(PAPER2CODE_DOC_HANDOFF_KEY), 'doc 123')
  assert.equal(initializedPages.has('page:paper2code'), false)
  assert.equal(initializedPages.has('page:library'), true)
  assert.deepEqual(opened, [{ page: 'paper2code', opts: { pushState: true, route: '#paper2code?doc=doc%20123' } }])

  // Plain #paper2code without doc query does not hijack normal openPage or mutate handoff storage
  const plain = handlePaper2CodeRoute('#paper2code', {
    sessionStorage,
    initializedPages,
    openPage: async () => 'should-not-run',
    push: false,
  })
  assert.equal(plain, null)
  assert.equal(sessionStorage.getItem(PAPER2CODE_DOC_HANDOFF_KEY), 'doc 123')
})

test('navigateToPaper2Code routes via parent postMessage in iframe runtime or tabWorkspace in standalone mode', () => {
  assert.equal(buildPaper2CodeRoute('doc/123'), '#paper2code?doc=doc%2F123')

  const posted = []
  navigateToPaper2Code('doc_iframe', {
    isDocumentRuntime: true,
    notifyWorkspace: (type, payload) => posted.push({ type, payload }),
    tabWorkspace: { route: () => { throw new Error('must not call parent tabWorkspace inside iframe') } },
    setHash: () => { throw new Error('must not mutate iframe location.hash') },
  })
  assert.deepEqual(posted, [{ type: 'navigate', payload: '#paper2code?doc=doc_iframe' }])

  const routed = []
  navigateToPaper2Code('doc_standalone', {
    isDocumentRuntime: false,
    notifyWorkspace: () => { throw new Error('must not call notifyWorkspace outside iframe') },
    tabWorkspace: { route: (hash, opts) => routed.push({ hash, opts }) },
    setHash: () => {},
  })
  assert.deepEqual(routed, [{ hash: '#paper2code?doc=doc_standalone', opts: { push: true } }])

  let fallbackHash = null
  navigateToPaper2Code('doc_fallback', {
    isDocumentRuntime: false,
    notifyWorkspace: () => {},
    tabWorkspace: null,
    setHash: hash => { fallbackHash = hash },
  })
  assert.equal(fallbackHash, '#paper2code?doc=doc_fallback')
})

test('checkPaper2CodeEligibilityAndNotify skips non-research, polls running once, dedupes per sessionStorage, and navigates on CTA click', async () => {
  const sessionStorage = memoryStorage()
  const toasts = []
  const navigated = []
  let calls = 0

  // 1. General mode skips completely
  const generalRes = await checkPaper2CodeEligibilityAndNotify({
    docId: 'doc_gen',
    documentMode: 'general',
    fetchEligibility: async () => { calls++; return { eligible: true } },
    isCurrent: () => true,
    sessionStorage,
    showActionToast: (msg, opts) => toasts.push({ msg, opts }),
    labels: { repoMsg: 'REPO', aiMsg: 'AI', actionOpen: 'OPEN', actionSaved: 'SAVED' },
    navigate: id => navigated.push(id),
    pollDelayMs: 0,
  })
  assert.equal(generalRes.shown, false)
  assert.equal(calls, 0)

  // 2. Research mode polls running -> ready, picks repo message + open CTA, dedupes repeat open
  let pollCount = 0
  const firstRes = await checkPaper2CodeEligibilityAndNotify({
    docId: 'doc_1',
    documentMode: 'research',
    fetchEligibility: async () => {
      pollCount++
      if (pollCount === 1) return { status: 'running', eligible: false }
      return { status: 'ready', eligible: true, detected_repos: ['https://github.com/org/repo'], has_project: false }
    },
    isCurrent: () => true,
    sessionStorage,
    showActionToast: (msg, opts) => toasts.push({ msg, opts }),
    labels: { repoMsg: 'REPO', aiMsg: 'AI', actionOpen: 'OPEN', actionSaved: 'SAVED' },
    navigate: id => navigated.push(id),
    pollDelayMs: 0,
  })
  assert.equal(firstRes.shown, true)
  assert.equal(pollCount, 2)
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].msg, 'REPO')
  assert.equal(toasts[0].opts.actionLabel, 'OPEN')
  toasts[0].opts.onAction()
  assert.deepEqual(navigated, ['doc_1'])

  // Second open of doc_1 in same sessionStorage is deduped
  const repeatRes = await checkPaper2CodeEligibilityAndNotify({
    docId: 'doc_1',
    documentMode: 'research',
    fetchEligibility: async () => { throw new Error('must not re-fetch once shown in session') },
    isCurrent: () => true,
    sessionStorage,
    showActionToast: (msg, opts) => toasts.push({ msg, opts }),
    labels: { repoMsg: 'REPO', aiMsg: 'AI', actionOpen: 'OPEN', actionSaved: 'SAVED' },
    navigate: id => navigated.push(id),
    pollDelayMs: 0,
  })
  assert.equal(repeatRes.shown, false)

  // 3. AI-only with existing project uses AI message + SAVED CTA
  const savedRes = await checkPaper2CodeEligibilityAndNotify({
    docId: 'doc_2',
    documentMode: 'research',
    fetchEligibility: async () => ({ status: 'ready', eligible: true, detected_repos: [], has_project: true }),
    isCurrent: () => true,
    sessionStorage,
    showActionToast: (msg, opts) => toasts.push({ msg, opts }),
    labels: { repoMsg: 'REPO', aiMsg: 'AI', actionOpen: 'OPEN', actionSaved: 'SAVED' },
    navigate: id => navigated.push(id),
    pollDelayMs: 0,
  })
  assert.equal(savedRes.shown, true)
  assert.equal(toasts[1].msg, 'AI')
  assert.equal(toasts[1].opts.actionLabel, 'SAVED')

  // 4. Stale navigation suppresses toast
  const staleRes = await checkPaper2CodeEligibilityAndNotify({
    docId: 'doc_3',
    documentMode: 'research',
    fetchEligibility: async () => ({ status: 'ready', eligible: true, detected_repos: [] }),
    isCurrent: () => false,
    sessionStorage,
    showActionToast: (msg, opts) => toasts.push({ msg, opts }),
    labels: { repoMsg: 'REPO', aiMsg: 'AI', actionOpen: 'OPEN', actionSaved: 'SAVED' },
    navigate: id => navigated.push(id),
    pollDelayMs: 0,
  })
  assert.equal(staleRes.shown, false)
  assert.equal(toasts.length, 2)
})

test('API effort helpers map OpenAI, Claude, Gemini, and reasoning Ollama models cleanly', () => {
  assert.deepEqual(getApiEffortTiers('openai', 'gpt-6.2-astra'), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(getApiEffortTiers('openai', 'gpt-5.4'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('openai', 'gpt-4o'), [])

  assert.deepEqual(getApiEffortTiers('claude', 'claude-fable-5-2'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(getApiEffortTiers('claude', 'claude-opus-5-5'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(getApiEffortTiers('claude', 'claude-sonnet-5-5'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(getApiEffortTiers('claude', 'claude-haiku-5-5'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(getApiEffortTiers('claude', 'claude-opus-4-8'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(getApiEffortTiers('claude', 'claude-opus-4-6'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('claude', 'claude-sonnet-4-6'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('claude', 'claude-haiku-4-5'), ['low', 'medium', 'high'])

  assert.deepEqual(getApiEffortTiers('gemini', 'gemini-4-neon'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('gemini', 'gemini-3.8-flash'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('gemini', 'gemini-3-flash-preview'), ['low', 'medium', 'high'])

  assert.deepEqual(getApiEffortTiers('ollama', 'deepseek-r1:8b'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('ollama', 'qwen3.5:9b'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('ollama', 'phi4-reasoning:14b'), ['low', 'medium', 'high'])
  assert.deepEqual(getApiEffortTiers('ollama', 'llama3.1:8b'), [])
  assert.deepEqual(getApiEffortTiers('ollama', 'mistral-small3.2:24b'), [])

  // CLI providers use variant grouping rather than direct API tiers
  assert.deepEqual(getApiEffortTiers('claude_code', 'sonnet|medium'), [])

  // Normalization & clamping
  assert.equal(normalizeApiEffort('xhigh', ['low', 'medium', 'high', 'xhigh']), 'xhigh')
  assert.equal(normalizeApiEffort('ultra', ['low', 'medium', 'high', 'xhigh']), 'xhigh')
  assert.equal(normalizeApiEffort('xhigh', ['low', 'medium', 'high']), 'high')
  assert.equal(normalizeApiEffort(null, ['low', 'medium', 'high']), 'medium')
  assert.equal(normalizeApiEffort('high', []), null)

  assert.equal(formatEffortTierLabel('xhigh'), 'xHigh')
  assert.equal(formatEffortTierLabel('high'), 'High')

  // CLI variant resolution
  const variants = [
    { value: 'sonnet|low', label: 'Sonnet · Low', group: 'Sonnet 5.5' },
    { value: 'sonnet|medium', label: 'Sonnet · Medium', group: 'Sonnet 5.5' },
    { value: 'sonnet|high', label: 'Sonnet · High', group: 'Sonnet 5.5' },
    { value: 'sonnet|xhigh', label: 'Sonnet · xHigh', group: 'Sonnet 5.5' },
    { value: 'sonnet|max', label: 'Sonnet · Max', group: 'Sonnet 5.5' },
  ]
  assert.equal(extractVariantEffort(variants[2]), 'high')
  assert.equal(extractVariantEffort({ value: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', group: 'Orchestrator' }), null)
  assert.equal(findVariantForEffort(variants, 'xhigh')?.value, 'sonnet|xhigh')
  assert.equal(findVariantForEffort(variants, 'ultra')?.value, 'sonnet|max')
})

test('createToastController preserves showToast compatibility and supports action toast with hover pause and close', () => {
  const toastEl = createFakeElement('div')
  const scheduled = []
  const cleared = []
  let nextId = 1

  const controller = createToastController({
    toastEl,
    createElement: tag => createFakeElement(tag),
    getDismissLabel: () => 'Dismiss',
    setTimer: (fn, ms) => {
      const id = nextId++
      scheduled.push({ id, fn, ms })
      return id
    },
    clearTimer: id => { cleared.push(id) },
    now: (() => { let t = 1000; return () => (t += 100) })(),
  })

  // Legacy showToast
  controller.showToast('Saved!', 'success')
  assert.equal(toastEl.textContent, 'Saved!')
  assert.equal(toastEl.className, 'toast success show')
  assert.equal(scheduled.at(-1).ms, 3000)

  // Action toast renders message + CTA button + close button safely
  let actionCount = 0
  controller.showActionToast('Ready <script>', {
    actionLabel: 'Go →',
    onAction: () => { actionCount++ },
    type: 'info',
    durationMs: 8000,
  })
  assert.equal(toastEl.className, 'toast info toast-action show')
  assert.equal(toastEl.children.length, 3)
  assert.equal(toastEl.children[0].textContent, 'Ready <script>')
  assert.equal(toastEl.children[1].textContent, 'Go →')
  assert.equal(toastEl.children[2].textContent, '×')
  assert.equal(toastEl.children[2].getAttribute('aria-label'), 'Dismiss')
  assert.equal(scheduled.at(-1).ms, 8000)

  // Hover pauses and mouseleave resumes timer
  const initialTimerId = scheduled.at(-1).id
  toastEl.dispatch('mouseenter')
  assert.ok(cleared.includes(initialTimerId))
  toastEl.dispatch('mouseleave')
  assert.ok(scheduled.length >= 3)

  // Clicking action invokes callback and dismisses
  toastEl.children[1].dispatch('click')
  assert.equal(actionCount, 1)
  assert.equal(toastEl.className, 'toast')

  // Clicking close button dismisses without invoking action
  controller.showActionToast('Again', {
    actionLabel: 'Go',
    onAction: () => { actionCount++ },
  })
  toastEl.children[2].dispatch('click')
  assert.equal(actionCount, 1)
  assert.equal(toastEl.className, 'toast')
})
