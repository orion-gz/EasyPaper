import { setStatusState } from './statusState.js'
import { icon } from './icons.js'
import { applyLanguageAttributes } from './i18n.js'

const EXPLAINABLE_LABEL_RE = /^(Figure|Table|Equation)\s+\S/
const DIRECT_FIGURE_TABLE_LABEL_RE = /^(Figure|Table)\s+\S/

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
    && Number.isFinite(height) && height >= 0.5 && height <= 100
}

export function isExplainableFigureTarget(target) {
  if (!target || typeof target.label !== 'string') return false
  return EXPLAINABLE_LABEL_RE.test(target.label.trim()) || isUnnumberedEquationTarget(target)
}

export function collectDirectFigureTargets(documentImages, pageNum) {
  const results = []
  const seen = new Set()
  for (const img of (documentImages || [])) {
    if (!img || img.page !== pageNum) continue
    if (typeof img.label !== 'string' || !DIRECT_FIGURE_TABLE_LABEL_RE.test(img.label.trim())) continue
    const left = Number(img.left)
    const top = Number(img.top)
    const width = Number(img.width)
    const height = Number(img.height)
    if (
      !Number.isFinite(left) || left < 0 || left >= 100
      || !Number.isFinite(top) || top < 0 || top >= 100
      || !Number.isFinite(width) || width < 1 || width > 100
      || !Number.isFinite(height) || height < 0.5 || height > 100
    ) continue
    const key = figureTargetKey(img)
    if (seen.has(key)) continue
    seen.add(key)
    results.push({ ...img })
  }
  return results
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
  let isCacheOnly = false
  let isManualOnly = false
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
    if (!current(token) || !autoReady || autoRunning || isCacheOnly || isManualOnly) return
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
    if (!items.length || autoReady || timer || isCacheOnly || isManualOnly) return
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
    isCacheOnly = false
    isManualOnly = false
  }

  function open(nextContext, targets, { delay = 500, cacheOnly = false, manual = false } = {}) {
    close()
    context = nextContext
    isManualOnly = Boolean(manual)
    isCacheOnly = !isManualOnly && Boolean(cacheOnly)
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
      state: isManualOnly ? 'not_analyzed' : 'checking',
      cacheOnly: isCacheOnly,
      manualOnly: isManualOnly,
      result: null,
      errorCode: null,
    }))
    const token = generation
    emit()
    if (!items.length || isManualOnly) return

    if (!isCacheOnly) scheduleAuto(token, delay)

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

const DISPLAY_ONLY_ENV_RE = /\\begin\{(equation\*?|align\*?|gather\*?|eqnarray\*?|multline\*?)\}/
const BARE_LATEX_CMD_RE = /\\(?:frac|dfrac|tfrac|sqrt|sum|prod|int|iint|iiint|oint|lim|limsup|liminf|log|ln|exp|sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|arg|argmax|argmin|min|max|sup|inf|det|dim|ker|deg|gcd|Pr|mathbf|mathcal|mathbb|mathrm|mathit|mathsf|mathtt|mathfrak|mathscr|boldsymbol|bm|text|textrm|textbf|textit|operatorname|hat|widehat|tilde|widetilde|bar|overline|underline|vec|dot|ddot|left|right|big|Big|bigg|Bigg|cdot|cdots|ldots|vdots|ddots|times|div|pm|mp|circ|bullet|star|oplus|otimes|odot|leq|le|geq|ge|neq|ne|approx|equiv|sim|simeq|cong|propto|ll|gg|in|notin|ni|subset|subseteq|supset|supseteq|cup|cap|setminus|emptyset|varnothing|forall|exists|neg|lnot|land|lor|implies|iff|nabla|partial|infty|top|bot|perp|parallel|angle|triangle|to|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|mapsto|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega)\b/
const BARE_LATEX_ENV_RE = /\\begin\{(equation\*?|align\*?|aligned|gather\*?|gathered|multline\*?|eqnarray\*?|split|cases|dcases|rcases|pmatrix|bmatrix|vmatrix|matrix|array)\}([\s\S]*?)\\end\{\1\}/g

function normalizeLatexForKatex(formula) {
  return String(formula || '')
    .trim()
    .replace(/\\begin\{eqnarray\*?\}/g, '\\begin{aligned}')
    .replace(/\\end\{eqnarray\*?\}/g, '\\end{aligned}')
    .replace(/\\begin\{multline\*?\}/g, '\\begin{gathered}')
    .replace(/\\end\{multline\*?\}/g, '\\end{gathered}')
}

