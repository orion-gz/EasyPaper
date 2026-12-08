import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCodeChatRequestPayload,
  formatQuoteChipLabel,
  renderCodeChatAnswerHtml,
  createPaper2CodeChatPane,
} from '../src/paper2code/paper2codeChat.js'

function parseSimpleSelector(selector) {
  const parts = String(selector).trim().split(/\s+/)
  return parts.map((part) => {
    const attrMatches = [...part.matchAll(/\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]/g)]
    const stripped = part.replace(/\[[^\]]+\]/g, '')
    const classes = [...stripped.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1])
    const tagMatch = stripped.match(/^([A-Za-z0-9_-]+)/)
    return {
      tag: tagMatch ? tagMatch[1].toUpperCase() : null,
      classes,
      attrs: attrMatches.map((m) => ({ name: m[1], value: m[2] })),
    }
  })
}

function matchesSimplePart(node, part) {
  if (!node || !node.tagName) return false
  if (part.tag && node.tagName !== part.tag) return false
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
  const alternatives = String(selector).split(',').map((s) => s.trim()).filter(Boolean)
  return alternatives.some((alt) => {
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
        rows: 1,
        disabled: false,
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
        replaceWith(...items) {
          if (!this.parentElement) return
          const siblings = this.parentElement.children
          const idx = siblings.indexOf(this)
          if (idx === -1) return
          const normalized = items.filter((item) => item && typeof item !== 'string')
          for (const item of normalized) item.parentElement = this.parentElement
          siblings.splice(idx, 1, ...normalized)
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
          const ev = {
            type: event.type,
            target: event.target || this,
            key: event.key,
            shiftKey: Boolean(event.shiftKey),
            isComposing: Boolean(event.isComposing),
            keyCode: event.keyCode,
            defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true },
            ...event,
          }
          let cur = ev.target
          while (cur) {
            const list = listenersFor(cur).get(ev.type) || []
            for (const fn of list) await fn(ev)
            cur = cur.parentElement
          }
          return ev
        },
        click() {
          return this.dispatchEvent({ type: 'click', target: this })
        },
        focus() {
          this.focused = true
        },
      }
      function listenersFor(target) {
        return target === node ? listeners : (target._listeners || new Map())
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
        get() {
          return innerHtmlValue
        },
        set(val) {
          innerHtmlValue = String(val ?? '')
          this._textContent = ''
          this.children = []
          const parsed = parseMiniHtml(innerHtmlValue, doc)
          if (String(tagName).toLowerCase() === 'template') {
            node.content.replaceChildren(...parsed)
          } else {
            this.append(...parsed)
          }
        },
      })
      return node
    },
  }
  const container = doc.createElement('div')
  container.ownerDocument = doc
  return { doc, container }
}

function makeSseResponse(frames) {
  const encoder = new TextEncoder()
  let index = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (index >= frames.length) return { done: true, value: undefined }
            const chunk = encoder.encode(frames[index])
            index += 1
            return { done: false, value: chunk }
          },
          releaseLock() {},
        }
      },
    },
  }
}

test('buildCodeChatRequestPayload includes live target, quoted lines, and model/effort', () => {
  const payload = buildCodeChatRequestPayload({
    question: 'Why scale here?',
    targetType: 'concept',
    conceptId: 'c1',
    quote: { code: 'scores = q @ k.T', lineStart: 3, lineEnd: 5 },
    modelSelection: { provider: 'openai', model: 'gpt-6.2-astra', effort: 'high' },
  })
  assert.deepEqual(payload, {
    question: 'Why scale here?',
    target_type: 'concept',
    concept_id: 'c1',
    quoted_code: 'scores = q @ k.T',
    quoted_line_start: 3,
    quoted_line_end: 5,
    provider: 'openai',
    model: 'gpt-6.2-astra',
    effort: 'high',
  })
})

