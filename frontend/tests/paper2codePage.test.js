import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import i18next from 'i18next'
import {
  renderPaper2CodePage,
  resumePaper2CodePage,
  flushPaper2CodePage,
  safeGithubHref,
  isValidPublicGithubRepoUrl,
  computePreGenLanguageDisabled,
  derivePageViewMode,
  buildDownloadFilename,
  resolveGenerationModelInitial,
  persistGenerationModel,
  classifyTerminalSseOutcome,
  resolveFailureBannerError,
  shouldConfirmFullExampleRegenerate,
  getPaper2CodeAiContext,
  renderProseHtml,
} from '../src/pages/paper2codePage.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

function parseSimpleSelector(selector) {
  return String(selector).trim().split(/\s+/).map((part) => {
    const attrMatches = [...part.matchAll(/\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]/g)]
    const stripped = part.replace(/\[[^\]]+\]/g, '')
    const idMatch = stripped.match(/#([A-Za-z0-9_-]+)/)
    const noId = stripped.replace(/#[A-Za-z0-9_-]+/g, '')
    const classes = [...noId.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1])
    const tagMatch = noId.match(/^([A-Za-z0-9_-]+)/)
    return {
      tag: tagMatch ? tagMatch[1].toUpperCase() : null,
      id: idMatch ? idMatch[1] : null,
      classes,
      attrs: attrMatches.map((m) => ({ name: m[1], value: m[2] })),
    }
  })
}

function matchesSimplePart(node, part) {
  if (!node || !node.tagName || node.tagName === '#TEXT') return false
  if (part.tag && node.tagName !== part.tag) return false
  if (part.id && node.id !== part.id) return false
  const nodeClasses = String(node.className || '').split(/\s+/).filter(Boolean)
  for (const cls of part.classes) {
    if (!nodeClasses.includes(cls)) return false
  }
  for (const attr of part.attrs) {
    const val = attr.name.startsWith('data-')
      ? (node.dataset?.[attr.name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] ?? node.attributes.get(attr.name))
      : node.attributes.get(attr.name)
    if (attr.value === undefined) {
      if (val === undefined || val === null) return false
    } else if (String(val) !== String(attr.value)) {
      return false
    }
  }
  return true
}

function matchesSelector(node, selector) {
  return String(selector).split(',').map((s) => s.trim()).filter(Boolean).some((alt) => {
    const chain = parseSimpleSelector(alt)
    if (!chain.length) return false
    if (!matchesSimplePart(node, chain[chain.length - 1])) return false
    let cur = node.parentElement
    for (let i = chain.length - 2; i >= 0; i -= 1) {
      while (cur && !matchesSimplePart(cur, chain[i])) {
        cur = cur.parentElement
      }
      if (!cur) return false
      cur = cur.parentElement
    }
    return true
  })
}

function parseMiniHtml(html, doc) {
  const nodes = []
  const stack = [{ children: nodes }]
  const tokenRe = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g
  let match
  while ((match = tokenRe.exec(html)) !== null) {
    if (match[1]) {
      if (stack.length > 1) stack.pop()
    } else if (match[2]) {
      const el = doc.createElement(match[2])
      const attrStr = match[3] || ''
      const selfClosing = attrStr.trim().endsWith('/')
      for (const attr of attrStr.matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g)) {
        const [, name, val = ''] = attr
        if (name === '/') continue
        if (name === 'class') el.className = val
        else if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
          el.dataset[camel] = val
          el.attributes.set(name, val)
        } else {
          el.setAttribute(name, val)
        }
      }
      const parent = stack[stack.length - 1]
      if (parent.append) parent.append(el)
      else parent.children.push(el)
      if (!selfClosing && !['input', 'br', 'hr', 'img'].includes(match[2].toLowerCase())) {
        stack.push(el)
      }
    } else if (match[4]) {
      const text = match[4]
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
      const parent = stack[stack.length - 1]
      const textNode = {
        tagName: '#TEXT',
        textContent: text,
        children: [],
        dataset: {},
        attributes: new Map(),
      }
      if (parent.append) parent.append(textNode)
      else parent.children.push(textNode)
    }
  }
  return nodes
}

function createFakeDom() {
  const docListeners = new Map()
  const doc = {
    createElement(tagName) {
      const listeners = new Map()
      let innerHtmlValue = ''
      const node = {
        tagName: String(tagName).toUpperCase(),
        id: '',
        className: '',
        type: '',
        value: '',
        placeholder: '',
        title: '',
        checked: false,
        disabled: false,
        rows: 1,
        scrollHeight: 40,
        scrollTop: 0,
        parentElement: null,
        children: [],
        attributes: new Map(),
        style: {},
        _textContent: '',
        dataset: new Proxy({}, {
          set(target, prop, value) {
            target[prop] = String(value)
            const kebab = String(prop).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
            node.attributes.set(`data-${kebab}`, String(value))
            return true
          },
        }),
        classList: {
          add(...names) {
            const set = new Set(String(node.className || '').split(/\s+/).filter(Boolean))
            for (const n of names) set.add(n)
            node.className = [...set].join(' ')
          },
          remove(...names) {
            const set = new Set(String(node.className || '').split(/\s+/).filter(Boolean))
            for (const n of names) set.delete(n)
            node.className = [...set].join(' ')
          },
          toggle(name, force) {
            const has = this.contains(name)
            const next = force !== undefined ? Boolean(force) : !has
            if (next) this.add(name)
            else this.remove(name)
            return next
          },
          contains(name) {
            return String(node.className || '').split(/\s+/).filter(Boolean).includes(name)
          },
        },
        setAttribute(name, val) {
          this.attributes.set(name, String(val))
          if (name === 'id') this.id = String(val)
          if (name === 'class') this.className = String(val)
          if (name === 'title') this.title = String(val)
          if (name.startsWith('data-')) {
            const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
            this.dataset[camel] = String(val)
          }
        },
        getAttribute(name) {
          if (name === 'title' && this.title) return this.title
          return this.attributes.get(name) ?? null
        },
        append(...items) {
          for (const item of items) {
            if (item == null) continue
            if (typeof item === 'string') {
              this._textContent += item
            } else {
              item.parentElement = this
              this.children.push(item)
            }
          }
        },
        replaceChildren(...items) {
          this.children = []
          this._textContent = ''
          this.append(...items)
        },
        remove() {
          if (!this.parentElement) return
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
          this.parentElement = null
        },
        closest(selector) {
          let cur = this
          while (cur) {
            if (matchesSelector(cur, selector)) return cur
            cur = cur.parentElement
          }
          return null
        },
        contains(other) {
          let cur = other
          while (cur) {
            if (cur === this) return true
            cur = cur.parentElement
          }
          return false
        },
        querySelectorAll(selector) {
          const out = []
          const visit = (cur) => {
            for (const child of cur.children) {
              if (matchesSelector(child, selector)) out.push(child)
              visit(child)
            }
          }
          visit(this)
          return out
        },
        querySelector(selector) {
          return this.querySelectorAll(selector)[0] ?? null
        },
        addEventListener(type, fn) {
          const list = listeners.get(type) || []
          list.push(fn)
          listeners.set(type, list)
        },
        removeEventListener(type, fn) {
          const list = listeners.get(type) || []
          listeners.set(type, list.filter((item) => item !== fn))
        },
        async dispatchEvent(event) {
          let stopped = false
          const ev = {
            type: event.type,
            target: event.target || this,
            key: event.key,
            shiftKey: Boolean(event.shiftKey),
            isComposing: Boolean(event.isComposing),
            keyCode: event.keyCode,
            defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true },
            stopPropagation() { stopped = true },
            ...event,
          }
          let cur = ev.target
          while (cur && !stopped) {
            const list = (cur === node ? listeners : (cur._listeners || new Map())).get(ev.type) || []
            for (const fn of list) await fn(ev)
            cur = cur.parentElement
          }
          return ev
        },
        click() {
          return this.dispatchEvent({ type: 'click', target: this })
        },
        focus() { this.focused = true },
        select() { this.selected = true },
        get ownerDocument() { return doc },
      }
      node._listeners = listeners
      if (String(tagName).toLowerCase() === 'template') {
        node.content = doc.createElement('div')
      }
      Object.defineProperty(node, 'textContent', {
        get() {
          if (this.children.length === 0) return this._textContent
          return this._textContent + this.children.map((c) => c.textContent).join('')
        },
        set(val) {
          this.children = []
          this._textContent = String(val ?? '')
        },
      })
      Object.defineProperty(node, 'innerHTML', {
        get() { return innerHtmlValue },
        set(html) {
          innerHtmlValue = String(html ?? '')
          this.children = []
          this._textContent = ''
          for (const parsed of parseMiniHtml(innerHtmlValue, doc)) {
            parsed.parentElement = this
            this.children.push(parsed)
          }
        },
      })
      return node
    },
    body: null,
    rootPage: null,
    getElementById(id) {
      if (id === 'page-paper2code') return this.rootPage
      return this.rootPage?.querySelector(`#${id}`) ?? null
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || []
      list.push(fn)
      docListeners.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || []
      docListeners.set(type, list.filter((item) => item !== fn))
    },
    async dispatchEvent(event) {
      const list = [...(docListeners.get(event.type) || [])]
      for (const fn of list) await fn(event)
    },
  }
  doc.body = doc.createElement('body')
  doc.rootPage = doc.createElement('section')
  doc.rootPage.id = 'page-paper2code'
  return doc
}

