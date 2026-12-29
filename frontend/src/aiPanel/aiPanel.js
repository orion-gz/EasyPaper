// One AI panel for every tab. It lives in the shell, follows the focused tab (or split
// pane), and shows conversations bound to that tab's target. Each target kind plugs in
// through an adapter (see documentAdapter.js).
import { applyLanguageAttributes, loadFeatureNamespaces, t } from '../i18n.js'
import { icon } from '../icons.js'
import { deleteConversationAPI, fetchSkillsAPI, getConversationMessagesAPI, listConversationsAPI, undoMemoryNote } from '../api.js'
import { applyKatexToElement } from '../textFormat.js'
import { mountChatQuestionNav } from '../chatQuestionNav.js'
import { chatMessageText } from '../chatCodeBlocks.js'
import { copyActionIconHtml, copyTextWithFeedback } from '../citationCopy.js'
import { mountOrUpdateA2uiHost, createA2uiBuildingIndicator, cleanupA2uiSurfaces } from '../a2ui/a2uiRenderer.js'
import { getModeSetting } from '../modeSettings.js'
import { chatErrorCard } from './errorCard.js'
import { createPanelState, createPanelVisibilityController } from './panelState.js'
import {
  attachEvidenceToBubble, bindEvidenceCardPositioning, buildQuotedImagePayload, buildQuotedTextPayload, escapeHtml, extractSelectionText, formatChatHtml,
  formatReasoningDuration, formatReasoningHtml, formatUserChatHtml, parseQuotedTextChatPayload, renderMemorySources, renderVerificationBadge,
} from './chatFormat.js'
import {
  DEFAULT_SKILLS, availableSkillsForTarget, buildSandboxBridgeContext, extractInlineSlashSkillTrigger, listSlashCommands, resolveSubmissionSkills,
} from './skillComposer.js'
import '../styles/ai-panel.css'

// What a question carries besides its text. Answering it again sends these again, whatever is on screen by then.
const TURN_FIELDS = ['verifyEvidence', 'uiAction', 'requestedSkills', 'visualFormat', 'quote', 'selectedText', 'page', 'currentPage', 'targetType', 'conceptId']
const WIDTH_KEY = 'easypaper_ai_panel_width'
const MIN_WIDTH = 320
const MAX_WIDTH = 640
const DEFAULT_WIDTH = 400

const SUGGESTED_KEY = 'easypaper_ai_panel_suggested_'
const VERIFY_PATTERN = /근거\s*검증|verify\s+(?:the\s+)?evidence/i
// Two kinds that chat about one paper, both with its document id as the target.
const PAPER_KINDS = ['document', 'paper2code']
const SPINNER = '<svg class="typing-spinner" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>'

/** [6, 8, 9] as "6, 8–9". */
function pageRanges(pages) {
  const runs = []
  for (const page of [...pages].sort((a, b) => a - b)) {
    const last = runs.at(-1)
    if (last && page === last[1] + 1) last[1] = page
    else runs.push([page, page])
  }
  return runs.map(([first, last]) => first === last ? `${first}` : `${first}–${last}`).join(', ')
}

/** Active lookup steps before/during reasoning, without the default preparing fallback. */
function pendingStepLabel({ queued, recalling, reading }) {
  if (queued) return t('chat:panel.waiting')
  const steps = []
  if (recalling != null) steps.push(recalling ? t('chat:panel.recalling', { words: recalling }) : t('chat:panel.recallingAny'))
  if (reading) steps.push(t('chat:panel.reading', { pages: pageRanges(reading) }))
  return steps.join(' · ')
}

/** What happens before the answer starts, for example "Searching memory: loss function · Reading p.4…". */
function pendingLabel(pending) {
  return pendingStepLabel(pending) || t('common:legacy.ui.1046')
}

// What an answer did to the notes about the reader, and what the reader took back.
const NOTED = {
  added: text => t('chat:memory.added', { text }),
  changed: text => t('chat:memory.changed', { text }),
  dropped: text => t('chat:memory.dropped', { text }),
  full: () => t('chat:memory.full'),
  undone: () => t('chat:memory.undone'),
}

/**
 * Maintain a persistent collapsible reasoning disclosure at the start of an assistant bubble
 * so live reasoning text streams smoothly without losing scroll or toggle state.
 */
function syncReasoningBlock(bubble, config) {
  const existing = bubble.querySelector(':scope > .chat-reasoning')
  const text = config?.text ? String(config.text) : ''
  if (!config || !text.trim()) {
    existing?.remove()
    return null
  }
  let block = existing
  if (!block) {
    block = document.createElement('div')
    block.className = 'chat-reasoning'
    block.dataset.chatReasoning = ''
    block.innerHTML = `
      <button type="button" class="chat-reasoning-toggle" aria-expanded="false">
        <span class="chat-reasoning-indicator" aria-hidden="true"></span>
        <span class="chat-reasoning-label"></span>
        <span class="chat-reasoning-duration" aria-hidden="true" hidden></span>
        <span class="chat-reasoning-chevron" aria-hidden="true">${icon('chevronDown', 12)}</span>
      </button>
      <div class="chat-reasoning-body" role="region">
        <div class="chat-reasoning-body-inner">
          <div class="chat-reasoning-content"></div>
        </div>
      </div>`
    block.querySelector('.chat-reasoning-toggle').addEventListener('click', () => {
      block._onToggle?.()
    })
    bubble.prepend(block)
  }
  const active = Boolean(config.active)
  const expanded = Boolean(config.expanded)
  block._onToggle = () => config.onToggle?.(!expanded)
  block.classList.toggle('is-active', active)
  block.classList.toggle('is-open', expanded)

  const toggle = block.querySelector('.chat-reasoning-toggle')
  const indicator = block.querySelector('.chat-reasoning-indicator')
  const labelEl = block.querySelector('.chat-reasoning-label')
  const durationEl = block.querySelector('.chat-reasoning-duration')
  const body = block.querySelector('.chat-reasoning-body')
  const content = block.querySelector('.chat-reasoning-content')

  toggle.setAttribute('aria-expanded', String(expanded))
  body.setAttribute('aria-label', t('chat:panel.reasoningRegion'))
  body.setAttribute('aria-hidden', String(!expanded))
  indicator.hidden = !active
  if (active && !indicator.firstElementChild) indicator.innerHTML = SPINNER
  else if (!active && indicator.firstElementChild) indicator.textContent = ''

  const baseLabel = active ? t('chat:panel.reasoningActive') : t('chat:panel.reasoningDone')
  labelEl.textContent = active && config.stepLabel ? `${baseLabel} · ${config.stepLabel}` : baseLabel

  const durationText = formatReasoningDuration(config.durationMs, t)
  durationEl.textContent = durationText
  durationEl.hidden = !durationText

  if (block._lastText !== text) {
    const nearBottom = content.scrollHeight - content.scrollTop - content.clientHeight <= 36
    block._lastText = text
    content.innerHTML = formatReasoningHtml(text)
    if (active && expanded && nearBottom) content.scrollTop = content.scrollHeight
  }
  return block
}

/**
 * Write `html` into an answer bubble, leaving the leading blocks that did not change (a reasoning
 * block at the start, and a widget after the text) alone: drawn anew on every token they would
 * blink and lose their scroll position.
 */
function updateBlocks(bubble, html) {
  const template = document.createElement('template')
  template.innerHTML = html
  const next = template.content
  const end = bubble.querySelector(':scope > :is(.chat-a2ui-host, .a2ui-building-indicator)')
  let node = bubble.firstChild
  if (node?.classList?.contains('chat-reasoning')) node = node.nextSibling
  while (node !== end && next.firstChild?.isEqualNode(node)) {
    next.firstChild.remove()
    node = node.nextSibling
  }
  while (node !== end) {
    const following = node.nextSibling
    node.remove()
    node = following
  }
  bubble.insertBefore(next, end)
}

const clampWidth = value => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Number(value) || DEFAULT_WIDTH))
const readWidth = () => {
  try { return clampWidth(localStorage.getItem(WIDTH_KEY)) } catch { return DEFAULT_WIDTH }
}

/**
 * `inline`: mount the panel inside that element, always shown, with no topbar button,
 * shortcut, resizer or global handle (the AI Chats page).
 * `headerMenu(button, conversationId)`: a kebab after [+] for the shown conversation.
 */
