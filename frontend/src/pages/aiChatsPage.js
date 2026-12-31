import { documentUiCopy } from '../documentUiCopy.js'
// AI Chats 워크스페이스 페이지 — 대화(`대화`)와 보관된 인터랙티브 아티팩트(`아티팩트`)를
// 하나의 통합 워크스페이스에서 관리한다. 왼쪽 목록의 모드 전환 탭으로 두 보기를 오가되,
// 인라인 AI 패널(`#ai-panel-inline`)은 DOM에서 분리하지 않고 숨김 토글만 하여
// 진행 중인 스트리밍 답변이 끊기지 않게 한다.

import '../styles/ai-chats.css'
import { icon } from '../icons.js'
import { skel, skeletonLabel } from '../statusState.js'
import { formatDate, formatRelativeTime as intlFormatRelativeTime, t } from '../i18n.js'
import {
  deleteArtifactAPI,
  deleteConversationAPI,
  deletePaperChatsAPI,
  getArtifactAPI,
  listArtifactsAPI,
  listChatsAPI,
  setArtifactPinOrderAPI,
  setChatPinOrderAPI,
  updateArtifactAPI,
  updateConversationAPI,
  updatePaperChatsAPI,
} from '../api.js'
import { installAiPanel } from '../aiPanel/aiPanel.js'
import { formatChatHtml } from '../aiPanel/chatFormat.js'
import { fetchLibraryDoc } from '../library.js'
import { getModeSetting } from '../modeSettings.js'
import { buildPaper2CodeRoute } from '../paper2code/paper2codeNav.js'
import { installPaneResizer } from '../paneResizer.js'
import { openChatItemMenu } from '../chatItemMenu.js'
import { applyKatexToElement } from '../textFormat.js'
import { cleanupA2uiSurfaces, renderA2uiSurface } from '../a2ui/a2uiRenderer.js'
import { exportArtifactHtml, exportArtifactPng } from '../a2ui/artifactExport.js'
import {
  artifactSourceToChatKind,
  canExportArtifactPng,
  filterArtifacts,
  groupArtifactsByPaper,
  resolveArtifactAgentTarget,
} from '../artifactsModel.js'

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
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
const ARTIFACT_FILTER_LABELS = {
  all: () => t('chat:artifacts.filterAll'),
  pinned: () => t('chat:artifacts.filterPinned'),
  chat: () => t('chat:artifacts.filterChat'),
  brief: () => t('chat:artifacts.filterBrief'),
  paper: () => t('chat:artifacts.filterPaper'),
}
const KINDS = ['document', 'compare', 'graph', 'whiteboard', 'paper2code']
const ARTIFACT_FILTERS = ['all', 'pinned', 'chat', 'brief', 'paper']
// The general-documents mode has no Research Graph, whiteboard or Paper2Code page.
const RESEARCH_ONLY = new Set(['graph', 'whiteboard', 'paper2code'])
const ARTIFACT_SEARCH_DEBOUNCE_MS = 180

let renderGeneration = 0
let artifactLoadGeneration = 0
let artifactListGeneration = 0
let artifactSearchGeneration = 0
let artifactSearchTimer = null
let inlinePanel = null
let workspaceMode = 'chats' // 'chats' | 'artifacts'
let view = 'all'
let artifactFilter = 'all'
let artifactQuery = ''
let openPaper = null
let selectedArtifactId = null
let selectedArtifactDetail = null
let activeArtifactMenu = null
let artifactListLoaded = false
let artifactListError = false

// The last load: the panel's header menu and the list's actions work on it.
const page = {
  rows: [],
  papers: {},
  artifacts: [],
  artifactSearchRows: null,
  artifactPapers: {},
  artifactCount: 0,
  mode: 'research',
  host: {},
}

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
const artifactKindLabel = kind => (kind === 'sandbox_visual' ? 'HTML' : 'A2UI')

function artifactSourceLabel(sourceKind) {
  if (sourceKind === 'brief') return t('chat:artifacts.sourceBrief')
  if (sourceKind === 'manual') return t('chat:artifacts.sourceManual')
  if (sourceKind === 'chat_compare') return t('chat:artifacts.sourceCompare')
  if (sourceKind === 'chat_graph') return t('chat:artifacts.sourceGraph')
  if (sourceKind === 'chat_whiteboard') return t('chat:artifacts.sourceWhiteboard')
  if (sourceKind === 'chat_paper2code') return t('chat:artifacts.sourcePaper2Code')
  return t('chat:artifacts.sourceChat')
}

function artifactPaperSummary(artifact) {
  const docIds = artifact.doc_ids || []
  const liveTitles = docIds.map(id => page.artifactPapers[id]?.title || page.artifactPapers[id]?.name).filter(Boolean)
  if (liveTitles.length === 1) return liveTitles[0]
  if (liveTitles.length > 1) return `${liveTitles[0]} +${liveTitles.length - 1}`
  return artifactSourceLabel(artifact.source_kind)
}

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

function artifactItem(artifact) {
  const liveDocId = (artifact.doc_ids || []).find(id => page.artifactPapers[id])
  return {
    type: 'artifact',
    id: artifact.id,
    artifact,
    title: artifact.title || t('chat:artifacts.untitled'),
    kindLabel: artifactKindLabel(artifact.artifact_kind),
    meta: [artifactPaperSummary(artifact), formatRelativeTime(artifact.updated_at || artifact.created_at)],
    pin: artifact.pin_order ?? null,
    liveDocId: liveDocId || '',
    hasSourceChat: Boolean(artifact.source_conversation_exists && artifact.source_conversation_id),
  }
}

function artifactPaperItem(group) {
  const { paper } = group
  const latest = group.rows[0]
  return {
    type: 'artifact-paper',
    id: group.id,
    group,
    title: paper.name || paper.title,
    meta: [
      t('chat:artifacts.paperCount', { count: group.rows.length }),
      formatRelativeTime(latest?.updated_at || latest?.created_at),
    ],
    pin: null,
  }
}

function shownRows() {
  const kinds = KINDS.filter(kind => page.mode === 'research' || !RESEARCH_ONLY.has(kind))
  return page.rows.filter(row => kinds.includes(row.kind) && (!row.document_mode || row.document_mode === page.mode))
}