function sseResponse(frames) {
  const encoder = new TextEncoder()
  const payload = frames.join('')
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setupControllerHarness(t, { fetchImpl, confirmImpl = async () => true, initialPapers = [], onEditorCreated } = {}) {
  const prev = {
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
  }
  const doc = createFakeDom()
  const storage = createMemoryStorage()
  const session = createMemoryStorage()
  const toasts = []
  const confirms = []
  const editors = []
  const pickerMounts = []

  globalThis.document = doc
  globalThis.localStorage = storage
  globalThis.sessionStorage = session
  globalThis.fetch = fetchImpl || (async (url) => {
    if (String(url).endsWith('/api/paper2code/papers')) return jsonResponse({ papers: initialPapers })
    return jsonResponse({})
  })

  const host = {
    showToast: (msg, kind) => toasts.push({ msg, kind }),
    showCustomConfirm: async (msg, opts) => {
      confirms.push({ msg, opts })
      return confirmImpl(msg, opts)
    },
    openDocumentPage: () => {},
    getDefaultGenerationModel: () => ({ provider: 'openai', model: 'gpt-5', effort: 'medium' }),
    mountModelPicker: (containerEl, opts) => {
      // Simulate real ProviderModelPicker._build() wiping containerEl.className
      containerEl.className = 'provider-picker'
      pickerMounts.push({ containerEl, opts })
      return {
        getValue: () => ({ provider: opts.initialProvider || 'openai', model: opts.initialModel || 'gpt-5', effort: opts.initialEffort || 'medium' }),
        setValue: () => {},
        destroy: () => {},
      }
    },
    createEditor: (containerEl, options) => {
      let currentCode = String(options.code ?? '')
      let currentComments = Array.isArray(options.comments) ? [...options.comments] : []
      let pending = false
      const instance = {
        containerEl,
        options,
        cancelledSaves: 0,
        flushes: 0,
        destroyed: false,
        setCodeFromTest(nextCode, { triggerSelection = true, markPending = true } = {}) {
          currentCode = nextCode
          if (markPending) pending = true
          if (triggerSelection) {
            options.onSelectionChange?.({ code: '', lineStart: 1, lineEnd: 1 })
          }
        },
        setDocument({ code, comments } = {}) {
          if (code !== undefined) {
            currentCode = String(code ?? '')
            pending = false
          }
          if (comments !== undefined) currentComments = [...comments]
        },
        setComments(comments) { currentComments = [...(comments || [])] },
        getCode: () => currentCode,
        getSelectedCode: () => ({ code: '', lineStart: 1, lineEnd: 1 }),
        focusLine: () => {},
        openComposer: () => {},
        closeComposer: () => {},
        flush() {
          this.flushes += 1
          if (pending) {
            pending = false
            options.onCodeChange?.(currentCode, currentComments)
          }
        },
        cancelPendingSave() {
          this.cancelledSaves += 1
          pending = false
        },
        destroy() {
          this.destroyed = true
          pending = false
        },
      }
      editors.push(instance)
      onEditorCreated?.(instance)
      return instance
    },
  }

  t.after(() => {
    globalThis.document = prev.document
    globalThis.localStorage = prev.localStorage
    globalThis.sessionStorage = prev.sessionStorage
    globalThis.fetch = prev.fetch
  })

  return { doc, storage, session, toasts, confirms, editors, pickerMounts, host }
}

const flushAsync = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

// ── Pure Helper Tests ───────────────────────────────────────────────────────

test('page controller exports expected lifecycle functions', () => {
  assert.equal(typeof renderPaper2CodePage, 'function')
  assert.equal(typeof resumePaper2CodePage, 'function')
  assert.equal(typeof flushPaper2CodePage, 'function')
})

test('safeGithubHref allows only valid https://github.com URLs and rejects XSS schemes', () => {
  assert.equal(safeGithubHref('https://github.com/pytorch/pytorch'), 'https://github.com/pytorch/pytorch')
  assert.equal(
    safeGithubHref('https://github.com/org/repo/blob/main/src/attn.py#L42-L78'),
    'https://github.com/org/repo/blob/main/src/attn.py#L42-L78',
  )
  assert.equal(safeGithubHref('javascript:alert(1)'), null)
  assert.equal(safeGithubHref('http://github.com/org/repo'), null)
  assert.equal(safeGithubHref('https://evil.example.com/org/repo'), null)
  assert.equal(safeGithubHref('https://github.com/only-owner'), null)
  assert.equal(safeGithubHref(''), null)
  assert.equal(safeGithubHref(null), null)
})

test('isValidPublicGithubRepoUrl validates root owner/repo URLs strictly', () => {
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/karpathy/nanoGPT'), true)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/karpathy/nanoGPT.git'), true)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/karpathy/nanoGPT/blob/main/model.py'), false)
  assert.equal(isValidPublicGithubRepoUrl('http://github.com/karpathy/nanoGPT'), false)
  assert.equal(isValidPublicGithubRepoUrl('https://gitlab.com/user/repo'), false)
  assert.equal(isValidPublicGithubRepoUrl('not a url'), false)
})

