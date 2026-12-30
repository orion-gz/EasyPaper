import { documentUiCopy } from '../documentUiCopy.js'
// AI Chats 워크스페이스 페이지 — 모든 종류(논문·비교·그래프·화이트보드·Paper2Code)의 AI 대화
// 목록을 왼쪽에, 고른 대화를 페이지 안의 인라인 AI 패널에 보여준다. 사이드 패널은 열지 않는다.
// 목록은 종류별로 거르거나, 논문별로 묶어 논문 하나를 고르면 그 논문의 대화 목록으로 밀려 들어간다.

import '../styles/ai-chats.css'
import { icon } from '../icons.js'
import { skel, skeletonLabel } from '../statusState.js'
import { formatDate, formatRelativeTime as intlFormatRelativeTime, t } from '../i18n.js'
import {
  deleteConversationAPI, deletePaperChatsAPI, listChatsAPI, setChatPinOrderAPI, updateConversationAPI, updatePaperChatsAPI,
} from '../api.js'
import { installAiPanel } from '../aiPanel/aiPanel.js'
import { fetchLibraryDoc } from '../library.js'
import { buildPaper2CodeRoute } from '../paper2code/paper2codeNav.js'
import { installPaneResizer } from '../paneResizer.js'
import { openChatItemMenu } from '../chatItemMenu.js'

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}

// The list's views: every conversation, one kind, or grouped by paper.
const VIEW_LABELS = {
  all: () => t('chat:chats.filter.all'),
  document: () => t('chat:chats.filter.document'),
  compare: () => t('chat:chats.filter.compare'),
  graph: () => t('chat:chats.filter.graph'),
  whiteboard: () => t('chat:chats.filter.whiteboard'),
  paper2code: () => t('chat:chats.filter.paper2code'),
  paper: () => t('chat:chats.filter.paper'),
}
const KINDS = ['document', 'compare', 'graph', 'whiteboard', 'paper2code']
// The general-documents mode has no Research Graph, whiteboard or Paper2Code page.
const RESEARCH_ONLY = new Set(['graph', 'whiteboard', 'paper2code'])
let renderGeneration = 0
let inlinePanel = null
let view = 'all'
let openPaper = null
// The last load: the panel's header menu and the list's actions work on it.
const page = { rows: [], papers: {}, mode: 'research', host: {} }

function formatRelativeTime(isoString) {
  if (!isoString) return '-'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '-'
  const diffMs = Date.now() - date.getTime()
  const day = Math.floor(diffMs / 86_400_000)
  if (day >= 7) return formatDate(date, { year: 'numeric', month: 'short', day: 'numeric' })
  return intlFormatRelativeTime(date)
}

// Where "open" goes for each kind. A comparison has no page of its own: its chat is the target.
const OPEN_TARGETS = {
  document: { label: () => t('chat:chats.open.document'), route: row => `#viewer?id=${encodeURIComponent(row.target)}` },
  graph: { label: () => t('chat:chats.open.graph'), route: () => '#graph' },
  whiteboard: { label: () => t('chat:chats.open.whiteboard'), route: row => `#whiteboard?board=${encodeURIComponent(row.target)}` },
  paper2code: { label: () => t('chat:chats.open.paper2code'), route: row => buildPaper2CodeRoute(row.target) },
}

const targetLabel = row => row.target_label || (row.kind === 'document' ? '' : t(`chat:panel.targets.${row.kind}`))
const lastActivity = row => row.last_message_at || row.created_at

// A list item is a conversation or a paper's group of them; both pin, open, rename, lock and delete.
function conversationItem(row) {
  const open = OPEN_TARGETS[row.kind]
  return {
    type: 'conv', id: row.id, row,
    title: row.title || t('chat:panel.untitled'),
    meta: [targetLabel(row), formatRelativeTime(lastActivity(row))],
    pin: row.pin_order ?? null, locked: Boolean(row.locked),
    openLabel: open && row.target ? documentUiCopy(open.label(), page.mode) : '',
    route: open && row.target ? open.route(row) : '',
  }
}

