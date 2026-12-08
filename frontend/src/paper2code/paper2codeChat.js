/**
 * Reused AI Assistant pane controller for Paper2Code.
 *
 * Mirrors EasyPaper's `.chat-sidebar` DOM hierarchy and `ProviderModelPicker`
 * while grounding every turn on both the paper (`[E:ev_...]` / `[p.N]` citations)
 * and the active code / edits / line comments stored in `paper2code_chats`.
 *
 * Zero top-level DOM or CSS side effects so pure helpers and controller tests
 * run directly under Node (`node --test`).
 */

import {
  fetchCodeChatHistoryAPI,
  clearCodeChatHistoryAPI,
  streamCodeChatAPI,
} from './paper2codeApi.js'
import {
  formatMarkdownLatexHtml,
  applyKatexToElement,
  linkPageCitations,
} from '../textFormat.js'
import {
  decorateCodeBlocks,
  installCodeCopy,
  chatMessageText,
} from '../chatCodeBlocks.js'
import { icon } from '../icons.js'
import { t, errorMessage, getLocale } from '../i18n.js'

function getStarterPrompts() {
  return [
    {
      key: 'paper2code:chat.starterVariables',
      text: t('paper2code:chat.starterVariables') || "Explain how the variables in this code map to the paper's equations.",
    },
    {
      key: 'paper2code:chat.starterVerification',
      text: t('paper2code:chat.starterVerification') || 'What do the differences noted in verification mean?',
    },
    {
      key: 'paper2code:chat.starterEdits',
      text: t('paper2code:chat.starterEdits') || "Check whether my edited code still matches the paper's intent.",
    },
  ]
}

const SEND_ARROW_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>'
const STOP_SQUARE_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>'
const TYPING_SPINNER_SVG = '<svg class="typing-spinner" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>'

let instanceCounter = 0