test('computePreGenLanguageDisabled disables language selector only when targeting public GitHub repo', () => {
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: ['https://github.com/org/repo'] },
      manualRepoUrl: '',
      forceAiOnly: false,
      processingPolicy: 'inherit',
    }),
    true,
  )
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: [] },
      manualRepoUrl: 'https://github.com/org/manual',
      forceAiOnly: false,
      processingPolicy: 'inherit',
    }),
    true,
  )
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: ['https://github.com/org/repo'] },
      manualRepoUrl: 'https://github.com/org/manual',
      forceAiOnly: true,
      processingPolicy: 'inherit',
    }),
    false,
  )
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: [] },
      manualRepoUrl: '',
      forceAiOnly: false,
      processingPolicy: 'inherit',
    }),
    false,
  )
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: ['https://github.com/org/repo'] },
      manualRepoUrl: '',
      forceAiOnly: false,
      processingPolicy: 'local_only',
    }),
    false,
  )
})

test('derivePageViewMode selects empty, pregen, progress, or workspace accurately', () => {
  assert.equal(derivePageViewMode({ selectedDocId: null }), 'empty')
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: { project: null, concepts: [] },
    }),
    'pregen',
  )
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'generating' },
        concepts: [],
        progress: { status: 'generating', kind: 'paper2code_generate' },
      },
    }),
    'progress',
  )
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'ready' },
        concepts: [{ id: 'c1', title: 'Attention' }],
        progress: { status: 'generating', kind: 'paper2code_full_example' },
      },
      isStreamingProgress: true,
      activeRunKind: 'paper2code_full_example',
    }),
    'workspace',
  )
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'ready' },
        concepts: [{ id: 'c1', title: 'Attention' }],
      },
    }),
    'workspace',
  )
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'ready' },
        concepts: [{ id: 'c1', title: 'Attention' }],
      },
      showConfigure: true,
    }),
    'pregen',
  )
})

test('buildDownloadFilename maps language extensions and sanitizes paper titles', () => {
  assert.equal(buildDownloadFilename('Attention Is All You Need!', 'python'), 'attention-is-all-you-need-example.py')
  assert.equal(buildDownloadFilename('Fast Kernel', 'cuda'), 'fast-kernel-example.cu')
  assert.equal(buildDownloadFilename('논문 제목', 'rust'), 'paper2code-example.rs')
})

test('generation model follows the Paper2Code setting and keeps the stored effort for the same model', () => {
  const storage = createMemoryStorage()
  const setting = { provider: 'openai', model: 'gpt-5' }
  assert.deepEqual(resolveGenerationModelInitial({ storage, getDefaultGenerationModel: () => setting }),
    { provider: 'openai', model: 'gpt-5', effort: null })

  persistGenerationModel({ storage, selection: { provider: 'openai', model: 'gpt-5', effort: 'high' } })
  assert.deepEqual(resolveGenerationModelInitial({ storage, getDefaultGenerationModel: () => setting }),
    { provider: 'openai', model: 'gpt-5', effort: 'high' })

  // The setting changed elsewhere: it wins over the stored selection.
  persistGenerationModel({ storage, selection: { provider: 'claude', model: 'claude-opus-4-7', effort: 'max' } })
  assert.deepEqual(resolveGenerationModelInitial({ storage, getDefaultGenerationModel: () => setting }),
    { provider: 'openai', model: 'gpt-5', effort: null })

  // No setting (host without one): the stored selection is used.
  assert.deepEqual(resolveGenerationModelInitial({ storage }),
    { provider: 'claude', model: 'claude-opus-4-7', effort: 'max' })
})

test('classifyTerminalSseOutcome distinguishes complete, cancelled, failed/error, and unexpected EOF', () => {
  assert.equal(classifyTerminalSseOutcome({ type: 'complete', stage: 'complete' }).status, 'complete')
  assert.equal(classifyTerminalSseOutcome({ type: 'cancelled', stage: 'cancelled' }).status, 'cancelled')
  assert.equal(classifyTerminalSseOutcome({ type: 'failed', error: 'boom' }).status, 'failed')
  assert.equal(classifyTerminalSseOutcome({ type: 'error', code: 'paper2code_stream_failed' }).status, 'failed')
  assert.equal(classifyTerminalSseOutcome({ type: 'stage', stage: 'verifying' }).status, 'eof')
  assert.equal(classifyTerminalSseOutcome(null).status, 'eof')
  assert.equal(classifyTerminalSseOutcome(undefined).status, 'eof')
})

test('resolveFailureBannerError suppresses benign cancelled state while surfacing real failures', () => {
  assert.equal(resolveFailureBannerError({ lastRunError: 'cancelled', project: null }), null)
  assert.equal(
    resolveFailureBannerError({ lastRunError: null, project: { status: 'failed', error: 'cancelled' } }),
    null,
  )
  assert.equal(
    resolveFailureBannerError({ lastRunError: null, project: { status: 'failed', error: 'generation_failed' } }),
    'generation_failed',
  )
  assert.equal(
    resolveFailureBannerError({ lastRunError: 'Timed out', project: { status: 'failed', error: 'cancelled' } }),
    'Timed out',
  )
})

test('shouldConfirmFullExampleRegenerate detects dirtyLive on full_example before debounce save completes', () => {
  assert.equal(
    shouldConfirmFullExampleRegenerate({
      project: { full_example_code: 'print(1)', full_example_user_code: null },
      comments: [],
      activeTargetType: 'full_example',
      dirtyLive: true,
    }),
    true,
  )
  assert.equal(
    shouldConfirmFullExampleRegenerate({
      project: { full_example_code: 'print(1)', full_example_user_code: null },
      comments: [],
      activeTargetType: 'concept',
      dirtyLive: true,
    }),
    false,
  )
  assert.equal(
    shouldConfirmFullExampleRegenerate({
      project: { full_example_code: 'print(1)', full_example_user_code: 'print(2)' },
      comments: [],
      activeTargetType: 'full_example',
      dirtyLive: false,
    }),
    true,
  )
})