function activeArtifactSourceList() {
  const base = artifactQuery.trim() && Array.isArray(page.artifactSearchRows) ? page.artifactSearchRows : page.artifacts
  return filterArtifacts(base, {
    documentMode: page.mode,
    filter: artifactFilter,
    query: artifactQuery,
    papers: page.artifactPapers,
  })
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
  if (!items.length) {
    const emptyText = workspaceMode === 'artifacts'
      ? (artifactQuery.trim()
        ? t('library:search.noResults', { query: artifactQuery.trim() })
        : t('chat:artifacts.emptyTitle'))
      : t('chat:panel.listEmpty')
    return `<div class="aic-state"><p>${escapeHtml(emptyText)}</p></div>`
  }
  const pinned = items.filter(item => item.pin !== null).sort((a, b) => a.pin - b.pin)
  const ordered = [...pinned, ...items.filter(item => item.pin === null)]
  const activeId = workspaceMode === 'artifacts' ? selectedArtifactId : inlinePanel?.state.get().conversationId
  const pinLabel = item => escapeHtml(item.pin !== null ? t('chat:chats.menu.unpin') : t('chat:chats.menu.pin'))
  const menuLabel = escapeHtml(t('chat:chats.menu.label'))
  return `<ul class="aic-rows">${ordered.map((item, index) => {
    const isActive = (item.type === 'conv' || item.type === 'artifact') && item.id === activeId
    const isArtifactPaper = item.type === 'artifact-paper'
    const canPin = !isArtifactPaper
    const isLastPinned = item.pin !== null && index === pinned.length - 1 && index < ordered.length - 1
    const metaHtml = item.type === 'artifact'
      ? `<span class="aic-kind-pill">${escapeHtml(item.kindLabel)}</span><span class="aic-row-meta-text">${escapeHtml(item.meta.filter(Boolean).join(' · '))}</span>`
      : escapeHtml(item.meta.filter(Boolean).join(' · '))
    return `
    <li class="aic-row${isActive ? ' active' : ''}${item.pin !== null ? ' pinned' : ''}${isLastPinned ? ' last-pinned' : ''}"
      data-type="${item.type}" data-id="${escapeHtml(item.id)}"${item.pin !== null ? ` draggable="true" title="${escapeHtml(t('chat:chats.reorderHint'))}"` : ''}>
      <button type="button" class="aic-row-open">
        <span class="aic-row-title">${item.locked ? `${icon('lock', 12, 'class="aic-row-lock" aria-hidden="true"')}<span class="sr-only">${escapeHtml(t('chat:chats.locked'))}</span>` : ''}${escapeHtml(item.title)}</span>
        <span class="aic-row-meta${item.type === 'artifact' ? ' aic-row-meta--artifact' : ''}">${metaHtml}</span>
      </button>
      ${canPin ? `<button type="button" class="aic-row-btn aic-row-pin" data-action="pin" aria-pressed="${item.pin !== null}" aria-label="${pinLabel(item)}" title="${pinLabel(item)}">${icon('pin', 14)}</button>` : ''}
      ${isArtifactPaper ? '' : `<button type="button" class="aic-row-btn" data-action="menu" aria-haspopup="menu" aria-expanded="false" aria-label="${menuLabel}" title="${menuLabel}">${icon('moreVertical', 14)}</button>`}
    </li>`
  }).join('')}</ul>`
}

const pageEl = () => document.getElementById('page-chats')
const part = selector => pageEl()?.querySelector(selector)

function setDrilled(on) {
  part('.aic-slider')?.classList.toggle('drilled', on)
  const main = part('.aic-pane-main')
  const detail = part('.aic-pane-detail')
  if (main) main.inert = on
  if (detail) detail.inert = !on
}

function renderModeTabs() {
  const switchEl = part('.aic-mode-switch')
  if (!switchEl) return
  switchEl.querySelectorAll('.aic-mode-tab').forEach(btn => {
    const active = btn.dataset.mode === workspaceMode
    btn.classList.toggle('active', active)
    btn.setAttribute('aria-selected', String(active))
  })
  const badge = switchEl.querySelector('.aic-mode-badge')
  if (badge) {
    badge.textContent = String(page.artifactCount)
    badge.hidden = page.artifactCount <= 0
  }
  const listHeader = part('.aic-list-header')
  const artifactToolbar = part('.aic-artifact-toolbar')
  if (listHeader) listHeader.hidden = workspaceMode !== 'chats'
  if (artifactToolbar) artifactToolbar.hidden = workspaceMode !== 'artifacts'

  const inlineEl = part('#ai-panel-inline')
  const stageEl = part('.aic-artifact-stage')
  if (inlineEl) inlineEl.hidden = workspaceMode !== 'chats'
  if (stageEl) stageEl.hidden = workspaceMode !== 'artifacts'
}

function renderViewPicker() {
  const kinds = KINDS.filter(kind => page.mode === 'research' || !RESEARCH_ONLY.has(kind))
  const views = ['all', ...kinds, 'paper']
  if (!views.includes(view)) view = 'all'
  const select = part('.aic-view-select')
  if (!select) return
  select.innerHTML = views.map(name => `
    <option value="${name}"${name === view ? ' selected' : ''}>${escapeHtml(documentUiCopy(VIEW_LABELS[name](), page.mode))}</option>`).join('')
}

function renderArtifactFilterPicker() {
  const select = part('.aic-artifact-filter')
  if (!select) return
  if (!ARTIFACT_FILTERS.includes(artifactFilter)) artifactFilter = 'all'
  select.innerHTML = ARTIFACT_FILTERS.map(name => `
    <option value="${name}"${name === artifactFilter ? ' selected' : ''}>${escapeHtml(documentUiCopy(ARTIFACT_FILTER_LABELS[name](), page.mode))}</option>`).join('')
}