function escapeAttr(str) {
  if (str === null || str === undefined) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function parsePositiveInt(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  const intVal = Math.trunc(num)
  return intVal >= 1 ? intVal : null
}

/**
 * Format a compact quote chip label for single-line or multi-line selections.
 */
export function formatQuoteChipLabel(label, lineStart, lineEnd) {
  const cleanLabel = String(label ?? '').trim()
  const start = parsePositiveInt(lineStart)
  if (!start) return cleanLabel
  const parsedEnd = parsePositiveInt(lineEnd)
  const end = parsedEnd && parsedEnd >= start ? parsedEnd : start
  const lineSpan = start === end ? `L${start}` : `L${start}\u2013L${end}`
  return cleanLabel ? `${cleanLabel} \u00B7 ${lineSpan}` : lineSpan
}

/**
 * Build the JSON payload expected by `POST /api/paper2code/{doc_id}/chat/stream`.
 */
export function buildCodeChatRequestPayload({
  question,
  targetType = 'concept',
  conceptId = null,
  quote = null,
  modelSelection = null,
  currentPage = null,
  verifyEvidence = false,
} = {}) {
  const normalizedTarget = targetType === 'full_example' ? 'full_example' : 'concept'
  const rawQuoteCode = quote?.code != null ? String(quote.code) : ''
  const hasQuote = rawQuoteCode.trim().length > 0
  const lineStart = hasQuote ? parsePositiveInt(quote?.lineStart ?? quote?.line_start) : null
  const rawEnd = hasQuote ? parsePositiveInt(quote?.lineEnd ?? quote?.line_end) : null
  const lineEnd = lineStart != null
    ? (rawEnd != null && rawEnd >= lineStart ? rawEnd : lineStart)
    : null

  const payload = {
    question: String(question ?? '').trim(),
    target_type: normalizedTarget,
    concept_id: normalizedTarget === 'concept' && conceptId ? String(conceptId) : null,
    quoted_code: hasQuote ? rawQuoteCode : null,
    quoted_line_start: lineStart,
    quoted_line_end: lineEnd,
    provider: modelSelection?.provider ? String(modelSelection.provider) : null,
    model: modelSelection?.model ? String(modelSelection.model) : null,
    effort: modelSelection?.effort != null && modelSelection.effort !== ''
      ? String(modelSelection.effort)
      : null,
  }

  const parsedPage = parsePositiveInt(currentPage)
  if (parsedPage) payload.current_page = parsedPage
  if (verifyEvidence === true) payload.verify_evidence = true
  return payload
}

function safeDecorateCodeBlocks(html, decorateFn = decorateCodeBlocks) {
  if (!html || typeof decorateFn !== 'function') return html || ''
  if (decorateFn !== decorateCodeBlocks) return decorateFn(html)
  const doc = globalThis.document
  if (!doc || typeof doc.createElement !== 'function') return html
  const probe = doc.createElement('template')
  if (!probe?.content || typeof probe.content.querySelectorAll !== 'function') return html
  return decorateFn(html)
}

function buildCitationButtonHtml(page, evidenceId = '') {
  const safePage = parsePositiveInt(page)
  if (!safePage) return ''
  const titleText = t('viewer:goToPage', { page: safePage }) || `Go to page ${safePage}`
  const safeId = evidenceId && /^[A-Za-z0-9_-]+$/.test(evidenceId) ? evidenceId : ''
  const idAttr = safeId ? ` data-evidence-id="${escapeAttr(safeId)}"` : ''
  return `<button type="button" class="chat-page-citation" data-page-citation="${safePage}"${idAttr} title="${escapeAttr(titleText)}">[p.${safePage}]</button>`
}

/**
 * Safely render Paper2Code assistant Markdown + LaTeX + clickable paper evidence citations.
 */
export function renderCodeChatAnswerHtml(
  text,
  {
    totalPages = null,
    verification = null,
    evidenceItems = [],
    formatMarkdown = formatMarkdownLatexHtml,
    decorateCode = decorateCodeBlocks,
    sanitize,
  } = {},
) {
  if (!text) return ''

  let source = String(text)
  let marker = 'EASYPAPERP2CCITATION'
  while (source.includes(marker)) marker += 'X'

  const byId = new Map(
    (Array.isArray(evidenceItems) ? evidenceItems : [])
      .filter((item) => item && item.evidence_id)
      .map((item) => [item.evidence_id, item]),
  )
  const linkedCitations = []

  if (verification?.citation_links && typeof verification.citation_links === 'object') {
    const chars = Array.from(source)
    for (const [offset, id] of Object.entries(verification.citation_links)) {
      const start = Number(offset)
      if (!Number.isInteger(start) || start < 0 || start >= chars.length) continue
      const match = chars.slice(start, start + 24).join('').match(/^\[p\.(\d+)\]/)
      if (!match || !/^[A-Za-z0-9_-]+$/.test(id)) continue
      const page = parsePositiveInt(match[1])
      if (!page) continue
      const index = linkedCitations.push({ page, id, raw: match[0] }) - 1
      chars[start] = `${marker}${index}END`
      chars.fill('', start + 1, start + match[0].length)
    }
    source = chars.join('')
  }

  source = source.replace(/\[E:([A-Za-z0-9_-]+)\]/g, (full, id) => {
    const item = byId.get(id)
    const page = parsePositiveInt(item?.page_num)
    if (!page) return full
    const index = linkedCitations.push({ page, id, raw: full }) - 1
    return `${marker}${index}END`
  })

  source = source.replace(/\[[sS]\d+\]/g, '')

  const formatOptions = sanitize ? { sanitize } : undefined
  let html = formatMarkdown(source, formatOptions)

  const maxEvidencePage = (Array.isArray(evidenceItems) ? evidenceItems : []).reduce(
    (max, item) => Math.max(max, parsePositiveInt(item?.page_num) || 0),
    0,
  )
  const effectiveMaxPage = Math.max(parsePositiveInt(totalPages) || 0, maxEvidencePage)
  const markerRe = linkedCitations.length > 0 ? new RegExp(`${marker}(\\d+)END`, 'g') : null

  if (effectiveMaxPage >= 1 || markerRe) {
    html = html
      .split(/(<pre\b[^>]*>[\s\S]*?<\/pre>|<code\b[^>]*>[\s\S]*?<\/code>)/gi)
      .map((segment, index) => {
        if (!segment) return segment
        if (index % 2 === 1) {
          if (!markerRe) return segment
          return segment.replace(markerRe, (_, indexStr) => linkedCitations[Number(indexStr)]?.raw ?? '')
        }
        let updated = effectiveMaxPage >= 1 ? linkPageCitations(segment, effectiveMaxPage) : segment
        if (markerRe) {
          updated = updated.replace(markerRe, (_, indexStr) => {
            const entry = linkedCitations[Number(indexStr)]
            if (!entry) return ''
            return buildCitationButtonHtml(entry.page, entry.id)
          })
        }
        return updated
      })
      .join('')
  }

  return safeDecorateCodeBlocks(html, decorateCode)
}

function attachEvidenceToBubble(bubble, evidenceItems = [], doc) {
  if (!bubble || !Array.isArray(evidenceItems) || !evidenceItems.length || !doc?.createElement) return
  const byId = new Map(evidenceItems.map((item) => [item.evidence_id, item]))
  const byPage = new Map()
  for (const item of evidenceItems) {
    const page = parsePositiveInt(item?.page_num)
    if (!page) continue
    if (!byPage.has(page)) byPage.set(page, [])
    byPage.get(page).push(item)
  }
  const buttons = [...bubble.querySelectorAll('[data-page-citation]')]
  const hasExplicitLinks = buttons.some((btn) => Boolean(btn.dataset?.evidenceId))
  for (const button of buttons) {
    const page = parsePositiveInt(button.dataset?.pageCitation)
    const candidates = page ? byPage.get(page) : null
    const item = button.dataset?.evidenceId
      ? byId.get(button.dataset.evidenceId)
      : (!hasExplicitLinks && candidates?.length === 1 ? candidates[0] : null)
    if (!item) continue
    button.dataset.evidenceId = item.evidence_id
    button.dataset.evidenceQuote = item.quote || ''
    button.dataset.evidenceOccurrence = String(item.occurrence || 1)
    button.querySelectorAll('.chat-evidence-card').forEach((old) => old.remove())
    const card = doc.createElement('span')
    card.className = 'chat-evidence-card'
    const heading = doc.createElement('strong')
    heading.textContent = item.section || t('chat:evidence.source') || 'Document evidence'
    const quote = doc.createElement('span')
    quote.textContent = String(item.quote || '').slice(0, 360)
    card.append(heading, quote)
    if (item.translation_quote) {
      const translationHeading = doc.createElement('strong')
      translationHeading.className = 'chat-evidence-translation-heading'
      translationHeading.textContent = t('chat:evidence.translation') || 'Translation evidence'
      const translation = doc.createElement('span')
      translation.textContent = String(item.translation_quote).slice(0, 360)
      card.append(translationHeading, translation)
    }
    button.append(card)
  }
}

function renderVerificationBadge(messageElement, verification, doc) {
  if (!messageElement || !verification || !doc?.createElement) return
  messageElement.querySelectorAll('.chat-verification-badge').forEach((el) => el.remove())
  const hasRisk = Array.isArray(verification.risks) && verification.risks.length > 0
  const linked = [...messageElement.querySelectorAll('.chat-page-citation')].some(
    (el) => Boolean(el.dataset?.evidenceQuote),
  )
  if (!hasRisk && !linked) return
  const badge = doc.createElement('div')
  badge.className = `chat-verification-badge ${hasRisk ? 'risk' : 'verified'}`
  badge.textContent = hasRisk
    ? (t('chat:evidence.risk', { count: verification.risks.length }) || `${verification.risks.length} evidence risk signals`)
    : (t('chat:evidence.verified') || 'Source citation linked')
  messageElement.append(badge)
}

function normalizeQuoteDisplay(source) {
  if (!source) return null
  const rawCode = source.quoted_code ?? source.code ?? ''
  if (!String(rawCode).trim()) return null
  const label = source.concept_title ?? source.label ?? ''
  const lineStart = source.line_start ?? source.lineStart ?? null
  const lineEnd = source.line_end ?? source.lineEnd ?? lineStart
  return {
    header: formatQuoteChipLabel(label, lineStart, lineEnd),
    code: String(rawCode),
  }
}

function copyTextToClipboard(text, doc) {
  if (typeof globalThis.navigator?.clipboard?.writeText === 'function') {
    return globalThis.navigator.clipboard.writeText(text)
  }
  if (doc?.createElement && doc?.body?.appendChild && typeof doc.execCommand === 'function') {
    const el = doc.createElement('textarea')
    el.value = text
    el.style.position = 'fixed'
    doc.body.appendChild(el)
    el.select?.()
    try {
      const ok = doc.execCommand('copy')
      doc.body.removeChild(el)
      return ok ? Promise.resolve() : Promise.reject(new Error('Copy failed'))
    } catch (err) {
      doc.body.removeChild(el)
      return Promise.reject(err)
    }
  }
  return Promise.reject(new Error('Clipboard unavailable'))
}

function buildEvidenceVerificationPrompt(answer) {
  const prompt = t('chat:evidence.verifyPrompt') || 'Verify the evidence for the previous answer.'
  const target = t('chat:evidence.verifyTarget') || 'Answer to verify'
  return `${prompt}\n\n[${target}]:\n${answer}`
}

function resolveSafeErrorText(rawValue, fallbackText) {
  const text = typeof rawValue === 'string' ? rawValue.trim() : ''
  if (!text) return fallbackText
  if (getLocale() !== 'ko' && /[가-힣]/.test(text)) return fallbackText
  return text
}

function resolveStreamErrorMessage(event) {
  const defaultFallback = t('paper2code:chat.streamError') || 'Failed to generate response.'
  const safeEventFallback = resolveSafeErrorText(event?.fallback, '')
  const safeMessage = resolveSafeErrorText(event?.message, '')
  const fallbackText = safeEventFallback || safeMessage || defaultFallback
  if (event && typeof event === 'object') {
    const resolved = errorMessage({ ...event, fallback: fallbackText }, fallbackText)
    if (resolved) return resolved
  }
  return fallbackText
}

/**
 * Mount the Paper2Code AI Assistant pane inside `containerEl` using EasyPaper's
 * exact `.chat-sidebar` DOM hierarchy.
 */
export function createPaper2CodeChatPane(containerEl, host = {}) {
  if (!containerEl) {
    return {
      loadDocument: async () => {},
      setActiveContext: () => {},
      setQuote: () => {},
      clearQuote: () => {},
      destroy: () => {},
    }
  }

  const doc = containerEl.ownerDocument || globalThis.document
  const fetchHistory = host.fetchHistory || fetchCodeChatHistoryAPI
  const clearHistory = host.clearHistory || clearCodeChatHistoryAPI
  const streamChat = host.streamChat || streamCodeChatAPI
  const formatMarkdown = host.formatMarkdown || formatMarkdownLatexHtml
  const applyKatex = host.applyKatex || applyKatexToElement
  const decorateCode = host.decorateCode || decorateCodeBlocks
  const installCopy = host.installCopy || installCodeCopy
  const {
    mountModelPicker,
    openDocumentPage,
    showToast,
    showCustomConfirm,
    onClose,
    initialProvider,
    initialModel,
    initialEffort,
    sanitize,
  } = host

  instanceCounter += 1
  const inputId = `p2c-chat-input-${instanceCounter}`

  const el = (tag, className = '') => {
    const node = doc.createElement(tag)
    if (className) node.className = className
    return node
  }

  // Build exact `.chat-sidebar` DOM hierarchy
  const sidebarEl = el('aside', 'chat-sidebar p2c-chat-sidebar')
  sidebarEl.dataset.i18nAriaLabel = 'paper2code:chat.panelAria'
  sidebarEl.setAttribute('aria-label', t('paper2code:chat.panelAria') || 'Paper2Code AI assistant')

  // Header
  const headerEl = el('div', 'chat-header')
  Object.assign(headerEl.style, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
  })
  const titleAreaEl = el('div', 'chat-title-area')
  Object.assign(titleAreaEl.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
  })
  const headerIconEl = el('span', 'chat-header-icon')
  headerIconEl.setAttribute('aria-hidden', 'true')
  headerIconEl.innerHTML = icon('messageCircle', 15)
  const titleEl = el('span', 'chat-title')
  titleEl.dataset.i18n = 'paper2code:chat.title'
  titleEl.textContent = t('paper2code:chat.title') || 'AI Assistant · Paper2Code'
  titleAreaEl.append(headerIconEl, titleEl)

  const headerActionsEl = el('div', 'p2c-chat-header-actions')
  Object.assign(headerActionsEl.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
  })

  const clearBtnEl = el('button', 'chat-close-btn p2c-chat-clear-btn')
  clearBtnEl.type = 'button'
  clearBtnEl.disabled = true
  clearBtnEl.dataset.i18nTitle = 'paper2code:chat.clearHistory'
  clearBtnEl.dataset.i18nAriaLabel = 'paper2code:chat.clearHistory'
  const clearLabel = t('paper2code:chat.clearHistory') || 'Clear chat history'
  clearBtnEl.title = clearLabel
  clearBtnEl.setAttribute('aria-label', clearLabel)
  clearBtnEl.innerHTML = icon('trash2', 14)

  const closeBtnEl = el('button', 'chat-close-btn p2c-chat-close-btn')
  closeBtnEl.type = 'button'
  closeBtnEl.dataset.i18nTitle = 'viewer:figurePreview.close'
  closeBtnEl.dataset.i18nAriaLabel = 'viewer:figurePreview.close'
  const closeLabel = t('viewer:figurePreview.close') || 'Close'
  closeBtnEl.title = closeLabel
  closeBtnEl.setAttribute('aria-label', closeLabel)
  closeBtnEl.innerHTML = icon('x', 15)

  headerActionsEl.append(clearBtnEl, closeBtnEl)
  headerEl.append(titleAreaEl, headerActionsEl)

  // Loading progress bar
  const loadingProgressEl = el('div', 'chat-loading-progress')
  const loadingProgressBarEl = el('div', 'chat-loading-progress-bar')
  loadingProgressEl.append(loadingProgressBarEl)

  // Messages container
  const messagesEl = el('div', 'chat-messages')

  // Input area
  const inputAreaEl = el('div', 'chat-input-area')
  const scopeEl = el('div', 'reader-chat-scope')

  const inputBoxEl = el('div', 'chat-input-box')
  inputBoxEl.dataset.slot = 'prompt-input'

  // Quote attachment chip
  const quoteAreaEl = el('div', 'chat-quote-area hidden')
  quoteAreaEl.dataset.slot = 'prompt-input-attachment'
  const quoteIconEl = el('span', 'chat-quote-icon')
  quoteIconEl.setAttribute('aria-hidden', 'true')
  quoteIconEl.innerHTML = icon('code', 13)
  const quoteTextEl = el('div', 'chat-quote-text')
  const quoteCloseBtnEl = el('button', 'chat-quote-close-btn')
  quoteCloseBtnEl.type = 'button'
  quoteCloseBtnEl.dataset.i18nTitle = 'chat:composer.removeQuote'
  quoteCloseBtnEl.dataset.i18nAriaLabel = 'chat:composer.removeQuote'
  const removeQuoteLabel = t('chat:composer.removeQuote') || 'Remove quoted context'
  quoteCloseBtnEl.title = removeQuoteLabel
  quoteCloseBtnEl.setAttribute('aria-label', removeQuoteLabel)
  quoteCloseBtnEl.innerHTML = icon('x', 12)
  quoteAreaEl.append(quoteIconEl, quoteTextEl, quoteCloseBtnEl)

  // Textarea
  const textareaEl = el('textarea', 'chat-input-textarea')
  textareaEl.id = inputId
  textareaEl.rows = 1
  textareaEl.dataset.slot = 'prompt-input-textarea'
  textareaEl.dataset.i18nPlaceholder = 'paper2code:chat.placeholder'
  textareaEl.placeholder = t('paper2code:chat.placeholder') || 'Ask about this code and paper…'

  // Footer
  const footerEl = el('div', 'chat-input-footer')
  footerEl.dataset.slot = 'prompt-input-toolbar'
  const pickerHostEl = el('div', 'p2c-chat-picker-host')
  const actionsEl = el('div', 'chat-input-actions')

  const expandBtnEl = el('button', 'chat-input-expand-btn')
  expandBtnEl.type = 'button'
  expandBtnEl.dataset.i18nTitle = 'common:chatInput.expand'
  expandBtnEl.dataset.i18nAriaLabel = 'common:chatInput.expand'
  const expandLabel = t('common:chatInput.expand') || 'Expand input'
  expandBtnEl.title = expandLabel
  expandBtnEl.setAttribute('aria-label', expandLabel)
  expandBtnEl.setAttribute('aria-controls', inputId)
  expandBtnEl.setAttribute('aria-expanded', 'false')
  expandBtnEl.innerHTML = icon('expand', 14)

  const sendBtnEl = el('button', 'chat-send-btn')
  sendBtnEl.type = 'button'
  sendBtnEl.dataset.slot = 'prompt-input-submit'
  sendBtnEl.dataset.state = 'idle'
  sendBtnEl.dataset.i18nTitle = 'chat:composer.send'
  sendBtnEl.dataset.i18nAriaLabel = 'chat:composer.send'
  const sendLabel = t('chat:composer.send') || 'Send message'
  sendBtnEl.title = sendLabel
  sendBtnEl.setAttribute('aria-label', sendLabel)
  sendBtnEl.innerHTML = SEND_ARROW_SVG

  actionsEl.append(expandBtnEl, sendBtnEl)
  footerEl.append(pickerHostEl, actionsEl)
  inputBoxEl.append(quoteAreaEl, textareaEl, footerEl)
  inputAreaEl.append(scopeEl, inputBoxEl)
  sidebarEl.append(headerEl, loadingProgressEl, messagesEl, inputAreaEl)

  containerEl.replaceChildren(sidebarEl)

  // Controller state
  let destroyed = false
  let currentDocId = null
  let currentTotalPages = null
  let activeContext = { targetType: 'concept', conceptId: null, title: '' }
  let activeQuote = null
  let messages = []
  let loadSequence = 0
  let pendingHistoryPromise = null
  let activeAbortController = null
  let activeStreamRun = null
  let streamSeq = 0
  let isStreaming = false
  let latestPickerSelection = null
  const messageEvidenceByEl = new WeakMap()

  const modelPickerHandle = typeof mountModelPicker === 'function'
    ? mountModelPicker(pickerHostEl, {
      compact: true,
      enableApiEffort: true,
      initialProvider,
      initialModel,
      initialEffort,
      onChange: (provider, model, effort) => {
        latestPickerSelection = { provider, model, effort }
      },
    })
    : null

  installCopy?.(messagesEl)

  function updateClearButtonState() {
    clearBtnEl.disabled = !currentDocId || isStreaming || messages.length === 0
  }

  function setSendButtonState(streaming) {
    const labelKey = streaming ? 'chat:composer.stop' : 'chat:composer.send'
    const label = (streaming ? t('chat:composer.stop') : t('chat:composer.send'))
      || (streaming ? 'Stop generating' : 'Send message')
    sendBtnEl.dataset.state = streaming ? 'streaming' : 'idle'
    sendBtnEl.dataset.i18nTitle = labelKey
    sendBtnEl.dataset.i18nAriaLabel = labelKey
    sendBtnEl.title = label
    sendBtnEl.setAttribute('aria-label', label)
    sendBtnEl.innerHTML = streaming ? STOP_SQUARE_SVG : SEND_ARROW_SVG
  }

  function refreshScopeDisplay() {
    if (!currentDocId) {
      scopeEl.textContent = t('paper2code:chat.scopeNoDoc') || 'Select a paper to ask about code and paper'
      return
    }
    if (activeContext.targetType === 'full_example') {
      scopeEl.textContent = t('paper2code:chat.scopeFullExample') || 'Active context: Full Runnable Example'
      return
    }
    if (activeContext.title) {
      scopeEl.textContent = t('paper2code:chat.scopeConcept', { title: activeContext.title })
        || `Active context: ${activeContext.title}`
      return
    }
    scopeEl.textContent = t('paper2code:chat.scopeDefault') || 'Active context: Code + Paper'
  }

  function renderEmptyStarter() {
    const starterEl = el('div', 'chat-empty-starter')
    starterEl.dataset.chatStarter = ''

    const leadEl = el('p', 'chat-empty-lead')
    leadEl.dataset.i18n = 'paper2code:chat.starterLead'
    leadEl.textContent = t('paper2code:chat.starterLead')
      || 'Answers ground on both the paper and your live code, edits, and comments.'

    const labelEl = el('span', 'chat-empty-label')
    labelEl.dataset.i18n = 'chat:suggestions.label'
    labelEl.textContent = t('chat:suggestions.label') || 'Quick prompts'

    const chipsWrap = el('div', 'chat-starter-chips')
    for (const item of getStarterPrompts()) {
      const chipEl = el('button', 'chat-starter-chip')
      chipEl.type = 'button'
      chipEl.dataset.i18n = item.key
      chipEl.dataset.chatPrompt = item.text
      chipEl.textContent = item.text
      chipsWrap.append(chipEl)
    }

    starterEl.append(leadEl, labelEl, chipsWrap)
    messagesEl.replaceChildren(starterEl)
  }

  function removeStarter() {
    messagesEl.querySelectorAll('[data-chat-starter]').forEach((node) => node.remove())
  }

  function removeTypingIndicator() {
    messagesEl.querySelectorAll('.temp-typing').forEach((node) => node.remove())
    loadingProgressEl.classList.remove('active')
  }

  function appendTypingIndicator() {
    removeStarter()
    removeTypingIndicator()
    const msgEl = el('div', 'chat-message assistant temp-typing')
    const bubbleEl = el('div', 'message-bubble')
    const typingContainer = el('div', 'typing-container')
    typingContainer.setAttribute('role', 'status')
    typingContainer.setAttribute('aria-live', 'polite')
    typingContainer.innerHTML = TYPING_SPINNER_SVG
    const typingText = el('span', 'typing-text')
    typingText.dataset.i18n = 'paper2code:chat.thinking'
    typingText.textContent = t('paper2code:chat.thinking') || 'AI is analyzing code and paper…'
    typingContainer.append(typingText)
    bubbleEl.append(typingContainer)
    msgEl.append(bubbleEl)
    messagesEl.append(msgEl)
    loadingProgressEl.classList.add('active')
    messagesEl.scrollTop = messagesEl.scrollHeight
    return msgEl
  }

  function appendActionButtons(msgEl, role, content, bubbleEl) {
    if (!content) return
    msgEl.querySelectorAll('.message-actions').forEach((old) => old.remove())

    const actionsWrap = el('div', 'message-actions')
    Object.assign(actionsWrap.style, {
      display: 'flex',
      gap: '8px',
      marginTop: '4px',
      alignSelf: role === 'user' ? 'flex-end' : 'flex-start',
    })

    const copyBtn = el('button', 'msg-action-btn')
    copyBtn.type = 'button'
    Object.assign(copyBtn.style, {
      background: 'none',
      border: 'none',
      color: 'var(--text-muted)',
      fontSize: '11px',
      cursor: 'pointer',
    })
    const copyLabel = t('paper2code:chat.copy') || 'Copy'
    copyBtn.title = copyLabel
    copyBtn.innerHTML = icon('clipboard', 12, 'style="vertical-align:-2px;margin-right:3px"')
    const copyTextSpan = el('span')
    copyTextSpan.dataset.i18n = 'paper2code:chat.copy'
    copyTextSpan.textContent = copyLabel
    copyBtn.append(copyTextSpan)
    copyBtn.addEventListener('click', () => {
      let plain = content
      if (role === 'assistant' && bubbleEl) {
        plain = typeof bubbleEl.cloneNode === 'function' ? chatMessageText(bubbleEl) : (bubbleEl.textContent || content)
      }
      copyTextToClipboard(plain, doc).then(
        () => showToast?.(t('paper2code:chat.copied') || 'Copied to clipboard.', 'success'),
        () => showToast?.(t('paper2code:chat.copyFailed') || 'Failed to copy text.', 'error'),
      )
    })
    actionsWrap.append(copyBtn)

    if (role === 'assistant') {
      const verifyBtn = el('button', 'msg-action-btn')
      verifyBtn.type = 'button'
      Object.assign(verifyBtn.style, {
        background: 'none',
        border: 'none',
        color: 'var(--text-muted)',
        fontSize: '11px',
        cursor: 'pointer',
      })
      const verifyLabel = t('chat:evidence.verifyAction') || 'Verify evidence'
      verifyBtn.title = verifyLabel
      verifyBtn.innerHTML = icon('checkCircle', 12, 'style="vertical-align:-2px;margin-right:3px"')
      const verifyTextSpan = el('span')
      verifyTextSpan.dataset.i18n = 'chat:evidence.verifyAction'
      verifyTextSpan.textContent = verifyLabel
      verifyBtn.append(verifyTextSpan)
      verifyBtn.addEventListener('click', () => {
        if (isStreaming || !currentDocId) return
        void sendMessage(buildEvidenceVerificationPrompt(content), { verifyEvidence: true })
      })
      actionsWrap.append(verifyBtn)
    }

    msgEl.append(actionsWrap)
  }

  function renderUserMessage(questionText, quoteOrRef = null) {
    removeStarter()
    const msgEl = el('div', 'chat-message user')
    const bubbleEl = el('div', 'message-bubble')
    const quoteInfo = normalizeQuoteDisplay(quoteOrRef)
    if (quoteInfo) {
      const quoteBox = el('div', 'message-quote')
      const symbolEl = el('span', 'quote-symbol')
      symbolEl.textContent = '\u275D'
      const bodyEl = el('span', 'quote-body')
      if (quoteInfo.header) {
        const metaEl = el('span', 'p2c-msg-quote-meta')
        metaEl.textContent = quoteInfo.header
        bodyEl.append(metaEl)
      }
      const codeEl = el('code', 'p2c-msg-quote-code')
      codeEl.textContent = quoteInfo.code
      bodyEl.append(codeEl)
      quoteBox.append(symbolEl, bodyEl)

      const textEl = el('div', 'message-text')
      textEl.textContent = questionText
      bubbleEl.append(quoteBox, textEl)
    } else {
      bubbleEl.textContent = questionText
    }
    msgEl.append(bubbleEl)
    appendActionButtons(msgEl, 'user', questionText, bubbleEl)
    messagesEl.append(msgEl)
    messagesEl.scrollTop = messagesEl.scrollHeight
    return msgEl
  }

  function createAssistantMessage() {
    removeStarter()
    const msgEl = el('div', 'chat-message assistant')
    const bubbleEl = el('div', 'message-bubble')
    msgEl.append(bubbleEl)
    messagesEl.append(msgEl)
    messagesEl.scrollTop = messagesEl.scrollHeight
    return { msgEl, bubbleEl }
  }

  function renderAssistantBubble(msgEl, bubbleEl, content, { verification = null, evidenceItems = [], finalize = false } = {}) {
    const html = renderCodeChatAnswerHtml(content, {
      totalPages: currentTotalPages,
      verification,
      evidenceItems,
      formatMarkdown,
      decorateCode,
      sanitize,
    })
    bubbleEl.innerHTML = html
    if (evidenceItems.length > 0) {
      messageEvidenceByEl.set(msgEl, evidenceItems)
    }
    attachEvidenceToBubble(bubbleEl, evidenceItems, doc)
    if (typeof globalThis.window !== 'undefined') {
      applyKatex?.(bubbleEl)
    }
    if (finalize) {
      renderVerificationBadge(msgEl, verification, doc)
      appendActionButtons(msgEl, 'assistant', content, bubbleEl)
    }
    messagesEl.scrollTop = messagesEl.scrollHeight
  }

  function appendErrorNode(targetEl, errMsg, retryQuestion) {
    const errWrap = el('span', 'chat-error-text')
    errWrap.innerHTML = icon('alertTriangle', 13, 'style="vertical-align:-2px;margin-right:3px"')
    const errTextNode = el('span')
    errTextNode.textContent = errMsg
    errWrap.append(errTextNode)

    const retryBtn = el('button', 'chat-retry-message-btn')
    retryBtn.type = 'button'
    retryBtn.dataset.i18n = 'chat:retrySameQuestion'
    retryBtn.textContent = t('chat:retrySameQuestion') || 'Send same question again'
    retryBtn.addEventListener('click', () => {
      if (isStreaming || !currentDocId) return
      void sendMessage(retryQuestion)
    })

    targetEl.append(errWrap, retryBtn)
  }

  function stopStreaming({ notify = false } = {}) {
    if (!activeStreamRun && !activeAbortController) return
    const run = activeStreamRun
    if (run) {
      run.abortedByUser = Boolean(notify)
      run.abortedByNav = !notify
    }
    const ctrl = activeAbortController
    activeAbortController = null
    activeStreamRun = null
    isStreaming = false
    removeTypingIndicator()
    textareaEl.disabled = false
    setSendButtonState(false)
    updateClearButtonState()
    ctrl?.abort()
    if (notify) {
      showToast?.(t('paper2code:chat.stopped') || 'Response generation stopped.', 'info')
      textareaEl.focus?.()
    }
  }

  function clearQuote() {
    activeQuote = null
    quoteTextEl.textContent = ''
    quoteTextEl.title = ''
    quoteAreaEl.classList.add('hidden')
  }

  function setQuote({ label = '', code = '', lineStart = null, lineEnd = null } = {}) {
    if (destroyed) return
    const rawCode = String(code ?? '')
    if (!rawCode.trim()) {
      clearQuote()
      return
    }
    const parsedStart = parsePositiveInt(lineStart)
    const parsedEnd = parsePositiveInt(lineEnd)
    const normalizedEnd = parsedStart != null
      ? (parsedEnd != null && parsedEnd >= parsedStart ? parsedEnd : parsedStart)
      : null
    activeQuote = {
      label: String(label ?? ''),
      code: rawCode,
      lineStart: parsedStart,
      lineEnd: normalizedEnd,
    }
    const chipLabel = formatQuoteChipLabel(activeQuote.label, activeQuote.lineStart, activeQuote.lineEnd)
      || rawCode.trim().split('\n')[0].slice(0, 80)
    quoteTextEl.textContent = chipLabel
    quoteTextEl.title = rawCode.trim().slice(0, 400)
    quoteAreaEl.classList.remove('hidden')
    textareaEl.focus?.()
  }

  function setActiveContext({ targetType = 'concept', conceptId = null, title = '', totalPages } = {}) {
    if (destroyed) return
    const normalizedTarget = targetType === 'full_example' ? 'full_example' : 'concept'
    activeContext = {
      targetType: normalizedTarget,
      conceptId: normalizedTarget === 'concept' && conceptId ? String(conceptId) : null,
      title: title != null ? String(title) : '',
    }
    if (parsePositiveInt(totalPages)) {
      currentTotalPages = parsePositiveInt(totalPages)
    }
    refreshScopeDisplay()
  }

  async function loadDocument(docId, { targetType = 'concept', conceptId = null, title = '', totalPages = null } = {}) {
    if (destroyed) return
    const normalizedDocId = docId ? String(docId) : null
    const prevDocId = currentDocId
    stopStreaming({ notify: false })
    loadSequence += 1
    const mySeq = loadSequence

    currentDocId = normalizedDocId
    currentTotalPages = parsePositiveInt(totalPages)
    setActiveContext({ targetType, conceptId, title, totalPages })
    if (prevDocId !== currentDocId) {
      clearQuote()
    }

    if (!currentDocId) {
      messages = []
      pendingHistoryPromise = null
      renderEmptyStarter()
      updateClearButtonState()
      return
    }

    messages = []
    messagesEl.replaceChildren()
    updateClearButtonState()

    const fetchPromise = (async () => {
      try {
        const res = await fetchHistory(currentDocId)
        if (destroyed || mySeq !== loadSequence || currentDocId !== normalizedDocId) return
        const rows = Array.isArray(res?.messages)
          ? res.messages
          : (Array.isArray(res?.history) ? res.history : [])
        messages = rows.slice()
        if (rows.length === 0) {
          renderEmptyStarter()
        } else {
          messagesEl.replaceChildren()
          for (const row of rows) {
            if (row.role === 'user') {
              renderUserMessage(row.content || '', row.code_ref || null)
            } else {
              const verification = row.evidence_verification || row.verification || null
              const evidenceItems = Array.isArray(verification?.items)
                ? verification.items
                : (Array.isArray(row.evidence) ? row.evidence : [])
              const { msgEl, bubbleEl } = createAssistantMessage()
              renderAssistantBubble(msgEl, bubbleEl, row.content || '', {
                verification,
                evidenceItems,
                finalize: true,
              })
            }
          }
        }
      } catch (err) {
        if (destroyed || mySeq !== loadSequence || currentDocId !== normalizedDocId) return
        renderEmptyStarter()
        showToast?.(err?.message || t('paper2code:chat.historyLoadFailed') || 'Failed to load Paper2Code chat history.', 'error')
      } finally {
        if (pendingHistoryPromise === fetchPromise) {
          pendingHistoryPromise = null
        }
        if (!destroyed && mySeq === loadSequence) {
          updateClearButtonState()
        }
      }
    })()

    pendingHistoryPromise = fetchPromise
    await fetchPromise
  }

  async function sendMessage(overridePrompt = null, { verifyEvidence = false } = {}) {
    if (destroyed || isStreaming) return
    const targetDocId = currentDocId
    if (!targetDocId) return
    if (pendingHistoryPromise) {
      await pendingHistoryPromise
    }
    if (destroyed || isStreaming || currentDocId !== targetDocId) return

    const questionText = (overridePrompt != null ? String(overridePrompt) : textareaEl.value).trim()
    if (!questionText) return

    const quoteSnapshot = activeQuote ? { ...activeQuote } : null
    const contextSnapshot = { ...activeContext }
    const modelSelection = modelPickerHandle?.getValue?.() || latestPickerSelection || null
    const payload = buildCodeChatRequestPayload({
      question: questionText,
      targetType: contextSnapshot.targetType,
      conceptId: contextSnapshot.conceptId,
      quote: quoteSnapshot,
      modelSelection,
      verifyEvidence,
    })

    if (overridePrompt == null) {
      textareaEl.value = ''
      if (!inputBoxEl.classList.contains('expanded')) {
        textareaEl.style.height = 'auto'
      }
    }
    clearQuote()

    renderUserMessage(questionText, quoteSnapshot)
    messages.push({ role: 'user', content: questionText, code_ref: quoteSnapshot })
    appendTypingIndicator()

    isStreaming = true
    textareaEl.disabled = true
    setSendButtonState(true)
    updateClearButtonState()

    const abortController = new AbortController()
    const streamRun = { id: ++streamSeq, abortedByUser: false, abortedByNav: false }
    activeAbortController = abortController
    activeStreamRun = streamRun

    let accumulatedText = ''
    let replyMsgEl = null
    let replyBubble = null
    let responseEvidence = []
    let responseVerification = null
    let streamErrorText = null

    const isSuperseded = () => Boolean(activeStreamRun && activeStreamRun !== streamRun)

    try {
      await streamChat(targetDocId, payload, {
        signal: abortController.signal,
        onEvent: (event) => {
          if (destroyed || streamRun.abortedByNav || currentDocId !== targetDocId || isSuperseded()) return
          const eventType = event?.type
          if (eventType === 'context') {
            if (parsePositiveInt(event.total_pages)) {
              currentTotalPages = parsePositiveInt(event.total_pages)
            }
          } else if (eventType === 'answer') {
            const delta = event.delta ?? event.token ?? ''
            if (!delta) return
            accumulatedText += delta
            if (!replyBubble) {
              if (!accumulatedText.trim()) return
              removeTypingIndicator()
              const created = createAssistantMessage()
              replyMsgEl = created.msgEl
              replyBubble = created.bubbleEl
            }
            renderAssistantBubble(replyMsgEl, replyBubble, accumulatedText, {
              verification: responseVerification,
              evidenceItems: responseEvidence,
              finalize: false,
            })
          } else if (eventType === 'evidence') {
            responseEvidence = Array.isArray(event.items) ? event.items : []
          } else if (eventType === 'verification') {
            responseVerification = event
          } else if (eventType === 'error') {
            streamErrorText = resolveStreamErrorMessage(event)
          }
        },
      })

      if (destroyed || streamRun.abortedByNav || currentDocId !== targetDocId || isSuperseded()) return

      removeTypingIndicator()

      if (streamErrorText) {
        if (!replyBubble) {
          const created = createAssistantMessage()
          replyMsgEl = created.msgEl
          replyBubble = created.bubbleEl
        }
        appendErrorNode(replyBubble, streamErrorText, questionText)
      } else if (replyBubble && replyMsgEl) {
        renderAssistantBubble(replyMsgEl, replyBubble, accumulatedText, {
          verification: responseVerification,
          evidenceItems: responseEvidence,
          finalize: true,
        })
        messages.push({
          role: 'assistant',
          content: accumulatedText,
          evidence_verification: responseVerification
            ? { ...responseVerification, items: responseEvidence }
            : (responseEvidence.length ? { items: responseEvidence } : null),
        })
      }
    } catch (err) {
      if (destroyed || streamRun.abortedByNav || currentDocId !== targetDocId || isSuperseded()) return
      removeTypingIndicator()

      if (err?.name === 'AbortError' || streamRun.abortedByUser) {
        if (replyBubble && replyMsgEl && accumulatedText) {
          renderAssistantBubble(replyMsgEl, replyBubble, accumulatedText, {
            verification: responseVerification,
            evidenceItems: responseEvidence,
            finalize: true,
          })
          messages.push({ role: 'assistant', content: accumulatedText })
        }
        updateClearButtonState()
      } else {
        const defaultFallback = t('paper2code:chat.streamError') || 'Failed to generate response.'
        const msg = streamErrorText || resolveSafeErrorText(err?.message, defaultFallback)
        if (!replyBubble) {
          const created = createAssistantMessage()
          replyMsgEl = created.msgEl
          replyBubble = created.bubbleEl
        }
        appendErrorNode(replyBubble, msg, questionText)
      }
    } finally {
      if (activeStreamRun === streamRun) {
        activeAbortController = null
        activeStreamRun = null
        isStreaming = false
        if (!destroyed) {
          textareaEl.disabled = false
          setSendButtonState(false)
          updateClearButtonState()
          textareaEl.focus?.()
        }
      }
    }
  }

  async function handleClearHistory() {
    if (destroyed || isStreaming || !currentDocId || messages.length === 0) return
    const targetDocId = currentDocId
    const confirmMsg = t('paper2code:chat.clearConfirmMessage')
      || 'Delete all Paper2Code AI chat messages for this paper? This action cannot be undone.'
    const confirmTitle = t('paper2code:chat.clearConfirmTitle') || 'Clear Paper2Code chat'
    const confirmLabel = t('paper2code:chat.clearConfirmAction') || 'Delete'
    const cancelLabel = t('paper2code:chat.clearCancelAction') || 'Cancel'

    let confirmed = true
    if (typeof showCustomConfirm === 'function') {
      confirmed = await showCustomConfirm(confirmMsg, {
        title: confirmTitle,
        confirmText: confirmLabel,
        cancelText: cancelLabel,
        danger: true,
      })
    } else if (typeof globalThis.window?.confirm === 'function') {
      confirmed = globalThis.window.confirm(confirmMsg)
    } else if (typeof globalThis.confirm === 'function') {
      confirmed = globalThis.confirm(confirmMsg)
    }

    if (!confirmed || destroyed || currentDocId !== targetDocId) return

    try {
      await clearHistory(targetDocId)
      if (destroyed || currentDocId !== targetDocId) return
      messages = []
      renderEmptyStarter()
      updateClearButtonState()
      showToast?.(t('paper2code:chat.cleared') || 'Paper2Code chat history cleared.', 'success')
    } catch (err) {
      if (destroyed) return
      showToast?.(err?.message || t('paper2code:chat.clearFailed') || 'Failed to clear chat history.', 'error')
    }
  }

  // Event wiring
  messagesEl.addEventListener('click', (event) => {
    const starterBtn = event.target?.closest?.('[data-chat-prompt]')
    if (starterBtn && !isStreaming && currentDocId) {
      const promptText = starterBtn.textContent || starterBtn.dataset?.chatPrompt || ''
      if (promptText.trim()) {
        void sendMessage(promptText)
      }
      return
    }

    const citationBtn = event.target?.closest?.('[data-page-citation]')
    if (!citationBtn || !currentDocId) return
    let page = parsePositiveInt(citationBtn.dataset?.pageCitation)
    if (!page && citationBtn.dataset?.evidenceId) {
      const msgEl = citationBtn.closest?.('.chat-message')
      const items = msgEl ? messageEvidenceByEl.get(msgEl) : null
      const matched = items?.find((item) => item.evidence_id === citationBtn.dataset.evidenceId)
      page = parsePositiveInt(matched?.page_num)
    }
    if (page) {
      openDocumentPage?.(currentDocId, page)
    }
  })

  sendBtnEl.addEventListener('click', () => {
    if (isStreaming) {
      stopStreaming({ notify: true })
    } else {
      void sendMessage()
    }
  })

  quoteCloseBtnEl.addEventListener('click', () => {
    clearQuote()
  })

  clearBtnEl.addEventListener('click', () => {
    void handleClearHistory()
  })

  closeBtnEl.addEventListener('click', () => {
    onClose?.()
  })

  expandBtnEl.addEventListener('click', () => {
    const expanded = inputBoxEl.classList.toggle('expanded')
    const key = expanded ? 'common:chatInput.collapse' : 'common:chatInput.expand'
    const label = (expanded ? t('common:chatInput.collapse') : t('common:chatInput.expand'))
      || (expanded ? 'Collapse input' : 'Expand input')
    expandBtnEl.dataset.i18nTitle = key
    expandBtnEl.dataset.i18nAriaLabel = key
    expandBtnEl.title = label
    expandBtnEl.setAttribute('aria-label', label)
    expandBtnEl.setAttribute('aria-expanded', String(expanded))
    expandBtnEl.innerHTML = icon(expanded ? 'shrink' : 'expand', 14)

    if (expanded) {
      textareaEl.style.flex = 'none'
      textareaEl.style.height = 'clamp(180px, 40vh, 420px)'
      textareaEl.style.maxHeight = 'none'
    } else {
      textareaEl.style.flex = ''
      textareaEl.style.maxHeight = ''
      textareaEl.style.height = 'auto'
      if (textareaEl.scrollHeight) {
        textareaEl.style.height = `${textareaEl.scrollHeight}px`
      }
    }
    textareaEl.focus?.()
  })

  textareaEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault?.()
      void sendMessage()
    }
  })

  textareaEl.addEventListener('input', () => {
    if (inputBoxEl.classList.contains('expanded')) return
    textareaEl.style.height = 'auto'
    if (textareaEl.scrollHeight) {
      textareaEl.style.height = `${textareaEl.scrollHeight}px`
    }
  })

  const onLocaleChanged = () => {
    if (destroyed) return
    refreshScopeDisplay()
    setSendButtonState(isStreaming)
  }
  if (typeof doc?.addEventListener === 'function') {
    doc.addEventListener('easypaper:locale-changed', onLocaleChanged)
  }

  refreshScopeDisplay()
  renderEmptyStarter()

  return {
    loadDocument,
    setActiveContext,
    setQuote,
    clearQuote,
    destroy() {
      if (destroyed) return
      stopStreaming({ notify: false })
      destroyed = true
      loadSequence += 1
      pendingHistoryPromise = null
      if (typeof doc?.removeEventListener === 'function') {
        doc.removeEventListener('easypaper:locale-changed', onLocaleChanged)
      }
      modelPickerHandle?.destroy?.()
      containerEl.replaceChildren()
    },
  }
}