// ── Controller Integration Tests for Review Fixes ───────────────────────────

test('topbar model picker mounts into child node so .p2c-topbar-model-picker class is preserved', async (t) => {
  const { doc, pickerMounts, host } = setupControllerHarness(t)
  await renderPaper2CodePage(host)

  const wrapper = doc.rootPage.querySelector('#p2c-topbar-model-picker')
  assert.ok(wrapper, 'topbar picker wrapper should exist')
  assert.ok(wrapper.classList.contains('p2c-topbar-model-picker'))

  const topbarMount = pickerMounts.find((m) => m.containerEl !== wrapper && wrapper.querySelector('#p2c-topbar-model-picker-mount') === m.containerEl)
  assert.ok(topbarMount, 'mountModelPicker should receive inner mount element, not wipe wrapper class')
  assert.equal(topbarMount.containerEl.className, 'provider-picker')
  assert.ok(wrapper.classList.contains('p2c-topbar-model-picker'))
})

test('cancelled first-time generation suppresses error banner in pre-gen view', async (t) => {
  const docId = 'doc-cancel'
  const { doc, session, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'Cancelled Paper', eligible: true, has_project: false }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Cancelled Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, domain_category: 'cs_sw', detected_repos: [] },
          project: { doc_id: docId, status: 'failed', error: 'cancelled' },
          concepts: [],
          comments: [],
        })
      }
      return jsonResponse({})
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)

  await renderPaper2CodePage(host)

  const pregenCard = doc.rootPage.querySelector('.p2c-pregen-card')
  assert.ok(pregenCard, 'pre-gen card should render for cancelled project with no concepts')
  assert.equal(doc.rootPage.querySelectorAll('.p2c-alert-error').length, 0)
})

test('SSE stream ending with error or unexpected EOF never shows completion toast', async (t) => {
  const docId = 'doc-sse-err'
  let streamMode = 'error'
  const { doc, session, toasts, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'SSE Paper', eligible: true, has_project: false }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'SSE Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, domain_category: 'cs_sw', detected_repos: [] },
          project: null,
          concepts: [],
          comments: [],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}/generate`)) {
        if (streamMode === 'error') {
          return sseResponse([
            'event: stage\ndata: {"stage":"discovering_repo","step":1,"total_steps":4}\n\n',
            'event: error\ndata: {"code":"generation_failed","fallback":"Backend stream broke"}\n\n',
          ])
        }
        return sseResponse([
          'event: stage\ndata: {"stage":"discovering_repo","step":1,"total_steps":4}\n\n',
        ])
      }
      return jsonResponse({})
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  const startBtn = doc.rootPage.querySelector('#p2c-pregen-start-btn')
  assert.ok(startBtn)

  await startBtn.click()
  await flushAsync()
  assert.equal(toasts.some((x) => x.kind === 'success'), false, 'error SSE must not show completion toast')
  assert.equal(toasts.some((x) => x.kind === 'error'), true, 'error SSE must surface error toast')

  toasts.length = 0
  streamMode = 'eof'
  const startBtn2 = doc.rootPage.querySelector('#p2c-pregen-start-btn')
  await startBtn2.click()
  await flushAsync()
  assert.equal(toasts.some((x) => x.kind === 'success'), false, 'unexpected EOF must not show completion toast')
  assert.equal(toasts.some((x) => x.kind === 'warning'), true, 'unexpected EOF should warn rather than claim success')
})

test('handleResetCode cancels pending debounce and awaits in-flight save before PATCH reset', async (t) => {
  const docId = 'doc-reset-race'
  let resolveInFlightSave
  const patchCalls = []
  const { doc, session, editors, host } = setupControllerHarness(t, {
    fetchImpl: async (url, init = {}) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'Reset Paper', eligible: true, has_project: true }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Reset Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: { doc_id: docId, status: 'ready', source_type: 'ai_generated', language: 'python', verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 } },
          concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
          comments: [],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}/concepts/c1`) && init.method === 'PATCH') {
        const body = JSON.parse(init.body)
        patchCalls.push(body)
        if (!body.reset) {
          await new Promise((resolve) => { resolveInFlightSave = resolve })
          return jsonResponse({ id: 'c1', user_code: body.user_code, comments: [] })
        }
        return jsonResponse({ id: 'c1', user_code: null, comments: [] })
      }
      return jsonResponse({})
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  const ed = editors[0]
  assert.ok(ed)
  // Trigger in-flight save + second pending debounced edit
  ed.setCodeFromTest('x = 2')
  ed.flush()
  ed.setCodeFromTest('x = 3')

  const resetBtn = doc.rootPage.querySelector('#p2c-reset-code-btn')
  assert.ok(resetBtn)
  void resetBtn.click()
  await flushAsync()

  // While in-flight save hasn't resolved, reset PATCH must NOT have fired yet
  assert.equal(patchCalls.length, 1)
  assert.equal(patchCalls[0].reset, false)
  assert.equal(ed.cancelledSaves, 1, 'pending debounce should be cancelled before reset')

  resolveInFlightSave()
  await flushAsync()

  assert.equal(patchCalls.length, 2)
  assert.equal(patchCalls[1].reset, true)
  assert.equal(ed.getCode(), 'x = 1')
})

