import { setStatusState } from './statusState.js'

const EXPLAINABLE_LABEL_RE = /^(Figure|Table|Equation)\s+\S/

export function isUnnumberedEquationTarget(target) {
  if (!target || target.label !== 'Equation') return false
  const page = Number(target.page)
  const left = Number(target.left)
  const top = Number(target.top)
  const width = Number(target.width)
  const height = Number(target.height)
  return Number.isFinite(page) && page >= 1
    && Number.isFinite(left) && left >= 0 && left < 100
    && Number.isFinite(top) && top >= 0 && top < 100
    && Number.isFinite(width) && width >= 1 && width <= 100
    && Number.isFinite(height) && height >= 0.5 && height <= 50
}

export function isExplainableFigureTarget(target) {
  if (!target || typeof target.label !== 'string') return false
  return EXPLAINABLE_LABEL_RE.test(target.label.trim()) || isUnnumberedEquationTarget(target)
}

export function figureTargetKey(target) {
  if (isUnnumberedEquationTarget(target)) {
    return `Equation@${target.page}:${Math.round(Number(target.left) * 2)}:${Math.round(Number(target.top) * 2)}:${Math.round(Number(target.width) * 2)}:${Math.round(Number(target.height) * 2)}`
  }
  return `${target.label}#${target.page}`
}

export function createFigureExplanationController({ fetchResult, explain, onChange }) {
  let generation = 0
  let timer = null
  let autoDeadline = 0
  let remainingDelay = 0
  let items = []
  let context = null
  let autoReady = false
  let autoRunning = false
  const current = token => token === generation
  const emit = () => onChange(items.map(item => ({ ...item })))

  async function runItem(item, force = false) {
    const token = generation
    const requestedContext = context
    if (!item || item.state === 'loading' || item.state === 'checking') return
    item.state = 'loading'
    item.errorCode = null
    emit()
    try {
      const result = await explain(requestedContext, item.target, force)
      if (!current(token)) return
      item.result = result
      item.state = result?.status || 'complete'
      item.errorCode = null
    } catch (err) {
      if (!current(token)) return
      item.state = 'error'
      item.errorCode = err?.code || null
    }
    if (current(token)) emit()
  }

  async function pump(token) {
    if (!current(token) || !autoReady || autoRunning) return
    autoRunning = true
    try {
      while (current(token)) {
        const next = items.find(entry => entry.state === 'not_analyzed')
        if (!next) break
        await runItem(next, false)
      }
    } finally {
      if (current(token)) autoRunning = false
    }
  }

  function scheduleAuto(token, delay) {
    clearTimeout(timer)
    timer = null
    if (delay <= 0) {
      remainingDelay = 0
      autoDeadline = 0
      autoReady = true
      void pump(token)
      return
    }
    remainingDelay = delay
    autoDeadline = Date.now() + delay
    timer = setTimeout(() => {
      timer = null
      remainingDelay = 0
      autoDeadline = 0
      if (!current(token)) return
      autoReady = true
      void pump(token)
    }, delay)
  }

  function pauseAuto() {
    if (timer) {
      remainingDelay = Math.max(0, autoDeadline - Date.now())
      clearTimeout(timer)
      timer = null
      autoDeadline = 0
    } else if (autoReady) {
      remainingDelay = 0
    }
    autoReady = false
  }

  function resumeAuto(minDelay = 0) {
    if (!items.length || autoReady || timer) return
    const wait = Math.max(remainingDelay, Math.max(0, Number(minDelay) || 0))
    scheduleAuto(generation, wait)
  }

  function close() {
    generation++
    clearTimeout(timer)
    timer = null
    autoDeadline = 0
    remainingDelay = 0
    items = []
    autoReady = false
    autoRunning = false
  }

  function open(nextContext, targets, { delay = 500 } = {}) {
    close()
    context = nextContext
    const seenKeys = new Set()
    const eligible = (targets || []).filter(target => {
      if (!isExplainableFigureTarget(target)) return false
      const key = figureTargetKey(target)
      if (seenKeys.has(key)) return false
      seenKeys.add(key)
      return true
    })
    items = eligible.map(target => ({
      key: figureTargetKey(target),
      label: target.label,
      page: target.page,
      target,
      state: 'checking',
      result: null,
      errorCode: null,
    }))
    const token = generation
    emit()
    if (!items.length) return

    scheduleAuto(token, delay)

    for (const item of items) {
      Promise.resolve()
        .then(() => fetchResult(nextContext, item.target))
        .then(result => {
          if (!current(token)) return
          if (result && result.status === 'complete') {
            item.result = result
            item.state = 'complete'
            item.errorCode = null
          } else {
            item.result = null
            item.state = 'not_analyzed'
            item.errorCode = null
          }
        })
        .catch(() => {
          if (!current(token)) return
          item.result = null
          item.state = 'not_analyzed'
        })
        .finally(() => {
          if (!current(token)) return
          emit()
          void pump(token)
        })
    }
  }

  function run(key, force) {
    const item = items.find(entry => entry.key === key)
    if (!item) return Promise.resolve()
    const shouldForce = force !== undefined ? Boolean(force) : Boolean(item.result)
    return runItem(item, shouldForce)
  }

  return { open, close, pauseAuto, resumeAuto, run }
}