function isBareLatexMathCommand(text) {
  if (!text || /[\r\n]/.test(text) || /:\/\/|^[A-Za-z]:\\/.test(text)) return false
  return BARE_LATEX_CMD_RE.test(text)
}

function createMathNode(formula, display) {
  const normalized = normalizeLatexForKatex(formula)
  const useDisplay = Boolean(display) || DISPLAY_ONLY_ENV_RE.test(String(formula || ''))
  const encoded = encodeURIComponent(normalized)
  const katex = globalThis.window?.katex
  if (katex && typeof katex.renderToString === 'function') {
    try {
      const html = katex.renderToString(normalized, {
        displayMode: useDisplay,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        output: 'htmlAndMathml',
      })
      const wrap = document.createElement(useDisplay ? 'div' : 'span')
      wrap.className = useDisplay ? 'katex-display-wrap' : 'katex-inline-wrap'
      wrap.dataset.formula = encoded
      wrap.dataset.display = String(useDisplay)
      wrap.innerHTML = html
      return wrap
    } catch {
      const errEl = document.createElement('code')
      errEl.className = 'math-error'
      errEl.dataset.formula = encoded
      errEl.dataset.display = String(useDisplay)
      errEl.textContent = normalized
      return errEl
    }
  }
  const pending = document.createElement('code')
  pending.className = 'math-pending'
  pending.dataset.formula = encoded
  pending.dataset.display = String(useDisplay)
  pending.textContent = useDisplay ? `$$${normalized}$$` : `$${normalized}$`
  return pending
}

function stripOuterMathDelimiters(text) {
  const trimmed = String(text || '').trim()
  if ((trimmed.startsWith('$$') && trimmed.endsWith('$$')) || (trimmed.startsWith('\\[') && trimmed.endsWith('\\]'))) {
    return trimmed.slice(2, -2).trim()
  }
  return trimmed
}