test('locale change flushes and awaits unsaved editor edits before re-rendering', async (t) => {
  const docId = 'doc-locale-flush'
  const callOrder = []
  let resolveSave
  const { doc, session, editors, host } = setupControllerHarness(t, {
    fetchImpl: async (url, init = {}) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'Locale Paper', eligible: true, has_project: true }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Locale Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: { doc_id: docId, status: 'ready', source_type: 'ai_generated', language: 'python', verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 } },
          concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
          comments: [],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}/concepts/c1`) && init.method === 'PATCH') {
        const body = JSON.parse(init.body)
        callOrder.push(`patch:${body.user_code}`)
        await new Promise((r) => { resolveSave = r })
        callOrder.push('patch:resolved')
        return jsonResponse({ id: 'c1', user_code: body.user_code, comments: [] })
      }
      return jsonResponse({})
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  editors[0].setCodeFromTest('x = 99')
  const localePromise = doc.dispatchEvent({ type: 'easypaper:locale-changed' })
  await new Promise((r) => setTimeout(r, 10))

  // Editor must NOT have been recreated yet while PATCH is still awaiting
  assert.equal(editors.length, 1)
  assert.deepEqual(callOrder, ['patch:x = 99'])

  resolveSave()
  await localePromise

  assert.deepEqual(callOrder, ['patch:x = 99', 'patch:resolved'])
  assert.equal(editors.length, 2, 'editor re-renders after awaited flush completes')
  assert.equal(editors[1].getCode(), 'x = 99')
})

test('full example regenerate prompts confirm when dirtyLive is true before autosave', async (t) => {
  const docId = 'doc-fullex-dirty'
  const { doc, session, confirms, editors, host } = setupControllerHarness(t, {
    confirmImpl: async () => false,
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'FE Paper', eligible: true, has_project: true }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'FE Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: {
            doc_id: docId,
            status: 'ready',
            source_type: 'ai_generated',
            language: 'python',
            full_example_code: 'print("orig")',
            full_example_user_code: null,
            full_example_verification: { status: 'verified', notes: [] },
            verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 },
          },
          concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
          comments: [],
        })
      }
      return jsonResponse({})
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  // Switch to Full Example view
  await doc.rootPage.querySelector('#p2c-full-example-btn').click()
  await flushAsync()
  const feEditor = editors[editors.length - 1]
  assert.equal(feEditor.getCode(), 'print("orig")')

  // Edit full example without flushing debounce yet -> dirtyLive becomes true
  feEditor.setCodeFromTest('print("edited unsaved")')

  const regenBtn = doc.rootPage.querySelector('.p2c-concept-chips .p2c-btn')
  assert.ok(regenBtn, 'Regenerate Example button should exist')
  await regenBtn.click()
  await flushAsync()

  assert.equal(confirms.length, 1, 'should prompt overwrite confirmation when dirtyLive is true')
})

test('background full-example completion flushes edits and preserves active concept editor', async (t) => {
  const docId = 'doc-bg-fullex'
  let releaseFullExample
  let fullExampleGenerated = false
  const patchBodies = []
  const { doc, session, editors, toasts, host } = setupControllerHarness(t, {
    fetchImpl: async (url, init = {}) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'BG Paper', eligible: true, has_project: true }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'BG Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: {
            doc_id: docId,
            status: 'ready',
            source_type: 'ai_generated',
            language: 'python',
            full_example_code: fullExampleGenerated ? 'print("done")' : null,
            full_example_user_code: null,
            verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 },
          },
          concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
          comments: [],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}/concepts/c1`) && init.method === 'PATCH') {
        patchBodies.push(JSON.parse(init.body))
        return jsonResponse({ id: 'c1', user_code: patchBodies[patchBodies.length - 1].user_code, comments: [] })
      }
      if (s.endsWith(`/api/paper2code/${docId}/full-example`) && init.method === 'POST') {
        const encoder = new TextEncoder()
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(encoder.encode('event: stage\ndata: {"kind":"paper2code_full_example","stage":"extracting_concepts","step":1,"total_steps":2}\n\n'))
            await new Promise((resolve) => { releaseFullExample = resolve })
            fullExampleGenerated = true
            controller.enqueue(encoder.encode('event: complete\ndata: {"kind":"paper2code_full_example","stage":"complete","status":"ready"}\n\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      return jsonResponse({})
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  // Open Full Example prompt and start generation
  await doc.rootPage.querySelector('#p2c-full-example-btn').click()
  await flushAsync()
  const genBtn = doc.rootPage.querySelector('.p2c-fullex-card .p2c-btn-primary')
  assert.ok(genBtn)
  void genBtn.click()
  await flushAsync()

  // Navigate back to Concept 1 while full example runs in background and make an unsaved edit
  const conceptNavBtn = doc.rootPage.querySelector('.p2c-nav-item')
  assert.ok(conceptNavBtn)
  await conceptNavBtn.click()
  await flushAsync()

  const conceptEditor = editors[editors.length - 1]
  const editorCountBeforeComplete = editors.length
  conceptEditor.setCodeFromTest('x = 42')

  // Finish background full-example generation
  releaseFullExample()
  await flushAsync(40)

  assert.equal(patchBodies.length, 1, 'pending concept edit should flush on completion')
  assert.equal(patchBodies[0].user_code, 'x = 42')
  assert.equal(editors.length, editorCountBeforeComplete, 'active concept editor should not be destroyed on background full-example completion')
  assert.equal(conceptEditor.destroyed, false)
  assert.equal(toasts.some((x) => x.kind === 'success'), true)
})

test('GitHub URL validators reject userinfo/ports, accept trailing slash before .git, and validate detected_repos', () => {
  assert.equal(safeGithubHref('https://user:pass@github.com/org/repo'), null)
  assert.equal(safeGithubHref('https://user@github.com/org/repo'), null)
  assert.equal(safeGithubHref('https://github.com:8443/org/repo'), null)
  assert.equal(safeGithubHref('https://github.com/org/..'), null)

  assert.equal(isValidPublicGithubRepoUrl('https://user:pass@github.com/org/repo'), false)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com:8443/org/repo'), false)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/org/repo.git/'), true)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/org/repo/'), true)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/org/..'), false)

  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: ['https://evil.example/org/repo', 'javascript:alert(1)'] },
      manualRepoUrl: '',
      forceAiOnly: false,
      processingPolicy: 'inherit',
    }),
    false,
  )
})

test('Pre-Gen eligibility polling preserves input DOM and Model Picker while pending/running', async (t) => {
  const docId = 'doc-elig-poll'
  let eligPollCount = 0
  let releasePoll3
  const poll3Gate = new Promise((resolve) => { releasePoll3 = resolve })
  const origSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 1500 ? 1 : ms, ...args)
  t.after(() => { globalThis.setTimeout = origSetTimeout })

  const { doc, session, pickerMounts, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'Polling Paper', eligible: null, has_project: false }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Polling Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: null,
          project: null,
          concepts: [],
          comments: [],
        })
      }
      if (s.includes(`/api/paper2code/${docId}/eligibility`)) {
        eligPollCount += 1
        if (eligPollCount <= 2) {
          return jsonResponse({
            doc_id: docId, content_revision: 1, status: 'running', eligible: false, detected_repos: [],
          })
        }
        await poll3Gate
        return jsonResponse({
          doc_id: docId, content_revision: 1, status: 'ready', eligible: true,
          domain_category: 'cs_sw', suggested_language: 'python', detected_repos: [],
        })
      }
      return jsonResponse({})
    },
  })

  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  // Capture DOM input & pregen picker mount count right after initial pregen render (while polls 1 & 2 return running)
  const initialRepoInput = doc.rootPage.querySelector('#p2c-manual-repo-input')
  assert.ok(initialRepoInput)
  initialRepoInput.value = 'https://github.com/org/typing'
  await initialRepoInput.dispatchEvent({ type: 'input', target: initialRepoInput })
  const baselineMounts = pickerMounts.filter((m) => m.containerEl.id === 'p2c-pregen-model-picker').length
  assert.ok(baselineMounts >= 1)

  // Wait for polls 1 & 2 (running) and poll 3 to pause on poll3Gate -> input DOM identity & picker mount count must NOT reset
  await flushAsync(20)
  assert.equal(eligPollCount, 3)
  assert.equal(
    pickerMounts.filter((m) => m.containerEl.id === 'p2c-pregen-model-picker').length,
    baselineMounts,
    'pregen picker must NOT be recreated while eligibility stays pending/running',
  )
  assert.strictEqual(doc.rootPage.querySelector('#p2c-manual-repo-input'), initialRepoInput)

  // Release poll 3 (ready) -> transitions once out of running -> ready with preserved typed value
  releasePoll3()
  await flushAsync(20)
  assert.equal(
    pickerMounts.filter((m) => m.containerEl.id === 'p2c-pregen-model-picker').length,
    baselineMounts + 1,
    'pregen picker should re-render only once upon transitioning out of running -> ready',
  )
  assert.equal(doc.rootPage.querySelector('#p2c-manual-repo-input').value, 'https://github.com/org/typing')
  assert.ok(doc.rootPage.querySelector('#p2c-elig-box.is-eligible'))
})