function createMathNode(formula, display) {
  const trimmed = String(formula || '').trim()
  const encoded = encodeURIComponent(trimmed)
  const katex = globalThis.window?.katex
  if (katex && typeof katex.renderToString === 'function') {
    try {
      const html = katex.renderToString(trimmed, {
        displayMode: display,
        throwOnError: false,
        output: 'htmlAndMathml',
      })
      const wrap = document.createElement(display ? 'div' : 'span')
      wrap.className = display ? 'katex-display-wrap' : 'katex-inline-wrap'
      wrap.dataset.formula = encoded
      wrap.dataset.display = String(display)
      wrap.innerHTML = html
      return wrap
    } catch {
      const errEl = document.createElement('code')
      errEl.className = 'math-error'
      errEl.dataset.formula = encoded
      errEl.dataset.display = String(display)
      errEl.textContent = trimmed
      return errEl
    }
  }
  const pending = document.createElement('code')
  pending.className = 'math-pending'
  pending.dataset.formula = encoded
  pending.dataset.display = String(display)
  pending.textContent = display ? `$$${trimmed}$$` : `$${trimmed}$`
  return pending
}

const INLINE_TOKEN_RE = /(\*\*(?:(?!\*\*)[^\n])+?\*\*|`[^`\n]+?`|\$\$[^$\n]+?\$\$|\\\[[^\n]+?\\\]|(?<!\\)(?<!\$)\$(?!\s)[^$\n]+?(?<!\s)\$(?!\$)|\\\([^\n]+?\\\))/g

function appendInlineFormatting(parent, text) {
  const parts = String(text || '').split(INLINE_TOKEN_RE)
  for (const part of parts) {
    if (!part) continue
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      const strong = document.createElement('strong')
      const inner = part.slice(2, -2)
      if (/[$`]|\\[\[(]/.test(inner)) {
        appendInlineFormatting(strong, inner)
      } else {
        strong.textContent = inner
      }
      parent.append(strong)
    } else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      const code = document.createElement('code')
      code.textContent = part.slice(1, -1)
      parent.append(code)
    } else if (part.startsWith('$$') && part.endsWith('$$') && part.length > 4) {
      parent.append(createMathNode(part.slice(2, -2), true))
    } else if (part.startsWith('\\[') && part.endsWith('\\]') && part.length > 4) {
      parent.append(createMathNode(part.slice(2, -2), true))
    } else if (part.startsWith('$') && part.endsWith('$') && part.length > 2) {
      parent.append(createMathNode(part.slice(1, -1), false))
    } else if (part.startsWith('\\(') && part.endsWith('\\)') && part.length > 4) {
      parent.append(createMathNode(part.slice(2, -2), false))
    } else {
      parent.append(document.createTextNode(part))
    }
  }
}