function renderList() {
  const main = part('.aic-pane-main')
  if (!main) return
  if (workspaceMode === 'artifacts') {
    renderArtifactList(main)
    return
  }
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

function renderArtifactList(main) {
  if (artifactListError) {
    main.innerHTML = `
      <div class="aic-state aic-state-error">
        <div class="aic-state-icon">${icon('alertTriangle', 32)}</div>
        <p>${escapeHtml(t('chat:artifacts.loadError'))}</p>
        <button type="button" class="aic-retry-btn" id="aic-artifacts-retry-btn">${escapeHtml(t('chat:artifacts.retry'))}</button>
      </div>
    `
    main.querySelector('#aic-artifacts-retry-btn')?.addEventListener('click', () => {
      void reloadArtifacts({ includeQuery: Boolean(artifactQuery.trim()) })
    })
    openPaper = null
    setDrilled(false)
    return
  }
  const rows = activeArtifactSourceList()
  if (!page.artifacts.length && !artifactQuery.trim()) {
    main.innerHTML = `
      <div class="aic-state">
        <div class="aic-state-icon">${icon('sparkles', 32)}</div>
        <p>${escapeHtml(t('chat:artifacts.emptyTitle'))}</p>
        <p class="aic-state-sub">${escapeHtml(t('chat:artifacts.emptySub'))}</p>
      </div>
    `
    openPaper = null
    setDrilled(false)
    return
  }
  if (artifactFilter !== 'paper') {
    openPaper = null
    main.innerHTML = itemsHtml(rows.map(artifactItem))
    setDrilled(false)
    return
  }
  const groups = groupArtifactsByPaper(rows, page.artifactPapers, page.mode)
  main.innerHTML = itemsHtml(groups.map(artifactPaperItem))
  const group = groups.find(candidate => candidate.id === openPaper)
  if (group) {
    part('.aic-detail-title').textContent = artifactPaperItem(group).title
    part('.aic-detail-list').innerHTML = itemsHtml(group.rows.map(artifactItem))
  } else openPaper = null
  setDrilled(Boolean(group))
}

function clearStageBody() {
  const body = part('.aic-artifact-stage-body')
  if (body) {
    cleanupA2uiSurfaces(body)
    body.replaceChildren()
  }
}

function renderStageEmpty(message = '') {
  const stage = part('.aic-artifact-stage')
  if (!stage) return
  clearStageBody()
  stage.innerHTML = `
    <div class="aic-state aic-artifact-stage-empty">
      <div class="aic-state-icon">${icon('sparkles', 28)}</div>
      <p>${escapeHtml(message || t('chat:artifacts.selectPrompt'))}</p>
      <p class="aic-state-sub">${escapeHtml(t('chat:artifacts.selectHint'))}</p>
    </div>
  `
}

function renderStageLoading() {
  const stage = part('.aic-artifact-stage')
  if (!stage) return
  clearStageBody()
  stage.innerHTML = `
    <div class="aic-artifact-stage-loading">
      ${skeletonLabel(t('common:status.loading'))}
      <div class="skel-stack" style="gap:12px;padding:24px">
        ${skel('42%', 20)}
        ${skel('100%', 260)}
        ${skel('68%', 14)}
      </div>
    </div>
  `
}

function resolvePaperChipsHtml(artifact) {
  const docIds = artifact.doc_ids || []
  if (!docIds.length) return ''
  return docIds.map(docId => {
    const paper = page.artifactPapers[docId]
    if (paper?.title || paper?.name) {
      const label = paper.name || paper.title
      return `<a class="aic-artifact-paper-chip" href="#viewer?id=${encodeURIComponent(docId)}" title="${escapeHtml(label)}">${icon('fileText', 12)}<span>${escapeHtml(label)}</span>${icon('externalLink', 11)}</a>`
    }
    return `<span class="aic-artifact-paper-chip is-deleted">${icon('fileText', 12)}<span>${escapeHtml(t('chat:artifacts.deletedPaper'))}</span></span>`
  }).join('')
}

function getStagePureSandboxComp(artifact) {
  const payload = artifact?.payload
  if (!payload || !Array.isArray(payload.components)) return null
  const root = payload.components.find(c => c && c.id === payload.rootId)
  return root?.type === 'SandboxVisual' ? root : null
}

function syncArtifactRowActive() {
  pageEl()?.querySelectorAll('.aic-row[data-type="artifact"]').forEach(el => {
    el.classList.toggle('active', el.dataset.id === selectedArtifactId)
  })
}

const allowSandboxVisualForArtifact = (artifact) =>
  Boolean(artifact) && !getModeSetting('disableSandboxChatVisuals', page.mode) && !artifact.local_only

const canExportPngForArtifact = (artifact) =>
  canExportArtifactPng(artifact, { disableSandboxChatVisuals: Boolean(getModeSetting('disableSandboxChatVisuals', page.mode)) })

const pngDisabledHint = () => t('chat:artifacts.pngDisabledSandbox')

async function dispatchArtifactAgentAction(artifact, built, agentTarget) {
  if (!built?.promptText || !agentTarget || !inlinePanel) return false
  setWorkspaceMode('chats')
  if (agentTarget.mode === 'conversation') {
    let row = page.rows.find(item => item.id === agentTarget.conversationId)
    if (!row) {
      await reload()
      row = page.rows.find(item => item.id === agentTarget.conversationId)
    }
    if (row) {
      await inlinePanel.open({
        target: { kind: row.kind, id: row.target, label: targetLabel(row) },
        conversationId: row.id,
        promptOverride: built.promptText,
        uiAction: built.uiAction || null,
        send: true,
      })
      pageEl()?.querySelectorAll('.aic-row[data-type="conv"]').forEach(el => el.classList.toggle('active', el.dataset.id === row.id))
      return true
    }
  }
  const fallbackDocId = agentTarget.docId || (artifact.doc_ids || []).find(id => page.artifactPapers[id])
  if (!fallbackDocId) return false
  const paper = agentTarget.paper || page.artifactPapers[fallbackDocId]
  const target = {
    kind: 'document',
    id: fallbackDocId,
    label: paper?.title || paper?.name || '',
  }
  inlinePanel.newConversation(target, { preserveDraft: true })
  await inlinePanel.open({
    target,
    promptOverride: built.promptText,
    uiAction: built.uiAction || null,
    send: true,
  })
  return true
}

function renderArtifactStage(artifact) {
  const stage = part('.aic-artifact-stage')
  if (!stage) return
  clearStageBody()
  if (!artifact) {
    renderStageEmpty()
    return
  }

  const toast = page.host.toast || (() => {})
  const sandboxComp = getStagePureSandboxComp(artifact)
  const allowSandboxVisual = allowSandboxVisualForArtifact(artifact)
  const pngAllowed = canExportPngForArtifact(artifact)
  const canSandboxInteract = Boolean(sandboxComp && allowSandboxVisual)
  const hasSandboxScript = Boolean(canSandboxInteract && String(sandboxComp?.js || '').trim())
  const isPinned = artifact.pin_order != null
  const hasSourceChat = Boolean(artifact.source_conversation_exists && artifact.source_conversation_id)
  const agentTarget = resolveArtifactAgentTarget(artifact, { papers: page.artifactPapers })
  const titleText = artifact.title || t('chat:artifacts.untitled')

  stage.innerHTML = `
    <header class="aic-artifact-stage-header">
      <div class="aic-artifact-stage-heading">
        <div class="aic-artifact-stage-title-row">
          <h3 class="aic-artifact-stage-title" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</h3>
          <span class="aic-kind-pill aic-kind-pill--stage">${escapeHtml(artifactKindLabel(artifact.artifact_kind))}</span>
          <span class="aic-source-pill">${escapeHtml(artifactSourceLabel(artifact.source_kind))}</span>
          ${artifact.local_only ? `<span class="aic-source-pill aic-source-pill--local">${escapeHtml(t('chat:artifacts.localOnly'))}</span>` : ''}
        </div>
        <div class="aic-artifact-paper-chips">${resolvePaperChipsHtml(artifact)}</div>
      </div>
      <div class="aic-artifact-stage-actions">
        ${hasSourceChat ? `<button type="button" class="aic-stage-btn" data-stage-action="open-chat">${icon('messageSquare', 13)}<span>${escapeHtml(t('chat:artifacts.openSourceChat'))}</span></button>` : ''}
        <button type="button" class="aic-stage-btn${isPinned ? ' is-active' : ''}" data-stage-action="pin" aria-pressed="${isPinned}" title="${escapeHtml(isPinned ? t('chat:chats.menu.unpin') : t('chat:chats.menu.pin'))}">${icon('pin', 13)}<span>${escapeHtml(isPinned ? t('chat:artifacts.pinned') : t('chat:artifacts.pin'))}</span></button>
        ${hasSandboxScript ? `<button type="button" class="aic-stage-btn" data-stage-action="reset">${icon('refreshCw', 13)}<span>${escapeHtml(t('chat:a2ui.sandboxReset'))}</span></button>` : ''}
        ${canSandboxInteract ? `<button type="button" class="aic-stage-btn" data-stage-action="expand">${icon('expand', 13)}<span>${escapeHtml(t('chat:a2ui.sandboxExpand'))}</span></button>` : ''}
        <button type="button" class="aic-stage-btn aic-stage-btn--icon" data-stage-action="rename" aria-label="${escapeHtml(t('chat:chats.menu.rename'))}" title="${escapeHtml(t('chat:chats.menu.rename'))}">${icon('edit3', 13)}</button>
        <button type="button" class="aic-stage-btn" data-stage-action="export-png"${pngAllowed ? '' : ` disabled aria-disabled="true" title="${escapeHtml(pngDisabledHint())}"`}>${icon('image', 13)}<span>${escapeHtml(t('chat:artifacts.exportPng'))}</span></button>
        <button type="button" class="aic-stage-btn" data-stage-action="export-html">${icon('code', 13)}<span>${escapeHtml(t('chat:artifacts.exportHtml'))}</span></button>
        <button type="button" class="aic-stage-btn aic-stage-btn--icon aic-stage-btn--danger" data-stage-action="delete" aria-label="${escapeHtml(t('chat:chats.menu.delete'))}" title="${escapeHtml(t('chat:chats.menu.delete'))}">${icon('trash2', 13)}</button>
      </div>
    </header>
    <div class="aic-artifact-stage-body"></div>
    ${!sandboxComp && artifact.caption ? `<footer class="aic-artifact-stage-caption">${escapeHtml(artifact.caption)}</footer>` : ''}
  `

  const bodyEl = stage.querySelector('.aic-artifact-stage-body')
  const liveDocIds = (artifact.doc_ids || []).filter(id => Boolean(page.artifactPapers[id]))
  const surfaceEl = artifact.payload
    ? renderA2uiSurface(artifact.payload, {
        t,
        formatMarkdown: (md) => formatChatHtml(md, { totalPages: 0 }),
        onRenderMath: (el) => applyKatexToElement(el),
        allowSandboxVisual,
        disableAgentActions: !agentTarget,
        onOpenArtifact: false,
        hideExportToolbar: true,
        resolveDocTitle: (docId) => page.artifactPapers[docId]?.title || page.artifactPapers[docId]?.name || null,
        sandboxBridgeContext: {
          allowedDocIds: new Set(liveDocIds),
          totalPagesByDoc: {},
          defaultDocId: liveDocIds[0] || null,
        },
        onLocalAction: (action) => {
          if (!action || typeof action !== 'object') return
          if (action.name === 'jump_page' && action.page_num) {
            const targetDocId = action.doc_id || liveDocIds[0]
            if (targetDocId && page.artifactPapers[targetDocId]) {
              location.hash = `#viewer?id=${encodeURIComponent(targetDocId)}&page=${encodeURIComponent(action.page_num)}`
            }
            return
          }
          if (action.name === 'open_document' && action.doc_id) {
            if (page.artifactPapers[action.doc_id]) {
              const pg = action.page_num ? `&page=${encodeURIComponent(action.page_num)}` : ''
              location.hash = `#viewer?id=${encodeURIComponent(action.doc_id)}${pg}`
            }
            return
          }
          if (action.name === 'compare_docs' && Array.isArray(action.doc_ids) && action.doc_ids.length >= 2) {
            const validDocIds = action.doc_ids.filter(id => Boolean(page.artifactPapers[id]))
            if (validDocIds.length >= 2) {
              location.hash = `#compare?ids=${validDocIds.map(encodeURIComponent).join(',')}`
            }
            return
          }
          if (action.name === 'copy_text' && action.text) {
            navigator.clipboard?.writeText?.(String(action.text)).catch(() => {})
            toast(t('chat:a2ui.copiedText'), 'info')
          }
        },
        onAgentAction: agentTarget
          ? (built) => dispatchArtifactAgentAction(artifact, built, agentTarget)
          : undefined,
      })
    : null

  if (surfaceEl) {
    bodyEl.appendChild(surfaceEl)
  } else {
    bodyEl.innerHTML = `<div class="aic-state"><p>${escapeHtml(t('chat:artifacts.renderError'))}</p></div>`
  }

  const triggerInnerSandboxButton = (selector) => {
    const wrap = bodyEl.querySelector('.a2ui-surface > .a2ui-sandbox-wrap')
    wrap?.querySelector(selector)?.click()
  }

  stage.querySelector('.aic-artifact-stage-title')?.addEventListener('dblclick', () => {
    void actOnArtifact(artifact, 'rename')
  })

  stage.querySelector('.aic-artifact-stage-actions')?.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-stage-action]')
    if (!btn || btn.disabled) return
    const action = btn.dataset.stageAction
    if (action === 'reset') {
      triggerInnerSandboxButton('.a2ui-sandbox-header .a2ui-sandbox-btn:not([aria-expanded])')
      return
    }
    if (action === 'expand') {
      triggerInnerSandboxButton('.a2ui-sandbox-header .a2ui-sandbox-btn[aria-expanded]')
      return
    }
    if (action === 'export-png' || action === 'export-html') {
      btn.disabled = true
      try {
        await actOnArtifact(artifact, action, { useStageRoot: true })
      } finally {
        btn.disabled = false
      }
      return
    }
    await actOnArtifact(artifact, action)
  })
}