function paperItem(group) {
  const { paper } = group
  return {
    type: 'paper', id: group.id, group,
    title: paper.name || paper.title,
    meta: [paper.name ? paper.title : '', t('chat:chats.paperChats', { count: group.rows.length }), formatRelativeTime(lastActivity(group.rows[0]))],
    pin: paper.pin_order ?? null, locked: Boolean(paper.locked),
    openLabel: documentUiCopy(t('chat:chats.open.document'), page.mode),
    route: `#viewer?id=${encodeURIComponent(group.id)}`,
  }
}

function shownRows() {
  const kinds = KINDS.filter(kind => page.mode === 'research' || !RESEARCH_ONLY.has(kind))
  return page.rows.filter(row => kinds.includes(row.kind) && (!row.document_mode || row.document_mode === page.mode))
}

// Rows come newest first, so a group's first row is its latest chat.
function paperGroups(rows) {
  const groups = new Map()
  for (const row of rows) {
    for (const id of row.paper_ids || []) {
      const paper = page.papers[id]
      if (!paper || (paper.document_mode && paper.document_mode !== page.mode)) continue
      if (!groups.has(id)) groups.set(id, { id, paper, rows: [] })
      groups.get(id).rows.push(row)
    }
  }
  return [...groups.values()]
}

function itemsHtml(items) {
  if (!items.length) return `<div class="aic-state"><p>${escapeHtml(t('chat:panel.listEmpty'))}</p></div>`
  const pinned = items.filter(item => item.pin !== null).sort((a, b) => a.pin - b.pin)
  const ordered = [...pinned, ...items.filter(item => item.pin === null)]
  const activeId = inlinePanel?.state.get().conversationId
  const pinLabel = item => escapeHtml(item.pin !== null ? t('chat:chats.menu.unpin') : t('chat:chats.menu.pin'))
  const menuLabel = escapeHtml(t('chat:chats.menu.label'))
  return `<ul class="aic-rows">${ordered.map((item, index) => `
    <li class="aic-row${item.type === 'conv' && item.id === activeId ? ' active' : ''}${item.pin !== null ? ' pinned' : ''}${item.pin !== null && index === pinned.length - 1 && index < ordered.length - 1 ? ' last-pinned' : ''}"
      data-type="${item.type}" data-id="${escapeHtml(item.id)}"${item.pin !== null ? ` draggable="true" title="${escapeHtml(t('chat:chats.reorderHint'))}"` : ''}>
      <button type="button" class="aic-row-open">
        <span class="aic-row-title">${item.locked ? `${icon('lock', 12, 'class="aic-row-lock" aria-hidden="true"')}<span class="sr-only">${escapeHtml(t('chat:chats.locked'))}</span>` : ''}${escapeHtml(item.title)}</span>
        <span class="aic-row-meta">${escapeHtml(item.meta.filter(Boolean).join(' · '))}</span>
      </button>
      <button type="button" class="aic-row-btn aic-row-pin" data-action="pin" aria-pressed="${item.pin !== null}" aria-label="${pinLabel(item)}" title="${pinLabel(item)}">${icon('pin', 14)}</button>
      <button type="button" class="aic-row-btn" data-action="menu" aria-haspopup="menu" aria-expanded="false" aria-label="${menuLabel}" title="${menuLabel}">${icon('moreVertical', 14)}</button>
    </li>`).join('')}</ul>`
}

const pageEl = () => document.getElementById('page-chats')
const part = selector => pageEl()?.querySelector(selector)

function setDrilled(on) {
  part('.aic-slider')?.classList.toggle('drilled', on)
  part('.aic-pane-main').inert = on
  part('.aic-pane-detail').inert = !on
}

function renderViewPicker() {
  const kinds = KINDS.filter(kind => page.mode === 'research' || !RESEARCH_ONLY.has(kind))
  const views = ['all', ...kinds, 'paper']
  if (!views.includes(view)) view = 'all'
  part('.aic-view-select').innerHTML = views.map(name => `
    <option value="${name}"${name === view ? ' selected' : ''}>${escapeHtml(documentUiCopy(VIEW_LABELS[name](), page.mode))}</option>`).join('')
}