export function installAiPanel({ tabs, adapters, toast = () => {}, confirm = async () => true, inline = null, headerMenu = null, openExternal = url => window.open(url, '_blank', 'noopener') }) {
  const state = createPanelState({ storage: (() => { try { return localStorage } catch { return null } })() })
  const adapterFor = target => (target ? adapters[target.kind] : null)
  let focusedKey = null
  let listScope = 'target'
  let listRows = []
  let width = readWidth()
  let catalogSkills = DEFAULT_SKILLS
  const activeSkills = new Set()
  let visualFormat = null  // set by /a2ui and /sandbox; with null the model picks widgets or HTML

  const toggleButton = document.createElement('button')
  toggleButton.type = 'button'
  toggleButton.id = 'ai-panel-toggle'
  toggleButton.className = 'ai-panel-toggle'
  toggleButton.setAttribute('aria-controls', 'ai-panel')
  toggleButton.setAttribute('aria-expanded', 'false')
  toggleButton.innerHTML = icon('assistant', 18)

  // The inline instance (AI Chats page) shares the page with the side panel: its own ids.
  const idp = inline ? 'ai-panel-inline' : 'ai-panel'
  const root = document.createElement('aside')
  root.id = idp
  root.className = 'ai-panel'
  root.hidden = true
  root.innerHTML = `
    <div class="ai-panel-resizer" role="separator" aria-orientation="vertical" tabindex="0"></div>
    <header class="ai-panel-header">
      <button type="button" id="${idp}-list-toggle" class="ai-panel-icon-btn" aria-controls="${idp}-list" aria-expanded="false">${icon('list', 16)}</button>
      <div class="ai-panel-heading">
        <span class="ai-panel-target"></span>
        <span class="ai-panel-conv-title"></span>
      </div>
      <button type="button" id="${idp}-new" class="ai-panel-icon-btn">${icon('plus', 16)}</button>
      <button type="button" id="${idp}-menu" class="ai-panel-icon-btn" aria-haspopup="menu" aria-expanded="false" hidden>${icon('moreVertical', 16)}</button>
      <button type="button" id="${idp}-close" class="ai-panel-icon-btn">${icon('x', 16)}</button>
    </header>
    <div id="${idp}-list" class="ai-panel-list" hidden>
      <div class="ai-panel-list-scope" role="tablist">
        <button type="button" role="tab" data-list-scope="target"></button>
        <button type="button" role="tab" data-list-scope="all"></button>
      </div>
      <p class="ai-panel-list-empty" hidden></p>
      <ul class="ai-panel-list-items"></ul>
    </div>
    <p class="ai-panel-no-target" hidden></p>
    <div id="${idp}-messages" class="chat-messages ai-panel-messages" aria-live="polite"></div>
    <p class="ai-panel-readonly" hidden></p>
    <div class="chat-input-area ai-panel-composer">
      <div id="${idp}-chips" class="ai-panel-chips"></div>
      <div class="chat-input-box" data-slot="prompt-input">
        <div id="${idp}-commands" class="ai-panel-commands" role="listbox" hidden></div>
        <textarea id="${idp}-input" class="chat-input-textarea" rows="1" aria-autocomplete="list" aria-controls="${idp}-commands"></textarea>
        <div class="chat-input-footer">
          <div class="chat-input-actions">
            <button type="button" id="${idp}-skill-a2ui" class="ai-panel-skill-toggle" aria-pressed="false" hidden>${icon('layoutGrid', 13)}<span></span></button>
            <button type="button" id="${idp}-expand" class="chat-input-expand-btn" aria-controls="${idp}-input" aria-expanded="false">${icon('expand', 15)}</button>
            <button type="button" id="${idp}-send" class="chat-send-btn" data-state="idle">${icon('arrowRight', 15)}</button>
          </div>
        </div>
      </div>
    </div>
    <button type="button" class="ai-panel-ask-selection ai-action-btn is-sm" hidden>${icon('messageSquare', 13)}<span></span></button>`
  if (inline) {
    root.classList.add('ai-panel--inline')
    root.hidden = false
    root.querySelector('.ai-panel-resizer').remove()
    root.querySelector(`#${idp}-close`).remove()
    // The page lists conversations, so its header leads with the conversation's name over the paper's.
    root.querySelector('.ai-panel-heading').append(root.querySelector('.ai-panel-target'))
    inline.append(root)
  } else document.body.append(root)
  const visibility = createPanelVisibilityController({
    root,
    inline: Boolean(inline),
    onOpenStateChange(isOpen) {
      if (!inline) {
        if (isOpen) placeBelowTopbar()
        document.body.classList.toggle('ai-panel-open', isOpen)
      }
      toggleButton.setAttribute('aria-expanded', String(isOpen))
    },
  })
  const $ = selector => root.querySelector(selector)
  const listEl = $(`#${idp}-list`)
  const listToggle = $(`#${idp}-list-toggle`)
  const input = $(`#${idp}-input`)
  const sendButton = $(`#${idp}-send`)
  const expandButton = $(`#${idp}-expand`)
  const skillToggleButton = $(`#${idp}-skill-a2ui`)
  const commandList = $(`#${idp}-commands`)
  const askSelection = $('.ai-panel-ask-selection')
  const messagesEl = $(`#${idp}-messages`)
  mountChatQuestionNav(messagesEl)
  bindEvidenceCardPositioning(messagesEl)
  let focusMessageId = null
  let shownTools = null
  const kindLabel = kind => ({
    graph: t('chat:panel.targets.graph'), whiteboard: t('chat:panel.targets.whiteboard'),
    compare: t('chat:panel.targets.compare'), paper2code: t('chat:panel.targets.paper2code'),
    library: t('chat:panel.targets.library'), dashboard: t('chat:panel.targets.dashboard'),
    history: t('chat:panel.targets.history'), notes: t('chat:panel.targets.notes'),
  })[kind] || ''
  // Each kind brings its own composer tools (the document kind: the provider picker).
  function placeTools() {
    const tools = adapterFor(state.get().target)?.composerTools || null
    // The side and inline panels share one tools element; take it back if the other moved it.
    if (tools === shownTools && (!tools || root.contains(tools))) return
    shownTools?.remove()
    shownTools = tools
    if (tools) $('.chat-input-footer').prepend(tools)
  }

  function syncPlaceholder() {
    const { target } = state.get()
    input.placeholder = target?.kind === 'document' ? t('chat:placeholder') : t('chat:placeholderWorkspace')
  }

  function applyLabels() {
    toggleButton.setAttribute('aria-label', t('chat:panel.toggle'))
    $(`#${idp}-close`)?.setAttribute('aria-label', t('chat:panel.close'))
    toggleButton.title = t('chat:panel.toggleShortcut')
    root.setAttribute('aria-label', t('chat:panel.title'))
    listToggle.setAttribute('aria-label', t('chat:panel.list'))
    $(`#${idp}-new`).setAttribute('aria-label', t('chat:panel.new'))
    $(`#${idp}-menu`).setAttribute('aria-label', t('chat:chats.menu.label'))
    $('.ai-panel-resizer')?.setAttribute('aria-label', t('chat:panel.resize'))
    $('.ai-panel-readonly').textContent = t('chat:panel.readonly')
    $('[data-list-scope="target"]').textContent = t('chat:panel.listThis')
    $('[data-list-scope="all"]').textContent = t('chat:panel.listAll')
    $('.ai-panel-no-target').textContent = t('chat:panel.noTarget')
    syncPlaceholder()
    askSelection.querySelector('span').textContent = t('chat:panel.askSelection')
    skillToggleButton.querySelector('span').textContent = t('chat:composer.a2uiLabel')
    skillToggleButton.title = t('chat:composer.a2uiToggle')
    skillToggleButton.setAttribute('aria-label', t('chat:composer.a2uiToggle'))
    commandList.setAttribute('aria-label', t('chat:composer.skillList'))
    labelExpand()
    renderHeader()
    if (visibility.isOpen()) renderThread()
    else renderChips()
  }

  // ── Layout ──
  function applyWidth() {
    document.body.style.setProperty('--ai-panel-width', `${width}px`)
  }
  function placeBelowTopbar() {
    const topbar = document.querySelector('#tab-workspace .workspace-topnav')
    root.style.top = `${topbar ? Math.round(topbar.getBoundingClientRect().bottom) : 0}px`
  }
  const resizer = $('.ai-panel-resizer')
  resizer?.addEventListener('pointerdown', event => {
    event.preventDefault()
    resizer.setPointerCapture(event.pointerId)
    document.body.classList.add('ai-panel-resizing')
    const move = moveEvent => {
      width = clampWidth(window.innerWidth - moveEvent.clientX)
      applyWidth()
    }
    const up = () => {
      resizer.removeEventListener('pointermove', move)
      document.body.classList.remove('ai-panel-resizing')
      try { localStorage.setItem(WIDTH_KEY, String(width)) } catch { /* width is a convenience */ }
    }
    resizer.addEventListener('pointermove', move)
    resizer.addEventListener('pointerup', up, { once: true })
    resizer.addEventListener('pointercancel', up, { once: true })
  })
  resizer?.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    width = clampWidth(width + (event.key === 'ArrowLeft' ? 16 : -16))
    applyWidth()
    try { localStorage.setItem(WIDTH_KEY, String(width)) } catch { /* convenience */ }
  })
  window.addEventListener('resize', () => { if (visibility.isOpen()) placeBelowTopbar() })

  // ── Header and list ──
  const currentRow = () => listRows.find(row => row.id === state.get().conversationId)
  function renderHeader() {
    const { target, conversationId } = state.get()
    $('.ai-panel-target').textContent = target?.label || kindLabel(target?.kind) || t('chat:panel.allConversations')
    $('.ai-panel-conv-title').textContent = conversationId
      ? (records.get(conversationId)?.title || currentRow()?.title || '')
      : t('chat:panel.newConversation')
    $('.ai-panel-no-target').hidden = Boolean(target)
    $(`#${idp}-new`).hidden = !target
    $(`#${idp}-menu`).hidden = !headerMenu || !conversationId
    root.classList.toggle('has-target', Boolean(target))
    syncPlaceholder()
    placeTools()
  }

  function formatWhen(value) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  async function refreshList() {
    const { target } = state.get()
    const scope = target ? listScope : 'all'
    listEl.querySelectorAll('[data-list-scope]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.listScope === scope))
      button.hidden = !target && button.dataset.listScope === 'target'
    })
    // Page kinds share a target id (the workspace mode), so only a paper's list may leave the kind out.
    const filter = scope === 'target' ? { target: target.id, kind: PAPER_KINDS.includes(target.kind) ? undefined : target.kind } : {}
    try {
      listRows = (await listConversationsAPI(filter)) || []
    } catch (error) {
      listRows = []
      toast(error.message, 'error')
    }
    const items = listEl.querySelector('.ai-panel-list-items')
    items.replaceChildren(...listRows.map(row => {
      const item = document.createElement('li')
      item.className = 'ai-panel-list-row'
      item.classList.toggle('active', row.id === state.get().conversationId)
      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'ai-panel-list-open'
      const title = document.createElement('span')
      title.className = 'ai-panel-list-title'
      title.textContent = row.title || t('chat:panel.untitled')
      const meta = document.createElement('span')
      meta.className = 'ai-panel-list-meta'
      meta.textContent = [scope === 'all' ? (row.target_label || kindLabel(row.kind)) : row.kind === 'paper2code' ? kindLabel(row.kind) : '', formatWhen(row.last_message_at || row.created_at)]
        .filter(Boolean).join(' · ')
      open.append(title, meta)
      open.addEventListener('click', () => pickConversation(row))
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'ai-panel-list-delete ai-panel-icon-btn'
      remove.setAttribute('aria-label', t('chat:panel.delete'))
      remove.innerHTML = icon('x', 14)
      remove.addEventListener('click', () => removeConversation(row))
      remove.hidden = Boolean(row.locked)
      item.append(open, remove)
      return item
    }))
    listEl.querySelector('.ai-panel-list-empty').hidden = listRows.length > 0
    listEl.querySelector('.ai-panel-list-empty').textContent = t('chat:panel.listEmpty')
    renderHeader()
  }

  function setListOpen(open) {
    // The AI Chats page lists the conversations beside its inline panel.
    if (inline) open = false
    listEl.hidden = !open
    listToggle.setAttribute('aria-expanded', String(open))
    root.classList.toggle('list-open', open)
    if (open) void refreshList()
  }

  function pickConversation(row) {
    activeSkills.clear()
    state.pick({ ...row, label: row.target_label || kindLabel(row.kind) })
    setListOpen(Boolean(!state.get().target))
    void showCurrent()
  }

  async function removeConversation(row) {
    if (!await confirm(t('chat:panel.deleteConfirm', { title: row.title || t('chat:panel.untitled') }))) return
    try {
      await deleteConversationAPI(row.id)
    } catch (error) {
      if (error.code !== 'conversation_not_found') { toast(error.message, 'error'); return }
    }
    // Every panel (side and AI Chats) drops it, not just the one that deleted it.
    document.dispatchEvent(new CustomEvent('easypaper:conversation-deleted', { detail: { id: row.id } }))
    return true
  }

  function forgetConversation(id) {
    const showing = state.get().conversationId === id
    state.forget(id)
    records.delete(id)
    writeSuggested(id, null)
    if (!listEl.hidden) void refreshList()
    if (showing) void showCurrent()
  }

  // ── Thread ──
  // Messages are cached per conversation id, or per draft view until the server names it.
  const records = new Map()
  function recordOf(view) {
    const key = view.conversationId || view
    if (!records.has(key)) {
      records.set(key, { messages: [], loaded: !view.conversationId, loading: null, pending: null, error: null, suggested: null, title: '' })
    }
    return records.get(key)
  }
  const isShown = record => Boolean(state.current().target) && recordOf(state.current()) === record
  // A target is on screen only in the side panel, when its tab is the focused one; otherwise
  // adapters give whole-target context instead of a hidden tab's page, selection or node.
  // `excluded`: reference documents the user took out of the shown target's questions.
  const contextOptions = target => ({ onScreen: !inline && keyOf(target) === focusedKey, excluded: state.get().excluded })
  const contextOf = target => ({ ...adapterFor(target).getContext(target, contextOptions(target)), excludedDocIds: [...state.get().excluded] })
  const rerender = record => { if (isShown(record)) keepReadingPlace(() => renderThread({ keep: true })) }
  // Instant: during the list's smooth scroll the position would not be at the end yet, and following would stop.
  const scrollMessages = top => messagesEl.scrollTo({ top, behavior: 'instant' })
  // Follow the answer only while the reader is at the end; someone who scrolled up is reading.
  function keepReadingPlace(update) {
    const { scrollTop, scrollHeight, clientHeight } = messagesEl
    update()
    scrollMessages(scrollHeight - scrollTop - clientHeight > 40 ? scrollTop : messagesEl.scrollHeight)
  }
  // The composer or a notice above it can take room from the list; a reader at the end stays at the end.
  let listHeight = 0
  new ResizeObserver(() => {
    const { scrollTop, scrollHeight, clientHeight } = messagesEl
    if (clientHeight < listHeight && scrollHeight - scrollTop - listHeight <= 40) scrollMessages(scrollHeight)
    listHeight = clientHeight
  }).observe(messagesEl)
  const readSuggested = id => { try { return JSON.parse(localStorage.getItem(SUGGESTED_KEY + id) || 'null') } catch { return null } }
  function writeSuggested(id, questions) {
    try {
      if (questions?.length) localStorage.setItem(SUGGESTED_KEY + id, JSON.stringify(questions))
      else localStorage.removeItem(SUGGESTED_KEY + id)
    } catch { /* suggestions are a convenience */ }
  }

  async function loadRecord(id, record) {
    try {
      const { conversation, messages = [] } = await getConversationMessagesAPI(id)
      record.messages = messages.map(({ id, role, content, evidence, verification, stale, ui }) => ({ id, role, content, evidence, verification, stale, ui }))
      record.suggested = messages.at(-1)?.role === 'assistant' ? readSuggested(id) : null
      record.title = conversation?.title || ''
      record.readonly = Boolean(conversation?.readonly)
      record.loaded = true
    } catch (error) {
      if (error.code === 'conversation_not_found') forgetConversation(id)
      else toast(error.message, 'error')
    }
    record.loading = null
    if (isShown(record)) { renderHeader(); renderThread() }
  }

  // A target with no remembered conversation opens its most recent one (once per view);
  // [+] marks its fresh view as checked so a deliberate new conversation stays empty.
  const checked = new WeakSet()
  const entering = new WeakMap()
  async function enterRecent(view) {
    checked.add(view)
    const rows = await listConversationsAPI({ kind: view.target.kind, target: view.target.id }).catch(() => [])
    const record = recordOf(view)
    if (state.current() !== view || view.conversationId || record.messages.length || record.pending || !rows?.[0]) return
    if (records.get(view) === record) records.delete(view)
    state.enter(rows[0].id)
    void showCurrent()
  }

  async function showCurrent() {
    renderHeader()
    if (!state.get().target && visibility.isOpen()) setListOpen(true)
    const view = state.current()
    if (view.target && !view.conversationId && visibility.isOpen() && !checked.has(view)) entering.set(view, enterRecent(view))
    if (view.target) {
      const record = recordOf(view)
      if (!record.loaded && !record.loading) record.loading = loadRecord(view.conversationId, record)
      adapterFor(view.target).prepare?.(view.target)?.then(() => { if (state.current() === view) renderThread() }, () => {})
    }
    renderThread()
  }

  const element = (tag, className, text) => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text != null) node.textContent = text
    return node
  }
  function actionButton(name, label, onClick, { copyFeedback = false } = {}) {
    const button = element('button', 'msg-action-btn')
    button.type = 'button'
    button.title = label
    button.innerHTML = copyFeedback ? copyActionIconHtml(name, 12) : icon(name, 12)
    const span = element('span')
    if (copyFeedback) span.dataset.copyLabel = ''
    span.textContent = label
    button.append(span)
    button.addEventListener('click', () => onClick(button))
    return button
  }

  async function copyText(text, button = null) {
    await copyTextWithFeedback(text, {
      button,
      copiedLabel: t('chat:code.copied'),
      onCopied: () => toast(t('chat:panel.copied'), 'success'),
      onError: () => toast(t('chat:panel.copyFailed'), 'error'),
    })
  }

  /** The line about `record.noted`, with a button that undoes it. */
  function notedElement(record) {
    const { action, text } = record.noted
    const line = element('div', 'chat-memory-noted', NOTED[action](text))
    line.setAttribute('role', 'status')
    line.tabIndex = -1
    if (action === 'full' || action === 'undone') return line
    const undo = element('button', 'chat-memory-link', t('chat:memory.undo'))
    undo.type = 'button'
    undo.addEventListener('click', async () => {
      undo.disabled = true
      try {
        await undoMemoryNote(record.noted)
        record.noted = { action: 'undone' }
        const undone = notedElement(record)
        line.replaceWith(undone)
        undone.focus({ preventScroll: true })
      } catch (error) {
        undo.disabled = false
        toast(error.message, 'error')
      }
    })
    line.append(' ', undo)
    return line
  }

  function messageElement(target, record, message, index) {
    const adapter = adapterFor(target)
    const node = element('div', `chat-message ${message.role}`)
    node.shownMessage = message
    if (message.id != null) node.dataset.messageId = message.id
    const bubble = element('div', 'message-bubble')
    applyLanguageAttributes(bubble, null, { autoDir: true })
    const actions = element('div', 'message-actions')
    node.append(bubble)
    actions.append(actionButton('clipboard', t('chat:panel.copy'), button => copyText(chatMessageText(bubble), button), { copyFeedback: true }))
    if (message.role === 'user') {
      bubble.innerHTML = formatUserChatHtml(message.content, { imageSrc: adapter.imageSrc?.(target) })
      node.append(actions)
      return node
    }
    const stale = message.stale ? `<span class="chat-stale-revision-badge">${t('chat:staleRevision')}</span>` : ''
    bubble.innerHTML = stale + formatChatHtml(message.content || '', { totalPages: adapter.totalPages?.(target) || 0, verification: message.verification || null, evidence: message.evidence || [] })
    attachEvidenceToBubble(bubble, message.evidence || [])
    applyKatexToElement(bubble)
    if (message.reasoning) {
      const renderSavedReasoning = () => syncReasoningBlock(bubble, {
        text: message.reasoning,
        active: false,
        expanded: Boolean(message.reasoningExpanded),
        durationMs: message.reasoningDurationMs || 0,
        onToggle: next => {
          message.reasoningExpanded = next
          renderSavedReasoning()
        },
      })
      renderSavedReasoning()
    }
    if (message.ui) {
      mountA2uiIntoBubble(bubble, target, record, message.ui)
    }
    renderVerificationBadge(node, message.verification || null)
    renderMemorySources(node, message.verification?.memory)
    if (record.noted && index === record.messages.length - 1) node.append(notedElement(record))
    if (!message.content && !message.ui) return node
    const memoContext = parseQuotedTextChatPayload(record.messages[index - 1]?.content)
    if (memoContext?.pageNum && adapter.onMemo) {
      const memo = actionButton('edit3', t('chat:memo.createAction'), async () => {
        if (!await adapter.onMemo(target, memoContext, message.content)) return
        memo.disabled = true
        memo.replaceChildren(t('chat:memo.createdAction'))
      })
      memo.classList.add('create-answer-memo-btn')
      actions.append(memo)
    }
    actions.append(
      actionButton('refreshCw', t('chat:panel.regenerate'), () => regenerate(record, index)),
      actionButton('checkCircle', t('chat:evidence.verifyAction'), () => {
        if (record.pending) return
        input.value = `${t('chat:evidence.verifyPrompt')}\n\n[${t('chat:evidence.verifyTarget')}]:\n${message.content}`
        void send({ verifyEvidence: true })
      }),
    )
    node.append(actions)
    if (index === record.messages.length - 1 && record.suggested?.length && !record.pending) {
      const wrap = element('div', 'suggested-questions')
      for (const question of record.suggested) {
        const chip = element('button', 'suggested-question-chip')
        chip.type = 'button'
        chip.innerHTML = formatChatHtml(question).replace(/^<p>([\s\S]*)<\/p>\s*$/, '$1')
        applyKatexToElement(chip)
        chip.addEventListener('click', () => { if (!record.pending) { input.value = question; void send() } })
        wrap.append(chip)
      }
      node.append(wrap)
    }
    return node
  }

  function a2uiPrefsFor(target) {
    if (!target || !adapterFor(target)) return { enableUi: false, enableSandboxVisual: false }
    const ctx = contextOf(target)
    const rawMode = ctx?.mode ?? ctx?.documentMode ?? document.body?.dataset?.workspaceMode
    const mode = rawMode === 'general' ? 'general' : 'research'
    const enableUi = !getModeSetting('disableInteractiveChatWidgets', mode)
    const enableSandboxVisual = enableUi && !getModeSetting('disableSandboxChatVisuals', mode)
    return { enableUi, enableSandboxVisual }
  }

  const availableSkillsForCurrent = target => (
    target && adapterFor(target)
      ? availableSkillsForTarget(catalogSkills, target.kind, a2uiPrefsFor(target))
      : []
  )

  function mountA2uiIntoBubble(bubble, target, record, surfacePayload) {
    if (!bubble || !surfacePayload) return
    const adapter = adapterFor(target)
    const { enableSandboxVisual } = a2uiPrefsFor(target)
    const totalPages = adapter?.totalPages?.(target) || 0
    mountOrUpdateA2uiHost(bubble, surfacePayload, {
      t,
      formatMarkdown: (md) => formatChatHtml(md, { totalPages }),
      onRenderMath: (el) => applyKatexToElement(el),
      allowSandboxVisual: enableSandboxVisual,
      onOpenArtifact: (id) => {
        if (id) location.hash = `#chats?artifact=${encodeURIComponent(id)}`
      },
      sandboxBridgeContext: buildSandboxBridgeContext({
        target,
        adapter,
        contextOptions: contextOptions(target),
        totalPages,
      }),
      onLocalAction: (action) => {
        if (!action || typeof action !== 'object') return
        if (action.name === 'jump_page' && action.page_num) {
          if (adapter?.onCitation) {
            const fakeEl = { dataset: { pageCitation: String(action.page_num), evidenceQuote: action.quote || '', evidenceOccurrence: '1' } }
            adapter.onCitation(target, fakeEl)
          } else if (action.doc_id) {
            location.hash = `#viewer?id=${encodeURIComponent(action.doc_id)}&page=${encodeURIComponent(action.page_num)}`
          }
          return
        }
        if (action.name === 'open_document' && action.doc_id) {
          const pg = action.page_num ? `&page=${encodeURIComponent(action.page_num)}` : ''
          location.hash = `#viewer?id=${encodeURIComponent(action.doc_id)}${pg}`
          return
        }
        if (action.name === 'compare_docs' && Array.isArray(action.doc_ids) && action.doc_ids.length >= 2) {
          location.hash = `#compare?ids=${action.doc_ids.join(',')}`
          return
        }
        if (action.name === 'copy_text' && action.text) {
          navigator.clipboard?.writeText?.(String(action.text)).catch(() => {})
          toast(t('chat:a2ui.copiedText'), 'info')
        }
      },
      onAgentAction: (built) => {
        if (!built?.promptText || record.pending) return false
        void send({ promptOverride: built.promptText, uiAction: built.uiAction })
        return true
      },
    })
  }

  function pendingElement(pending, target, record) {
    const node = element('div', 'chat-message assistant')
    node.dataset.pending = ''
    const bubble = element('div', 'message-bubble')
    applyLanguageAttributes(bubble, null, { autoDir: true })
    node.append(bubble)
    fillPending(node, pending, target, record)
    return node
  }

  function pendingReasoningConfig(pending, record, target) {
    if (!pending.reasoning || !pending.reasoning.trim()) return null
    const active = !pending.reasoningDone
    const durationMs = active
      ? (pending.reasoningStartedAt ? Date.now() - pending.reasoningStartedAt : 0)
      : (pending.reasoningDurationMs || 0)
    return {
      text: pending.reasoning,
      active,
      expanded: Boolean(pending.reasoningExpanded),
      durationMs,
      stepLabel: active ? pendingStepLabel(pending) : '',
      onToggle: next => {
        pending.reasoningUserToggled = true
        pending.reasoningExpanded = next
        updatePending(record, target)
      },
    }
  }

  function fillPending(node, pending, target, record) {
    const bubble = node.firstElementChild
    const started = Boolean(pending.text.trim() || pending.ui || pending.uiBuilding)
    const hasReasoning = Boolean(pending.reasoning && pending.reasoning.trim())
    node.classList.toggle('temp-typing', !started)
    syncReasoningBlock(bubble, pendingReasoningConfig(pending, record, target))
    if (!started) {
      if (hasReasoning) {
        updateBlocks(bubble, '')
      } else {
        updateBlocks(bubble, `<div class="typing-container" role="status" aria-live="polite">${SPINNER}<span class="typing-text">${escapeHtml(pendingLabel(pending))}</span></div>`)
      }
      return
    }
    updateBlocks(bubble, pending.text.trim() ? formatChatHtml(pending.text, { totalPages: pending.totalPages }) : '')
    if (pending.ui && node.shownUi !== pending.ui) {
      node.shownUi = pending.ui
      mountA2uiIntoBubble(bubble, target, record, pending.ui)
    }
    const indicator = bubble.querySelector(':scope > .a2ui-building-indicator')
    if (!pending.uiBuilding) indicator?.remove()
    else if (!indicator || indicator !== bubble.lastElementChild) bubble.append(indicator || createA2uiBuildingIndicator(t))
  }

  function stopReasoningTimer(pending) {
    if (pending?.reasoningTimer) {
      clearInterval(pending.reasoningTimer)
      pending.reasoningTimer = null
    }
  }

  function startReasoningTimer(pending, record) {
    if (pending.reasoningTimer || pending.reasoningDone) return
    pending.reasoningTimer = window.setInterval(() => {
      if (record.pending !== pending || pending.reasoningDone) {
        stopReasoningTimer(pending)
        return
      }
      if (!isShown(record) || !pending.reasoningStartedAt) return
      const durationEl = messagesEl.querySelector('[data-pending] .chat-reasoning-duration')
      if (!durationEl) return
      const formatted = formatReasoningDuration(Date.now() - pending.reasoningStartedAt, t)
      durationEl.textContent = formatted
      durationEl.hidden = !formatted
    }, 250)
  }

  function finalizeReasoning(pending) {
    if (!pending.reasoning || pending.reasoningDone) return
    pending.reasoningDone = true
    pending.reasoningDurationMs = Math.max(0, Date.now() - (pending.reasoningStartedAt || Date.now()))
    stopReasoningTimer(pending)
    if (!pending.reasoningUserToggled) pending.reasoningExpanded = false
  }

  function updatePending(record, target = state.current().target) {
    if (!isShown(record) || !record.pending) return
    const current = messagesEl.querySelector('[data-pending]')
    keepReadingPlace(() => {
      if (current) fillPending(current, record.pending, target, record)
      else messagesEl.append(pendingElement(record.pending, target, record))
    })
  }

  function errorElement(record) {
    const node = element('div', 'chat-message assistant')
    node.append(chatErrorCard(record.error.cause, { onRetry: record.error.retry ? () => retryLast(record) : null }))
    return node
  }

  function starterElement(target) {
    const { quote } = state.get()
    const prompt = quote ? (quote.image ? t('chat:readerPrompt.image') : t('chat:readerPrompt.quote')) : adapterFor(target).starterPrompt?.(target, contextOptions(target))
    if (!prompt) return null
    const wrap = element('div', 'chat-empty-starter')
    wrap.dataset.chatStarter = ''
    const chip = element('button', 'chat-starter-chip', prompt)
    chip.type = 'button'
    chip.addEventListener('click', () => { input.value = prompt; void send() })
    wrap.append(chip)
    return wrap
  }

  function renderChips() {
    const { target, quote } = state.get()
    const available = availableSkillsForCurrent(target)
    const availableNames = new Set(available.map(skill => skill.name))
    for (const name of [...activeSkills]) {
      if (!availableNames.has(name)) activeSkills.delete(name)
    }
    const hasA2ui = availableNames.has('a2ui')
    skillToggleButton.hidden = !hasA2ui
    skillToggleButton.setAttribute('aria-pressed', String(hasA2ui && activeSkills.has('a2ui')))
    // With the Sandbox turned off /sandbox makes a widget, and the chip says so.
    if (visualFormat === 'sandbox' && !a2uiPrefsFor(target).enableSandboxVisual) visualFormat = 'a2ui'
    const nodes = []
    for (const skill of available) {
      if (!activeSkills.has(skill.name)) continue
      const chip = element('span', 'ai-panel-chip ai-panel-skill')
      chip.dataset.skill = skill.name
      if (skill.description) chip.title = skill.description
      chip.insertAdjacentHTML('beforeend', icon('layoutGrid', 12))
      const label = skill.name === 'a2ui' ? visualFormat?.toUpperCase() || t('chat:composer.a2uiLabel') : skill.name.toUpperCase()
      chip.append(element('span', 'ai-panel-chip-text', label))
      const remove = element('button', 'ai-panel-chip-remove')
      remove.type = 'button'
      remove.setAttribute('aria-label', skill.name === 'a2ui' ? t('chat:composer.a2uiRemove') : `Remove ${skill.name}`)
      remove.innerHTML = icon('x', 12)
      remove.addEventListener('click', () => {
        activeSkills.delete(skill.name)
        renderChips()
        input.focus({ preventScroll: true })
      })
      chip.append(remove)
      nodes.push(chip)
    }
    if (quote) {
      const chip = element('div', 'ai-panel-chip ai-panel-quote')
      if (quote.image) {
        const image = element('img')
        image.src = quote.image
        image.alt = ''
        chip.append(image)
      } else chip.append(element('span', 'ai-panel-chip-text', adapterFor(target)?.quoteLabel?.(quote) || quote.text))
      const remove = element('button', 'ai-panel-chip-remove')
      remove.type = 'button'
      remove.setAttribute('aria-label', t('chat:composer.removeQuote'))
      remove.innerHTML = icon('x', 12)
      remove.addEventListener('click', () => { state.clearQuote(); renderThread() })
      chip.append(remove)
      nodes.push(chip)
    } else if (target) {
      const scope = adapterFor(target)?.scopeLabel?.(target, contextOptions(target))
      if (scope) nodes.push(element('span', 'ai-panel-chip ai-panel-scope', scope))
    }
    // The documents the next question reads; with more than one, each can be taken out.
    const docs = target ? adapterFor(target)?.docs?.(target, contextOptions(target)) || [] : []
    for (const doc of docs) {
      const chip = element('span', 'ai-panel-chip ai-panel-doc')
      chip.title = doc.title
      chip.insertAdjacentHTML('beforeend', icon('fileText', 12))
      chip.append(element('span', 'ai-panel-chip-text', doc.title))
      if (docs.length > 1) {
        const remove = element('button', 'ai-panel-chip-remove')
        remove.type = 'button'
        remove.setAttribute('aria-label', t('chat:composer.removeDoc', { title: doc.title }))
        remove.innerHTML = icon('x', 12)
        remove.addEventListener('click', () => {
          state.exclude(doc.id)
          renderChips()
          input.focus({ preventScroll: true })
        })
        chip.append(remove)
      }
      nodes.push(chip)
    }
    $(`#${idp}-chips`).replaceChildren(...nodes)
  }

  function updateSendButton() {
    const view = state.current()
    const busy = Boolean(view.target && recordOf(view).pending)
    // A conversation whose papers are gone stays readable but takes no new questions.
    const readonly = Boolean(view.target && recordOf(view).readonly)
    $('.ai-panel-readonly').hidden = !readonly
    input.disabled = readonly
    skillToggleButton.disabled = readonly
    sendButton.disabled = readonly && !busy
    sendButton.dataset.state = busy ? 'streaming' : 'idle'
    sendButton.innerHTML = busy ? icon('square', 13) : icon('arrowRight', 15)
    sendButton.setAttribute('aria-label', busy ? t('chat:composer.stop') : t('chat:composer.send'))
    sendButton.title = sendButton.getAttribute('aria-label')
  }

  // `keep`: only the last turn changed, so the messages above it stay as they are. Drawing them
  // anew would reload the visuals in them.
  function renderThread({ keep = false } = {}) {
    const view = state.current()
    const shown = new Map(keep ? [...messagesEl.children].map(node => [node.shownMessage, node]) : [])
    const nodes = []
    if (view.target) {
      const record = recordOf(view)
      record.messages.forEach((message, index) => nodes.push(shown.get(message) || messageElement(view.target, record, message, index)))
      if (record.pending) nodes.push(pendingElement(record.pending, view.target, record))
      if (record.error) nodes.push(errorElement(record))
      if (!nodes.length && record.loaded) nodes.push(starterElement(view.target))
    }
    for (const node of [...messagesEl.children]) {
      if (nodes.includes(node)) {
        node.querySelectorAll(':scope > :is(.suggested-questions, .chat-memory-noted)').forEach(each => each.remove())  // they belong to the last answer only
        continue
      }
      cleanupA2uiSurfaces(node)
      node.remove()
    }
    messagesEl.append(...nodes.filter(node => node && !node.isConnected))
    scrollMessages(messagesEl.scrollHeight)
    const focused = focusMessageId != null && messagesEl.querySelector(`[data-message-id="${CSS.escape(String(focusMessageId))}"]`)
    if (focused) {
      focusMessageId = null
      focused.scrollIntoView({ block: 'center', behavior: 'instant' })
      focused.tabIndex = -1
      focused.focus({ preventScroll: true })
    }
    askSelection.hidden = true
    renderChips()
    updateSendButton()
  }

  // ── Send flow ──
  // The stream belongs to the view it started in: a tab switch mid-answer keeps
  // filling that view's record, and the answer shows again when the view returns.
  // `previous`: the messages before a regeneration. The server keeps them until the new answer is saved.
  function stream(view, record, { context, image = null, question = '', regenerateId = null, previous = null }) {
    if (record.readonly) return
    const target = view.target
    const adapter = adapterFor(target)
    const token = state.beginStream()
    record.error = null
    record.suggested = null
    record.noted = null
    if (token.conversationId) writeSuggested(token.conversationId, null)
    const pending = {
      text: '',
      reasoning: '',
      reasoningStartedAt: 0,
      reasoningDurationMs: 0,
      reasoningDone: false,
      reasoningExpanded: true,
      reasoningUserToggled: false,
      reasoningTimer: null,
      queued: false,
      evidence: [],
      verification: null,
      ui: null,
      uiBuilding: false,
      totalPages: adapter.totalPages?.(target) || 0,
      token,
      stop: null,
      jobId: null,
      question,
      previous,
    }
    const asked = record.messages.at(-1)
    record.pending = pending
    const before = new Set(messagesEl.children)
    renderThread({ keep: true })
    for (const node of messagesEl.children) node.classList.toggle('is-new', !before.has(node))
    let conversationId = token.conversationId
    const finish = () => {
      stopReasoningTimer(pending)
      state.endStream(token)
      if (record.pending === pending) record.pending = null
    }
    const savedReasoningFields = () => (
      pending.reasoning.trim()
        ? { reasoning: pending.reasoning.trim(), reasoningDurationMs: pending.reasoningDurationMs }
        : {}
    )
    const fail = error => {
      finalizeReasoning(pending)
      finish()
      if (error.code === 'conversation_not_found' && token.conversationId) {
        const showing = isShown(record)
        record.messages.pop()
        forgetConversation(token.conversationId)
        if (!showing) return
        recordOf(state.current()).error = { cause: error }
        if (!input.value.trim()) input.value = question
        autosize()
        renderThread()
        return
      }
      if (previous) record.messages = previous
      else if (pending.text) record.messages.push({ role: 'assistant', content: pending.text, ...savedReasoningFields() })
      const partial = !previous && Boolean(pending.text)
      record.error = { cause: error, partial, retry: partial || record.messages.at(-1)?.role === 'user' }
      rerender(record)
    }
    pending.stop = adapter.stream({
      target,
      conversationId: token.conversationId,
      newConversation: !token.conversationId,
      regenerateId,
      messages: record.messages.map(({ role, content }) => ({ role, content })),
      context,
      image,
      onJobId(jobId) {
        pending.jobId = jobId
      },
      onToken(delta) {
        pending.text += delta
        pending.queued = false
        finalizeReasoning(pending)
        updatePending(record)
      },
      onDone(done) {
        if (!pending.text.trim() && !pending.ui) { fail(new Error(t('chat:panel.emptyAnswer'))); return }
        finalizeReasoning(pending)
        finish()
        record.messages.push({
          role: 'assistant',
          content: pending.text,
          ...savedReasoningFields(),
          evidence: pending.evidence,
          verification: pending.verification,
          ui: pending.ui,
        })
        const questions = context.suggestedQuestions === false ? [] : (done?.suggested_questions || [])
        record.suggested = questions.length ? questions : null
        if (token.conversationId) writeSuggested(token.conversationId, record.suggested)
        rerender(record)
        // The other panel (side vs. AI Chats page) may cache this thread: tell it to reload.
        if (conversationId) document.dispatchEvent(new CustomEvent('easypaper:conversation-updated', { detail: { id: conversationId, from: api } }))
      },
      onError: fail,
      onEvent(name, payload) {
        if (name === 'conversation' && payload?.id) {
          state.created(payload, token)
          conversationId = payload.id
          if (records.get(token) === record) { records.delete(token); records.set(payload.id, record) }
          record.title = payload.title || ''
          if (isShown(record)) renderHeader()
          if (!listEl.hidden) void refreshList()
        } else if (name === 'question' && payload?.message_id) {
          asked.id = payload.message_id
        } else if (name === 'excluded' && payload?.count) {
          toast(t('chat:page.excluded', { count: payload.count }), 'info')
        } else if (name === 'queued') {
          pending.queued = true
          updatePending(record)
        } else if (name === 'reasoning') {
          const delta = typeof payload?.delta === 'string' ? payload.delta : ''
          if (!delta && !payload?.replace) return
          pending.queued = false
          if (!pending.reasoningStartedAt) pending.reasoningStartedAt = Date.now()
          if (pending.reasoningDone) {
            pending.reasoningDone = false
            if (pending.reasoning && !payload?.replace && !pending.reasoning.endsWith('\n\n')) {
              pending.reasoning += '\n\n'
            }
          }
          pending.reasoning = payload?.replace ? delta : (pending.reasoning + delta)
          if (!pending.reasoningUserToggled) pending.reasoningExpanded = true
          startReasoningTimer(pending, record)
          updatePending(record)
        } else if (name === 'recalling') {
          // The model looks something up in other chats and results. It has any pages it asked for earlier.
          pending.queued = false
          pending.recalling = payload?.words || ''
          pending.reading = null
          updatePending(record)
        } else if (name === 'reading' && payload?.pages?.length) {
          // The model asked for more pages of the document before it answers.
          pending.queued = false
          pending.reading = payload.pages
          updatePending(record)
        } else if (name === 'answer_replace') {
          // The finished answer differs from what was streamed, for example a citation was removed.
          pending.text = payload?.text || ''
          updatePending(record)
        } else if (name === 'evidence') pending.evidence = payload?.items || []
        else if (name === 'verification') pending.verification = payload
        else if (name === 'noted') record.noted = payload  // done already, even when the reader stops what follows
        else if (name === 'a2ui_status') {
          if (payload?.state === 'building') {
            pending.uiBuilding = true
            finalizeReasoning(pending)
            updatePending(record, target)
          } else if (payload?.state === 'idle') {
            pending.uiBuilding = false
            updatePending(record, target)
          }
        } else if (name === 'a2ui_patch' && payload) {
          pending.ui = payload
          finalizeReasoning(pending)
          updatePending(record, target)
        } else if (name === 'a2ui' && payload) {
          pending.uiBuilding = false
          pending.ui = payload
          finalizeReasoning(pending)
          updatePending(record, target)
          if (payload.artifactId) {
            document.dispatchEvent(new CustomEvent('easypaper:artifacts-updated', {
              detail: { artifactId: payload.artifactId, conversationId },
            }))
          }
        } else if (name === 'chapter_summary' && payload?.status === 'queued') toast(t('chat:chapterSummaryPreparing'), 'info')
      },
    })
  }

  async function send({ verifyEvidence = false, promptOverride = null, uiAction = null } = {}) {
    let view = state.current()
    const rawText = (promptOverride != null ? String(promptOverride) : input.value).trim()
    if (!view.target || !rawText) return
    // A question sent right on open waits for the target's latest conversation to be entered.
    if (entering.has(view)) {
      await entering.get(view)
      if (keyOf(state.current().target) !== keyOf(view.target)) return
      view = state.current()
    }
    const record = recordOf(view)
    if (record.pending || record.readonly) return
    if (record.loading) await record.loading
    if (state.current() !== view || record.pending) return
    const target = view.target
    let messageText = rawText
    let requestedSkills = []
    let format = null
    if (promptOverride == null) {
      const resolved = resolveSubmissionSkills(rawText, activeSkills, availableSkillsForCurrent(target))
      format = resolved.visualFormat ?? visualFormat
      if (resolved.activateOnly) {
        for (const skillName of resolved.requestedSkills) activeSkills.add(skillName)
        visualFormat = format
        input.value = ''
        autosize()
        renderChips()
        return
      }
      messageText = resolved.text
      requestedSkills = resolved.requestedSkills
    }
    if (!messageText) return
    const adapter = adapterFor(target)
    const { quote } = state.get()
    const uiPrefs = a2uiPrefsFor(target)
    const context = {
      ...contextOf(target),
      verifyEvidence: verifyEvidence || VERIFY_PATTERN.test(messageText),
      enableUi: uiPrefs.enableUi,
      enableSandboxVisual: uiPrefs.enableSandboxVisual,
      uiAction: uiAction || undefined,
      ...(requestedSkills.length ? { requestedSkills, visualFormat: format ?? undefined } : {}),
    }
    let content = messageText
    let image = null
    if (promptOverride == null) {
      if (quote && adapter.applyQuote) content = adapter.applyQuote(target, quote, messageText, context)
      else if (quote?.image) {
        const quoteId = `qimg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        adapter.saveQuoteImage?.(target, quoteId, quote.image)
        content = buildQuotedImagePayload({ page: quote.page, quoteId, question: messageText })
        image = quote.image.replace(/^data:image\/\w+;base64,/, '')
        if (Number.isInteger(quote.page) && quote.page > 0) context.page = quote.page
      } else if (quote?.text) {
        const { sourcePage, charStart, charEnd } = quote
        content = buildQuotedTextPayload({ quote: quote.text, question: messageText, pageNum: sourcePage, charStart, charEnd })
        if (Number.isInteger(sourcePage) && sourcePage > 0) {
          context.selectedText = quote.text
          context.page = sourcePage
        }
      }
      state.clearQuote()
      input.value = ''
      autosize()
      activeSkills.clear()
      renderChips()
    }
    const turn = Object.fromEntries(TURN_FIELDS.filter(field => context[field] !== undefined).map(field => [field, context[field]]))
    record.messages.push({ role: 'user', content, turn, image })
    stream(view, record, { context, image, question: messageText })
  }

  // A question read back from the server still tells its quoted passage and page.
  function turnOf({ turn, content, stale }) {
    if (turn) return turn
    const quoted = parseQuotedTextChatPayload(content)
    if (quoted?.pageNum && !stale) return { selectedText: quoted.quote, page: quoted.pageNum }
    const imagePage = Number(content.match(/^\[인용된 이미지 \(Page (\d+)\)/)?.[1])
    return imagePage ? { page: imagePage } : {}
  }

  function answerAgain(record, previous = null) {
    const view = state.current()
    const asked = record.messages.at(-1)
    stream(view, record, {
      context: { ...contextOf(view.target), ...a2uiPrefsFor(view.target), ...turnOf(asked) },
      image: asked.image, regenerateId: asked.id, previous,
    })
  }

  async function regenerate(record, index) {
    const ready = () => !record.pending && isShown(record)
    const userIndex = record.messages.slice(0, index).findLastIndex(message => message.role === 'user')
    if (!ready() || userIndex < 0) return
    const previous = record.messages
    const later = previous.length - 1 - index
    if (later > 0) {
      const label = t('chat:panel.regenerate')
      if (!await confirm(t('chat:panel.regenerateConfirm', { count: later }), { title: label, confirmText: label })) return
      if (!ready() || record.messages !== previous) return
    }
    record.messages = previous.slice(0, userIndex + 1)
    answerAgain(record, previous)
  }

  function retryLast(record) {
    if (record.pending || !isShown(record)) return
    if (record.error?.partial) record.messages.pop()  // the unfinished answer, which the server did not save
    if (record.messages.at(-1)?.role === 'user') answerAgain(record)
  }

  function stop() {
    const view = state.current()
    const record = view.target ? recordOf(view) : null
    const pending = record?.pending
    if (!pending) return
    pending.stop?.({ cancelServer: true })
    finalizeReasoning(pending)
    stopReasoningTimer(pending)
    state.endStream(pending.token)
    record.pending = null
    if (pending.previous) record.messages = pending.previous
    else if (pending.text) {
      record.messages.push({
        role: 'assistant',
        content: pending.text,
        ...(pending.reasoning.trim() ? { reasoning: pending.reasoning.trim(), reasoningDurationMs: pending.reasoningDurationMs } : {}),
      })
    } else {
      record.messages.pop()
      if (!input.value.trim()) input.value = pending.question
      autosize()
    }
    toast(t('chat:panel.stopped'), 'info')
    renderThread({ keep: true })
  }

  // ── Composer ──
  function autosize() {
    input.style.height = 'auto'
    if (input.value) input.style.height = `${input.scrollHeight}px`
  }
  function labelExpand() {
    const expanded = expandButton.getAttribute('aria-expanded') === 'true'
    const label = expanded ? t('common:chatInput.collapse') : t('common:chatInput.expand')
    expandButton.setAttribute('aria-label', label)
    expandButton.title = label
  }
  expandButton.addEventListener('click', () => {
    const expanded = input.closest('.chat-input-box').classList.toggle('expanded')
    expandButton.setAttribute('aria-expanded', String(expanded))
    expandButton.innerHTML = icon(expanded ? 'shrink' : 'expand', 15)
    labelExpand()
    if (!expanded) autosize()
    input.focus()
  })

  // Typing `/` lists the skills, and more letters narrow the list.
  function closeCommands() {
    commandList.hidden = true
    input.removeAttribute('aria-activedescendant')
  }
  function markCommand(option) {
    for (const each of commandList.children) each.setAttribute('aria-selected', String(each === option))
    input.setAttribute('aria-activedescendant', option.id)
  }
  function renderCommands() {
    const { target } = state.get()
    const text = { a2ui: t('chat:composer.a2uiSkill'), sandbox: t('chat:composer.sandboxSkill') }
    const commands = listSlashCommands(input.value, availableSkillsForCurrent(target), a2uiPrefsFor(target))
    commandList.replaceChildren(...commands.map(({ name, description }) => {
      const option = element('div', 'ai-panel-command')
      option.id = `${idp}-command-${name}`
      option.setAttribute('role', 'option')
      option.append(element('strong', '', `/${name}`), element('span', '', text[name] || description))
      option.addEventListener('click', () => {
        input.value = `/${name} `
        input.dispatchEvent(new Event('input'))  // the same as typing it
      })
      return option
    }))
    if (!commands.length) return closeCommands()
    commandList.hidden = false
    markCommand(commandList.firstElementChild)
  }
  /** Whether the open list used the key. */
  function commandKey(event) {
    if (commandList.hidden || event.shiftKey) return false
    const marked = commandList.querySelector('[aria-selected="true"]')
    if (event.key === 'ArrowDown') markCommand(marked.nextElementSibling || commandList.firstElementChild)
    else if (event.key === 'ArrowUp') markCommand(marked.previousElementSibling || commandList.lastElementChild)
    else if (event.key === 'Enter' || event.key === 'Tab') marked.click()
    else if (event.key === 'Escape') closeCommands()
    else return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  commandList.addEventListener('mousedown', event => event.preventDefault())  // keeps the cursor in the input
  input.addEventListener('blur', closeCommands)

  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || commandKey(event)) return
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    void send()
  })
  skillToggleButton.addEventListener('click', () => {
    if (activeSkills.has('a2ui')) activeSkills.delete('a2ui')
    else activeSkills.add('a2ui')
    visualFormat = null
    renderChips()
    input.focus({ preventScroll: true })
  })
  input.addEventListener('input', () => {
    const trigger = extractInlineSlashSkillTrigger(input.value, availableSkillsForCurrent(state.get().target))
    if (trigger) {
      activeSkills.add(trigger.skillName)
      visualFormat = trigger.visualFormat ?? visualFormat  // another skill leaves the format alone
      input.value = trigger.remainder
      renderChips()
    }
    autosize()
    renderCommands()
  })
  input.addEventListener('focus', () => { renderChips(); renderCommands() })
  sendButton.addEventListener('click', () => {
    const view = state.current()
    if (view.target && recordOf(view).pending) stop()
    else void send()
  })

  // Citations open the passage in the target's own tab.
  messagesEl.addEventListener('click', event => {
    const link = event.target.closest('a[href^="http"]')
    if (link) { event.preventDefault(); openExternal(link.href); return }  // never navigate the app away
    const citation = event.target.closest('[data-page-citation]')
    const { target } = state.get()
    if (citation && target) adapterFor(target).onCitation?.(target, citation)
  })

  // Selecting text inside an answer offers to quote it into the next question.
  let selectedAnswerText = ''
  messagesEl.addEventListener('mouseup', () => setTimeout(() => {
    const selection = window.getSelection()
    const text = extractSelectionText(selection).trim()
    const anchor = selection?.anchorNode
    const bubble = (anchor?.nodeType === 1 ? anchor : anchor?.parentElement)?.closest('.chat-message.assistant .message-bubble')
    if (!text || !bubble || !messagesEl.contains(bubble) || !selection.rangeCount) { askSelection.hidden = true; return }
    const box = selection.getRangeAt(0).getBoundingClientRect()
    const rootBox = root.getBoundingClientRect()
    selectedAnswerText = text
    askSelection.hidden = false
    askSelection.style.top = `${Math.max(4, box.top - rootBox.top - askSelection.offsetHeight - 6)}px`
    askSelection.style.left = `${Math.min(Math.max(8, box.left - rootBox.left), rootBox.width - askSelection.offsetWidth - 8)}px`
  }, 0))
  messagesEl.addEventListener('scroll', () => { askSelection.hidden = true })
  askSelection.addEventListener('mousedown', event => event.preventDefault())
  askSelection.addEventListener('click', () => {
    const { target } = state.get()
    if (!target || !selectedAnswerText) return
    state.quote(target, { text: selectedAnswerText })
    window.getSelection()?.removeAllRanges()
    renderThread()
    input.focus({ preventScroll: true })
  })

  // ── Open / close / focus ──
  function setOpen(open, opts) {
    const effectiveOpen = inline ? true : Boolean(open)
    visibility.setOpen(effectiveOpen, opts)
    if (effectiveOpen) {
      if (!state.get().target) setListOpen(true)
      else if (!listEl.hidden) void refreshList()
      void showCurrent()
    }
  }

  // Suspended: closed with its topbar button hidden; lifting it reopens a panel it closed.
  let suspended = false
  let reopen = false
  function suspend(on) {
    if (on === suspended) return
    suspended = on
    toggleButton.hidden = on
    if (on) { reopen = visibility.isOpen(); setOpen(false, { immediate: true }) } else if (reopen) setOpen(true)
  }

  const targetOfTab = tab => {
    if (!tab) return null
    for (const adapter of Object.values(adapters)) {
      const target = adapter.targetOf?.(tab)
      if (target) return target
    }
    return null
  }
  const keyOf = target => (target ? `${target.kind}:${target.id}` : '')

  function focusTarget(target) {
    focusedKey = keyOf(target)
    activeSkills.clear()
    state.focus(target)
    if (visibility.isOpen()) {
      if (!target) setListOpen(true)
      else if (!listEl.hidden) void refreshList()
      void showCurrent()
    } else {
      renderChips()
    }
  }

  const api = {
    async open(opts = {}) {
      if (opts.target) {
        if (keyOf(opts.target) !== keyOf(state.get().target)) activeSkills.clear()
        if (opts.quote) state.quote(opts.target, opts.quote)
        else if (opts.conversationId) state.pick({ id: opts.conversationId, kind: opts.target.kind, target: opts.target.id, label: opts.target.label })
        else if (keyOf(opts.target) !== keyOf(state.get().target)) state.focus(opts.target)
        // Opened again on purpose (the same papers compared anew): removed papers come back.
        else state.clearExcluded()
        if (opts.quote === null) state.clearQuote()
      }
      const promptOverride = opts.promptOverride ?? null
      focusMessageId = opts.messageId ?? null
      setOpen(true)
      if (promptOverride == null && opts.question != null) { input.value = opts.question; autosize() }
      if (!opts.messageId) input.focus({ preventScroll: true })
      if (opts.send) await send({ promptOverride, uiAction: opts.uiAction || null })
    },
    /** Start an empty conversation on `target` (default: the shown one) and clear the draft. */
    newConversation(target, { preserveDraft = false } = {}) {
      if (target && keyOf(target) !== keyOf(state.get().target)) state.focus(target)
      activeSkills.clear()
      state.startNew()
      checked.add(state.current())
      state.clearQuote()
      if (!preserveDraft) {
        input.value = ''
        autosize()
      }
      setOpen(true)
      input.focus({ preventScroll: true })
    },
    busy() {
      const view = state.current()
      return Boolean(view.target && recordOf(view).pending)
    },
    draft: () => input.value,
    /** Pages call this when their selection or viewport changes the context the chips show. */
    contextChanged() {
      if (!visibility.isOpen()) return  // opening renders both
      renderHeader()
      renderChips()
    },
    close() { setOpen(false) },
    toggle() { if (!suspended) setOpen(!visibility.isOpen()) },
    /** Logout: stop answers and drop every cached thread so the next account sees nothing. */
    reset() {
      for (const record of records.values()) record.pending?.stop?.({ cancelServer: true })
      records.clear()
      activeSkills.clear()
      state.focus(null)
      focusedKey = null
      input.value = ''
      autosize()
      // The inline panel is always open; reopening would fetch the list with the session gone.
      if (!inline) setOpen(false, { immediate: true })
      reopen = false
      renderThread()
    },
    focusTab(tab) {
      // The AI Chats page chats in its own inline panel; the side panel steps aside there.
      const onChats = tab?.kind === 'page' && tab.target === 'chats'
      if (onChats) suspend(true)
      const target = targetOfTab(tab)
      const shown = state.get().target
      // A tab focus that lands on what open() already shows keeps its quote and conversation.
      if (keyOf(target) !== focusedKey && keyOf(target) !== keyOf(shown)) focusTarget(target)
      else {
        focusedKey = keyOf(target)
        if (target && keyOf(shown) === focusedKey && shown.label !== target.label) {
          shown.label = target.label
          renderHeader()
        }
      }
      if (!onChats) suspend(false)
    },
    handleShortcut(event) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return false
      if (!(event.ctrlKey || event.metaKey) || event.key?.toLowerCase() !== 'j') return false
      event.preventDefault()
      api.toggle()
      return true
    },
    isOpen: () => visibility.isOpen(),
    getVisibleConversation() {
      const current = state.get()
      return {
        isOpen: visibility.isOpen(),
        conversationId: current.conversationId || null,
        targetKind: current.target?.kind || null,
        targetId: current.target?.id || null,
      }
    },
    /** Confirm, then delete only the conversation (never its paper); true once deleted. */
    deleteConversation: row => removeConversation(row),
    state,
    adapterFor,
  }

  toggleButton.addEventListener('click', () => api.toggle())
  $(`#${idp}-close`)?.addEventListener('click', () => api.close())
  $(`#${idp}-new`).addEventListener('click', () => {
    state.startNew()
    checked.add(state.current())
    void showCurrent()
    input.focus({ preventScroll: true })
  })
  $(`#${idp}-menu`).addEventListener('click', event => {
    const { conversationId } = state.get()
    if (conversationId) headerMenu?.(event.currentTarget, conversationId)
  })
  listToggle.addEventListener('click', () => setListOpen(listEl.hidden))
  listEl.querySelectorAll('[data-list-scope]').forEach(button => button.addEventListener('click', () => {
    listScope = button.dataset.listScope
    void refreshList()
  }))
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !listEl.hidden && state.get().target) { event.stopPropagation(); setListOpen(false) }
  })
  document.addEventListener('easypaper:locale-changed', applyLabels)
  document.addEventListener('easypaper:ai-context-changed', () => api.contextChanged())
  window.addEventListener('easypaper:workspace-mode', () => api.contextChanged())
  window.addEventListener('storage', () => api.contextChanged())
  document.addEventListener('easypaper:conversation-deleted', ({ detail }) => forgetConversation(detail.id))
  document.addEventListener('easypaper:conversation-updated', ({ detail }) => {
    const record = detail.from !== api && records.get(detail.id)
    if (!record || record.pending) return
    record.loaded = false
    if (isShown(record) && visibility.isOpen()) void showCurrent()
  })
  applyLabels()
  void loadFeatureNamespaces('chat').then(applyLabels)
  void fetchSkillsAPI().then(list => { if (list?.length) { catalogSkills = list; renderChips() } }, () => {})
  if (inline) {
    listToggle.remove()
    focusTarget(null)
    return api
  }
  document.addEventListener('keydown', event => { api.handleShortcut(event) })
  document.querySelector('.workspace-topnav-actions')?.append(toggleButton)
  applyWidth()
  focusTarget(targetOfTab(tabs?.focusedTab?.()))
  window.__easypaperAiPanel = api
  return api
}