async function selectArtifact(artifactId) {
  if (!artifactId) {
    selectedArtifactId = null
    selectedArtifactDetail = null
    syncArtifactRowActive()
    renderStageEmpty()
    return
  }
  const gen = ++artifactLoadGeneration
  selectedArtifactId = artifactId
  syncArtifactRowActive()
  renderStageLoading()
  try {
    const data = await getArtifactAPI(artifactId)
    if (gen !== artifactLoadGeneration) return
    const detail = data?.artifact || null
    selectedArtifactDetail = detail
    if (!detail) {
      renderStageEmpty(t('chat:artifacts.notFound'))
      return
    }
    if (workspaceMode === 'artifacts') renderArtifactStage(detail)
  } catch (error) {
    if (gen !== artifactLoadGeneration) return
    selectedArtifactDetail = null
    if (error.status === 404 || error.code === 'artifact_not_found') {
      renderStageEmpty(t('chat:artifacts.notFound'))
      return
    }
    page.host.toast?.(error.message, 'error')
    renderStageEmpty(t('chat:artifacts.loadError'))
  }
}

function setWorkspaceMode(nextMode) {
  const normalized = nextMode === 'artifacts' ? 'artifacts' : 'chats'
  if (workspaceMode === normalized) {
    renderModeTabs()
    return
  }
  if (workspaceMode === 'artifacts') {
    // Free iframe/listeners while viewing Chats; keep selectedArtifactDetail cached to re-mount smoothly.
    clearStageBody()
  }
  workspaceMode = normalized
  openPaper = null
  setDrilled(false)
  renderModeTabs()
  renderList()
  if (workspaceMode === 'artifacts') {
    if (!artifactListLoaded) void reloadArtifacts({ includeQuery: false })
    if (selectedArtifactDetail && selectedArtifactDetail.id === selectedArtifactId) {
      renderArtifactStage(selectedArtifactDetail)
    } else if (selectedArtifactId) {
      void selectArtifact(selectedArtifactId)
    } else {
      renderStageEmpty()
    }
  }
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
  if (workspaceMode === 'chats') renderList()
}

