/**
 * Research Whiteboard Page Controller (#page-whiteboard).
 * Integrates multi-board DB persistence, collapsible paper drawer, infinite canvas,
 * independent Markdown research notes, EasyPaper asset pickers (Figures & Memos),
 * Research Graph link recommendations, AI comparison & streaming synthesis, and exports.
 */

import '../styles/whiteboard.css'
import { icon } from '../icons.js'
import { t, getLocale } from '../i18n.js'
import {
  fetchLibrary,
  fetchLibraryDocImages,
  fetchLibraryFolders,
  fetchLibraryTranslation,
} from '../library.js'
import { syncDocumentAnnotations } from '../annotationSync.js'
import {
  createWhiteboardAPI,
  deleteWhiteboardAPI,
  duplicateWhiteboardAPI,
  fetchDocAnnotationsAPI,
  fetchDocMemosAPI,
  fetchSuggestedLinksAPI,
  getWhiteboardAPI,
  listWhiteboardsAPI,
  streamSynthesizeNoteAPI,
  updateWhiteboardAPI,
} from '../whiteboard/whiteboardApi.js'
import {
  addPaperToState,
  alignItemsInState,
  computeContentBounds,
  createEmptyBoardState,
  createHistoryManager,
  createId,
  deleteFrameInState,
  deleteGroupInState,
  deleteItemsInState,
  expandStackToPages,
  getGroupHeaderBounds,
  getPlacedDocIds,
  nextFrameZIndex,
  nextZIndex,
  normalizeBoardState,
  popPageFromStack,
  relayoutGroupInState,
  searchBoard,
} from '../whiteboard/whiteboardModel.js'
import { getWhiteboardDocDimensions } from '../whiteboard/whiteboardPdfPool.js'
import { createWhiteboardDrawer } from '../whiteboard/whiteboardDrawer.js'
import { createWhiteboardCanvas } from '../whiteboard/whiteboardCanvas.js'
import { openMarkdownNoteModal } from '../whiteboard/whiteboardMarkdownModal.js'
import {
  downloadBoardJson,
  downloadBoardMarkdown,
  downloadBoardPng,
  downloadSingleMarkdownNote,
} from '../whiteboard/whiteboardExport.js'

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isEditableTarget(target) {
  if (!target) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

const PEN_COLORS = ['#ef4444', '#2563eb', '#10b981', '#f59e0b', '#8b5cf6', '#18181b']
const HIGHLIGHTER_COLORS = ['#facc15', '#4ade80', '#38bdf8', '#fb7185', '#c084fc']
const STICKY_COLORS = ['amber', 'mint', 'sky', 'rose', 'violet', 'neutral']
const FRAME_COLORS = ['blue', 'emerald', 'amber', 'violet', 'rose', 'neutral']
const RELATION_TYPES = ['related', 'cites', 'extends', 'compares', 'contradicts', 'supports']

let activeController = null

export async function flushWhiteboardPage() {
  await activeController?.flushSave?.()
}

export async function renderWhiteboardPage(host = {}) {
  const root = document.getElementById('page-whiteboard')
  if (!root) return

  if (activeController && activeController.root === root) {
    activeController.updateHost(host)
    await activeController.refreshLibrary()
    return
  }

  activeController?.destroy?.()
  activeController = mountWhiteboardPage(root, host)
  await activeController.init()
}

function mountWhiteboardPage(root, initialHost) {
  let host = initialHost || {}
  let boards = []
  let activeBoardId = null
  let boardTitle = ''
  let boardVersion = 1
  let boardState = createEmptyBoardState()
  let viewport = { x: 80, y: 60, zoom: 1 }
  let dirty = false
  let saveTimer = null
  let savingPromise = null
  let papers = []
  let folders = []
  let papersById = new Map()
  let suggestedLinks = []
  let dismissedLinkIds = new Set()
  let currentTool = 'select'
  let toolOptions = {
    penColor: '#ef4444',
    penWidth: 3,
    highlighterColor: '#facc15',
    highlighterWidth: 18,
    stickyColor: 'amber',
    frameColor: 'blue',
    shapeKind: 'rect',
    connectorStyle: 'curved',
    connectorStroke: 'solid',
    connectorArrow: 'end',
    connectorColor: 'accent',
    relationType: 'related',
  }
  const history = createHistoryManager(60)

  root.innerHTML = `
    <div class="wb-shell">
      <header class="wb-topbar">
        <div class="wb-topbar-left">
          <button type="button" class="wb-icon-btn wb-drawer-open-btn" id="wb-drawer-toggle-btn" title="${escapeHtml(t('whiteboard:drawer.toggle'))}" aria-label="${escapeHtml(t('whiteboard:drawer.toggle'))}">
            ${icon('panelLeft', 17)}
          </button>
          <div class="wb-board-picker">
            <select id="wb-board-select" class="wb-board-select" aria-label="${escapeHtml(t('whiteboard:board.selectBoard'))}"></select>
            <input type="text" id="wb-board-title-input" class="wb-board-title-input hidden" maxlength="120" aria-label="${escapeHtml(t('whiteboard:board.rename'))}" />
          </div>
          <div class="wb-board-crud-btns">
            <button type="button" class="wb-icon-btn" id="wb-board-new-btn" title="${escapeHtml(t('whiteboard:board.newBoard'))}" aria-label="${escapeHtml(t('whiteboard:board.newBoard'))}">${icon('plus', 15)}</button>
            <button type="button" class="wb-icon-btn" id="wb-board-rename-btn" title="${escapeHtml(t('whiteboard:board.rename'))}" aria-label="${escapeHtml(t('whiteboard:board.rename'))}">${icon('edit3', 14)}</button>
            <button type="button" class="wb-icon-btn" id="wb-board-dup-btn" title="${escapeHtml(t('whiteboard:board.duplicate'))}" aria-label="${escapeHtml(t('whiteboard:board.duplicate'))}">${icon('copy', 14)}</button>
            <button type="button" class="wb-icon-btn danger" id="wb-board-del-btn" title="${escapeHtml(t('whiteboard:board.delete'))}" aria-label="${escapeHtml(t('whiteboard:board.delete'))}">${icon('trash2', 14)}</button>
          </div>
          <span class="wb-save-status" id="wb-save-status" role="status" aria-live="polite">${escapeHtml(t('whiteboard:save.saved'))}</span>
        </div>

        <div class="wb-topbar-right">
          <div class="wb-board-search-wrap">
            <span class="wb-board-search-icon">${icon('search', 14)}</span>
            <input type="search" id="wb-board-search-input" class="wb-board-search-input" placeholder="${escapeHtml(t('whiteboard:search.placeholder'))}" aria-label="${escapeHtml(t('whiteboard:search.placeholder'))}" />
            <div id="wb-board-search-results" class="wb-board-search-results hidden"></div>
          </div>

          <button type="button" class="wb-action-pill" id="wb-suggest-links-btn" title="${escapeHtml(t('whiteboard:graphLinks.buttonTitle'))}">
            ${icon('gitBranch', 14)}
            <span>${escapeHtml(t('whiteboard:graphLinks.button'))}</span>
            <span class="wb-badge-count hidden" id="wb-suggest-links-count">0</span>
          </button>

          <button type="button" class="wb-action-pill" id="wb-grid-toggle-btn" title="${escapeHtml(t('whiteboard:grid.toggle'))}">
            ${icon('grid', 14)}
          </button>

          <div class="wb-export-menu-wrap">
            <button type="button" class="wb-action-pill" id="wb-export-btn">
              ${icon('download', 14)}
              <span>${escapeHtml(t('whiteboard:export.menu'))}</span>
            </button>
            <div class="wb-dropdown-menu hidden" id="wb-export-menu" role="menu">
              <button type="button" class="wb-dropdown-item" data-export="png" role="menuitem">${icon('image', 14)}<span>${escapeHtml(t('whiteboard:export.png'))}</span></button>
              <button type="button" class="wb-dropdown-item" data-export="markdown" role="menuitem">${icon('fileText', 14)}<span>${escapeHtml(t('whiteboard:export.markdown'))}</span></button>
              <button type="button" class="wb-dropdown-item" data-export="json" role="menuitem">${icon('fileCode', 14)}<span>${escapeHtml(t('whiteboard:export.json'))}</span></button>
            </div>
          </div>
        </div>
      </header>

      <div class="wb-workspace-body" id="wb-workspace-body">
        <div class="wb-canvas-area" id="wb-canvas-area">
          <div class="wb-selection-bar hidden" id="wb-selection-bar" role="toolbar"></div>
          <div class="wb-tool-subbar hidden" id="wb-tool-subbar"></div>
          <div class="wb-tool-dock" id="wb-tool-dock" role="toolbar" aria-label="${escapeHtml(t('whiteboard:tools.dockAria'))}">
            <button type="button" class="wb-tool-btn active" data-tool="select" title="${escapeHtml(t('whiteboard:tools.select'))} (V)">${icon('mousePointer', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="hand" title="${escapeHtml(t('whiteboard:tools.hand'))} (H)">${icon('hand', 16)}</button>
            <div class="wb-dock-divider"></div>
            <button type="button" class="wb-tool-btn" data-tool="connector" title="${escapeHtml(t('whiteboard:tools.connector'))} (C)">${icon('gitBranch', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="sticky" title="${escapeHtml(t('whiteboard:tools.sticky'))} (N)">${icon('stickyNote', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="markdown" title="${escapeHtml(t('whiteboard:tools.markdown'))} (M)">${icon('fileCode', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="text" title="${escapeHtml(t('whiteboard:tools.text'))} (T)">${icon('type', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="shape" title="${escapeHtml(t('whiteboard:tools.shape'))} (R)">${icon('square', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="frame" title="${escapeHtml(t('whiteboard:tools.frame'))} (F)">${icon('frame', 16)}</button>
            <div class="wb-dock-divider"></div>
            <button type="button" class="wb-tool-btn" data-tool="pen" title="${escapeHtml(t('whiteboard:tools.pen'))} (P)">${icon('penTool', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="highlighter" title="${escapeHtml(t('whiteboard:tools.highlighter'))} (G)">${icon('highlighter', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="eraser" title="${escapeHtml(t('whiteboard:tools.eraser'))} (E)">${icon('eraser', 16)}</button>
            <div class="wb-dock-divider"></div>
            <button type="button" class="wb-tool-btn" id="wb-undo-btn" title="${escapeHtml(t('whiteboard:tools.undo'))} (Ctrl+Z)" disabled>${icon('undo2', 16)}</button>
            <button type="button" class="wb-tool-btn" id="wb-redo-btn" title="${escapeHtml(t('whiteboard:tools.redo'))} (Ctrl+Shift+Z)" disabled>${icon('redo2', 16)}</button>
          </div>
        </div>
      </div>
    </div>
  `

  const workspaceBody = root.querySelector('#wb-workspace-body')
  const canvasArea = root.querySelector('#wb-canvas-area')
  const drawerToggleBtn = root.querySelector('#wb-drawer-toggle-btn')
  const boardSelect = root.querySelector('#wb-board-select')
  const boardTitleInput = root.querySelector('#wb-board-title-input')
  const saveStatusEl = root.querySelector('#wb-save-status')
  const searchInput = root.querySelector('#wb-board-search-input')
  const searchResultsEl = root.querySelector('#wb-board-search-results')
  const suggestLinksBtn = root.querySelector('#wb-suggest-links-btn')
  const suggestLinksCountEl = root.querySelector('#wb-suggest-links-count')
  const gridToggleBtn = root.querySelector('#wb-grid-toggle-btn')
  const exportBtn = root.querySelector('#wb-export-btn')
  const exportMenu = root.querySelector('#wb-export-menu')
  const selectionBar = root.querySelector('#wb-selection-bar')
  const toolSubbar = root.querySelector('#wb-tool-subbar')
  const toolDock = root.querySelector('#wb-tool-dock')
  const undoBtn = root.querySelector('#wb-undo-btn')
  const redoBtn = root.querySelector('#wb-redo-btn')

  function toast(msg, kind = 'info') {
    host.showToast?.(msg, kind)
  }

  function getDocTitle(docId) {
    const doc = papersById.get(docId)
    if (doc) return doc.metadata?.title || doc.filename || docId
    for (const grp of Object.values(boardState.groups || {})) {
      if (grp.docId === docId) return grp.title || grp.filename || docId
    }
    return docId
  }

  function syncUndoRedoUI() {
    undoBtn.disabled = !history.canUndo()
    redoBtn.disabled = !history.canRedo()
  }

  function syncDrawerPlacedBadges() {
    drawer.setPlacedDocIds(getPlacedDocIds(boardState))
  }

  function relationLabel(rel) {
    return {
      related: t('whiteboard:relations.related'),
      cites: t('whiteboard:relations.cites'),
      extends: t('whiteboard:relations.extends'),
      compares: t('whiteboard:relations.compares'),
      contradicts: t('whiteboard:relations.contradicts'),
      supports: t('whiteboard:relations.supports'),
    }[rel] || rel
  }

  function setSaveStatus(statusKey) {
    const labels = {
      saved: t('whiteboard:save.saved'),
      unsaved: t('whiteboard:save.unsaved'),
      saving: t('whiteboard:save.saving'),
      conflict: t('whiteboard:save.conflict'),
      error: t('whiteboard:save.error'),
    }
    saveStatusEl.textContent = labels[statusKey] || labels.saved
    saveStatusEl.dataset.state = statusKey
  }

  function scheduleSave(immediate = false) {
    if (!activeBoardId) return
    dirty = true
    setSaveStatus('unsaved')
    if (saveTimer) clearTimeout(saveTimer)
    if (immediate) {
      void flushSave()
      return
    }
    saveTimer = setTimeout(() => {
      saveTimer = null
      void flushSave()
    }, 1100)
  }

  async function flushSave() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (!activeBoardId || !dirty) return
    if (savingPromise) {
      await savingPromise
      if (!dirty) return
    }
    const targetId = activeBoardId
    const expectedVersion = boardVersion
    const payload = {
      title: boardTitle,
      viewport: { ...viewport },
      state: boardState,
      expected_version: expectedVersion,
    }
    dirty = false
    setSaveStatus('saving')
    savingPromise = updateWhiteboardAPI(targetId, payload)
      .then(updated => {
        if (activeBoardId === targetId) {
          boardVersion = updated.version
          const entry = boards.find(b => b.id === targetId)
          if (entry) {
            entry.title = updated.title
            entry.updated_at = updated.updated_at
            entry.paper_count = updated.paper_count
            entry.item_count = updated.item_count
          }
          setSaveStatus(dirty ? 'unsaved' : 'saved')
        }
      })
      .catch(err => {
        if (err?.status === 409) {
          setSaveStatus('conflict')
          toast(t('whiteboard:save.conflictWarning'), 'warning')
        } else {
          dirty = true
          setSaveStatus('error')
          toast(err?.message || t('whiteboard:save.error'), 'error')
        }
      })
      .finally(() => {
        savingPromise = null
      })
    await savingPromise
  }

  function handleMutate({ recordHistory = false, resetToolToSelect = false } = {}) {
    if (recordHistory) {
      history.push(boardState)
      syncUndoRedoUI()
    }
    if (resetToolToSelect) setTool('select')
    syncDrawerPlacedBadges()
    scheduleSave(false)
  }

  // ── Left Paper Drawer ────────────────────────────────────────────────────

  const drawer = createWhiteboardDrawer({
    container: workspaceBody,
    onQuickAdd: async (doc, preset) => {
      const center = canvas.getViewportCenterWorld()
      await placePaperOnBoard(doc, {
        originX: center.x - 220,
        originY: center.y - 160,
        layoutMode: preset.layoutMode,
        countN: preset.countN,
      })
    },
    onFocusPaper: docId => {
      focusPaperOnBoard(docId)
    },
    onToggle: open => {
      drawerToggleBtn.classList.toggle('active', open)
    },
  })
  // Put drawer before canvasArea in DOM flex order
  workspaceBody.insertBefore(drawer.element, canvasArea)
  drawerToggleBtn.classList.toggle('active', drawer.isOpen())
  drawerToggleBtn.addEventListener('click', () => drawer.toggle())

  function focusPaperOnBoard(docId, pageNum = null) {
    if (pageNum) {
      const pageItem = Object.values(boardState.items || {}).find(
        item => item.docId === docId && ((item.type === 'page' && item.pageNum === pageNum) || (item.type === 'stack' && item.pages?.includes(pageNum)))
      )
      if (pageItem) {
        if (pageItem.type === 'stack') {
          pageItem.activeIndex = Math.max(0, pageItem.pages.indexOf(pageNum))
          canvas.renderItems()
          canvas.renderVisiblePdfPages()
        }
        canvas.focusBounds({ x: pageItem.x, y: pageItem.y, w: pageItem.w, h: pageItem.h }, pageItem.id)
        return true
      }
    }
    const group = Object.values(boardState.groups || {}).find(g => g.docId === docId)
    if (group) {
      const attachedIds = Object.values(boardState.items || {})
        .filter(item => item.groupId === group.id)
        .map(item => item.id)
      const bounds = attachedIds.length
        ? computeContentBounds(boardState, attachedIds)
        : getGroupHeaderBounds(boardState, group.id)
      if (bounds) {
        canvas.focusBounds(bounds, group.id)
        return true
      }
    }
    const fallbackItem = Object.values(boardState.items || {}).find(item => item.docId === docId)
    if (fallbackItem) {
      canvas.focusBounds({ x: fallbackItem.x, y: fallbackItem.y, w: fallbackItem.w, h: fallbackItem.h }, fallbackItem.id)
      return true
    }
    toast(t('whiteboard:search.paperNotOnBoard'), 'info')
    return false
  }

  async function placePaperOnBoard(doc, options) {
    if (!doc) return
    const dims = await getWhiteboardDocDimensions(doc.id).catch(() => null)
    const { group } = addPaperToState(boardState, doc, {
      ...options,
      pageDimensions: dims,
    })
    canvas.renderAll()
    handleMutate({ recordHistory: true })
    toast(t('whiteboard:canvas.paperAdded', { title: group.title }), 'success')
  }

  // ── Infinite Canvas ──────────────────────────────────────────────────────

  const canvas = createWhiteboardCanvas({
    container: canvasArea,
    getState: () => boardState,
    getViewport: () => viewport,
    setViewport: next => { viewport = next },
    getTool: () => currentTool,
    getToolOptions: () => toolOptions,
    getDropPreset: () => drawer.getPreset(),
    getSuggestedLinks: () => suggestedLinks.filter(link => !dismissedLinkIds.has(link.id)),
    getDocTitle,
    onMutate: handleMutate,
    onViewportChanged: () => scheduleSave(false),
    onSelectionChanged: sel => renderSelectionBar(sel),
    onDropPaper: async (docId, opts) => {
      const doc = papersById.get(docId)
      if (!doc) return
      await placePaperOnBoard(doc, opts)
    },
    onOpenDocumentPage: (docId, pageNum) => {
      void flushSave()
      host.openDocumentPage?.(docId, pageNum)
    },
    onOpenMarkdownModal: itemId => openMarkdownEditorForItem(itemId),
    onDownloadMarkdownNote: item => downloadSingleMarkdownNote(item),
    onRelayoutGroup: async (groupId, layoutMode, countN) => {
      const group = boardState.groups[groupId]
      if (!group) return
      const dims = await getWhiteboardDocDimensions(group.docId).catch(() => null)
      relayoutGroupInState(boardState, groupId, layoutMode, countN, dims)
      canvas.renderAll()
      handleMutate({ recordHistory: true })
    },
    onPopStackPage: (stackItemId, activeIdx) => {
      const popped = popPageFromStack(boardState, stackItemId, activeIdx)
      if (!popped) return
      canvas.renderAll()
      canvas.selectSingleItem(popped.id)
      handleMutate({ recordHistory: true })
    },
    onExpandStack: stackItemId => {
      const expanded = expandStackToPages(boardState, stackItemId, 'horizontal')
      if (!expanded.length) return
      canvas.renderAll()
      handleMutate({ recordHistory: true })
    },
    onGroupAction: (groupId, action) => {
      const group = boardState.groups[groupId]
      if (!group) return
      if (action === 'open') {
        void flushSave()
        host.openDocumentPage?.(group.docId, 1)
      } else if (action === 'delete') {
        deleteGroupInState(boardState, groupId, false)
        canvas.clearSelection()
        canvas.renderAll()
        handleMutate({ recordHistory: true })
      } else if (action === 'figures') {
        void openFigurePickerModal(group)
      } else if (action === 'memos') {
        void openMemoPickerModal(group)
      }
    },
    onLoadPageTranslation: async (docId, pageNum) => {
      const opts = host.getTranslationOptions?.() || {}
      const data = await fetchLibraryTranslation(docId, pageNum, opts)
      return data?.translation || data?.translated_text || null
    },
    onAcceptSuggestedLink: (link, fromGroupId, toGroupId) => {
      const connId = createId('con')
      boardState.connectors[connId] = {
        id: connId,
        from: { targetType: 'group', targetId: fromGroupId, anchor: 'auto' },
        to: { targetType: 'group', targetId: toGroupId, anchor: 'auto' },
        label: link.label || '',
        relationType: link.relation_type || 'related',
        style: 'curved',
        strokeStyle: 'solid',
        arrow: link.relation_type === 'cites' ? 'end' : 'both',
        color: 'accent',
        source: 'graph',
      }
      dismissedLinkIds.add(link.id)
      updateSuggestedLinkBadge()
      canvas.renderConnectors()
      handleMutate({ recordHistory: true })
    },
    onDismissSuggestedLink: linkId => {
      dismissedLinkIds.add(linkId)
      updateSuggestedLinkBadge()
      canvas.renderConnectors()
    },
    onSaveViewBookmark: () => {
      const nextNum = (boardState.savedViews || []).length + 1
      const name = t('whiteboard:views.defaultName', { index: nextNum })
      boardState.savedViews.push({
        id: createId('view'),
        name,
        x: viewport.x,
        y: viewport.y,
        zoom: viewport.zoom,
      })
      handleMutate({ recordHistory: false })
      toast(t('whiteboard:views.savedToast', { name }), 'success')
    },
    onDeleteViewBookmark: viewId => {
      boardState.savedViews = (boardState.savedViews || []).filter(v => v.id !== viewId)
      handleMutate({ recordHistory: false })
    },
    onJumpToRef: (docId, pageNum) => {
      if (!focusPaperOnBoard(docId, pageNum)) {
        host.openDocumentPage?.(docId, pageNum || 1)
      }
    },
  })
  // Put canvas stage behind floating bars inside canvasArea
  canvasArea.insertBefore(canvas.element, selectionBar)

  function openMarkdownEditorForItem(itemId) {
    const item = boardState.items[itemId]
    if (!item || item.type !== 'markdown') return
    const boardPapers = []
    for (const grp of Object.values(boardState.groups || {})) {
      boardPapers.push({ docId: grp.docId, label: grp.title || grp.filename || grp.docId, pageNum: null })
    }
    for (const it of Object.values(boardState.items || {})) {
      if (it.type === 'page') {
        boardPapers.push({ docId: it.docId, label: getDocTitle(it.docId), pageNum: it.pageNum })
      }
    }
    openMarkdownNoteModal({
      item,
      boardPapers: boardPapers.slice(0, 60),
      docTitleResolver: getDocTitle,
      onSave: (patch, { commit = false } = {}) => {
        Object.assign(item, patch)
        canvas.renderItems()
        handleMutate({ recordHistory: Boolean(commit) })
      },
      onJumpToRef: (docId, pageNum) => {
        if (!focusPaperOnBoard(docId, pageNum)) {
          host.openDocumentPage?.(docId, pageNum || 1)
        }
      },
      onDownload: updated => downloadSingleMarkdownNote(updated),
    })
  }

  // ── Tool Dock & Context Subbar ───────────────────────────────────────────

  function setTool(tool) {
    currentTool = tool
    canvas.setToolClass(tool)
    toolDock.querySelectorAll('.wb-tool-btn[data-tool]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tool === tool)
    })
    renderToolSubbar()
  }

  function renderToolSubbar() {
    toolSubbar.innerHTML = ''
    if (currentTool === 'pen' || currentTool === 'highlighter') {
      const palette = currentTool === 'highlighter' ? HIGHLIGHTER_COLORS : PEN_COLORS
      const activeColor = currentTool === 'highlighter' ? toolOptions.highlighterColor : toolOptions.penColor
      const widths = currentTool === 'highlighter' ? [12, 18, 28] : [2, 4, 7]
      const activeWidth = currentTool === 'highlighter' ? toolOptions.highlighterWidth : toolOptions.penWidth
      toolSubbar.innerHTML = `
        <div class="wb-subbar-group">
          ${palette.map(c => `<button type="button" class="wb-swatch-btn${c === activeColor ? ' active' : ''}" data-ink-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}
        </div>
        <div class="wb-subbar-divider"></div>
        <div class="wb-subbar-group">
          ${widths.map(w => `<button type="button" class="wb-width-btn${w === activeWidth ? ' active' : ''}" data-ink-width="${w}"><span style="width:${Math.min(16, w + 4)}px;height:${Math.min(16, w + 4)}px"></span></button>`).join('')}
        </div>
      `
      toolSubbar.querySelectorAll('[data-ink-color]').forEach(btn => {
        btn.addEventListener('click', () => {
          if (currentTool === 'highlighter') toolOptions.highlighterColor = btn.dataset.inkColor
          else toolOptions.penColor = btn.dataset.inkColor
          renderToolSubbar()
        })
      })
      toolSubbar.querySelectorAll('[data-ink-width]').forEach(btn => {
        btn.addEventListener('click', () => {
          const w = Number(btn.dataset.inkWidth)
          if (currentTool === 'highlighter') toolOptions.highlighterWidth = w
          else toolOptions.penWidth = w
          renderToolSubbar()
        })
      })
      toolSubbar.classList.remove('hidden')
      return
    }
    if (currentTool === 'sticky') {
      toolSubbar.innerHTML = `<div class="wb-subbar-group">${STICKY_COLORS.map(c => `<button type="button" class="wb-color-dot wb-color-${c}${c === toolOptions.stickyColor ? ' active' : ''}" data-sticky-color="${c}" aria-label="${c}"></button>`).join('')}</div>`
      toolSubbar.querySelectorAll('[data-sticky-color]').forEach(btn => {
        btn.addEventListener('click', () => {
          toolOptions.stickyColor = btn.dataset.stickyColor
          renderToolSubbar()
        })
      })
      toolSubbar.classList.remove('hidden')
      return
    }
    if (currentTool === 'shape') {
      toolSubbar.innerHTML = `
        <div class="wb-subbar-group">
          <button type="button" class="wb-subbar-chip${toolOptions.shapeKind === 'rect' ? ' active' : ''}" data-shape="rect">${icon('square', 13)}<span>${escapeHtml(t('whiteboard:shape.rect'))}</span></button>
          <button type="button" class="wb-subbar-chip${toolOptions.shapeKind === 'ellipse' ? ' active' : ''}" data-shape="ellipse">${icon('circle', 13)}<span>${escapeHtml(t('whiteboard:shape.ellipse'))}</span></button>
        </div>
      `
      toolSubbar.querySelectorAll('[data-shape]').forEach(btn => {
        btn.addEventListener('click', () => {
          toolOptions.shapeKind = btn.dataset.shape
          renderToolSubbar()
        })
      })
      toolSubbar.classList.remove('hidden')
      return
    }
    if (currentTool === 'connector') {
      toolSubbar.innerHTML = `
        <div class="wb-subbar-group">
          ${RELATION_TYPES.map(rel => `<button type="button" class="wb-subbar-chip${toolOptions.relationType === rel ? ' active' : ''}" data-rel="${rel}">${escapeHtml(relationLabel(rel))}</button>`).join('')}
        </div>
      `
      toolSubbar.querySelectorAll('[data-rel]').forEach(btn => {
        btn.addEventListener('click', () => {
          toolOptions.relationType = btn.dataset.rel
          renderToolSubbar()
        })
      })
      toolSubbar.classList.remove('hidden')
      return
    }
    toolSubbar.classList.add('hidden')
  }

  toolDock.querySelectorAll('.wb-tool-btn[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool))
  })

  undoBtn.addEventListener('click', () => performUndo())
  redoBtn.addEventListener('click', () => performRedo())

  function performUndo() {
    const prev = history.undo()
    if (!prev) return
    boardState = prev
    canvas.clearSelection()
    canvas.renderAll()
    syncUndoRedoUI()
    syncDrawerPlacedBadges()
    scheduleSave(false)
  }

  function performRedo() {
    const next = history.redo()
    if (!next) return
    boardState = next
    canvas.clearSelection()
    canvas.renderAll()
    syncUndoRedoUI()
    syncDrawerPlacedBadges()
    scheduleSave(false)
  }

  // ── Floating Context Selection Bar ───────────────────────────────────────

  function renderSelectionBar(sel) {
    selectionBar.innerHTML = ''
    if (sel.connectorId && boardState.connectors[sel.connectorId]) {
      const conn = boardState.connectors[sel.connectorId]
      selectionBar.innerHTML = `
        <select class="wb-sel-select" id="wb-conn-rel-select" aria-label="${escapeHtml(t('whiteboard:connector.relation'))}">
          ${RELATION_TYPES.map(rel => `<option value="${rel}"${conn.relationType === rel ? ' selected' : ''}>${escapeHtml(relationLabel(rel))}</option>`).join('')}
        </select>
        <div class="wb-subbar-divider"></div>
        <button type="button" class="wb-sel-btn${conn.style === 'curved' ? ' active' : ''}" data-cstyle="curved">${escapeHtml(t('whiteboard:connector.curved'))}</button>
        <button type="button" class="wb-sel-btn${conn.style === 'straight' ? ' active' : ''}" data-cstyle="straight">${escapeHtml(t('whiteboard:connector.straight'))}</button>
        <button type="button" class="wb-sel-btn${conn.style === 'orthogonal' ? ' active' : ''}" data-cstyle="orthogonal">${escapeHtml(t('whiteboard:connector.orthogonal'))}</button>
        <div class="wb-subbar-divider"></div>
        <button type="button" class="wb-sel-btn${conn.strokeStyle === 'dashed' ? ' active' : ''}" data-cdashed="1">${escapeHtml(t('whiteboard:connector.dashed'))}</button>
        <button type="button" class="wb-sel-btn${conn.arrow === 'both' ? ' active' : ''}" data-carrow="both">${escapeHtml(t('whiteboard:connector.bidirectional'))}</button>
        <div class="wb-subbar-divider"></div>
        <button type="button" class="wb-sel-btn danger" data-cdelete="1">${icon('trash2', 13)}</button>
      `
      selectionBar.querySelector('#wb-conn-rel-select').addEventListener('change', e => {
        conn.relationType = e.target.value
        canvas.renderConnectors()
        handleMutate({ recordHistory: true })
      })
      selectionBar.querySelectorAll('[data-cstyle]').forEach(btn => {
        btn.addEventListener('click', () => {
          conn.style = btn.dataset.cstyle
          canvas.renderConnectors()
          renderSelectionBar(sel)
          handleMutate({ recordHistory: true })
        })
      })
      selectionBar.querySelector('[data-cdashed]').addEventListener('click', () => {
        conn.strokeStyle = conn.strokeStyle === 'dashed' ? 'solid' : 'dashed'
        canvas.renderConnectors()
        renderSelectionBar(sel)
        handleMutate({ recordHistory: true })
      })
      selectionBar.querySelector('[data-carrow]').addEventListener('click', () => {
        conn.arrow = conn.arrow === 'both' ? 'end' : 'both'
        canvas.renderConnectors()
        renderSelectionBar(sel)
        handleMutate({ recordHistory: true })
      })
      selectionBar.querySelector('[data-cdelete]').addEventListener('click', () => {
        delete boardState.connectors[conn.id]
        canvas.clearSelection()
        canvas.renderConnectors()
        handleMutate({ recordHistory: true })
      })
      selectionBar.classList.remove('hidden')
      return
    }

    if (sel.frameId && boardState.frames[sel.frameId]) {
      const frame = boardState.frames[sel.frameId]
      selectionBar.innerHTML = `
        <div class="wb-subbar-group">
          ${FRAME_COLORS.map(c => `<button type="button" class="wb-color-dot wb-color-${c}${frame.color === c ? ' active' : ''}" data-fcolor="${c}" aria-label="${c}"></button>`).join('')}
        </div>
        <div class="wb-subbar-divider"></div>
        <button type="button" class="wb-sel-btn danger" data-fdelete="1">${icon('trash2', 13)}<span>${escapeHtml(t('whiteboard:common.delete'))}</span></button>
      `
      selectionBar.querySelectorAll('[data-fcolor]').forEach(btn => {
        btn.addEventListener('click', () => {
          frame.color = btn.dataset.fcolor
          canvas.renderFrames()
          renderSelectionBar(sel)
          handleMutate({ recordHistory: true })
        })
      })
      selectionBar.querySelector('[data-fdelete]').addEventListener('click', () => {
        deleteFrameInState(boardState, frame.id)
        canvas.clearSelection()
        canvas.renderAll()
        handleMutate({ recordHistory: true })
      })
      selectionBar.classList.remove('hidden')
      return
    }

    const ids = [...sel.itemIds].filter(id => Boolean(boardState.items[id]))
    if (ids.length === 0) {
      selectionBar.classList.add('hidden')
      return
    }

    const selectedItems = ids.map(id => boardState.items[id])
    const uniqueDocIds = [...new Set(selectedItems.map(i => i.docId || i.sourceDocId).filter(Boolean))]

    if (ids.length === 1) {
      const item = selectedItems[0]
      let extraHtml = ''
      if (item.type === 'sticky') {
        extraHtml = `<div class="wb-subbar-group">${STICKY_COLORS.map(c => `<button type="button" class="wb-color-dot wb-color-${c}${item.color === c ? ' active' : ''}" data-icolor="${c}" aria-label="${c}"></button>`).join('')}</div><div class="wb-subbar-divider"></div>`
      } else if (item.type === 'markdown') {
        extraHtml = `
          <button type="button" class="wb-sel-btn" data-open-md="1">${icon('maximize2', 13)}<span>${escapeHtml(t('whiteboard:markdown.openFullEditor'))}</span></button>
          <button type="button" class="wb-sel-btn" data-dl-md="1">${icon('download', 13)}<span>.md</span></button>
          <div class="wb-subbar-divider"></div>
        `
      }
      selectionBar.innerHTML = `
        ${extraHtml}
        <button type="button" class="wb-sel-btn" data-ai-synth="1">${icon('sparkles', 13)}<span>${escapeHtml(t('whiteboard:ai.synthesize'))}</span></button>
        <div class="wb-subbar-divider"></div>
        <button type="button" class="wb-sel-btn danger" data-idelete="1">${icon('trash2', 13)}<span>${escapeHtml(t('whiteboard:common.delete'))}</span></button>
      `
      selectionBar.querySelectorAll('[data-icolor]').forEach(btn => {
        btn.addEventListener('click', () => {
          item.color = btn.dataset.icolor
          canvas.renderItems()
          renderSelectionBar(sel)
          handleMutate({ recordHistory: true })
        })
      })
      selectionBar.querySelector('[data-open-md]')?.addEventListener('click', () => openMarkdownEditorForItem(item.id))
      selectionBar.querySelector('[data-dl-md]')?.addEventListener('click', () => downloadSingleMarkdownNote(item))
      selectionBar.querySelector('[data-ai-synth]')?.addEventListener('click', () => openAiSynthesizeModal(selectedItems))
      selectionBar.querySelector('[data-idelete]')?.addEventListener('click', () => deleteSelected())
      selectionBar.classList.remove('hidden')
      return
    }

    // Multi-selection toolbar
    const canCompare = uniqueDocIds.length >= 2 && uniqueDocIds.length <= 5
    selectionBar.innerHTML = `
      <span class="wb-sel-count">${escapeHtml(t('whiteboard:selection.count', { count: ids.length }))}</span>
      <div class="wb-subbar-divider"></div>
      <button type="button" class="wb-sel-btn" data-align="left" title="${escapeHtml(t('whiteboard:align.left'))}">${icon('alignLeft', 13)}</button>
      <button type="button" class="wb-sel-btn" data-align="top" title="${escapeHtml(t('whiteboard:align.top'))}">${icon('rows', 13)}</button>
      <button type="button" class="wb-sel-btn" data-align="distributeH" title="${escapeHtml(t('whiteboard:align.distributeH'))}">${icon('columns', 13)}</button>
      <button type="button" class="wb-sel-btn" data-wrap-frame="1">${icon('frame', 13)}<span>${escapeHtml(t('whiteboard:selection.wrapFrame'))}</span></button>
      <div class="wb-subbar-divider"></div>
      ${canCompare ? `<button type="button" class="wb-sel-btn wb-sel-accent" data-ai-compare="1">${icon('compare', 13)}<span>${escapeHtml(t('whiteboard:ai.comparePapers', { count: uniqueDocIds.length }))}</span></button>` : ''}
      <button type="button" class="wb-sel-btn wb-sel-accent" data-ai-synth="1">${icon('sparkles', 13)}<span>${escapeHtml(t('whiteboard:ai.synthesize'))}</span></button>
      <div class="wb-subbar-divider"></div>
      <button type="button" class="wb-sel-btn danger" data-idelete="1">${icon('trash2', 13)}</button>
    `
    selectionBar.querySelectorAll('[data-align]').forEach(btn => {
      btn.addEventListener('click', () => {
        alignItemsInState(boardState, ids, btn.dataset.align)
        canvas.renderAll()
        handleMutate({ recordHistory: true })
      })
    })
    selectionBar.querySelector('[data-wrap-frame]')?.addEventListener('click', () => {
      const bounds = computeContentBounds(boardState, ids)
      if (!bounds) return
      const frameId = createId('frm')
      boardState.frames[frameId] = {
        id: frameId,
        title: t('whiteboard:frame.defaultTitle'),
        x: Math.round(bounds.x - 36),
        y: Math.round(bounds.y - 54),
        w: Math.round(bounds.w + 72),
        h: Math.round(bounds.h + 90),
        color: 'blue',
        zIndex: nextFrameZIndex(boardState),
      }
      canvas.renderFrames()
      handleMutate({ recordHistory: true })
    })
    selectionBar.querySelector('[data-ai-compare]')?.addEventListener('click', () => {
      void flushSave()
      host.openCompareDocs?.(uniqueDocIds)
    })
    selectionBar.querySelector('[data-ai-synth]')?.addEventListener('click', () => openAiSynthesizeModal(selectedItems))
    selectionBar.querySelector('[data-idelete]')?.addEventListener('click', () => deleteSelected())
    selectionBar.classList.remove('hidden')
  }

  function deleteSelected() {
    const sel = canvas.getSelection()
    let changed = false
    if (sel.connectorId && boardState.connectors[sel.connectorId]) {
      delete boardState.connectors[sel.connectorId]
      changed = true
    }
    if (sel.frameId && boardState.frames[sel.frameId]) {
      deleteFrameInState(boardState, sel.frameId)
      changed = true
    }
    if (sel.groupId && boardState.groups[sel.groupId]) {
      deleteGroupInState(boardState, sel.groupId, false)
      changed = true
    }
    if (sel.itemIds.size > 0) {
      deleteItemsInState(boardState, [...sel.itemIds])
      changed = true
    }
    if (changed) {
      canvas.clearSelection()
      canvas.renderAll()
      handleMutate({ recordHistory: true })
    }
  }

  // ── EasyPaper Asset Pickers (Figures & Existing Memos) ───────────────────

  async function openFigurePickerModal(group) {
    let images = []
    try {
      const res = await fetchLibraryDocImages(group.docId)
      images = Array.isArray(res?.images) ? res.images : []
    } catch {
      toast(t('whiteboard:picker.figuresLoadFailed'), 'error')
      return
    }
    if (images.length === 0) {
      toast(t('whiteboard:picker.noFigures'), 'info')
      return
    }

    const overlay = document.createElement('div')
    overlay.className = 'wb-modal-overlay'
    overlay.innerHTML = `
      <div class="wb-picker-modal">
        <div class="wb-picker-header">
          <h3>${escapeHtml(t('whiteboard:picker.figuresTitle', { title: group.title }))}</h3>
          <button type="button" class="wb-icon-btn wb-picker-close">${icon('x', 16)}</button>
        </div>
        <div class="wb-picker-grid">
          ${images.map((img, idx) => {
            const label = img.label || `Figure ${idx + 1} (p.${img.page || '?'})`
            const url = `/api/library/${encodeURIComponent(group.docId)}/figure-image/${idx}`
            return `
              <label class="wb-picker-figure-card">
                <input type="checkbox" value="${idx}" />
                <div class="wb-picker-figure-thumb"><img src="${url}" alt="${escapeHtml(label)}" loading="lazy" /></div>
                <div class="wb-picker-figure-meta">
                  <strong>${escapeHtml(label)}</strong>
                  <span>${escapeHtml((img.caption || '').slice(0, 90))}</span>
                </div>
              </label>
            `
          }).join('')}
        </div>
        <div class="wb-picker-footer">
          <button type="button" class="wb-btn-outline wb-picker-cancel">${escapeHtml(t('whiteboard:common.cancel'))}</button>
          <button type="button" class="wb-btn-primary wb-picker-confirm">${escapeHtml(t('whiteboard:picker.addSelected'))}</button>
        </div>
      </div>
    `
    const close = () => overlay.remove()
    overlay.querySelector('.wb-picker-close').addEventListener('click', close)
    overlay.querySelector('.wb-picker-cancel').addEventListener('click', close)
    overlay.addEventListener('click', e => { if (e.target === overlay) close() })
    overlay.querySelector('.wb-picker-confirm').addEventListener('click', () => {
      const checked = [...overlay.querySelectorAll('input[type="checkbox"]:checked')].map(el => Number(el.value))
      if (checked.length === 0) { close(); return }
      const hb = getGroupHeaderBounds(boardState, group.id) || { x: group.x, y: group.y, w: 360 }
      let cx = hb.x
      const cy = hb.y - 320
      for (const idx of checked) {
        const img = images[idx]
        if (!img) continue
        const id = createId('fig')
        boardState.items[id] = {
          id,
          type: 'figure',
          docId: group.docId,
          figureIndex: idx,
          pageNum: img.page || 1,
          label: img.label || `Figure ${idx + 1}`,
          caption: img.caption || '',
          x: cx,
          y: cy,
          w: 320,
          h: 270,
          zIndex: nextZIndex(boardState),
        }
        cx += 342
      }
      canvas.renderAll()
      handleMutate({ recordHistory: true })
      close()
    })
    document.body.appendChild(overlay)
  }

  async function openMemoPickerModal(group) {
    const entries = []
    const parsePageKey = (pageKey, fallback) => {
      const parsed = parseInt(String(pageKey || '').replace(/^page_/, ''), 10)
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : (Number(fallback) || 1)
    }
    try {
      let memoMap = {}
      let annMap = {}
      try {
        const synced = await syncDocumentAnnotations(group.docId)
        memoMap = synced?.memos?.data || {}
        annMap = synced?.annotations?.data || {}
      } catch {
        const [memoRes, annRes] = await Promise.all([
          fetchDocMemosAPI(group.docId).catch(() => ({ data: {} })),
          fetchDocAnnotationsAPI(group.docId).catch(() => ({ data: {} })),
        ])
        memoMap = memoRes?.data || {}
        annMap = annRes?.data || {}
        if (Object.keys(memoMap).length === 0) {
          try { memoMap = JSON.parse(localStorage.getItem(`easypaper_memos_${group.docId}`) || '{}') } catch {}
        }
        if (Object.keys(annMap).length === 0) {
          try { annMap = JSON.parse(localStorage.getItem(`easypaper_annotations_${group.docId}`) || '{}') } catch {}
        }
      }
      for (const [pageKey, list] of Object.entries(memoMap)) {
        if (!Array.isArray(list)) continue
        const page = parsePageKey(pageKey, 1)
        for (const m of list) {
          const text = (m?.content || m?.text || '').trim()
          const quote = (m?.sentenceText || m?.quote || m?.anchorText || '').trim()
          if (!text && !quote) continue
          entries.push({ kind: 'memo', page: parsePageKey(pageKey, m?.page || page), text: text || quote, quote: text ? quote : '' })
        }
      }
      for (const [pageKey, list] of Object.entries(annMap)) {
        if (!Array.isArray(list)) continue
        const page = parsePageKey(pageKey, 1)
        for (const a of list) {
          const text = (a?.text || a?.quote || '').trim()
          if (!text) continue
          entries.push({ kind: a?.type === 'underline' ? 'underline' : 'highlight', page, text, quote: '' })
        }
      }
      entries.sort((a, b) => a.page - b.page)
    } catch {}

    if (entries.length === 0) {
      toast(t('whiteboard:picker.noMemos'), 'info')
      return
    }

    const overlay = document.createElement('div')
    overlay.className = 'wb-modal-overlay'
    overlay.innerHTML = `
      <div class="wb-picker-modal">
        <div class="wb-picker-header">
          <h3>${escapeHtml(t('whiteboard:picker.memosTitle', { title: group.title }))}</h3>
          <button type="button" class="wb-icon-btn wb-picker-close">${icon('x', 16)}</button>
        </div>
        <div class="wb-picker-list">
          ${entries.map((entry, idx) => `
            <label class="wb-picker-memo-row">
              <input type="checkbox" value="${idx}" checked />
              <div class="wb-picker-memo-body">
                <div class="wb-picker-memo-meta">
                  <span class="wb-picker-kind-pill">${escapeHtml(entry.kind === 'memo' ? t('whiteboard:picker.kindMemo') : t('whiteboard:picker.kindHighlight'))}</span>
                  <span>p.${entry.page}</span>
                </div>
                ${entry.quote ? `<blockquote>${escapeHtml(entry.quote.slice(0, 140))}</blockquote>` : ''}
                <p>${escapeHtml(entry.text.slice(0, 260))}</p>
              </div>
            </label>
          `).join('')}
        </div>
        <div class="wb-picker-footer">
          <label class="wb-picker-option-check">
            <input type="checkbox" id="wb-import-as-md" />
            <span>${escapeHtml(t('whiteboard:picker.importAsMarkdown'))}</span>
          </label>
          <div class="wb-picker-footer-btns">
            <button type="button" class="wb-btn-outline wb-picker-cancel">${escapeHtml(t('whiteboard:common.cancel'))}</button>
            <button type="button" class="wb-btn-primary wb-picker-confirm">${escapeHtml(t('whiteboard:picker.addSelected'))}</button>
          </div>
        </div>
      </div>
    `
    const close = () => overlay.remove()
    overlay.querySelector('.wb-picker-close').addEventListener('click', close)
    overlay.querySelector('.wb-picker-cancel').addEventListener('click', close)
    overlay.addEventListener('click', e => { if (e.target === overlay) close() })
    overlay.querySelector('.wb-picker-confirm').addEventListener('click', () => {
      const chosen = [...overlay.querySelectorAll('.wb-picker-list input[type="checkbox"]:checked')].map(el => entries[Number(el.value)]).filter(Boolean)
      const asMarkdown = overlay.querySelector('#wb-import-as-md').checked
      if (chosen.length === 0) { close(); return }
      const hb = getGroupHeaderBounds(boardState, group.id) || { x: group.x, y: group.y }

      if (asMarkdown) {
        const id = createId('md')
        const lines = chosen.map(entry => {
          const ref = `[[${group.docId}#p${entry.page}|${group.title}]]`
          const quote = entry.quote ? `\n> ${entry.quote}\n` : ''
          return `- ${ref}${quote}\n  ${entry.text}`
        })
        boardState.items[id] = {
          id,
          type: 'markdown',
          title: `${group.title} — ${t('whiteboard:picker.importedNotesTitle')}`,
          content: lines.join('\n\n'),
          mode: 'preview',
          color: 'neutral',
          tags: ['imported'],
          x: hb.x,
          y: hb.y - 310,
          w: 340,
          h: 270,
          zIndex: nextZIndex(boardState),
        }
      } else {
        let cx = hb.x
        for (const entry of chosen) {
          const id = createId('stk')
          boardState.items[id] = {
            id,
            type: 'sticky',
            color: entry.kind === 'memo' ? 'amber' : 'sky',
            sourceDocId: group.docId,
            sourcePage: entry.page,
            text: entry.quote ? `"${entry.quote}"\n\n${entry.text}` : entry.text,
            x: cx,
            y: hb.y - 180,
            w: 210,
            h: 150,
            zIndex: nextZIndex(boardState),
          }
          cx += 228
        }
      }
      canvas.renderAll()
      handleMutate({ recordHistory: true })
      close()
    })
    document.body.appendChild(overlay)
  }

  // ── Research Graph Suggested Links ───────────────────────────────────────

  function updateSuggestedLinkBadge() {
    const visible = suggestedLinks.filter(link => !dismissedLinkIds.has(link.id))
    suggestLinksCountEl.textContent = String(visible.length)
    suggestLinksCountEl.classList.toggle('hidden', visible.length === 0)
  }

  suggestLinksBtn.addEventListener('click', async () => {
    const docIds = [...getPlacedDocIds(boardState)]
    if (docIds.length < 2) {
      toast(t('whiteboard:graphLinks.needTwoPapers'), 'info')
      return
    }
    suggestLinksBtn.disabled = true
    try {
      const res = await fetchSuggestedLinksAPI(docIds)
      suggestedLinks = Array.isArray(res?.links) ? res.links : []
      dismissedLinkIds.clear()
      updateSuggestedLinkBadge()
      canvas.renderConnectors()
      if (suggestedLinks.length === 0) {
        toast(t('whiteboard:graphLinks.noneFound'), 'info')
      } else {
        toast(t('whiteboard:graphLinks.foundCount', { count: suggestedLinks.length }), 'success')
      }
    } catch (err) {
      toast(err?.message || t('whiteboard:graphLinks.failed'), 'error')
    } finally {
      suggestLinksBtn.disabled = false
    }
  })

  // ── AI Synthesis Modal -> Streaming Markdown Research Note ───────────────

  function openAiSynthesizeModal(selectedItems) {
    const docsMap = new Map()
    const notesPayload = []
    for (const item of selectedItems) {
      if (item.docId) {
        if (!docsMap.has(item.docId)) docsMap.set(item.docId, new Set())
        if (item.type === 'page' && item.pageNum) docsMap.get(item.docId).add(item.pageNum)
        if (item.type === 'stack' && Array.isArray(item.pages)) {
          item.pages.forEach(p => docsMap.get(item.docId).add(p))
        }
        if (item.type === 'figure' && item.pageNum) docsMap.get(item.docId).add(item.pageNum)
      }
      if (item.type === 'sticky' && item.text?.trim()) {
        notesPayload.push({ title: 'Sticky Note', content: item.text.trim() })
      } else if (item.type === 'markdown' && (item.content?.trim() || item.title?.trim())) {
        notesPayload.push({ title: item.title || 'Research Note', content: item.content || '' })
      } else if (item.type === 'text' && item.text?.trim()) {
        notesPayload.push({ title: 'Text', content: item.text.trim() })
      }
    }
    const docsPayload = [...docsMap.entries()].map(([doc_id, pagesSet]) => ({
      doc_id,
      pages: [...pagesSet].sort((a, b) => a - b),
    }))

    const overlay = document.createElement('div')
    overlay.className = 'wb-modal-overlay'
    overlay.innerHTML = `
      <div class="wb-synth-modal">
        <div class="wb-picker-header">
          <h3>${icon('sparkles', 16)} ${escapeHtml(t('whiteboard:ai.synthModalTitle'))}</h3>
          <button type="button" class="wb-icon-btn wb-picker-close">${icon('x', 16)}</button>
        </div>
        <div class="wb-synth-body">
          <p class="wb-synth-context-summary">
            ${escapeHtml(t('whiteboard:ai.contextSummary', { papers: docsPayload.length, notes: notesPayload.length }))}
          </p>
          <textarea class="wb-synth-prompt-input" rows="4" placeholder="${escapeHtml(t('whiteboard:ai.promptPlaceholder'))}"></textarea>
        </div>
        <div class="wb-picker-footer">
          <button type="button" class="wb-btn-outline wb-picker-cancel">${escapeHtml(t('whiteboard:common.cancel'))}</button>
          <button type="button" class="wb-btn-primary wb-synth-run-btn">${icon('sparkles', 14)}<span>${escapeHtml(t('whiteboard:ai.generateNote'))}</span></button>
        </div>
      </div>
    `
    const promptInput = overlay.querySelector('.wb-synth-prompt-input')
    const close = () => overlay.remove()
    overlay.querySelector('.wb-picker-close').addEventListener('click', close)
    overlay.querySelector('.wb-picker-cancel').addEventListener('click', close)
    overlay.addEventListener('click', e => { if (e.target === overlay) close() })

    overlay.querySelector('.wb-synth-run-btn').addEventListener('click', async () => {
      const prompt = promptInput.value.trim()
      close()
      const bounds = computeContentBounds(boardState, selectedItems.map(i => i.id))
      const noteId = createId('md')
      const noteItem = {
        id: noteId,
        type: 'markdown',
        title: t('whiteboard:ai.generatedNoteTitle'),
        content: `_${t('whiteboard:ai.generating')}_`,
        mode: 'preview',
        color: 'violet',
        tags: ['ai-synthesis'],
        x: bounds ? Math.round(bounds.x + bounds.w + 48) : 120,
        y: bounds ? Math.round(bounds.y) : 120,
        w: 360,
        h: 300,
        zIndex: nextZIndex(boardState),
      }
      boardState.items[noteId] = noteItem
      canvas.renderAll()
      canvas.selectSingleItem(noteId)

      let lastRender = 0
      try {
        const finalText = await streamSynthesizeNoteAPI(
          {
            prompt,
            docs: docsPayload,
            notes: notesPayload,
            language: getLocale() === 'en' ? 'en' : 'ko',
          },
          {
            onToken: (_token, full) => {
              noteItem.content = full
              const now = performance.now()
              if (now - lastRender > 90) {
                lastRender = now
                canvas.renderItems()
              }
            },
          },
        )
        noteItem.content = finalText || ''
        canvas.renderItems()
        handleMutate({ recordHistory: true })
        toast(t('whiteboard:ai.generatedSuccess'), 'success')
      } catch (err) {
        noteItem.content = `> [!WARNING]\n> ${err?.message || t('whiteboard:ai.generateFailed')}`
        canvas.renderItems()
        toast(err?.message || t('whiteboard:ai.generateFailed'), 'error')
      }
    })
    document.body.appendChild(overlay)
    promptInput.focus()
  }

  // ── Board Search (Cmd+F) ─────────────────────────────────────────────────

  function renderSearchResults() {
    const q = searchInput.value.trim()
    if (!q) {
      searchResultsEl.classList.add('hidden')
      searchResultsEl.replaceChildren()
      return
    }
    const matches = searchBoard(boardState, q).slice(0, 12)
    searchResultsEl.classList.remove('hidden')
    if (matches.length === 0) {
      searchResultsEl.innerHTML = `<div class="wb-search-empty">${escapeHtml(t('whiteboard:search.noResults'))}</div>`
      return
    }
    searchResultsEl.innerHTML = matches.map((m, idx) => `
      <button type="button" class="wb-search-result-row" data-match-idx="${idx}">
        <span class="wb-search-kind">${escapeHtml(m.itemType || m.kind)}</span>
        <span class="wb-search-label">${escapeHtml(m.label)}</span>
      </button>
    `).join('')
    searchResultsEl.querySelectorAll('.wb-search-result-row').forEach(btn => {
      btn.addEventListener('click', () => {
        const match = matches[Number(btn.dataset.matchIdx)]
        if (match?.bounds) {
          canvas.focusBounds(match.bounds, match.id)
        }
        searchResultsEl.classList.add('hidden')
      })
    })
  }

  searchInput.addEventListener('input', renderSearchResults)
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const first = searchResultsEl.querySelector('.wb-search-result-row')
      first?.click()
    } else if (e.key === 'Escape') {
      searchInput.value = ''
      searchResultsEl.classList.add('hidden')
      searchInput.blur()
    }
  })

  // ── Grid Style Toggle & Export Menu ──────────────────────────────────────

  gridToggleBtn.addEventListener('click', () => {
    const order = ['dots', 'grid', 'none']
    const idx = order.indexOf(boardState.gridStyle || 'dots')
    boardState.gridStyle = order[(idx + 1) % order.length]
    canvas.applyViewportTransform()
    handleMutate({ recordHistory: false })
  })

  exportBtn.addEventListener('click', event => {
    event.stopPropagation()
    exportMenu.classList.toggle('hidden')
  })
  exportMenu.querySelectorAll('[data-export]').forEach(btn => {
    btn.addEventListener('click', async () => {
      exportMenu.classList.add('hidden')
      const kind = btn.dataset.export
      if (kind === 'markdown') {
        downloadBoardMarkdown(boardTitle, boardState)
        toast(t('whiteboard:export.exportedMd'), 'success')
      } else if (kind === 'json') {
        downloadBoardJson(boardTitle, boardState, viewport)
        toast(t('whiteboard:export.exportedJson'), 'success')
      } else if (kind === 'png') {
        const sel = canvas.getSelection()
        const ok = await downloadBoardPng({
          title: boardTitle,
          state: boardState,
          worldElement: canvas.worldElement,
          selectedItemIds: sel.itemIds.size > 0 ? sel.itemIds : null,
        })
        toast(ok ? t('whiteboard:export.exportedPng') : t('whiteboard:export.emptyBoard'), ok ? 'success' : 'info')
      }
    })
  })

  const onDocClick = event => {
    if (!exportMenu.contains(event.target) && event.target !== exportBtn && !exportBtn.contains(event.target)) {
      exportMenu.classList.add('hidden')
    }
    if (!searchResultsEl.contains(event.target) && event.target !== searchInput) {
      searchResultsEl.classList.add('hidden')
    }
  }
  document.addEventListener('click', onDocClick)

  // ── Multi-Board Switcher & CRUD ──────────────────────────────────────────

  function renderBoardSelect() {
    boardSelect.innerHTML = boards.map(b => `<option value="${escapeHtml(b.id)}"${b.id === activeBoardId ? ' selected' : ''}>${escapeHtml(b.title)}</option>`).join('')
  }

  async function loadBoard(boardId) {
    if (activeBoardId && dirty) await flushSave()
    const detail = await getWhiteboardAPI(boardId)
    activeBoardId = detail.id
    boardTitle = detail.title
    boardVersion = detail.version
    viewport = detail.viewport || { x: 80, y: 60, zoom: 1 }
    boardState = normalizeBoardState(detail.state)
    dirty = false
    suggestedLinks = []
    dismissedLinkIds.clear()
    updateSuggestedLinkBadge()
    history.reset(boardState)
    syncUndoRedoUI()
    renderBoardSelect()
    syncDrawerPlacedBadges()
    canvas.clearSelection()
    canvas.renderAll()
    setSaveStatus('saved')
    try { localStorage.setItem('easypaper_last_whiteboard_id', activeBoardId) } catch {}
  }

  boardSelect.addEventListener('change', async () => {
    const nextId = boardSelect.value
    if (!nextId || nextId === activeBoardId) return
    try {
      await loadBoard(nextId)
    } catch (err) {
      toast(err?.message || t('whiteboard:board.loadError'), 'error')
    }
  })

  root.querySelector('#wb-board-new-btn').addEventListener('click', async () => {
    try {
      if (dirty) await flushSave()
      const created = await createWhiteboardAPI({
        title: t('whiteboard:board.defaultName', { index: boards.length + 1 }),
      })
      boards.unshift({
        id: created.id,
        title: created.title,
        version: created.version,
        paper_count: 0,
        item_count: 0,
      })
      await loadBoard(created.id)
      toast(t('whiteboard:board.created'), 'success')
    } catch (err) {
      toast(err?.message || t('whiteboard:board.createError'), 'error')
    }
  })

  const renameBtn = root.querySelector('#wb-board-rename-btn')
  function finishRename(commit) {
    const next = boardTitleInput.value.trim()
    boardTitleInput.classList.add('hidden')
    boardSelect.classList.remove('hidden')
    if (commit && next && next !== boardTitle) {
      boardTitle = next
      const entry = boards.find(b => b.id === activeBoardId)
      if (entry) entry.title = next
      renderBoardSelect()
      scheduleSave(true)
    }
  }
  renameBtn.addEventListener('click', () => {
    boardTitleInput.value = boardTitle
    boardSelect.classList.add('hidden')
    boardTitleInput.classList.remove('hidden')
    boardTitleInput.focus()
    boardTitleInput.select()
  })
  boardTitleInput.addEventListener('blur', () => finishRename(true))
  boardTitleInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') finishRename(true)
    if (e.key === 'Escape') finishRename(false)
  })

  root.querySelector('#wb-board-dup-btn').addEventListener('click', async () => {
    if (!activeBoardId) return
    try {
      if (dirty) await flushSave()
      const copy = await duplicateWhiteboardAPI(activeBoardId)
      boards.unshift({
        id: copy.id,
        title: copy.title,
        version: copy.version,
        paper_count: copy.paper_count,
        item_count: copy.item_count,
      })
      await loadBoard(copy.id)
      toast(t('whiteboard:board.duplicated'), 'success')
    } catch (err) {
      toast(err?.message || t('whiteboard:board.duplicateError'), 'error')
    }
  })

  root.querySelector('#wb-board-del-btn').addEventListener('click', async () => {
    if (!activeBoardId) return
    if (!window.confirm(t('whiteboard:board.confirmDelete', { title: boardTitle }))) return
    try {
      const targetId = activeBoardId
      await deleteWhiteboardAPI(targetId)
      boards = boards.filter(b => b.id !== targetId)
      activeBoardId = null
      dirty = false
      if (boards.length === 0) {
        const fresh = await createWhiteboardAPI({ title: t('whiteboard:board.defaultName', { index: 1 }) })
        boards = [{ id: fresh.id, title: fresh.title, version: fresh.version, paper_count: 0, item_count: 0 }]
      }
      await loadBoard(boards[0].id)
      toast(t('whiteboard:board.deleted'), 'success')
    } catch (err) {
      toast(err?.message || t('whiteboard:board.deleteError'), 'error')
    }
  })

  // ── Keyboard Shortcuts ───────────────────────────────────────────────────

  const TOOL_SHORTCUT_CODES = {
    KeyV: 'select',
    KeyH: 'hand',
    KeyC: 'connector',
    KeyN: 'sticky',
    KeyM: 'markdown',
    KeyT: 'text',
    KeyR: 'shape',
    KeyF: 'frame',
    KeyP: 'pen',
    KeyG: 'highlighter',
    KeyE: 'eraser',
  }

  const onKeyDown = event => {
    if (!root.classList.contains('active') || !root.closest('#library-screen.active')) return
    if (document.querySelector('.wb-modal-overlay, .modal-overlay.is-visible, #chat-drawer.open')) return

    const mod = event.ctrlKey || event.metaKey
    if (mod && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')) {
      event.preventDefault()
      event.stopPropagation()
      searchInput.focus()
      searchInput.select()
      return
    }
    if (isEditableTarget(event.target)) {
      if (event.key === 'Escape' && root.contains(event.target)) {
        event.preventDefault()
        event.stopPropagation()
        event.target.blur?.()
        canvas.focusStage?.()
      }
      return
    }

    if (mod && (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')) {
      event.preventDefault()
      event.stopPropagation()
      if (event.shiftKey) performRedo()
      else performUndo()
      return
    }
    if (mod && (event.code === 'KeyY' || event.key.toLowerCase() === 'y')) {
      event.preventDefault()
      event.stopPropagation()
      performRedo()
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace' || event.code === 'Backspace' || event.code === 'Delete') {
      event.preventDefault()
      event.stopPropagation()
      deleteSelected()
      return
    }
    if (event.key === '[' || event.code === 'BracketLeft') {
      event.preventDefault()
      event.stopPropagation()
      drawer.toggle()
      return
    }
    if (event.shiftKey && (event.key === '!' || event.code === 'Digit1')) {
      event.preventDefault()
      event.stopPropagation()
      canvas.fitAll()
      return
    }
    if (event.shiftKey && (event.key === '@' || event.code === 'Digit2')) {
      event.preventDefault()
      event.stopPropagation()
      canvas.fitSelection()
      return
    }
    if (!mod && !event.altKey) {
      const tool = TOOL_SHORTCUT_CODES[event.code]
      if (tool) {
        event.preventDefault()
        event.stopPropagation()
        setTool(tool)
      }
    }
  }
  window.addEventListener('keydown', onKeyDown, true)

  const onBeforeUnload = () => {
    if (dirty && activeBoardId) {
      const payload = JSON.stringify({
        title: boardTitle,
        viewport,
        state: boardState,
      })
      try {
        fetch(`/api/whiteboards/${encodeURIComponent(activeBoardId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        })
      } catch {}
    }
  }
  window.addEventListener('beforeunload', onBeforeUnload)

  async function refreshLibrary() {
    try {
      const [libRes, folderRes] = await Promise.all([
        fetchLibrary({ documentMode: 'research' }),
        fetchLibraryFolders().catch(() => ({ folders: [] })),
      ])
      papers = Array.isArray(libRes?.documents) ? libRes.documents : []
      folders = Array.isArray(folderRes?.folders) ? folderRes.folders : []
      papersById = new Map(papers.map(doc => [doc.id, doc]))
      drawer.setPapers(papers, folders)
      syncDrawerPlacedBadges()
    } catch (err) {
      console.warn('[Whiteboard] Failed to refresh library:', err)
    }
  }

  async function init() {
    await refreshLibrary()
    try {
      const res = await listWhiteboardsAPI()
      boards = Array.isArray(res?.whiteboards) ? res.whiteboards : []
      if (boards.length === 0) {
        const created = await createWhiteboardAPI({
          title: t('whiteboard:board.defaultName', { index: 1 }),
        })
        boards = [{
          id: created.id,
          title: created.title,
          version: created.version,
          paper_count: 0,
          item_count: 0,
        }]
      }
      const lastId = localStorage.getItem('easypaper_last_whiteboard_id')
      const target = boards.find(b => b.id === lastId) || boards[0]
      await loadBoard(target.id)
    } catch (err) {
      toast(err?.message || t('whiteboard:board.loadError'), 'error')
    }
  }

  return {
    root,
    init,
    refreshLibrary,
    flushSave,
    updateHost(nextHost) {
      host = nextHost || host
    },
    destroy() {
      if (saveTimer) clearTimeout(saveTimer)
      document.removeEventListener('click', onDocClick)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('beforeunload', onBeforeUnload)
      canvas.destroy()
    },
  }
}