test('buildCodeChatRequestPayload normalizes full_example target and empty quote cleanly', () => {
  const payload = buildCodeChatRequestPayload({
    question: '  Explain entry point  ',
    targetType: 'full_example',
    conceptId: 'c_ignored',
    quote: null,
    modelSelection: { provider: 'antigravity', model: 'gemini-4-hydrogen-medium', effort: null },
  })
  assert.deepEqual(payload, {
    question: 'Explain entry point',
    target_type: 'full_example',
    concept_id: null,
    quoted_code: null,
    quoted_line_start: null,
    quoted_line_end: null,
    provider: 'antigravity',
    model: 'gemini-4-hydrogen-medium',
    effort: null,
  })
})

test('formatQuoteChipLabel formats single-line and multi-line selections cleanly', () => {
  assert.equal(formatQuoteChipLabel('Attention', 3, 3), 'Attention · L3')
  assert.equal(formatQuoteChipLabel('Attention', 3, 7), 'Attention · L3–L7')
  assert.equal(formatQuoteChipLabel('', 4, 6), 'L4–L6')
  assert.equal(formatQuoteChipLabel('Attention', null, null), 'Attention')
})

test('createPaper2CodeChatPane renders EasyPaper .chat-sidebar hierarchy and mounts model picker', () => {
  const { container } = createFakeDom()
  let pickerOptions = null
  let pickerDestroyed = false
  let closed = false

  const pane = createPaper2CodeChatPane(container, {
    mountModelPicker: (el, opts) => {
      pickerOptions = { el, opts }
      return {
        getValue: () => ({ provider: 'openai', model: 'gpt-6.2-astra', effort: 'medium' }),
        setValue: () => {},
        destroy: () => { pickerDestroyed = true },
      }
    },
    onClose: () => { closed = true },
  })

  const sidebar = container.querySelector('.chat-sidebar')
  assert.ok(sidebar, 'expected .chat-sidebar root')
  assert.ok(sidebar.querySelector('.chat-header .chat-title-area .chat-title'))
  assert.ok(sidebar.querySelector('.chat-loading-progress .chat-loading-progress-bar'))
  assert.ok(sidebar.querySelector('.chat-messages .chat-empty-starter .chat-starter-chip'))
  assert.ok(sidebar.querySelector('.chat-input-area .reader-chat-scope'))
  assert.ok(sidebar.querySelector('.chat-input-box .chat-quote-area.hidden'))
  assert.ok(sidebar.querySelector('.chat-input-box textarea.chat-input-textarea'))
  assert.ok(sidebar.querySelector('.chat-input-footer .chat-input-actions .chat-input-expand-btn'))
  const sendBtn = sidebar.querySelector('.chat-input-footer .chat-send-btn')
  assert.ok(sendBtn)
  assert.equal(sendBtn.dataset.state, 'idle')

  assert.ok(pickerOptions)
  assert.equal(pickerOptions.opts.compact, true)
  assert.equal(pickerOptions.opts.enableApiEffort, true)

  sidebar.querySelector('.p2c-chat-close-btn').click()
  assert.equal(closed, true)

  pane.destroy()
  assert.equal(pickerDestroyed, true)
})