function renderList() {
  const main = part('.aic-pane-main')
  if (!main) return
  if (!page.rows.length) {
    main.innerHTML = `
      <div class="aic-state">
        <div class="aic-state-icon">${icon('messageCircle', 32)}</div>
        <p>AI와 나눈 대화가 없습니다</p>
        <p class="aic-state-sub">${documentUiCopy('논문 뷰어에서 AI 어시스턴트에게 질문을 시작해 보세요', page.mode)}</p>
      </div>
    `
    openPaper = null
    setDrilled(false)
    return
  }
  const rows = shownRows()
  if (view !== 'paper') {
    openPaper = null
    main.innerHTML = itemsHtml(rows.filter(row => view === 'all' || row.kind === view).map(conversationItem))
    setDrilled(false)
    return
  }
  const groups = paperGroups(rows)
  main.innerHTML = itemsHtml(groups.map(paperItem))
  const group = groups.find(candidate => candidate.id === openPaper)
  if (group) {
    part('.aic-detail-title').textContent = paperItem(group).title
    part('.aic-detail-list').innerHTML = itemsHtml(group.rows.map(conversationItem))
  } else openPaper = null
  setDrilled(Boolean(group))
}

async function reload() {
  try {
    const data = await listChatsAPI()
    page.rows = data.conversations || []
    page.papers = data.papers || {}
  } catch (error) {
    page.host.toast?.(error.message, 'error')
    return
  }
  renderList()
}

function openRow(row) {
  inlinePanel.open({ target: { kind: row.kind, id: row.target, label: targetLabel(row) }, conversationId: row.id })
  pageEl().querySelectorAll('.aic-row[data-type="conv"]').forEach(el => el.classList.toggle('active', el.dataset.id === row.id))
}

function findItem(li) {
  if (li.dataset.type === 'paper') {
    const group = paperGroups(shownRows()).find(candidate => candidate.id === li.dataset.id)
    return group && paperItem(group)
  }
  const row = page.rows.find(candidate => candidate.id === li.dataset.id)
  return row && conversationItem(row)
}

// The other panel and this page's inline panel reload (or drop) a conversation renamed or deleted here.
const announce = id => document.dispatchEvent(new CustomEvent('easypaper:conversation-updated', { detail: { id } }))

async function act(item, action) {
  const { toast = () => {}, confirm = async () => true, prompt = async () => null } = page.host
  const isConversation = item.type === 'conv'
  const update = changes => (isConversation ? updateConversationAPI(item.id, changes) : updatePaperChatsAPI(item.id, changes))
  const removed = isConversation ? [item.id] : item.group.rows.filter(row => !row.locked).map(row => row.id)
  try {
    if (action === 'open') {
      location.hash = item.route
      return
    } else if (action === 'pin') await update({ pinned: item.pin === null })
    else if (action === 'lock') await update({ locked: !item.locked })
    else if (action === 'rename') {
      const title = await prompt({ title: t('chat:chats.renameTitle'), label: t('chat:chats.renameLabel'), value: item.title, confirmText: t('chat:chats.renameSave') })
      if (!title || title === item.title) return
      // A paper group named after its own paper goes back to following the paper's title.
      await update({ title: isConversation || title !== item.group.paper.title ? title : '' })
    } else if (action === 'delete') {
      const message = isConversation
        ? t('chat:panel.deleteConfirm', { title: item.title })
        : t('chat:chats.deletePaperConfirm', { title: item.title, count: removed.length })
      if (!await confirm(message)) return
      if (isConversation) await deleteConversationAPI(item.id)
      else {
        const { kept } = await deletePaperChatsAPI(item.id)
        if (kept) toast(t('chat:chats.keptLocked', { count: kept }), 'info')
      }
    } else return
  } catch (error) {
    toast(error.message, 'error')
    return
  }
  if (action === 'rename' && isConversation) announce(item.id)
  if (action === 'delete') removed.forEach(announce)
  await reload()
}

async function showMenu(button, item) {
  const action = await openChatItemMenu(button, { pinned: item.pin !== null, locked: item.locked, openLabel: item.openLabel })
  if (action) await act(item, action)
}

// Pinned items keep the order the user drags them into; `after` drops below the target.
async function movePinned(type, id, targetId, after) {
  const entries = type === 'conv' ? page.rows.map(row => [row.id, row]) : Object.entries(page.papers)
  const order = entries.filter(([, value]) => value.pin_order != null)
    .sort((a, b) => a[1].pin_order - b[1].pin_order).map(([key]) => key)
  if (!order.includes(id) || !order.includes(targetId) || id === targetId) return
  order.splice(order.indexOf(id), 1)
  order.splice(order.indexOf(targetId) + (after ? 1 : 0), 0, id)
  for (const [key, value] of entries) if (value.pin_order != null) value.pin_order = order.indexOf(key)
  renderList()
  try {
    await setChatPinOrderAPI(type === 'conv' ? { conversations: order } : { papers: order })
  } catch (error) {
    page.host.toast?.(error.message, 'error')
    await reload()
  }
}