test('workspace failure banner surfaces failed regeneration/full-example errors even when project.status is ready', async (t) => {
  assert.equal(
    resolveFailureBannerError({ lastRunError: null, project: { status: 'ready', error: 'timeout' } }),
    'timeout',
  )
  assert.equal(
    resolveFailureBannerError({ lastRunError: null, project: { status: 'ready', error: 'cancelled' } }),
    null,
  )

  const enErrors = JSON.parse(readFileSync(new URL('../src/locales/en/errors.json', import.meta.url), 'utf8'))
  const enP2c = JSON.parse(readFileSync(new URL('../src/locales/en/paper2code.json', import.meta.url), 'utf8'))
  if (!i18next.isInitialized) {
    await i18next.init({
      lng: 'en',
      fallbackLng: 'en',
      resources: { en: { errors: enErrors, paper2code: enP2c } },
      interpolation: { escapeValue: false },
      returnNull: false,
      returnEmptyString: false,
    })
  } else {
    i18next.addResourceBundle('en', 'errors', enErrors, true, true)
    i18next.addResourceBundle('en', 'paper2code', enP2c, true, true)
  }

  const docId = 'doc-ws-err'
  const { doc, session, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({ papers: [{ doc_id: docId, title: 'Err Paper', has_project: true }] })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Err Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: {
            doc_id: docId, status: 'ready', source_type: 'ai_generated', language: 'python',
            error: 'rate_limited', verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 },
          },
          concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
          comments: [],
        })
      }
      return jsonResponse({})
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  const centerErr = doc.rootPage.querySelector('#p2c-center-pane .p2c-alert-error')
  assert.ok(centerErr, 'workspace center pane should show prior-run failure banner when project.status === ready and project.error is set')
  assert.match(centerErr.textContent, /rate limit|limit was reached/i)
})