test('loadDocument loads isolated history, renders evidence citations, and navigates on citation click', async () => {
  const { container } = createFakeDom()
  const openedPages = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    assert.equal(url, '/api/paper2code/doc_42/chat/history')
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          doc_id: 'doc_42',
          messages: [
            {
              id: 1,
              role: 'user',
              content: 'Explain softmax scaling',
              code_ref: {
                target_type: 'concept',
                concept_id: 'c1',
                concept_title: 'Attention',
                quoted_code: 'scores = q @ k.T / math.sqrt(d_k)',
                line_start: 4,
                line_end: 4,
              },
            },
            {
              id: 2,
              role: 'assistant',
              content: 'It divides by sqrt(d_k) [p.3].',
              evidence_verification: {
                status: 'verified_structure',
                risks: [],
                citation_links: { 24: 'ev_1' },
                items: [
                  {
                    evidence_id: 'ev_1',
                    page_num: 3,
                    section: '3.2.1 Scaled Dot-Product',
                    quote: 'We scale the dot products by 1/sqrt(d_k).',
                    translation_quote: '내적을 1/sqrt(d_k)로 스케일링합니다.',
                    occurrence: 1,
                  },
                ],
              },
            },
          ],
        }
      },
    }
  }

  try {
    const pane = createPaper2CodeChatPane(container, {
      mountModelPicker: () => ({ getValue: () => ({ provider: 'openai', model: 'gpt-6.2', effort: 'high' }), destroy() {} }),
      openDocumentPage: (docId, pageNum) => openedPages.push({ docId, pageNum }),
    })

    await pane.loadDocument('doc_42', { targetType: 'concept', conceptId: 'c1', title: 'Attention' })

    const scope = container.querySelector('.reader-chat-scope')
    assert.match(scope.textContent, /Attention/)

    const userMsg = container.querySelector('.chat-message.user')
    assert.ok(userMsg)
    assert.match(userMsg.textContent, /Explain softmax scaling/)
    assert.match(userMsg.textContent, /Attention · L4/)

    const assistantMsg = container.querySelector('.chat-message.assistant')
    assert.ok(assistantMsg)
    const citationBtn = assistantMsg.querySelector('[data-page-citation="3"]')
    assert.ok(citationBtn, 'expected clickable citation button for page 3')
    assert.equal(citationBtn.dataset.evidenceId, 'ev_1')
    assert.ok(assistantMsg.querySelector('.chat-evidence-card'))
    assert.ok(assistantMsg.querySelector('.chat-verification-badge'))

    await citationBtn.click()
    assert.deepEqual(openedPages, [{ docId: 'doc_42', pageNum: 3 }])

    pane.destroy()
  } finally {
    globalThis.fetch = origFetch
  }
})