function reconcileSelectedArtifactDetail({ preserveMissing = false } = {}) {
  if (!selectedArtifactId) return { status: 'none', changed: false }
  const fresh = page.artifacts.find(item => item.id === selectedArtifactId)
  if (fresh) {
    if (selectedArtifactDetail?.id === selectedArtifactId) {
      const changed = (
        selectedArtifactDetail.title !== fresh.title
        || selectedArtifactDetail.caption !== fresh.caption
        || selectedArtifactDetail.pin_order !== fresh.pin_order
        || selectedArtifactDetail.updated_at !== fresh.updated_at
        || selectedArtifactDetail.source_conversation_exists !== fresh.source_conversation_exists
        || selectedArtifactDetail.local_only !== fresh.local_only
        || selectedArtifactDetail.source_conversation_id !== fresh.source_conversation_id
        || selectedArtifactDetail.source_message_id !== fresh.source_message_id
        || selectedArtifactDetail.document_mode !== fresh.document_mode
        || JSON.stringify(selectedArtifactDetail.doc_ids || []) !== JSON.stringify(fresh.doc_ids || [])
      )
      selectedArtifactDetail = {
        ...selectedArtifactDetail,
        title: fresh.title,
        caption: fresh.caption,
        pin_order: fresh.pin_order,
        updated_at: fresh.updated_at,
        source_conversation_exists: fresh.source_conversation_exists,
        local_only: fresh.local_only,
        source_conversation_id: fresh.source_conversation_id,
        source_message_id: fresh.source_message_id,
        document_mode: fresh.document_mode,
        doc_ids: fresh.doc_ids,
      }
      return { status: 'matched', changed }
    }
    return { status: 'unloaded', changed: false }
  }
  const isCrossModeDeepLink = selectedArtifactDetail?.id === selectedArtifactId
    && selectedArtifactDetail.document_mode
    && selectedArtifactDetail.document_mode !== page.mode
  if (isCrossModeDeepLink || preserveMissing) {
    return { status: 'preserved', changed: false }
  }
  selectedArtifactId = null
  selectedArtifactDetail = null
  return { status: 'cleared', changed: true }
}

async function reloadArtifacts({ includeQuery = false, preserveStage = true } = {}) {
  const modeSnapshot = page.mode
  const listGen = ++artifactListGeneration
  const searchGen = ++artifactSearchGeneration
  const trimmed = artifactQuery.trim()
  try {
    const baseData = await listArtifactsAPI({ document_mode: modeSnapshot })
    if (listGen !== artifactListGeneration || page.mode !== modeSnapshot) return
    page.artifacts = baseData.artifacts || []
    page.artifactPapers = baseData.papers || {}
    page.artifactCount = page.artifacts.length
    artifactListLoaded = true
    artifactListError = false
  } catch (error) {
    if (listGen !== artifactListGeneration || page.mode !== modeSnapshot) return
    artifactListError = true
    page.host.toast?.(error.message, 'error')
    if (workspaceMode === 'artifacts') renderList()
    return
  }

  if (includeQuery && trimmed) {
    try {
      const searchData = await listArtifactsAPI({ document_mode: modeSnapshot, q: trimmed })
      if (
        listGen !== artifactListGeneration
        || searchGen !== artifactSearchGeneration
        || page.mode !== modeSnapshot
        || artifactQuery.trim() !== trimmed
      ) return
      page.artifactSearchRows = searchData.artifacts || []
      page.artifactPapers = { ...page.artifactPapers, ...(searchData.papers || {}) }
    } catch {
      // Client-side filter over page.artifacts remains active.
    }
  } else if (!trimmed) {
    page.artifactSearchRows = null
  }

  if (listGen !== artifactListGeneration || page.mode !== modeSnapshot) return
  const reconciled = reconcileSelectedArtifactDetail({ preserveMissing: preserveStage })
  renderModeTabs()
  if (workspaceMode === 'artifacts') {
    renderList()
    if (reconciled.status === 'cleared') {
      renderStageEmpty()
    } else if (reconciled.status === 'matched' && reconciled.changed && selectedArtifactDetail) {
      renderArtifactStage(selectedArtifactDetail)
    }
  }
}

function scheduleArtifactSearch() {
  if (artifactSearchTimer) clearTimeout(artifactSearchTimer)
  const searchGen = ++artifactSearchGeneration
  const modeSnapshot = page.mode
  const trimmed = artifactQuery.trim()
  if (!trimmed) {
    page.artifactSearchRows = null
    renderList()
    return
  }
  renderList()
  artifactSearchTimer = setTimeout(async () => {
    const snapshot = artifactQuery.trim()
    if (!snapshot || searchGen !== artifactSearchGeneration || page.mode !== modeSnapshot) return
    try {
      const data = await listArtifactsAPI({ document_mode: modeSnapshot, q: snapshot })
      if (
        searchGen !== artifactSearchGeneration
        || page.mode !== modeSnapshot
        || artifactQuery.trim() !== snapshot
      ) return
      page.artifactSearchRows = data.artifacts || []
      page.artifactPapers = { ...page.artifactPapers, ...(data.papers || {}) }
      if (workspaceMode === 'artifacts') renderList()
    } catch {
      // Client-side filter over page.artifacts remains active.
    }
  }, ARTIFACT_SEARCH_DEBOUNCE_MS)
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
  if (li.dataset.type === 'artifact-paper') {
    const group = groupArtifactsByPaper(activeArtifactSourceList(), page.artifactPapers, page.mode)
      .find(candidate => candidate.id === li.dataset.id)
    return group && artifactPaperItem(group)
  }
  if (li.dataset.type === 'artifact') {
    const artifact = activeArtifactSourceList().find(candidate => candidate.id === li.dataset.id)
      || page.artifacts.find(candidate => candidate.id === li.dataset.id)
    return artifact && artifactItem(artifact)
  }
  const row = page.rows.find(candidate => candidate.id === li.dataset.id)
  return row && conversationItem(row)
}

// The other panel and this page's inline panel reload (or drop) a conversation renamed or deleted here.
const announce = id => document.dispatchEvent(new CustomEvent('easypaper:conversation-updated', { detail: { id } }))
const announceArtifact = id => document.dispatchEvent(new CustomEvent('easypaper:artifacts-updated', { detail: { artifactId: id, from: 'aiChatsPage' } }))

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