function extractMathAndCode(raw) {
  let source = String(raw || '')
  let prefix = '\uE020EQTOK'
  while (source.includes(prefix)) prefix += 'X'
  const tokens = []
  const pushMath = (formula, display) => {
    const trimmed = String(formula || '').trim()
    if (!trimmed) return ''
    const isDisplay = Boolean(display) || DISPLAY_ONLY_ENV_RE.test(trimmed)
    const id = tokens.push({ kind: 'math', formula: trimmed, display: isDisplay }) - 1
    return `${prefix}${isDisplay ? 'D' : 'I'}${id}\uE021`
  }
  const pushCode = text => {
    const id = tokens.push({ kind: 'code', text: String(text || '') }) - 1
    return `${prefix}C${id}\uE021`
  }

  // 1. Fenced math code blocks (```latex / ```tex / ```math) -> display math
  source = source.replace(/```(?:latex|tex|math)[ \t]*\r?\n([\s\S]*?)```/gi, (_, body) => {
    const formula = stripOuterMathDelimiters(body)
    return formula ? `\n${pushMath(formula, true)}\n` : ''
  })

  // 2. Other fenced code blocks -> protect as code
  source = source.replace(/```[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)```/g, (_, body) => pushCode(body.trim()))

  // 3. Inline backtick spans: unwrap backtick-wrapped LaTeX, protect genuine code spans
  source = source.replace(/`([^`\n]+?)`/g, (_, inner) => {
    const trimmed = inner.trim()
    if (trimmed.length > 4 && ((trimmed.startsWith('$$') && trimmed.endsWith('$$')) || (trimmed.startsWith('\\[') && trimmed.endsWith('\\]')))) {
      return pushMath(trimmed.slice(2, -2), true)
    }
    if (trimmed.length > 4 && trimmed.startsWith('\\(') && trimmed.endsWith('\\)')) {
      return pushMath(trimmed.slice(2, -2), false)
    }
    if (trimmed.length > 2 && trimmed.startsWith('$') && trimmed.endsWith('$') && !trimmed.startsWith('$$') && !/(?<!\\)\$/.test(trimmed.slice(1, -1))) {
      return pushMath(trimmed.slice(1, -1), false)
    }
    if (isBareLatexMathCommand(trimmed)) {
      return pushMath(trimmed, false)
    }
    return pushCode(inner)
  })

  // 4. Display math: $$...$$ and \[...\] (preserving internal newlines/comments)
  source = source.replace(/\$\$([\s\S]+?)\$\$/g, (match, formula) => (formula.trim() ? pushMath(formula, true) : match))
  source = source.replace(/\\{1,2}\[([\s\S]+?)\\{1,2}\]/g, (match, formula) => (formula.trim() ? pushMath(formula, true) : match))

  // 5. Bare LaTeX display environments without outer delimiters
  source = source.replace(BARE_LATEX_ENV_RE, match => pushMath(match, true))

  // 6. Inline math: \(...\) (including multi-line wraps)
  source = source.replace(/\\{1,2}\(([\s\S]+?)\\{1,2}\)/g, (match, formula) => (formula.trim() ? pushMath(formula, false) : match))

  // 7. Inline math: $...$ (supports space padding, escaped \$, and guards currency like "$10 and $20")
  source = source.replace(/(?<!\\)(?<!\$)\$((?:\\\$|[^$\n])+?)(?<!\\)\$(?!\$)/g, (match, formula, offset, full) => {
    const trimmed = formula.trim()
    if (!trimmed) return match
    const afterChar = full[offset + match.length] || ''
    if (/^\d/.test(trimmed) && /^\d/.test(afterChar)) return match
    return pushMath(trimmed, false)
  })

  return { source, prefix, tokens }
}

function appendInlineTokens(parent, text, prefix, tokens) {
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const inlineRe = new RegExp(
    `(\\*\\*(?:(?!\\*\\*)[^\\n])+?\\*\\*|(?<!\\*)\\*(?!\\s|\\*)(?:(?!\\*)[^\\n])+?(?<!\\s|\\*)\\*(?!\\*)|${escapedPrefix}[DIC]\\d+\uE021)`,
    'g',
  )
  const unescaped = String(text || '').replace(/\\+\*\*/g, '**').replace(/\\\$/g, '$')
  const parts = unescaped.split(inlineRe)
  for (const part of parts) {
    if (!part) continue
    if (part.startsWith(prefix) && part.endsWith('\uE021')) {
      const id = Number(part.slice(prefix.length + 1, -1))
      const tok = tokens[id]
      if (!tok) continue
      if (tok.kind === 'code') {
        const code = document.createElement('code')
        code.textContent = tok.text
        parent.append(code)
      } else {
        parent.append(createMathNode(tok.formula, tok.display))
      }
    } else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      const strong = document.createElement('strong')
      const inner = part.slice(2, -2)
      if (inner.includes(prefix) || /\*/.test(inner)) {
        appendInlineTokens(strong, inner, prefix, tokens)
      } else {
        strong.textContent = inner
      }
      parent.append(strong)
    } else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      const em = document.createElement('em')
      const inner = part.slice(1, -1)
      if (inner.includes(prefix)) {
        appendInlineTokens(em, inner, prefix, tokens)
      } else {
        em.textContent = inner
      }
      parent.append(em)
    } else {
      parent.append(document.createTextNode(part))
    }
  }
}

export function renderFormattedInline(parent, text) {
  if (!parent) return
  parent.replaceChildren()
  const { source, prefix, tokens } = extractMathAndCode(text)
  appendInlineTokens(parent, source, prefix, tokens)
}

function renderExplanationBody(body, text) {
  const { source, prefix, tokens } = extractMathAndCode(text)
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const displayTokRe = new RegExp(`(${escapedPrefix}D\\d+\uE021)`, 'g')
  const lines = source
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
      appendInlineTokens(li, bulletMatch[1], prefix, tokens)
      listEl.append(li)
    } else {
      listEl = null
      const cleanedLine = line.replace(/^#{1,4}\s+/, '')
      const segments = cleanedLine.split(displayTokRe)
      for (const segment of segments) {
        const trimmed = segment.trim()
        if (!trimmed) continue
        if (trimmed.startsWith(`${prefix}D`) && trimmed.endsWith('\uE021')) {
          const id = Number(trimmed.slice(prefix.length + 1, -1))
          const tok = tokens[id]
          if (tok) body.append(createMathNode(tok.formula, true))
        } else {
          const p = document.createElement('p')
          appendInlineTokens(p, trimmed, prefix, tokens)
          body.append(p)
        }
      }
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

export function renderFigureExplanations(rootEl, items, { t, run, reposition, targetLang = null }) {
  if (!rootEl) return
  const slots = [...rootEl.querySelectorAll('.figure-preview-ai-slot')]
  let changed = false

  for (const item of items) {
    const matchedSlots = slots.filter(node => node.getAttribute('data-figure-key') === item.key)
    for (const slot of matchedSlots) {
      if (item.cacheOnly && item.state === 'checking') {
        const existingSection = slot.querySelector('.figure-preview-ai')
        if (existingSection) {
          existingSection.remove()
          changed = true
        }
        const existingBar = slot.querySelector('.figure-preview-ai-trigger-bar')
        if (existingBar) {
          existingBar.remove()
          changed = true
        }
        continue
      }
      if ((item.cacheOnly || item.manualOnly) && item.state === 'not_analyzed') {
        const existingSection = slot.querySelector('.figure-preview-ai')
        if (existingSection) {
          existingSection.remove()
          changed = true
        }
        if (!slot.querySelector('.figure-preview-ai-trigger-bar')) {
          const bar = document.createElement('div')
          bar.className = 'figure-preview-ai-trigger-bar'
          const trigger = document.createElement('button')
          trigger.type = 'button'
          trigger.className = 'figure-preview-ai-trigger'
          const displayLabel = isUnnumberedEquationTarget(item.target)
            ? t('viewer:figureExplanation.equationLabel')
            : item.label
          const ariaLabel = t('viewer:figureExplanation.explainTargetAria', { label: displayLabel })
          trigger.setAttribute('aria-label', ariaLabel)
          trigger.title = ariaLabel
          const iconWrap = document.createElement('span')
          iconWrap.className = 'figure-preview-ai-icon'
          iconWrap.setAttribute('aria-hidden', 'true')
          iconWrap.innerHTML = icon('messageSquare', 12)
          const labelSpan = document.createElement('span')
          labelSpan.textContent = t('viewer:figureExplanation.explainManualBtn')
          trigger.append(iconWrap, labelSpan)
          trigger.addEventListener('click', event => {
            event.preventDefault()
            event.stopPropagation()
            void run(item.key, false)
          })
          bar.append(trigger)
          slot.append(bar)
          changed = true
        }
        continue
      }
      const existingBar = slot.querySelector('.figure-preview-ai-trigger-bar')
      if (existingBar) {
        existingBar.remove()
        changed = true
      }
      let section = slot.querySelector('.figure-preview-ai')
      if (!section) {
        section = document.createElement('section')
        section.className = 'figure-preview-ai'

        const header = document.createElement('div')
        header.className = 'figure-preview-ai-header'
        const titleWrap = document.createElement('div')
        titleWrap.className = 'figure-preview-ai-heading'
        const iconWrap = document.createElement('span')
        iconWrap.className = 'figure-preview-ai-icon'
        iconWrap.setAttribute('aria-hidden', 'true')
        iconWrap.innerHTML = icon('messageSquare', 12)
        const title = document.createElement('span')
        title.className = 'figure-preview-ai-title'
        title.textContent = t('viewer:figureExplanation.title')
        titleWrap.append(iconWrap, title)
        const action = document.createElement('button')
        action.type = 'button'
        action.className = 'figure-preview-ai-action'
        action.addEventListener('click', event => {
          event.preventDefault()
          event.stopPropagation()
          void run(item.key)
        })
        header.append(titleWrap, action)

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

      const signature = JSON.stringify([
        item.state,
        item.errorCode,
        item.result?.explanation || '',
        Boolean(globalThis.window?.katex),
        targetLang || '',
      ])
      if (section.dataset.signature === signature) continue
      section.dataset.signature = signature
      changed = true

      body.replaceChildren()
      if (item.state === 'checking') {
        applyLanguageAttributes(body, null)
        const status = document.createElement('p')
        status.className = 'figure-preview-ai-status'
        setStatusState(status, t('viewer:figureExplanation.checking'), 'loading')
        body.append(status)
      } else if (item.state === 'loading' || item.state === 'not_analyzed') {
        applyLanguageAttributes(body, null)
        const status = document.createElement('p')
        status.className = 'figure-preview-ai-status'
        setStatusState(status, t('viewer:figureExplanation.loading'), 'loading')
        body.append(status)
      } else if (item.state === 'error') {
        applyLanguageAttributes(body, null)
        const status = document.createElement('p')
        status.className = 'figure-preview-ai-status'
        setStatusState(status, errorMessageForCode(item.errorCode, t), 'error')
        body.append(status)
      } else if (item.result?.explanation) {
        applyLanguageAttributes(body, item.result?.target_lang || targetLang)
        renderExplanationBody(body, item.result.explanation)
      }
    }
  }

  if (changed && typeof reposition === 'function') reposition()
}