test('streaming SSE sends live active context + quote, decorates markdown/citations, and supports abort via stop button', async () => {
  const { container } = createFakeDom()
  const openedPages = []
  const toasts = []
  const requests = []
  const origFetch = globalThis.fetch

  let releaseAbortableRead = null
  let fetchCall = 0
  globalThis.fetch = async (url, init = {}) => {
    fetchCall += 1
    if (fetchCall === 1) {
      return { ok: true, status: 200, async json() { return { doc_id: 'doc_1', messages: [] } } }
    }
    requests.push({ url, method: init.method, body: JSON.parse(init.body) })
    if (fetchCall === 2) {
      return makeSseResponse([
        'event: context\ndata: {"mode":"paper2code","target_type":"concept","concept_id":"c2"}\n\n',
        'event: answer\ndata: {"delta":"Use masking [E:ev_mask]."}\n\n',
        'event: evidence\ndata: {"answer_message_id":10,"items":[{"evidence_id":"ev_mask","page_num":5,"quote":"Mask illegal connections.","section":"3.2.2"}]}\n\n',
        'event: verification\ndata: {"status":"verified_structure","risks":[]}\n\n',
        'event: done\ndata: {"answer_message_id":10}\n\n',
      ])
    }
    // Call 3: stays open until aborted
    return {
      ok: true,
      status: 200,
      body: {
        getReader() {
          return {
            read() {
              return new Promise((_, reject) => {
                const abortErr = new Error('Aborted')
                abortErr.name = 'AbortError'
                if (init.signal?.aborted) reject(abortErr)
                else init.signal?.addEventListener('abort', () => reject(abortErr), { once: true })
                releaseAbortableRead = () => reject(abortErr)
              })
            },
            releaseLock() {},
          }
        },
      },
    }
  }

  try {
    const pane = createPaper2CodeChatPane(container, {
      mountModelPicker: () => ({
        getValue: () => ({ provider: 'claude', model: 'claude-4-6-sonnet', effort: 'high' }),
        destroy() {},
      }),
      openDocumentPage: (docId, pageNum) => openedPages.push({ docId, pageNum }),
      showToast: (msg, type) => toasts.push({ msg, type }),
    })

    await pane.loadDocument('doc_1', { targetType: 'concept', conceptId: 'c1', title: 'Encoder' })
    pane.setActiveContext({ targetType: 'concept', conceptId: 'c2', title: 'Decoder Mask' })
    pane.setQuote({ label: 'Decoder Mask', code: 'scores.masked_fill_(mask == 0, -1e9)', lineStart: 12, lineEnd: 14 })

    const quoteArea = container.querySelector('.chat-quote-area')
    assert.equal(quoteArea.classList.contains('hidden'), false)
    assert.equal(container.querySelector('.chat-quote-text').textContent, 'Decoder Mask · L12–L14')

    const textarea = container.querySelector('.chat-input-textarea')
    const sendBtn = container.querySelector('.chat-send-btn')
    textarea.value = 'Why mask future tokens?'

    await sendBtn.click()
    // Wait for async streaming completion
    await new Promise((r) => setTimeout(r, 10))

    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/api/paper2code/doc_1/chat/stream')
    assert.deepEqual(requests[0].body, {
      question: 'Why mask future tokens?',
      target_type: 'concept',
      concept_id: 'c2',
      quoted_code: 'scores.masked_fill_(mask == 0, -1e9)',
      quoted_line_start: 12,
      quoted_line_end: 14,
      provider: 'claude',
      model: 'claude-4-6-sonnet',
      effort: 'high',
    })
    assert.equal(quoteArea.classList.contains('hidden'), true, 'quote chip should clear after sending')

    const assistantMsg = container.querySelector('.chat-message.assistant')
    const citation = assistantMsg.querySelector('[data-page-citation="5"]')
    assert.ok(citation, 'expected [E:ev_mask] to render as clickable [p.5] citation')
    await citation.click()
    assert.deepEqual(openedPages, [{ docId: 'doc_1', pageNum: 5 }])

    // Now test aborting in-flight stream via send/stop button
    textarea.value = 'Second question'
    const sendPromise = sendBtn.click()
    assert.equal(sendBtn.dataset.state, 'streaming')
    await sendBtn.click()
    assert.equal(sendBtn.dataset.state, 'idle')
    await sendPromise
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(toasts.some((item) => item.type === 'info'))

    releaseAbortableRead?.()
    pane.destroy()
  } finally {
    globalThis.fetch = origFetch
  }
})

test('quote close button clears quote and clear-history uses showCustomConfirm before DELETE', async () => {
  const { container } = createFakeDom()
  const confirmCalls = []
  let deleteCalls = 0
  let confirmResult = false
  const origFetch = globalThis.fetch

  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'DELETE') {
      deleteCalls += 1
      return { ok: true, status: 200, async json() { return { status: 'cleared', deleted: 2 } } }
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          doc_id: 'doc_9',
          messages: [
            { id: 1, role: 'user', content: 'Hi' },
            { id: 2, role: 'assistant', content: 'Hello' },
          ],
        }
      },
    }
  }

  try {
    const pane = createPaper2CodeChatPane(container, {
      mountModelPicker: () => ({ getValue: () => ({}), destroy() {} }),
      showCustomConfirm: async (msg) => {
        confirmCalls.push(msg)
        return confirmResult
      },
    })
    await pane.loadDocument('doc_9', { targetType: 'full_example', title: 'Full Example' })

    pane.setQuote({ label: 'Full Example', code: 'main()', lineStart: 1, lineEnd: 1 })
    assert.equal(container.querySelector('.chat-quote-area').classList.contains('hidden'), false)
    await container.querySelector('.chat-quote-close-btn').click()
    assert.equal(container.querySelector('.chat-quote-area').classList.contains('hidden'), true)

    const clearBtn = container.querySelector('.p2c-chat-clear-btn')
    await clearBtn.click()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(confirmCalls.length, 1)
    assert.equal(deleteCalls, 0)
    assert.equal(container.querySelectorAll('.chat-message').length, 2)

    confirmResult = true
    await clearBtn.click()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(confirmCalls.length, 2)
    assert.equal(deleteCalls, 1)
    assert.equal(container.querySelectorAll('.chat-message').length, 0)
    assert.ok(container.querySelector('.chat-empty-starter'))

    pane.destroy()
  } finally {
    globalThis.fetch = origFetch
  }
})