test('handleResetCode syncs clamped comments, jump menu, and resets #p2c-save-status back to saved', async (t) => {
  const docId = 'doc-reset-sync'
  let patchCount = 0
  const { doc, session, editors, host } = setupControllerHarness(t, {
    fetchImpl: async (url, init = {}) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({ papers: [{ doc_id: docId, title: 'Reset Paper', has_project: true }] })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Reset Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: {
            doc_id: docId, status: 'ready', source_type: 'ai_generated', language: 'python',
            verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 },
          },
          concepts: [{
            id: 'c1',
            title: 'Core',
            original_code: 'a = 1\nb = 2',
            user_code: 'a = 1\nb = 2\nc = 3\nd = 4\ne = 5',
            verification_status: 'verified',
            verification_notes: [],
            key_lines: [],
          }],
          comments: [{
            id: 'cmt1', doc_id: docId, target_type: 'concept', p2c_concept_id: 'c1',
            line_start: 4, line_end: 5, content: 'Out of bounds note',
          }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}/concepts/c1`) && init.method === 'PATCH') {
        patchCount += 1
        const body = JSON.parse(init.body)
        if (!body.reset) {
          return new Response(JSON.stringify({ detail: 'Simulated save error' }), { status: 500 })
        }
        return jsonResponse({
          id: 'c1',
          user_code: null,
          comments: [{
            id: 'cmt1', doc_id: docId, target_type: 'concept', p2c_concept_id: 'c1',
            line_start: 2, line_end: 2, content: 'Out of bounds note',
          }],
        })
      }
      return jsonResponse({})
    },
  })

  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  // Trigger a failing autosave so #p2c-save-status enters 'error' state
  const ed = editors[editors.length - 1]
  ed.setCodeFromTest('a = 1\nb = 2\nc = 3\nd = 4\ne = 99')
  ed.flush()
  await flushAsync()
  const saveStatus = doc.rootPage.querySelector('#p2c-save-status')
  assert.equal(saveStatus.dataset.state, 'error')

  // Click Reset Code -> succeeds with clamped comment [L2] and clears save error state
  const resetBtn = doc.rootPage.querySelector('#p2c-reset-code-btn')
  await resetBtn.click()
  await flushAsync()

  assert.equal(patchCount, 2)
  assert.equal(ed.getCode(), 'a = 1\nb = 2')
  assert.equal(saveStatus.dataset.state, 'saved')
  const jumpMenuText = doc.rootPage.querySelector('#p2c-comments-jump-menu').textContent
  assert.match(jumpMenuText, /L2/)
  assert.equal(/L4/.test(jumpMenuText), false)
})

test('minimal topbar houses model picker and secondary actions inside kebab menu with mutual exclusion and Escape dismissal', async (t) => {
  const docId = 'doc-kebab'
  const { doc, session, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'Minimal Chrome Paper', eligible: true, has_project: true }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Minimal Chrome Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, domain_category: 'cs_sw', detected_repos: ['https://github.com/org/repo'] },
          project: {
            doc_id: docId,
            status: 'ready',
            source_type: 'official_github',
            repo_url: 'https://github.com/org/repo',
            language: 'python',
            framework: 'PyTorch',
          },
          concepts: [{ id: 'c1', title: 'Attention', order_index: 0, original_code: 'x = 1', key_lines: [] }],
          comments: [],
        })
      }
      return jsonResponse({})
    },
  })

  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  const kebabBtn = doc.rootPage.querySelector('#p2c-kebab-btn')
  const kebabMenu = doc.rootPage.querySelector('#p2c-kebab-menu')
  const paperPickerBtn = doc.rootPage.querySelector('#p2c-paper-picker-btn')
  const paperDropdown = doc.rootPage.querySelector('#p2c-paper-dropdown')
  const repoLink = doc.rootPage.querySelector('#p2c-kebab-repo-link')
  const metaEl = doc.rootPage.querySelector('#p2c-topbar-pills')

  // Model picker, Full Example, Refresh, and GitHub link live inside the kebab menu
  assert.ok(kebabMenu.querySelector('#p2c-topbar-model-picker-mount'))
  assert.ok(kebabMenu.querySelector('#p2c-full-example-btn'))
  assert.ok(kebabMenu.querySelector('#p2c-refresh-btn'))
  assert.equal(repoLink.classList.contains('hidden'), false)
  assert.equal(repoLink.href, 'https://github.com/org/repo')
  assert.match(metaEl.textContent, /Python · PyTorch/)

  // Initially closed
  assert.equal(kebabMenu.classList.contains('hidden'), true)
  assert.equal(kebabBtn.getAttribute('aria-expanded'), 'false')

  // Opening kebab sets aria-expanded & reveals menu
  await kebabBtn.click()
  assert.equal(kebabMenu.classList.contains('hidden'), false)
  assert.equal(kebabBtn.getAttribute('aria-expanded'), 'true')

  // Opening paper picker closes kebab menu (mutual exclusion)
  await paperPickerBtn.click()
  assert.equal(paperDropdown.classList.contains('hidden'), false)
  assert.equal(kebabMenu.classList.contains('hidden'), true)

  // Re-opening kebab closes paper picker
  await kebabBtn.click()
  assert.equal(paperDropdown.classList.contains('hidden'), true)
  assert.equal(kebabMenu.classList.contains('hidden'), false)

  // Escape closes kebab and returns focus to trigger
  await doc.dispatchEvent({ type: 'keydown', key: 'Escape' })
  assert.equal(kebabMenu.classList.contains('hidden'), true)
  assert.equal(kebabBtn.focused, true)

  // Outside click closes kebab
  await kebabBtn.click()
  assert.equal(kebabMenu.classList.contains('hidden'), false)
  await doc.dispatchEvent({ type: 'click', target: doc.rootPage })
  assert.equal(kebabMenu.classList.contains('hidden'), true)
})

test('Pre-Gen eligibility polling continues past 8 polls (>12s) and transitions to ready without page reload', async (t) => {
  const docId = 'doc-elig-slow'
  let eligPollCount = 0
  const origSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 1500 ? 1 : ms, ...args)
  t.after(() => { globalThis.setTimeout = origSetTimeout })

  const { doc, session, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'Slow Eligibility Paper', eligible: null, has_project: false }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Slow Eligibility Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: null,
          project: null,
          concepts: [],
          comments: [],
        })
      }
      if (s.includes(`/api/paper2code/${docId}/eligibility`)) {
        eligPollCount += 1
        if (eligPollCount < 12) {
          return jsonResponse({
            doc_id: docId, content_revision: 1, status: 'running', eligible: false, detected_repos: [],
          })
        }
        return jsonResponse({
          doc_id: docId, content_revision: 1, status: 'ready', eligible: true,
          domain_category: 'cs_sw', suggested_language: 'python', detected_repos: [],
        })
      }
      return jsonResponse({})
    },
  })

  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)
  await flushAsync(40)

  assert.equal(eligPollCount, 12)
  assert.ok(doc.rootPage.querySelector('#p2c-elig-box.is-eligible'))
  assert.equal(doc.rootPage.querySelector('#p2c-elig-box.is-checking'), null)
})

test('Pre-Gen eligibility polling exits spinner on repeated errors and recovers via Retry Check button', async (t) => {
  const docId = 'doc-elig-retry'
  let shouldFail = true
  const origSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 1500 ? 1 : ms, ...args)
  t.after(() => { globalThis.setTimeout = origSetTimeout })

  const { doc, session, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({
          papers: [{ doc_id: docId, title: 'Retry Paper', eligible: null, has_project: false }],
        })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Retry Paper', content_revision: 1, processing_policy: 'inherit' },
          eligibility: null,
          project: null,
          concepts: [],
          comments: [],
        })
      }
      if (s.includes(`/api/paper2code/${docId}/eligibility`)) {
        if (shouldFail) {
          throw new Error('network error')
        }
        return jsonResponse({
          doc_id: docId, content_revision: 1, status: 'ready', eligible: true,
          domain_category: 'cs_sw', suggested_language: 'python', detected_repos: [],
        })
      }
      return jsonResponse({})
    },
  })

  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)
  await flushAsync(20)

  assert.ok(doc.rootPage.querySelector('#p2c-elig-box.is-failed'))
  const retryBtn = doc.rootPage.querySelector('#p2c-retry-elig-btn')
  assert.ok(retryBtn)

  shouldFail = false
  await retryBtn.click()
  await flushAsync(20)

  assert.ok(doc.rootPage.querySelector('#p2c-elig-box.is-eligible'))
})

test('Ask AI hands the code quote to the AI panel and the page reports its paper', async (t) => {
  const docId = 'doc-ask'
  const { doc, session, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({ papers: [{ doc_id: docId, title: 'Ask Paper', eligible: true, has_project: true }] })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'Ask Paper', content_revision: 1, total_pages: 9 },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: { doc_id: docId, status: 'ready', source_type: 'ai_generated', language: 'python', verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 } },
          concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
          comments: [],
        })
      }
      return jsonResponse({})
    },
  })
  const opened = []
  let targetChanges = 0
  host.openAiPanel = opts => opened.push(opts)
  host.onAiTargetChange = () => { targetChanges += 1 }
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)
  await flushAsync()

  assert.ok(targetChanges > 0)
  assert.deepEqual(getPaper2CodeAiContext(), { docId, title: 'Ask Paper', targetType: 'concept', conceptId: 'c1', scope: 'Core', totalPages: 9 })
  assert.equal(doc.rootPage.querySelector('#p2c-assistant-toggle-btn'), null)
  await doc.rootPage.querySelector('#p2c-ask-code-btn').click()
  assert.deepEqual(opened, [{ quote: { code: 'x = 1', label: 'Core', lineStart: 1, lineEnd: 1 } }])
})

// ── Keeping edits ───────────────────────────────────────────────────────────

/** A ready two-concept project; `onPatch(body, conceptId, init)` answers saves, `onEvents()` the SSE endpoint. */
async function openTwoConceptProject(t, { docId, onPatch, onEvents, status = 'ready' }) {
  const project = {
    doc_id: docId,
    document: { id: docId, title: 'Paper', content_revision: 1, processing_policy: 'inherit' },
    eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
    project: { doc_id: docId, status, source_type: 'ai_generated', language: 'python', verification_summary: { total: 2, verified: 2, warning: 0, discrepancy: 0 } },
    concepts: ['c1', 'c2'].map((id) => ({ id, title: id, original_code: `${id} = 1`, user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] })),
    comments: [],
  }
  const harness = setupControllerHarness(t, {
    fetchImpl: async (url, init = {}) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) return jsonResponse({ papers: [{ doc_id: docId, title: 'Paper', eligible: true, has_project: true }] })
      if (s.endsWith(`/api/paper2code/${docId}`)) return jsonResponse(project)
      if (s.endsWith('/events')) return onEvents(project)
      const conceptId = s.match(/\/concepts\/([^/]+)$/)?.[1]
      if (conceptId && init.method === 'PATCH') return onPatch(JSON.parse(init.body), conceptId, init)
      return jsonResponse({})
    },
  })
  harness.session.setItem('easypaper_paper2code_doc', docId)
  const rendered = renderPaper2CodePage(harness.host)
  if (status === 'ready') await rendered
  return { ...harness, project, rendered }
}

test('an edit whose save failed is still there after switching concepts, and is saved later', async (t) => {
  let failing = true
  const saved = []
  const { doc, editors, toasts } = await openTwoConceptProject(t, {
    docId: 'doc-failed-save',
    onPatch: (body, conceptId) => {
      if (failing) return jsonResponse({ detail: 'boom' }, 500)
      saved.push([conceptId, body.user_code])
      return jsonResponse({ id: conceptId, user_code: body.user_code, comments: [] })
    },
  })
  editors.at(-1).setCodeFromTest('c1 = "mine"')
  editors.at(-1).flush()
  await flushAsync()
  assert.equal(toasts.filter((x) => x.kind === 'error').length, 1)

  const openConcept = async (index) => {
    await doc.rootPage.querySelectorAll('.p2c-nav-item')[index].click()
    await flushAsync()
  }
  await openConcept(1)
  assert.equal(editors.at(-1).getCode(), 'c2 = 1')
  await openConcept(0)
  assert.equal(editors.at(-1).getCode(), 'c1 = "mine"')
  assert.equal(doc.rootPage.querySelector('#p2c-save-status').dataset.state, 'error')

  failing = false
  await flushAsync(5200)
  assert.deepEqual(saved.at(-1), ['c1', 'c1 = "mine"'])
  assert.equal(doc.rootPage.querySelector('#p2c-save-status').dataset.state, 'saved')
})

test('saves of the same code are sent in order, so a slow older one cannot win', async (t) => {
  const arrived = []
  let releaseFirst
  const { editors } = await openTwoConceptProject(t, {
    docId: 'doc-save-order',
    onPatch: async (body, conceptId) => {
      arrived.push(body.user_code)
      if (arrived.length === 1) await new Promise((resolve) => { releaseFirst = resolve })
      return jsonResponse({ id: conceptId, user_code: body.user_code, comments: [] })
    },
  })
  const editor = editors.at(-1)
  for (const code of ['A', 'AB', 'ABC']) {
    editor.setCodeFromTest(code)
    editor.flush()
    await flushAsync()
  }
  assert.deepEqual(arrived, ['A'])
  releaseFirst()
  await flushAsync()
  assert.deepEqual(arrived, ['A', 'ABC'])
})

test('closing the window sends the code typed last', async (t) => {
  const listeners = {}
  const previous = globalThis.addEventListener
  globalThis.addEventListener = (type, fn) => { listeners[type] = fn }
  t.after(() => { globalThis.addEventListener = previous })
  const sent = []
  let status = 503
  const { editors } = await openTwoConceptProject(t, {
    docId: 'doc-unload',
    onPatch: (body, conceptId, init) => {
      sent.push([body.user_code, init.keepalive])
      return jsonResponse({ id: conceptId, user_code: body.user_code, comments: [] }, status)
    },
  })
  const close = () => {
    let held = false
    listeners.beforeunload({ preventDefault: () => { held = true } })
    return held
  }
  assert.equal(close(), false)
  editors.at(-1).setCodeFromTest('last words')
  assert.equal(close(), false)
  assert.deepEqual(sent, [['last words', true]])
  await flushAsync()
  assert.equal(close(), true, 'an edit the server refused must not vanish silently')
  status = 200
  editors.at(-1).setCodeFromTest('last words!')
  editors.at(-1).flush()
  await flushAsync()
  assert.equal(close(), false)
})

test('a dropped progress stream is joined again until the run ends', async (t) => {
  let subscriptions = 0
  const { doc, editors, toasts, rendered } = await openTwoConceptProject(t, {
    docId: 'doc-sse-drop',
    status: 'generating',
    onEvents: (project) => {
      subscriptions += 1
      if (subscriptions === 1) return sseResponse(['event: snapshot\ndata: {"stage":"analyzing","step":1,"total_steps":4,"status":"generating"}\n\n'])
      project.project.status = 'ready'
      return sseResponse(['event: complete\ndata: {"type":"complete","status":"ready"}\n\n'])
    },
  })
  await rendered
  assert.equal(subscriptions, 2)
  assert.equal(editors.length, 1, 'the finished project opens by itself')
  assert.equal(toasts.at(-1).kind, 'success')
  assert.ok(doc.rootPage.querySelector('#p2c-editor-host'))
})

test('AI prose renders LaTeX and inline code while keeping other text literal', async (t) => {
  const prevWindow = globalThis.window
  globalThis.window = { katex: { renderToString: (formula) => `<i>${formula}</i>` } }
  t.after(() => { globalThis.window = prevWindow })

  const html = renderProseHtml('$\\mu_l$와 `x["$a"] < $b`, Vec<T>, a/__init__.py <img src=x onerror=1>')
  assert.match(html, /class="katex-inline-wrap"[^>]*><i>\\mu_l<\/i>/)
  assert.ok(html.includes('<code>x[&quot;$a&quot;] &lt; $b</code>'), html)
  assert.ok(html.includes('Vec&lt;T&gt;, a/__init__.py &lt;img'), html)
  assert.equal(renderProseHtml(null), '')

  const docId = 'doc-latex'
  const { doc, session, host } = setupControllerHarness(t, {
    fetchImpl: async (url) => {
      const s = String(url)
      if (s.endsWith('/api/paper2code/papers')) {
        return jsonResponse({ papers: [{ doc_id: docId, title: 'PCN', eligible: true, has_project: true }] })
      }
      if (s.endsWith(`/api/paper2code/${docId}`)) {
        return jsonResponse({
          doc_id: docId,
          document: { id: docId, title: 'PCN', content_revision: 1, processing_policy: 'inherit' },
          eligibility: { doc_id: docId, content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
          project: { doc_id: docId, status: 'ready', source_type: 'ai_generated', language: 'python', overview_summary: 'Energy $F$', verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 } },
          concepts: [{ id: 'c1', title: 'Core', summary: 'Layer $L$ via `forward`', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [{ severity: 'info', category: 'equation', message: 'Matches $x_l$' }], key_lines: [] }],
          comments: [],
        })
      }
      return jsonResponse({ messages: [] })
    },
  })
  session.setItem('easypaper_paper2code_doc', docId)
  await renderPaper2CodePage(host)

  for (const cls of ['p2c-overview-summary', 'p2c-concept-summary', 'p2c-verify-note-msg']) {
    const el = doc.rootPage.querySelector(`.${cls}`)
    assert.ok(el?.querySelector('.katex-inline-wrap'), `${cls} should render LaTeX`)
    assert.equal(el.textContent.includes('$'), false)
  }
})
