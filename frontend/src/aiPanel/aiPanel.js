// One AI panel for every tab. It lives in the shell, follows the focused tab (or split
// pane), and shows conversations bound to that tab's target. Each target kind plugs in
// through an adapter (see documentAdapter.js).
import { loadFeatureNamespaces, t } from '../i18n.js'
import { icon } from '../icons.js'
import { deleteConversationAPI, listConversationsAPI } from '../api.js'
import { createPanelState } from './panelState.js'
import '../styles/ai-panel.css'

const WIDTH_KEY = 'easypaper_ai_panel_width'
const MIN_WIDTH = 320
const MAX_WIDTH = 640
const DEFAULT_WIDTH = 400

const clampWidth = value => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Number(value) || DEFAULT_WIDTH))
const readWidth = () => {
  try { return clampWidth(localStorage.getItem(WIDTH_KEY)) } catch { return DEFAULT_WIDTH }
}

export function installAiPanel({ tabs, adapters, toast = () => {}, confirm = async () => true }) {
  const state = createPanelState({ storage: (() => { try { return localStorage } catch { return null } })() })
  const adapterFor = target => (target ? adapters[target.kind] : null)
  let focusedKey = null
  let listScope = 'target'
  let listRows = []
  let width = readWidth()

  const toggleButton = document.createElement('button')
  toggleButton.type = 'button'
  toggleButton.id = 'ai-panel-toggle'
  toggleButton.className = 'ai-panel-toggle'
  toggleButton.setAttribute('aria-controls', 'ai-panel')
  toggleButton.setAttribute('aria-expanded', 'false')
  toggleButton.innerHTML = icon('sparkles', 18)

  const root = document.createElement('aside')
  root.id = 'ai-panel'
  root.className = 'ai-panel'
  root.hidden = true
  root.innerHTML = `
    <div class="ai-panel-resizer" role="separator" aria-orientation="vertical" tabindex="0"></div>
    <header class="ai-panel-header">
      <button type="button" id="ai-panel-list-toggle" class="ai-panel-icon-btn" aria-controls="ai-panel-list" aria-expanded="false">${icon('list', 16)}</button>
      <div class="ai-panel-heading">
        <span class="ai-panel-target"></span>
        <span class="ai-panel-conv-title"></span>
      </div>
      <button type="button" id="ai-panel-new" class="ai-panel-icon-btn">${icon('plus', 16)}</button>
      <button type="button" id="ai-panel-close" class="ai-panel-icon-btn">${icon('x', 16)}</button>
    </header>
    <div id="ai-panel-list" class="ai-panel-list" hidden>
      <div class="ai-panel-list-scope" role="tablist">
        <button type="button" role="tab" data-list-scope="target"></button>
        <button type="button" role="tab" data-list-scope="all"></button>
      </div>
      <p class="ai-panel-list-empty" hidden></p>
      <ul class="ai-panel-list-items"></ul>
    </div>
    <p class="ai-panel-no-target" hidden></p>
    <div id="ai-panel-messages" class="chat-messages ai-panel-messages" aria-live="polite"></div>
    <div class="chat-input-area ai-panel-composer">
      <div id="ai-panel-chips" class="ai-panel-chips"></div>
      <div class="chat-input-box" data-slot="prompt-input">
        <textarea id="ai-panel-input" class="chat-input-textarea" rows="1"></textarea>
        <div class="chat-input-footer">
          <div class="chat-input-actions">
            <button type="button" id="ai-panel-send" class="chat-send-btn" data-state="idle">${icon('arrowRight', 15)}</button>
          </div>
        </div>
      </div>
    </div>`
  document.body.append(root)
  const $ = selector => root.querySelector(selector)
  const listEl = $('#ai-panel-list')
  const listToggle = $('#ai-panel-list-toggle')
  const input = $('#ai-panel-input')
  const sendButton = $('#ai-panel-send')

  function applyLabels() {
    toggleButton.setAttribute('aria-label', t('chat:panel.toggle'))
    toggleButton.title = t('chat:panel.toggleShortcut')
    root.setAttribute('aria-label', t('chat:panel.title'))
    listToggle.setAttribute('aria-label', t('chat:panel.list'))
    $('#ai-panel-new').setAttribute('aria-label', t('chat:panel.new'))
    $('#ai-panel-close').setAttribute('aria-label', t('chat:panel.close'))
    $('.ai-panel-resizer').setAttribute('aria-label', t('chat:panel.resize'))
    $('[data-list-scope="target"]').textContent = t('chat:panel.listThis')
    $('[data-list-scope="all"]').textContent = t('chat:panel.listAll')
    $('.ai-panel-no-target').textContent = t('chat:panel.noTarget')
    input.placeholder = t('chat:placeholder')
    sendButton.setAttribute('aria-label', t('chat:composer.send'))
    renderHeader()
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
  resizer.addEventListener('pointerdown', event => {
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
  resizer.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    width = clampWidth(width + (event.key === 'ArrowLeft' ? 16 : -16))
    applyWidth()
    try { localStorage.setItem(WIDTH_KEY, String(width)) } catch { /* convenience */ }
  })
  window.addEventListener('resize', () => { if (!root.hidden) placeBelowTopbar() })

  // ── Header and list ──
  const currentRow = () => listRows.find(row => row.id === state.get().conversationId)
  function renderHeader() {
    const { target, conversationId } = state.get()
    $('.ai-panel-target').textContent = target?.label || t('chat:panel.allConversations')
    $('.ai-panel-conv-title').textContent = conversationId ? (currentRow()?.title || '') : t('chat:panel.newConversation')
    $('.ai-panel-no-target').hidden = Boolean(target)
    root.classList.toggle('has-target', Boolean(target))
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
    try {
      listRows = (await listConversationsAPI(scope === 'target' ? { kind: target.kind, target: target.id } : {})) || []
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
      meta.textContent = [scope === 'all' ? row.target_label : '', formatWhen(row.last_message_at || row.created_at)]
        .filter(Boolean).join(' · ')
      open.append(title, meta)
      open.addEventListener('click', () => pickConversation(row))
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'ai-panel-list-delete ai-panel-icon-btn'
      remove.setAttribute('aria-label', t('chat:panel.delete'))
      remove.innerHTML = icon('x', 14)
      remove.addEventListener('click', () => removeConversation(row))
      item.append(open, remove)
      return item
    }))
    listEl.querySelector('.ai-panel-list-empty').hidden = listRows.length > 0
    listEl.querySelector('.ai-panel-list-empty').textContent = t('chat:panel.listEmpty')
    renderHeader()
  }

  function setListOpen(open) {
    listEl.hidden = !open
    listToggle.setAttribute('aria-expanded', String(open))
    root.classList.toggle('list-open', open)
    if (open) void refreshList()
  }

  function pickConversation(row) {
    state.pick({ ...row, label: row.target_label })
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
    forgetConversation(row.id)
    await refreshList()
  }

  function forgetConversation(id) {
    const showing = state.get().conversationId === id
    state.forget(id)
    if (showing) void showCurrent()
  }

  // ── Thread (filled in by the send flow) ──
  async function showCurrent() {
    renderHeader()
    if (!state.get().target && !root.hidden) setListOpen(true)
  }

  // ── Open / close / focus ──
  function setOpen(open) {
    if (open) placeBelowTopbar()
    root.hidden = !open
    document.body.classList.toggle('ai-panel-open', open)
    toggleButton.setAttribute('aria-expanded', String(open))
    if (open) {
      if (!state.get().target) setListOpen(true)
      else if (!listEl.hidden) void refreshList()
      void showCurrent()
    }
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
    state.focus(target)
    if (!root.hidden) {
      if (!target) setListOpen(true)
      else if (!listEl.hidden) void refreshList()
      void showCurrent()
    }
  }

  const api = {
    open(opts = {}) {
      if (opts.target) {
        if (opts.quote) state.quote(opts.target, opts.quote)
        else if (opts.conversationId) state.pick({ id: opts.conversationId, kind: opts.target.kind, target: opts.target.id, label: opts.target.label })
        else if (keyOf(opts.target) !== keyOf(state.get().target)) state.focus(opts.target)
      }
      setOpen(true)
      if (opts.question) input.value = opts.question
      input.focus({ preventScroll: true })
    },
    close() { setOpen(false) },
    toggle() { setOpen(root.hidden) },
    focusTab(tab) {
      const target = targetOfTab(tab)
      if (keyOf(target) !== focusedKey) return focusTarget(target)
      const shown = state.get().target
      if (target && keyOf(shown) === focusedKey && shown.label !== target.label) {
        shown.label = target.label
        renderHeader()
      }
    },
    handleShortcut(event) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return false
      if (!(event.ctrlKey || event.metaKey) || event.key?.toLowerCase() !== 'j') return false
      event.preventDefault()
      api.toggle()
      return true
    },
    state,
    adapterFor,
  }

  toggleButton.addEventListener('click', () => api.toggle())
  $('#ai-panel-close').addEventListener('click', () => api.close())
  $('#ai-panel-new').addEventListener('click', () => {
    state.startNew()
    void showCurrent()
    input.focus({ preventScroll: true })
  })
  listToggle.addEventListener('click', () => setListOpen(listEl.hidden))
  listEl.querySelectorAll('[data-list-scope]').forEach(button => button.addEventListener('click', () => {
    listScope = button.dataset.listScope
    void refreshList()
  }))
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !listEl.hidden && state.get().target) { event.stopPropagation(); setListOpen(false) }
  })
  document.addEventListener('keydown', event => { api.handleShortcut(event) })
  document.addEventListener('easypaper:locale-changed', applyLabels)

  document.querySelector('.workspace-topnav-actions')?.append(toggleButton)
  applyWidth()
  applyLabels()
  void loadFeatureNamespaces('chat').then(applyLabels)
  focusTarget(targetOfTab(tabs.focusedTab?.()))
  window.__easypaperAiPanel = api
  return api
}