test('user messages, quotes, and errors never inject raw HTML (XSS safety)', async () => {
  const { container } = createFakeDom()
  const origFetch = globalThis.fetch
  let call = 0
  globalThis.fetch = async () => {
    call += 1
    if (call === 1) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            doc_id: 'doc_xss',
            messages: [
              {
                id: 1,
                role: 'user',
                content: '<img src=x onerror=alert(1)>',
                code_ref: {
                  concept_title: '<script>evil()</script>',
                  quoted_code: '<svg onload=alert(2)>',
                  line_start: 1,
                  line_end: 2,
                },
              },
            ],
          }
        },
      }
    }
    return {
      ok: false,
      status: 500,
      async json() {
        return { detail: '<img src=x onerror=alert(3)>' }
      },
    }
  }

  try {
    const pane = createPaper2CodeChatPane(container, {
      mountModelPicker: () => ({ getValue: () => ({}), destroy() {} }),
    })
    await pane.loadDocument('doc_xss', { targetType: 'concept', conceptId: 'c1', title: '<b>Safe</b>' })

    const userBubble = container.querySelector('.chat-message.user .message-bubble')
    assert.equal(userBubble.querySelectorAll('img').length, 0)
    assert.equal(userBubble.querySelectorAll('script').length, 0)
    assert.equal(userBubble.querySelectorAll('svg').length, 0)
    assert.match(userBubble.textContent, /<img src=x onerror=alert\(1\)>/)

    const textarea = container.querySelector('.chat-input-textarea')
    textarea.value = 'Trigger error'
    await container.querySelector('.chat-send-btn').click()
    await new Promise((r) => setTimeout(r, 10))

    const errBubble = container.querySelector('.chat-message.assistant .message-bubble')
    assert.ok(errBubble)
    assert.equal(errBubble.querySelectorAll('img').length, 0)
    assert.match(errBubble.textContent, /<img src=x onerror=alert\(3\)>/)

    pane.destroy()
  } finally {
    globalThis.fetch = origFetch
  }
})

test('renderCodeChatAnswerHtml decorates code blocks and links [E:ev_...] + citation_links', () => {
  const { doc } = createFakeDom()
  const origDoc = globalThis.document
  globalThis.document = doc
  try {
    const html = renderCodeChatAnswerHtml(
      'Scale by `sqrt(d_k)` [E:ev_a] and [p.4].\n\n```python\nx = q @ k.T\n```',
      {
        totalPages: 10,
        evidenceItems: [{ evidence_id: 'ev_a', page_num: 2, quote: 'q' }],
        sanitize: (value) => value,
        decorateCode: (value) => value.replace('<pre>', '<div class="chat-code-block"><pre>').replace('</pre>', '</pre></div>'),
      },
    )
    assert.match(html, /data-page-citation="2"/)
    assert.match(html, /data-evidence-id="ev_a"/)
    assert.match(html, /data-page-citation="4"/)
    assert.match(html, /class="chat-code-block"/)
  } finally {
    globalThis.document = origDoc
  }
})