async function resolveArtifactDetailForAction(artifact) {
  if (selectedArtifactDetail?.id === artifact.id && selectedArtifactDetail.payload) {
    return selectedArtifactDetail
  }
  const data = await getArtifactAPI(artifact.id)
  return data?.artifact || null
}

async function actOnArtifact(artifact, action, { useStageRoot = false } = {}) {
  const { toast = () => {}, confirm = async () => true, prompt = async () => null } = page.host
  try {
    if (action === 'pin') {
      const nextPinned = artifact.pin_order == null
      const res = await updateArtifactAPI(artifact.id, { pinned: nextPinned })
      if (selectedArtifactDetail?.id === artifact.id && res?.artifact) {
        selectedArtifactDetail = { ...selectedArtifactDetail, ...res.artifact }
        if (workspaceMode === 'artifacts') renderArtifactStage(selectedArtifactDetail)
      }
      announceArtifact(artifact.id)
      await reloadArtifacts({ includeQuery: Boolean(artifactQuery.trim()) })
      return
    }
    if (action === 'rename') {
      const currentTitle = artifact.title || ''
      const title = await prompt({
        title: t('chat:artifacts.renameTitle'),
        label: t('chat:artifacts.renameLabel'),
        value: currentTitle,
        confirmText: t('chat:chats.renameSave'),
      })
      if (!title || title === currentTitle) return
      const res = await updateArtifactAPI(artifact.id, { title })
      if (selectedArtifactDetail?.id === artifact.id && res?.artifact) {
        selectedArtifactDetail = { ...selectedArtifactDetail, ...res.artifact }
        if (workspaceMode === 'artifacts') renderArtifactStage(selectedArtifactDetail)
      }
      announceArtifact(artifact.id)
      await reloadArtifacts({ includeQuery: Boolean(artifactQuery.trim()) })
      return
    }
    if (action === 'open-paper') {
      const liveDocId = (artifact.doc_ids || []).find(id => page.artifactPapers[id])
      if (liveDocId) location.hash = `#viewer?id=${encodeURIComponent(liveDocId)}`
      return
    }
    if (action === 'open-chat') {
      if (!artifact.source_conversation_id) return
      if (!page.rows.some(row => row.id === artifact.source_conversation_id)) {
        await reload()
      }
      if (!openInlineConversationById(artifact.source_conversation_id, artifact.source_message_id ?? null)) {
        toast(t('chat:artifacts.chatMissing'), 'info')
      }
      return
    }
    if (action === 'export-png' || action === 'export-html') {
      if (action === 'export-png' && !canExportPngForArtifact(artifact)) {
        toast(pngDisabledHint(), 'info')
        return
      }
      const detail = await resolveArtifactDetailForAction(artifact)
      if (!detail?.payload) {
        toast(t('chat:artifacts.exportFailed'), 'error')
        return
      }
      if (action === 'export-png' && !canExportPngForArtifact(detail)) {
        toast(pngDisabledHint(), 'info')
        return
      }
      const rootEl = useStageRoot && selectedArtifactId === artifact.id ? part('.aic-artifact-stage-body') : undefined
      if (action === 'export-png') {
        await exportArtifactPng({ surface: detail.payload, title: detail.title, rootEl })
      } else {
        await exportArtifactHtml({ surface: detail.payload, title: detail.title, rootEl })
      }
      return
    }
    if (action === 'delete') {
      const titleText = artifact.title || t('chat:artifacts.untitled')
      const msg = t('chat:artifacts.deleteConfirm', { title: titleText })
      if (!await confirm(msg)) return
      await deleteArtifactAPI(artifact.id)
      if (selectedArtifactId === artifact.id) {
        selectedArtifactId = null
        selectedArtifactDetail = null
        renderStageEmpty()
      }
      announceArtifact(artifact.id)
      await reloadArtifacts({ includeQuery: Boolean(artifactQuery.trim()), preserveStage: false })
    }
  } catch (error) {
    toast(error.message || t('chat:artifacts.actionFailed'), 'error')
  }
}

function closeArtifactMenu() {
  if (!activeArtifactMenu) return
  const { menu, anchor, resolve, cleanup } = activeArtifactMenu
  activeArtifactMenu = null
  cleanup()
  menu.remove()
  anchor.setAttribute('aria-expanded', 'false')
  resolve(null)
}

function openArtifactItemMenu(anchor, { pinned, hasLivePaper, hasSourceChat, pngDisabled = false }) {
  const reopening = activeArtifactMenu?.anchor === anchor
  closeArtifactMenu()
  if (reopening) return Promise.resolve(null)
  const entry = (action, iconName, label, { danger = false, disabled = false, hint = '' } = {}) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `library-context-menu-item${danger ? ' danger' : ''}`
    button.setAttribute('role', 'menuitem')
    button.tabIndex = -1
    button.dataset.action = action
    button.disabled = disabled
    if (disabled) button.setAttribute('aria-disabled', 'true')
    if (hint) button.title = hint
    button.innerHTML = icon(iconName, 15)
    button.append(Object.assign(document.createElement('span'), { textContent: label }))
    return button
  }
  const separator = () => Object.assign(document.createElement('div'), { className: 'library-context-menu-separator' })
  const menu = document.createElement('div')
  menu.className = 'library-context-menu chat-item-menu'
  menu.setAttribute('role', 'menu')
  menu.append(
    entry('rename', 'edit3', t('chat:chats.menu.rename')),
    entry('pin', 'pin', pinned ? t('chat:chats.menu.unpin') : t('chat:chats.menu.pin')),
    separator(),
    entry('export-png', 'image', t('chat:artifacts.exportPngMenu'), {
      disabled: pngDisabled,
      hint: pngDisabled ? pngDisabledHint() : '',
    }),
    entry('export-html', 'code', t('chat:artifacts.exportHtmlMenu')),
    ...(hasLivePaper || hasSourceChat ? [separator()] : []),
    ...(hasLivePaper ? [entry('open-paper', 'externalLink', t('chat:artifacts.openPaper'))] : []),
    ...(hasSourceChat ? [entry('open-chat', 'messageSquare', t('chat:artifacts.openSourceChatMenu'))] : []),
    separator(),
    entry('delete', 'trash2', t('chat:chats.menu.delete'), { danger: true }),
  )
  document.body.append(menu)
  const rect = anchor.getBoundingClientRect()
  menu.style.left = menu.style.top = '0px'
  const origin = menu.getBoundingClientRect()
  menu.style.left = menu.style.top = '100px'
  const ratio = (menu.getBoundingClientRect().left - origin.left) / 100 || 1
  const [gap, margin] = [4 * ratio, 8 * ratio]
  const fitsBelow = rect.bottom + gap + origin.height <= window.innerHeight - margin
  const left = Math.max(margin, Math.min(rect.right - origin.width, window.innerWidth - origin.width - margin))
  const top = fitsBelow ? rect.bottom + gap : Math.max(margin, rect.top - origin.height - gap)
  menu.style.left = `${(left - origin.left) / ratio}px`
  menu.style.top = `${(top - origin.top) / ratio}px`
  anchor.setAttribute('aria-expanded', 'true')
  const items = () => [...menu.querySelectorAll('button:not(:disabled)')]
  items()[0]?.focus({ preventScroll: true })

  return new Promise(resolve => {
    const outside = event => { if (!menu.contains(event.target) && !anchor.contains(event.target)) closeArtifactMenu() }
    const onScroll = event => { if (!menu.contains(event.target)) closeArtifactMenu() }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', closeArtifactMenu)
    activeArtifactMenu = {
      menu, anchor, resolve,
      cleanup() {
        document.removeEventListener('pointerdown', outside, true)
        document.removeEventListener('scroll', onScroll, true)
        window.removeEventListener('resize', closeArtifactMenu)
      },
    }
    menu.addEventListener('click', event => {
      const action = event.target.closest('button:not(:disabled)')?.dataset.action
      if (!action) return
      activeArtifactMenu.resolve = () => {}
      closeArtifactMenu()
      anchor.focus({ preventScroll: true })
      resolve(action)
    })
    menu.addEventListener('keydown', event => {
      const buttons = items()
      const index = buttons.indexOf(document.activeElement)
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        closeArtifactMenu()
        anchor.focus({ preventScroll: true })
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      buttons[next]?.focus()
    })
  })
}

