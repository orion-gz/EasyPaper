import { documentUiCopy } from '../documentUiCopy.js'
// AI Chats 워크스페이스 페이지 — 모든 종류(논문·비교·그래프·화이트보드·Paper2Code)의 AI 대화
// 목록을 왼쪽에, 고른 대화를 페이지 안의 인라인 AI 패널에 보여준다. 사이드 패널은 열지 않는다.

import '../styles/ai-chats.css'
import { icon } from '../icons.js'
import { t } from '../i18n.js'
import { listConversationsAPI } from '../api.js'
import { installAiPanel } from '../aiPanel/aiPanel.js'
import { fetchLibraryDoc } from '../library.js'
import { installPaneResizer } from '../paneResizer.js'

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}

const FILTER_LABELS = {
  all: () => t('chat:chats.filter.all'),
  document: () => t('chat:chats.filter.document'),
  compare: () => t('chat:chats.filter.compare'),
  graph: () => t('chat:chats.filter.graph'),
  whiteboard: () => t('chat:chats.filter.whiteboard'),
  paper2code: () => t('chat:chats.filter.paper2code'),
}
const KINDS = Object.keys(FILTER_LABELS)
// The general-documents mode has no Research Graph, whiteboard or Paper2Code page.
const RESEARCH_ONLY = new Set(['graph', 'whiteboard', 'paper2code'])
let renderGeneration = 0
let inlinePanel = null
let kindFilter = 'all'

function formatRelativeTime(isoString) {
  if (!isoString) return '-'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '-'
  const diffMs = Date.now() - date.getTime()
  const min = Math.floor(diffMs / 60000)
  if (min < 1) return '방금 전'
  if (min < 60) return `${min}분 전`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour}시간 전`
  const day = Math.floor(hour / 24)
  if (day === 1) return '어제'
  if (day < 7) return `${day}일 전`
  return date.toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' })
}

const targetLabel = row => row.target_label || (row.kind === 'document' ? '' : t(`chat:panel.targets.${row.kind}`))

/**
 * host: { adapters, toast, confirm } for the inline panel; `preselectDoc` opens that
 * paper's latest conversation (the `#chat?id=` deep link).
 */