test('switching documents aborts in-flight stream and prevents stale messages from leaking across docs', async () => {
  const { container } = createFakeDom()
  const abortedSignals = []
  const pane = createPaper2CodeChatPane(container, {
    mountModelPicker: () => ({ getValue: () => ({ provider: 'openai', model: 'gpt-6.2', effort: 'low' }), destroy() {} }),
    fetchHistory: async (docId) => ({
      doc_id: docId,
      messages: docId === 'doc_b' ? [{ id: 1, role: 'assistant', content: 'Doc B history' }] : [],
    }),
    streamChat: async (_docId, _payload, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        abortedSignals.push(true)
        const err = new Error('Aborted')
        err.name = 'AbortError'
        reject(err)
      }, { once: true })
    }),
  })

  await pane.loadDocument('doc_a', { targetType: 'concept', conceptId: 'c1', title: 'Doc A Concept' })
  const textarea = container.querySelector('.chat-input-textarea')
  textarea.value = 'Stream on Doc A'
  const sendPromise = container.querySelector('.chat-send-btn').click()

  await pane.loadDocument('doc_b', { targetType: 'concept', conceptId: 'c2', title: 'Doc B Concept' })
  await sendPromise
  await new Promise((r) => setTimeout(r, 10))

  assert.equal(abortedSignals.length, 1)
  assert.equal(container.querySelector('.chat-send-btn').dataset.state, 'idle')
  assert.equal(container.querySelectorAll('.chat-message').length, 1)
  assert.match(container.querySelector('.chat-message.assistant').textContent, /Doc B history/)
  pane.destroy()
})

test('starter chip, Enter submit vs Shift+Enter newline, and expand button work cleanly', async () => {
  const { container } = createFakeDom()
  const sentQuestions = []
  const pane = createPaper2CodeChatPane(container, {
    mountModelPicker: () => ({ getValue: () => ({ provider: 'openai', model: 'gpt-6.2', effort: 'low' }), destroy() {} }),
    fetchHistory: async () => ({ doc_id: 'doc_ui', messages: [] }),
    streamChat: async (_docId, payload, { onEvent }) => {
      sentQuestions.push(payload.question)
      onEvent({ type: 'answer', delta: 'Done.' })
      onEvent({ type: 'done', answer_message_id: 1 })
    },
  })

  await pane.loadDocument('doc_ui', { targetType: 'concept', conceptId: 'c1', title: 'Attention' })

  const expandBtn = container.querySelector('.chat-input-expand-btn')
  const inputBox = container.querySelector('.chat-input-box')
  const textarea = container.querySelector('.chat-input-textarea')
  assert.equal(expandBtn.getAttribute('aria-expanded'), 'false')
  await expandBtn.click()
  assert.equal(expandBtn.getAttribute('aria-expanded'), 'true')
  assert.equal(inputBox.classList.contains('expanded'), true)
  assert.equal(textarea.style.flex, 'none')
  assert.equal(textarea.style.height, 'clamp(180px, 40vh, 420px)')
  assert.equal(textarea.style.maxHeight, 'none')
  await expandBtn.click()
  assert.equal(expandBtn.getAttribute('aria-expanded'), 'false')
  assert.equal(inputBox.classList.contains('expanded'), false)
  assert.equal(textarea.style.flex, '')
  assert.equal(textarea.style.maxHeight, '')

  const chip = container.querySelector('.chat-starter-chip')
  await chip.click()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(sentQuestions.length, 1)

  textarea.value = 'Line 1'
  await textarea.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: true })
  assert.equal(sentQuestions.length, 1, 'Shift+Enter must not submit')

  await textarea.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(sentQuestions.length, 2)
  assert.equal(sentQuestions[1], 'Line 1')
  pane.destroy()
})