async function showMenu(button, item) {
  if (item.type === 'artifact') {
    const action = await openArtifactItemMenu(button, {
      pinned: item.pin !== null,
      hasLivePaper: Boolean(item.liveDocId),
      hasSourceChat: item.hasSourceChat,
      pngDisabled: !canExportPngForArtifact(item.artifact),
    })
    if (action) await actOnArtifact(item.artifact, action, { useStageRoot: item.id === selectedArtifactId })
    return
  }
  const action = await openChatItemMenu(button, { pinned: item.pin !== null, locked: item.locked, openLabel: item.openLabel })
  if (action) await act(item, action)
}

// Pinned items keep the order the user drags them into; `after` drops below the target.
async function movePinned(type, id, targetId, after) {
  if (type === 'artifact') {
    const order = page.artifacts.filter(item => item.pin_order != null)
      .sort((a, b) => a.pin_order - b.pin_order).map(item => item.id)
    if (!order.includes(id) || !order.includes(targetId) || id === targetId) return
    order.splice(order.indexOf(id), 1)
    order.splice(order.indexOf(targetId) + (after ? 1 : 0), 0, id)
    for (const item of page.artifacts) {
      if (item.pin_order != null) item.pin_order = order.indexOf(item.id)
    }
    if (Array.isArray(page.artifactSearchRows)) {
      for (const item of page.artifactSearchRows) {
        if (item.pin_order != null && order.includes(item.id)) item.pin_order = order.indexOf(item.id)
      }
    }
    renderList()
    try {
      await setArtifactPinOrderAPI(order)
    } catch (error) {
      page.host.toast?.(error.message, 'error')
      await reloadArtifacts({ includeQuery: Boolean(artifactQuery.trim()) })
    }
    return
  }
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
    if (action === 'pin') {
      if (item.type === 'artifact') void actOnArtifact(item.artifact, 'pin')
      else void act(item, 'pin')
    } else if (action === 'menu') void showMenu(event.target.closest('[data-action]'), item)
    else if (event.target.closest('.aic-row-open')) {
      if (item.type === 'paper' || item.type === 'artifact-paper') drill(item.id)
      else if (item.type === 'artifact') void selectArtifact(item.id)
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

// New or edited artifacts from inline Chat, Brief, or Notes refresh the vault list and badge live.
document.addEventListener('easypaper:artifacts-updated', ({ detail }) => {
  if (detail?.from === 'aiChatsPage') return
  if (!inlinePanel || !pageEl()?.classList.contains('active')) return
  const preserveStage = !(detail?.artifactId && detail.artifactId === selectedArtifactId)
  void reloadArtifacts({ includeQuery: Boolean(artifactQuery.trim()), preserveStage })
})

function buildShell(container, documentMode, { adapters, toast, confirm }) {
  container.innerHTML = `
    <div class="aic-page">
      <div class="aic-layout">
        <section class="aic-list-col">
          <div class="aic-mode-switch" role="tablist" aria-label="${escapeHtml(t('chat:artifacts.modeSwitchLabel'))}">
            <button type="button" class="aic-mode-tab" role="tab" data-mode="chats" aria-selected="true">
              <span>${escapeHtml(t('chat:artifacts.tabChats'))}</span>
            </button>
            <button type="button" class="aic-mode-tab" role="tab" data-mode="artifacts" aria-selected="false">
              <span>${escapeHtml(t('chat:artifacts.tabArtifacts'))}</span>
              <span class="aic-mode-badge" hidden>0</span>
            </button>
          </div>
          <div class="aic-list-header">
            <h3>${escapeHtml(t('chat:chats.listTitle'))}</h3>
            <div class="list-header-picker"><select class="aic-view-select" aria-label="${escapeHtml(t('chat:chats.viewLabel'))}"></select></div>
          </div>
          <div class="aic-artifact-toolbar" hidden>
            <label class="aic-artifact-search-wrap">
              ${icon('search', 14, 'class="aic-artifact-search-icon" aria-hidden="true"')}
              <input type="search" class="aic-artifact-search" placeholder="${escapeHtml(t('chat:artifacts.searchPlaceholder'))}" aria-label="${escapeHtml(t('chat:artifacts.searchPlaceholder'))}" />
            </label>
            <div class="list-header-picker"><select class="aic-artifact-filter" aria-label="${escapeHtml(t('chat:artifacts.filterLabel'))}"></select></div>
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
        <section class="aic-chat-col">
          <div class="aic-artifact-stage" hidden></div>
        </section>
      </div>
    </div>
  `
  installPaneResizer(container.querySelector('.aic-layout > .pane-resizer'), {
    pane: container.querySelector('.aic-list-col'),
    storageKey: 'easypaper_ai_chats_list_width',
    min: 340,
  })
  installListEvents(container.querySelector('.aic-viewport'))

  container.querySelector('.aic-mode-switch').addEventListener('click', event => {
    const tab = event.target.closest('.aic-mode-tab')
    if (!tab) return
    setWorkspaceMode(tab.dataset.mode)
  })
  container.querySelector('.aic-view-select').addEventListener('change', event => {
    view = event.target.value
    openPaper = null
    renderList()
  })
  container.querySelector('.aic-artifact-filter').addEventListener('change', event => {
    artifactFilter = event.target.value
    openPaper = null
    renderList()
  })
  container.querySelector('.aic-artifact-search').addEventListener('input', event => {
    artifactQuery = event.target.value || ''
    scheduleArtifactSearch()
  })

  const chatCol = container.querySelector('.aic-chat-col')
  const stageEl = container.querySelector('.aic-artifact-stage')
  inlinePanel = installAiPanel({ tabs: null, adapters, toast, confirm, inline: chatCol, headerMenu })
  // Keep stage after #ai-panel-inline so hidden toggling stays clean.
  chatCol.appendChild(stageEl)
}

/**
 * host: { adapters, toast, confirm, prompt } for the inline panel and the list's menus;
 * `preselectDoc` opens that paper's latest conversation (the `#chat?id=` deep link);
 * `preselectArtifact` opens that artifact in `아티팩트` mode (the `#chats?artifact=` deep link).
 */
export async function renderAiChatsPage(
  documentMode = 'research',
  { adapters, toast, confirm, prompt, preselectDoc = null, preselectArtifact = null } = {},
) {
  const container = pageEl()
  if (!container) return
  const generation = ++renderGeneration
  const isCurrent = () => generation === renderGeneration
  const modeChanged = page.mode !== documentMode
  page.mode = documentMode
  page.host = { adapters, toast, confirm, prompt }
  if (modeChanged) {
    if (artifactSearchTimer) {
      clearTimeout(artifactSearchTimer)
      artifactSearchTimer = null
    }
    closeArtifactMenu()
    clearStageBody()
    artifactLoadGeneration += 1
    artifactListGeneration += 1
    artifactSearchGeneration += 1
    selectedArtifactId = null
    selectedArtifactDetail = null
    artifactQuery = ''
    const searchInput = container.querySelector('.aic-artifact-search')
    if (searchInput) searchInput.value = ''
    page.artifacts = []
    page.artifactSearchRows = null
    page.artifactPapers = {}
    page.artifactCount = 0
    artifactListLoaded = false
  }

  // The shell and its inline panel are built once; later visits refresh the lists only.
  if (!inlinePanel || !container.querySelector('#ai-panel-inline')) {
    buildShell(container, documentMode, { adapters, toast, confirm })
  }

  if (preselectArtifact) {
    workspaceMode = 'artifacts'
  } else if (preselectDoc) {
    workspaceMode = 'chats'
  }

  renderViewPicker()
  renderArtifactFilterPicker()
  renderModeTabs()

  const main = container.querySelector('.aic-pane-main')
  setDrilled(false)
  main.innerHTML = `${skeletonLabel(t('common:status.loading'))}<div class="aic-rows">${
    `<div class="skel-aic-row skel-card"><div class="skel-stack" style="flex:1;gap:7px;padding:8px 4px 8px 10px">${skel('72%', 13)}${skel('46%', 11)}</div></div>`.repeat(8)}</div>`

  const modeSnapshot = page.mode
  const listGen = ++artifactListGeneration
  artifactSearchGeneration += 1
  const [chatsResult, artifactsResult] = await Promise.allSettled([
    listChatsAPI(),
    listArtifactsAPI({ document_mode: modeSnapshot }),
  ])
  if (!isCurrent()) return

  if (listGen === artifactListGeneration && page.mode === modeSnapshot) {
    if (artifactsResult.status === 'fulfilled') {
      const aData = artifactsResult.value || {}
      page.artifacts = aData.artifacts || []
      page.artifactPapers = aData.papers || {}
      page.artifactCount = page.artifacts.length
      page.artifactSearchRows = null
      artifactListLoaded = true
      artifactListError = false
      if (!preselectArtifact) {
        reconcileSelectedArtifactDetail({ preserveMissing: false })
      }
    } else {
      artifactListError = true
      console.error('Failed to load artifacts list:', artifactsResult.reason)
    }
  }

  if (chatsResult.status === 'fulfilled') {
    const data = chatsResult.value || {}
    page.rows = data.conversations || []
    page.papers = data.papers || {}
  } else if (workspaceMode === 'chats') {
    console.error('AI 채팅 세션 목록 로드 실패:', chatsResult.reason)
    renderModeTabs()
    main.innerHTML = `
      <div class="aic-state aic-state-error">
        <div class="aic-state-icon">${icon('alertTriangle', 32)}</div>
        <p>채팅 세션을 불러오지 못했습니다</p>
        <button type="button" class="aic-retry-btn" id="aic-retry-btn">다시 시도</button>
      </div>
    `
    main.querySelector('#aic-retry-btn').onclick = () =>
      renderAiChatsPage(documentMode, { adapters, toast, confirm, prompt, preselectDoc, preselectArtifact })
    return
  }

  renderModeTabs()
  renderList()

  if (preselectArtifact) {
    await selectArtifact(preselectArtifact)
    return
  }
  if (workspaceMode === 'artifacts') {
    if (selectedArtifactDetail && selectedArtifactDetail.id === selectedArtifactId) {
      renderArtifactStage(selectedArtifactDetail)
    } else if (selectedArtifactId) {
      await selectArtifact(selectedArtifactId)
    } else {
      renderStageEmpty()
    }
    return
  }
  if (!preselectDoc) return
  const preselected = page.rows.find(row => row.kind === 'document' && row.target === preselectDoc)
  if (preselected) return openRow(preselected)
  const doc = await fetchLibraryDoc(preselectDoc).catch(() => null)
  if (doc && isCurrent()) inlinePanel.open({ target: { kind: 'document', id: doc.id, label: doc.metadata?.title || doc.filename } })
}

/** Open an artifact inside the already-mounted AI Chats page (live `#chats?artifact=` route). */
export async function openArtifactInChats(artifactId) {
  if (!inlinePanel || !pageEl()?.querySelector('#ai-panel-inline') || !artifactId) return false
  setWorkspaceMode('artifacts')
  if (!artifactListLoaded) {
    await reloadArtifacts({ includeQuery: false })
  }
  await selectArtifact(artifactId)
  return true
}

/** Logout: stop the inline panel's answers and drop the page, so the next account starts clean. */
export function resetAiChatsPage() {
  if (artifactSearchTimer) {
    clearTimeout(artifactSearchTimer)
    artifactSearchTimer = null
  }
  artifactLoadGeneration += 1
  artifactListGeneration += 1
  artifactSearchGeneration += 1
  closeArtifactMenu()
  clearStageBody()
  inlinePanel?.reset()
  inlinePanel = null
  page.rows = []
  page.papers = {}
  page.artifacts = []
  page.artifactSearchRows = null
  page.artifactPapers = {}
  page.artifactCount = 0
  artifactListLoaded = false
  artifactListError = false
  workspaceMode = 'chats'
  artifactFilter = 'all'
  artifactQuery = ''
  selectedArtifactId = null
  selectedArtifactDetail = null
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
  setWorkspaceMode('chats')
  inlinePanel.open({
    target: { kind: row.kind, id: row.target, label: targetLabel(row) },
    conversationId: row.id,
    messageId,
  })
  pageEl()?.querySelectorAll('.aic-row[data-type="conv"]').forEach(el => el.classList.toggle('active', el.dataset.id === row.id))
  return true
}

export { artifactSourceToChatKind }