export async function renderAiChatsPage(documentMode = 'research', { adapters, toast, confirm, preselectDoc = null } = {}) {
  const container = document.getElementById('page-chats')
  if (!container) return
  const generation = ++renderGeneration
  const isCurrent = () => generation === renderGeneration

  // The shell and its inline panel are built once; later visits refresh the list only.
  if (!inlinePanel || !container.querySelector('#ai-panel-inline')) {
    container.innerHTML = `
      <div class="aic-page">
        <div class="aic-layout">
          <section class="aic-list-col">
            <div class="aic-list-header"><h3>${escapeHtml(t('chat:chats.listTitle'))}</h3></div>
            <div class="aic-filters" role="tablist"></div>
            <div class="aic-body"></div>
          </section>
          <div class="pane-resizer"></div>
          <section class="aic-chat-col"></section>
        </div>
      </div>
    `
    installPaneResizer(container.querySelector('.aic-layout > .pane-resizer'), { pane: container.querySelector('.aic-list-col'), storageKey: 'easypaper_ai_chats_list_width', min: 340 })
    inlinePanel = installAiPanel({ tabs: null, adapters, toast, confirm, inline: container.querySelector('.aic-chat-col') })
  }
  const filtersEl = container.querySelector('.aic-filters')
  const bodyEl = container.querySelector('.aic-body')
  const kinds = KINDS.filter(kind => documentMode === 'research' || !RESEARCH_ONLY.has(kind))
  if (!kinds.includes(kindFilter)) kindFilter = 'all'
  let rows = []

  function renderFilters() {
    filtersEl.innerHTML = kinds.map(kind => `
      <button type="button" role="tab" class="aic-tab-btn${kind === kindFilter ? ' active' : ''}" data-kind-filter="${kind}" aria-selected="${kind === kindFilter}">${escapeHtml(FILTER_LABELS[kind]())}</button>
    `).join('')
  }

  function renderRows() {
    const shown = rows.filter(row => kinds.includes(row.kind) && (kindFilter === 'all' || row.kind === kindFilter)
      && (!row.document_mode || row.document_mode === documentMode))
    if (!rows.length) {
      bodyEl.innerHTML = `
        <div class="aic-state">
          <div class="aic-state-icon">${icon('messageCircle', 32)}</div>
          <p>AI와 나눈 대화가 없습니다</p>
          <p class="aic-state-sub">${documentUiCopy('논문 뷰어에서 AI 어시스턴트에게 질문을 시작해 보세요', documentMode)}</p>
        </div>
      `
      return
    }
    const activeId = inlinePanel.state.get().conversationId
    bodyEl.innerHTML = shown.length ? `<ul class="aic-rows">${shown.map(row => `
      <li class="aic-row${row.id === activeId ? ' active' : ''}" data-conversation="${escapeHtml(row.id)}">
        <div class="aic-row-main">
          <span class="aic-row-title">${escapeHtml(row.title || t('chat:panel.untitled'))}</span>
          <span class="aic-row-meta">${escapeHtml([targetLabel(row), formatRelativeTime(row.last_message_at || row.created_at)].filter(Boolean).join(' · '))}</span>
        </div>
        <button type="button" class="aic-action-btn aic-action-icon" data-action="delete" aria-label="${escapeHtml(t('chat:panel.deleteTitle'))}" title="${escapeHtml(t('chat:panel.deleteTitle'))}">${icon('trash2', 14)}</button>
      </li>
    `).join('')}</ul>` : `<div class="aic-state"><p>${escapeHtml(t('chat:panel.listEmpty'))}</p></div>`
  }

  function openRow(row) {
    inlinePanel.open({ target: { kind: row.kind, id: row.target, label: targetLabel(row) }, conversationId: row.id })
    bodyEl.querySelectorAll('.aic-row').forEach(el => el.classList.toggle('active', el.dataset.conversation === row.id))
  }

  filtersEl.onclick = event => {
    const button = event.target.closest('[data-kind-filter]')
    if (!button) return
    kindFilter = button.dataset.kindFilter
    renderFilters()
    renderRows()
  }
  bodyEl.onclick = async event => {
    const item = event.target.closest('[data-conversation]')
    const row = item && rows.find(candidate => candidate.id === item.dataset.conversation)
    if (!row) return
    if (!event.target.closest('[data-action="delete"]')) return openRow(row)
    if (!await inlinePanel.deleteConversation(row)) return
    rows = rows.filter(candidate => candidate.id !== row.id)
    renderRows()
  }

  renderFilters()
  bodyEl.innerHTML = `<div class="aic-state" role="status">${icon('refreshCw', 20)}</div>`
  try {
    rows = (await listConversationsAPI()) || []
  } catch (err) {
    if (!isCurrent()) return
    console.error('AI 채팅 세션 목록 로드 실패:', err)
    bodyEl.innerHTML = `
      <div class="aic-state aic-state-error">
        <div class="aic-state-icon">${icon('alertTriangle', 32)}</div>
        <p>채팅 세션을 불러오지 못했습니다</p>
        <button type="button" class="aic-retry-btn" id="aic-retry-btn">다시 시도</button>
      </div>
    `
    bodyEl.querySelector('#aic-retry-btn').onclick = () => renderAiChatsPage(documentMode, { adapters, toast, confirm })
    return
  }
  if (!isCurrent()) return
  renderRows()
  if (!preselectDoc) return
  const preselected = rows.find(row => row.kind === 'document' && row.target === preselectDoc)
  if (preselected) return openRow(preselected)
  const doc = await fetchLibraryDoc(preselectDoc).catch(() => null)
  if (doc && isCurrent()) inlinePanel.open({ target: { kind: 'document', id: doc.id, label: doc.metadata?.title || doc.filename } })
}

/** Logout: stop the inline panel's answers and drop the page, so the next account starts clean. */
export function resetAiChatsPage() {
  inlinePanel?.reset()
  inlinePanel = null
  document.getElementById('page-chats')?.replaceChildren()
}