function drill(id) {
  openPaper = id
  renderList()
  part('.aic-back-btn')?.focus({ preventScroll: true })
}

function back() {
  const id = openPaper
  openPaper = null
  setDrilled(false)
  part(`.aic-pane-main .aic-row[data-id="${CSS.escape(id || '')}"] .aic-row-open`)?.focus({ preventScroll: true })
}

function installListEvents(viewport) {
  viewport.addEventListener('click', event => {
    if (event.target.closest('.aic-back-btn')) return back()
    const li = event.target.closest('.aic-row')
    const item = li && findItem(li)
    if (!item) return
    const action = event.target.closest('[data-action]')?.dataset.action
    if (action === 'pin') void act(item, 'pin')
    else if (action === 'menu') void showMenu(event.target.closest('[data-action]'), item)
    else if (event.target.closest('.aic-row-open')) {
      if (item.type === 'paper') drill(item.id)
      else openRow(item.row)
    }
  })
  // Alt+↑/↓ moves a pinned item, the keyboard's way of dragging it.
  viewport.addEventListener('keydown', event => {
    const li = event.target.closest('.aic-row.pinned')
    if (!li || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    const down = event.key === 'ArrowDown'
    const sibling = down ? li.nextElementSibling : li.previousElementSibling
    if (!sibling?.classList.contains('pinned')) return
    event.preventDefault()
    const pane = li.closest('.aic-pane')
    void movePinned(li.dataset.type, li.dataset.id, sibling.dataset.id, down).then(() => {
      pane.querySelector(`.aic-row[data-id="${CSS.escape(li.dataset.id)}"] .aic-row-open`)?.focus({ preventScroll: true })
    })
  })
  let dragged = null
  const clearMarks = () => viewport.querySelectorAll('.drop-before, .drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'))
  const dropTarget = event => {
    const li = event.target.closest('.aic-row.pinned')
    return dragged && li && li !== dragged && li.parentElement === dragged.parentElement ? li : null
  }
  viewport.addEventListener('dragstart', event => {
    dragged = event.target.closest?.('.aic-row.pinned') || null
    if (!dragged) return
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', dragged.dataset.id)
    dragged.classList.add('dragging')
  })
  viewport.addEventListener('dragover', event => {
    const li = dropTarget(event)
    if (!li) return
    event.preventDefault()
    const box = li.getBoundingClientRect()
    clearMarks()
    li.classList.add(event.clientY > box.top + box.height / 2 ? 'drop-after' : 'drop-before')
  })
  viewport.addEventListener('drop', event => {
    const li = dropTarget(event)
    if (!li) return
    event.preventDefault()
    const box = li.getBoundingClientRect()
    void movePinned(dragged.dataset.type, dragged.dataset.id, li.dataset.id, event.clientY > box.top + box.height / 2)
  })
  viewport.addEventListener('dragend', () => {
    dragged?.classList.remove('dragging')
    dragged = null
    clearMarks()
  })
}

async function headerMenu(button, conversationId) {
  if (!page.rows.some(row => row.id === conversationId)) await reload()
  const row = page.rows.find(candidate => candidate.id === conversationId)
  if (row) await showMenu(button, conversationItem(row))
}

// A conversation the inline panel starts or answers in moves to the top of the list.
document.addEventListener('easypaper:conversation-updated', ({ detail }) => {
  if (detail?.from && inlinePanel && pageEl()?.classList.contains('active')) void reload()
})

/**
 * host: { adapters, toast, confirm, prompt } for the inline panel and the list's menus;
 * `preselectDoc` opens that paper's latest conversation (the `#chat?id=` deep link).
 */