test('SSE event: error with unmapped code and chat_stream_failed renders localized or safe fallback without leaking Korean in en locale', async () => {
  const { container } = createFakeDom()
  const requests = []
  let call = 0
  const origFetch = globalThis.fetch

  globalThis.fetch = async (url, init = {}) => {
    call += 1
    if (call === 1) {
      return { ok: true, status: 200, async json() { return { doc_id: 'doc_err', messages: [] } } }
    }
    requests.push(JSON.parse(init.body).question)
    if (call === 2) {
      return makeSseResponse([
        'event: context\ndata: {"mode":"paper2code"}\n\n',
        'event: error\ndata: {"code":"unmapped_stream_error","message":"Provider timeout"}\n\n',
        'event: done\ndata: {"failed":true}\n\n',
      ])
    }
    if (call === 3) {
      return makeSseResponse([
        'event: error\ndata: {"code":"chat_stream_failed","message":"한국어 내부 오류"}\n\n',
        'event: done\ndata: {"failed":true}\n\n',
      ])
    }
    return makeSseResponse([
      'event: answer\ndata: {"delta":"Recovered."}\n\n',
      'event: done\ndata: {"answer_message_id":99}\n\n',
    ])
  }

  try {
    const pane = createPaper2CodeChatPane(container, {
      mountModelPicker: () => ({ getValue: () => ({ provider: 'openai', model: 'gpt-6.2', effort: 'low' }), destroy() {} }),
    })
    await pane.loadDocument('doc_err', { targetType: 'concept', conceptId: 'c1', title: 'Attention' })

    const textarea = container.querySelector('.chat-input-textarea')
    const sendBtn = container.querySelector('.chat-send-btn')

    textarea.value = 'First failing question'
    await sendBtn.click()
    await new Promise((r) => setTimeout(r, 10))

    const errTexts1 = container.querySelectorAll('.chat-error-text')
    assert.equal(errTexts1.length, 1)
    assert.match(errTexts1[0].textContent, /Provider timeout/)
    assert.ok(container.querySelector('.chat-retry-message-btn'))

    // Second error uses mapped chat_stream_failed with raw Korean message -> localized English without Korean leak
    textarea.value = 'Second failing question'
    await sendBtn.click()
    await new Promise((r) => setTimeout(r, 10))

    const errTexts2 = container.querySelectorAll('.chat-error-text')
    assert.equal(errTexts2.length, 2)
    assert.equal(/[가-힣]/.test(errTexts2[1].textContent), false)
    assert.match(errTexts2[1].textContent, /Failed to generate response/)

    // Clicking retry resends the failed question
    const retryBtns = container.querySelectorAll('.chat-retry-message-btn')
    await retryBtns[1].click()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(requests.length, 3)
    assert.equal(requests[2], 'Second failing question')

    pane.destroy()
  } finally {
    globalThis.fetch = origFetch
  }
})