function renderExplanationBody(body, text) {
  // Collapse multi-line display math blocks onto single lines so line splitting preserves them.
  const normalized = String(text || '')
    .replace(/\$\$([\s\S]*?)\$\$/g, (_, f) => `\n$$${f.replace(/\r?\n/g, ' ').trim()}$$\n`)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, f) => `\n\\[${f.replace(/\r?\n/g, ' ').trim()}\\]\n`)
  const lines = normalized
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  let listEl = null
  for (const line of lines) {
    const bulletMatch = line.match(/^(?:[-*•])\s+(.+)$/)
    if (bulletMatch) {
      if (!listEl) {
        listEl = document.createElement('ul')
        listEl.className = 'figure-preview-ai-list'
        body.append(listEl)
      }
      const li = document.createElement('li')
      appendInlineFormatting(li, bulletMatch[1])
      listEl.append(li)
    } else if (
      (line.startsWith('$$') && line.endsWith('$$') && line.length > 4)
      || (line.startsWith('\\[') && line.endsWith('\\]') && line.length > 4)
    ) {
      listEl = null
      body.append(createMathNode(line.slice(2, -2), true))
    } else {
      listEl = null
      const p = document.createElement('p')
      appendInlineFormatting(p, line)
      body.append(p)
    }
  }
}

function errorMessageForCode(code, t) {
  if (code === 'vision_unsupported') return t('viewer:figureExplanation.visionUnsupported')
  if (code === 'external_processing_blocked') return t('viewer:figureExplanation.localOnlyBlocked')
  if (code === 'lab_cli_image_unsupported') return t('viewer:figureExplanation.labCliUnsupported')
  return t('viewer:figureExplanation.error')
}

const NON_RETRYABLE_CODES = new Set(['external_processing_blocked', 'lab_cli_image_unsupported'])

export function renderFigureExplanations(rootEl, items, { t, run, reposition }) {
  if (!rootEl) return
  const slots = [...rootEl.querySelectorAll('.figure-preview-ai-slot')]
  let changed = false

  for (const item of items) {
    const matchedSlots = slots.filter(node => node.getAttribute('data-figure-key') === item.key)
    for (const slot of matchedSlots) {
      let section = slot.querySelector('.figure-preview-ai')
      if (!section) {
        section = document.createElement('section')
        section.className = 'figure-preview-ai'

        const header = document.createElement('div')
        header.className = 'figure-preview-ai-header'
        const title = document.createElement('span')
        title.className = 'figure-preview-ai-title'
        title.textContent = t('viewer:figureExplanation.title')
        const action = document.createElement('button')
        action.type = 'button'
        action.className = 'figure-preview-ai-action'
        action.addEventListener('click', event => {
          event.preventDefault()
          event.stopPropagation()
          void run(item.key)
        })
        header.append(title, action)

        const body = document.createElement('div')
        body.className = 'figure-preview-ai-body'
        body.setAttribute('aria-live', 'polite')

        section.append(header, body)
        slot.append(section)
      }

      const action = section.querySelector('.figure-preview-ai-action')
      const body = section.querySelector('.figure-preview-ai-body')
      const busy = item.state === 'checking' || item.state === 'loading' || item.state === 'not_analyzed'
      const hideAction = item.state === 'error' && NON_RETRYABLE_CODES.has(item.errorCode)
      action.hidden = hideAction
      action.disabled = busy
      action.textContent = item.state === 'error'
        ? t('viewer:figureExplanation.retry')
        : t('viewer:figureExplanation.regenerate')

      const signature = JSON.stringify([item.state, item.errorCode, item.result?.explanation || ''])
      if (section.dataset.signature === signature) continue
      section.dataset.signature = signature
      changed = true

      body.replaceChildren()
      if (item.state === 'checking') {
        const status = document.createElement('p')
        status.className = 'figure-preview-ai-status'
        setStatusState(status, t('viewer:figureExplanation.checking'), 'loading')
        body.append(status)
      } else if (item.state === 'loading' || item.state === 'not_analyzed') {
        const status = document.createElement('p')
        status.className = 'figure-preview-ai-status'
        setStatusState(status, t('viewer:figureExplanation.loading'), 'loading')
        body.append(status)
      } else if (item.state === 'error') {
        const status = document.createElement('p')
        status.className = 'figure-preview-ai-status'
        setStatusState(status, errorMessageForCode(item.errorCode, t), 'error')
        body.append(status)
      } else if (item.result?.explanation) {
        renderExplanationBody(body, item.result.explanation)
      }
    }
  }

  if (changed && typeof reposition === 'function') reposition()
}