export async function renderAiChatsPage(documentMode = 'research', { adapters, toast, confirm, prompt, preselectDoc = null } = {}) {
  const container = pageEl()
  if (!container) return
  const generation = ++renderGeneration
  const isCurrent = () => generation === renderGeneration
  page.mode = documentMode
  page.host = { adapters, toast, confirm, prompt }

  // The shell and its inline panel are built once; later visits refresh the list only.
  if (!inlinePanel || !container.querySelector('#ai-panel-inline')) {
    container.innerHTML = `
      <div class="aic-page">
        <div class="aic-layout">
          <section class="aic-list-col">
            <div class="aic-list-header">
              <h3>${escapeHtml(t('chat:chats.listTitle'))}</h3>
              <div class="list-header-picker"><select class="aic-view-select" aria-label="${escapeHtml(t('chat:chats.viewLabel'))}"></select></div>
            </div>
            <div class="aic-viewport">
              <div class="aic-slider">
                <div class="aic-pane aic-pane-main"></div>
                <div class="aic-pane aic-pane-detail" inert>
                  <div class="aic-detail-bar">
                    <button type="button" class="aic-back-btn" aria-label="${escapeHtml(documentUiCopy(t('chat:chats.backToPapers'), documentMode))}">${icon('chevronLeft', 16)}</button>
                    <span class="aic-detail-title"></span>
                  </div>
                  <div class="aic-detail-list"></div>
                </div>
              </div>
            </div>
          </section>
          <div class="pane-resizer"></div>
          <section class="aic-chat-col"></section>
        </div>
      </div>
    `
    installPaneResizer(container.querySelector('.aic-layout > .pane-resizer'), { pane: container.querySelector('.aic-list-col'), storageKey: 'easypaper_ai_chats_list_width', min: 340 })
    installListEvents(container.querySelector('.aic-viewport'))
    container.querySelector('.aic-view-select').addEventListener('change', event => {
      view = event.target.value
      openPaper = null
      renderList()
    })
    inlinePanel = installAiPanel({ tabs: null, adapters, toast, confirm, inline: container.querySelector('.aic-chat-col'), headerMenu })
  }
  renderViewPicker()
  const main = container.querySelector('.aic-pane-main')
  setDrilled(false)
  main.innerHTML = `${skeletonLabel(t('common:status.loading'))}<div class="aic-rows">${
    `<div class="skel-aic-row skel-card"><div class="skel-stack" style="flex:1;gap:7px;padding:8px 4px 8px 10px">${skel('72%', 13)}${skel('46%', 11)}</div></div>`.repeat(8)}</div>`
  try {
    const data = await listChatsAPI()
    page.rows = data.conversations || []
    page.papers = data.papers || {}
  } catch (err) {
    if (!isCurrent()) return
    console.error('AI 채팅 세션 목록 로드 실패:', err)
    main.innerHTML = `
      <div class="aic-state aic-state-error">
        <div class="aic-state-icon">${icon('alertTriangle', 32)}</div>
        <p>채팅 세션을 불러오지 못했습니다</p>
        <button type="button" class="aic-retry-btn" id="aic-retry-btn">다시 시도</button>
      </div>
    `
    main.querySelector('#aic-retry-btn').onclick = () => renderAiChatsPage(documentMode, { adapters, toast, confirm, prompt })
    return
  }
  if (!isCurrent()) return
  renderList()
  if (!preselectDoc) return
  const preselected = page.rows.find(row => row.kind === 'document' && row.target === preselectDoc)
  if (preselected) return openRow(preselected)
  const doc = await fetchLibraryDoc(preselectDoc).catch(() => null)
  if (doc && isCurrent()) inlinePanel.open({ target: { kind: 'document', id: doc.id, label: doc.metadata?.title || doc.filename } })
}

/** Logout: stop the inline panel's answers and drop the page, so the next account starts clean. */
export function resetAiChatsPage() {
  inlinePanel?.reset()
  inlinePanel = null
  page.rows = []
  page.papers = {}
  openPaper = null
  document.getElementById('page-chats')?.replaceChildren()
}

export function getInlineChatVisibility() {
  return inlinePanel?.getVisibleConversation?.() || null
}

export function openInlineConversationById(conversationId, messageId = null) {
  if (!inlinePanel || !conversationId) return false
  const row = page.rows.find(item => item.id === conversationId)
  if (!row) return false
  openRow(row)
  if (messageId != null) {
    inlinePanel.open({
      target: targetOf(row),
      conversationId: row.id,
      messageId,
    })
  }
  return true
}