test('late AbortError from stopped stream 1 never strips subsequent stream 2 typing indicator or loading state', async () => {
  const { container } = createFakeDom()
  let rejectStream1Later = null
  let resolveStream2 = null
  let streamCount = 0

  const pane = createPaper2CodeChatPane(container, {
    mountModelPicker: () => ({ getValue: () => ({ provider: 'openai', model: 'gpt-6.2', effort: 'low' }), destroy() {} }),
    fetchHistory: async () => ({ doc_id: 'doc_race', messages: [] }),
    streamChat: async (_docId, payload, { onEvent }) => {
      streamCount += 1
      if (streamCount === 1) {
        // Deliberately reject AFTER stop + stream 2 start
        return new Promise((_, reject) => {
          rejectStream1Later = () => {
            const err = new Error('Aborted')
            err.name = 'AbortError'
            reject(err)
          }
        })
      }
      return new Promise((resolve) => {
        resolveStream2 = () => {
          onEvent({ type: 'answer', delta: `Reply for ${payload.question}` })
          onEvent({ type: 'done', answer_message_id: 2 })
          resolve()
        }
      })
    },
  })

  await pane.loadDocument('doc_race', { targetType: 'concept', conceptId: 'c1', title: 'Attention' })

  const textarea = container.querySelector('.chat-input-textarea')
  const sendBtn = container.querySelector('.chat-send-btn')
  const loadingProgress = container.querySelector('.chat-loading-progress')

  // Start stream 1, then stop it
  textarea.value = 'First question'
  const p1 = sendBtn.click()
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(sendBtn.dataset.state, 'streaming')
  await sendBtn.click()
  assert.equal(sendBtn.dataset.state, 'idle')

  // Immediately start stream 2 BEFORE stream 1 promise rejects
  textarea.value = 'Second question'
  const p2 = sendBtn.click()
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(sendBtn.dataset.state, 'streaming')
  assert.ok(container.querySelector('.temp-typing'), 'stream 2 typing indicator must be visible')
  assert.equal(loadingProgress.classList.contains('active'), true)

  // Now stream 1's late AbortError rejects
  rejectStream1Later()
  await p1
  await new Promise((r) => setTimeout(r, 10))

  // Stream 2's active typing indicator & loading state must remain intact
  assert.ok(container.querySelector('.temp-typing'), 'late AbortError from stream 1 must not strip stream 2 typing indicator')
  assert.equal(loadingProgress.classList.contains('active'), true)
  assert.equal(sendBtn.dataset.state, 'streaming')
  assert.equal(container.querySelectorAll('.chat-error-text').length, 0)

  // Complete stream 2 cleanly
  resolveStream2()
  await p2
  await new Promise((r) => setTimeout(r, 10))

  assert.equal(container.querySelector('.loading-progress') ?? container.querySelector('.chat-loading-progress').classList.contains('active'), false)
  assert.equal(sendBtn.dataset.state, 'idle')
  assert.match(container.querySelector('.chat-message.assistant').textContent, /Reply for Second question/)

  pane.destroy()
})

test('renderCodeChatAnswerHtml never injects citation buttons inside <pre> or <code> blocks', () => {
  const md = [
    'See equation derivation [E:ev_2] and [p.2].',
    '',
    'Inline `arr[p.1]` and `[E:ev_1]` stay literal.',
    '',
    '```python',
    'val = table[p.1]',
    '# keep [E:ev_1] literal',
    '```',
  ].join('\n')

  const html = renderCodeChatAnswerHtml(md, {
    totalPages: 5,
    evidenceItems: [
      { evidence_id: 'ev_1', page_num: 1, quote: 'Page 1' },
      { evidence_id: 'ev_2', page_num: 2, quote: 'Page 2' },
    ],
    decorateCode: (h) => h,
    sanitize: (h) => h,
  })

  // Extract <pre>...</pre> and inline <code>...</code> blocks and confirm zero citation buttons inside them
  const preMatch = html.match(/<pre\b[^>]*>[\s\S]*?<\/pre>/i)
  assert.ok(preMatch, 'rendered HTML should include <pre> block')
  assert.equal(/chat-page-citation|<button\b/i.test(preMatch[0]), false, 'no <button> allowed inside <pre>')
  assert.match(preMatch[0], /table\[p\.1\]/)
  assert.match(preMatch[0], /\[E:ev_1\]/)

  const inlineCodeMatches = html.match(/<code>[\s\S]*?<\/code>/gi) || []
  assert.ok(inlineCodeMatches.length >= 2)
  for (const seg of inlineCodeMatches) {
    assert.equal(/chat-page-citation|<button\b/i.test(seg), false, 'no <button> allowed inside <code>')
  }
  assert.ok(inlineCodeMatches.some((s) => s.includes('arr[p.1]')))
  assert.ok(inlineCodeMatches.some((s) => s.includes('[E:ev_1]')))

  // Prose citations outside code blocks are still linked
  assert.match(html, /<button[^>]*data-page-citation="2"[^>]*data-evidence-id="ev_2"/)
  assert.match(html, /<button[^>]*data-page-citation="2"[^>]*>\[p\.2\]<\/button>/)
})
