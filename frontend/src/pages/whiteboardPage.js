/**
 * Research Whiteboard Page Controller (#page-whiteboard).
 * Integrates multi-board DB persistence, collapsible paper drawer, infinite canvas,
 * independent Markdown research notes, EasyPaper asset pickers (Figures & Memos),
 * Research Graph link recommendations, AI comparison & streaming synthesis, and exports.
 */

import '../styles/whiteboard.css'
import { icon } from '../icons.js'
import { skel, skeletonLabel } from '../statusState.js'
import { t, getLocale, formatRelativeTime } from '../i18n.js'
import { getModeSetting } from '../modeSettings.js'
import {
  fetchLibrary,
  fetchLibraryDocImages,
  fetchLibraryFolders,
  fetchLibraryTranslation,
} from '../library.js'
import { cancelBackgroundJobAPI } from '../api.js'
import { syncDocumentAnnotations } from '../annotationSync.js'
import { fitsKeepalive } from '../keepalive.js'
import {
  createWhiteboardAPI,
  deleteWhiteboardAPI,
  duplicateWhiteboardAPI,
  fetchAutoBuildCandidatesAPI,
  fetchDocAnnotationsAPI,
  fetchDocMemosAPI,
  fetchSuggestedLinksAPI,
  getWhiteboardAPI,
  listWhiteboardsAPI,
  streamAutoBuildWhiteboardAPI,
  streamSynthesizeNoteAPI,
  updateWhiteboardAPI,
} from '../whiteboard/whiteboardApi.js'
import {
  addPaperToState,
  alignItemsInState,
  clampZoom,
  buildBoardOutline,
  computeContentBounds,
  computeFitViewport,
  createBoardTemplateInState,
  createEmptyBoardState,
  createHistoryManager,
  createId,
  createImageItem,
  createMatrixItem,
  deleteFrameInState,
  deleteFramesInState,
  deleteGroupInState,
  deleteItemsInState,
  duplicateItemsInState,
  expandStackToPages,
  filterGroupPagesInState,
  getGroupHeaderBounds,
  getPlacedDocIds,
  nextZIndex,
  normalizeBoardState,
  nudgeItemsInState,
  pasteItemsIntoState,
  popPageFromStack,
  relayoutGroupInState,
  reorderItemsInState,
  searchBoard,
  serializeItemsForClipboard,
  tidyUpItemsInState,
  toggleGroupCoverCollapseInState,
  toggleLockItemsInState,
  wrapSelectionInFrame,
} from '../whiteboard/whiteboardModel.js'
import { createWhiteboardCommandExecutor, createWhiteboardFillExecutor } from '../whiteboard/whiteboardCommands.js'
import { getWhiteboardDocDimensions } from '../whiteboard/whiteboardPdfPool.js'
import { getCachedDocDimensions } from '../pdfPageCache.js'
import { createWhiteboardDrawer } from '../whiteboard/whiteboardDrawer.js'
import { createWhiteboardCanvas } from '../whiteboard/whiteboardCanvas.js'
import { openMarkdownNoteModal } from '../whiteboard/whiteboardMarkdownModal.js'
import {
  openAiAutoBuildModal,
  openPageFilterModal,
  openQuickLookModal,
  openShortcutsModal,
  openTemplatesModal,
  openWhiteboardGuideModal,
} from '../whiteboard/whiteboardModals.js'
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
  if (tag === 'INPUT' || tag === 'TEXTAREA') return !target.readOnly && !target.disabled
  return tag === 'SELECT' || Boolean(target.isContentEditable)
}

const PEN_COLORS = ['#ef4444', '#2563eb', '#10b981', '#f59e0b', '#8b5cf6', '#18181b']
const HIGHLIGHTER_COLORS = ['#facc15', '#4ade80', '#38bdf8', '#fb7185', '#c084fc']
const STICKY_COLORS = ['amber', 'mint', 'sky', 'rose', 'violet', 'neutral']
const FRAME_COLORS = ['blue', 'emerald', 'amber', 'violet', 'rose', 'neutral']
const RELATION_TYPES = ['related', 'cites', 'extends', 'compares', 'contradicts', 'supports']
const FILL_MAX_PAPERS = 10 // backend MAX_AUTO_BUILD_PAPERS
const SAVE_RETRY_MS = 5000

let activeController = null

export async function flushWhiteboardPage() {
  await activeController?.flushSave?.()
}

/** The shown board and what the AI panel should send about it, or null. */
export function getWhiteboardAiContext() {
  return activeController?.getAiContext?.() || null
}

export function getActiveWhiteboardId() {
  return activeController?.getActiveBoardId?.() || null
}

export async function renderWhiteboardPage(host = {}) {
  const root = document.getElementById('page-whiteboard')
  if (!root) return

  if (activeController && activeController.root === root) {
    activeController.updateHost(host)
    // Route first: applied after the library fetch it could undo a navigation made meanwhile.
    await activeController.applyRoute(host.route)
    await activeController.refreshLibrary()
    consumeSeedHandoff()
    return
  }

  activeController?.destroy?.()
  activeController = mountWhiteboardPage(root, host)
  await activeController.init()
  consumeSeedHandoff()
}

/** Shows what `#whiteboard?board=<id>` names, or the board list for plain `#whiteboard`. */
export async function routeWhiteboardPage(route) {
  await activeController?.applyRoute(route)
}

const boardRoute = id => `#whiteboard?board=${encodeURIComponent(id)}`
const boardIdOfRoute = route => new URLSearchParams(String(route || '').split('?')[1] || '').get('board')

// Home card thumbnail from the list's `preview` outline ([kind, x, y, w, h] per frame/item).
const THUMB_TONES = { frame: 'frame', page: 'paper', stack: 'paper', snippet: 'paper', image: 'paper' }
export function boardThumbnail(shapes) {
  const boxes = (Array.isArray(shapes) ? shapes : [])
    .map(([kind, x, y, w, h]) => [THUMB_TONES[kind] || 'note', Number(x) || 0, Number(y) || 0, Number(w) || 0, Number(h) || 0])
    .filter(([, , , w, h]) => w > 0 && h > 0)
  if (!boxes.length) return '<div class="wb-home-thumb" aria-hidden="true"></div>'
  const minX = Math.min(...boxes.map(b => b[1]))
  const minY = Math.min(...boxes.map(b => b[2]))
  const width = Math.max(...boxes.map(b => b[1] + b[3])) - minX
  const height = Math.max(...boxes.map(b => b[2] + b[4])) - minY
  const pad = Math.max(width, height) * 0.06
  const rects = boxes.map(([tone, x, y, w, h]) => `<rect class="wb-thumb-${tone}" x="${x}" y="${y}" width="${w}" height="${h}"/>`)
  return `<svg class="wb-home-thumb" viewBox="${minX - pad} ${minY - pad} ${width + pad * 2} ${height + pad * 2}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${rects.join('')}</svg>`
}

// Set by `#whiteboard?seed=<docId>` (Research Graph → whiteboard).
const WHITEBOARD_SEED_HANDOFF_KEY = 'easypaper_whiteboard_seed'

function consumeSeedHandoff() {
  let docId = null
  try {
    docId = sessionStorage.getItem(WHITEBOARD_SEED_HANDOFF_KEY)
    sessionStorage.removeItem(WHITEBOARD_SEED_HANDOFF_KEY)
  } catch {}
  if (docId) activeController?.openSeedAutoBuild(docId)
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
  let viewportDirty = false
  let saveFailed = false
  let routedBoardId = null
  let papers = []
  let folders = []
  let papersById = new Map()
  let suggestedLinks = []
  let dismissedLinkIds = new Set()
  let currentTool = 'select'
  let itemClipboard = null
  let pasteCount = 0
  let outlineOpen = false
  let presentation = null // { slides: [...], index: 0, prevTool: 'select' }
  let isAutoBuilding = false
  let activeAutoBuildAbort = null
  let activeAutoBuildRun = null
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
    <div class="wb-shell is-home">
      <header class="wb-topbar">
        <div class="wb-topbar-left">
          <button type="button" class="wb-icon-btn wb-drawer-open-btn" id="wb-drawer-toggle-btn" title="${escapeHtml(t('whiteboard:drawer.toggle'))}" aria-label="${escapeHtml(t('whiteboard:drawer.toggle'))}">
            ${icon('panelLeft', 16)}
          </button>
          <div class="wb-board-picker">
            <button type="button" class="wb-board-select-btn" id="wb-board-select-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeHtml(t('whiteboard:board.selectBoard'))}">
              <span class="wb-board-select-label" id="wb-board-select-label"></span>
              <span class="wb-board-caret">${icon('chevronDown', 13)}</span>
            </button>
            <div class="wb-board-dropdown hidden" id="wb-board-dropdown" role="listbox"></div>
          </div>
          <button type="button" class="wb-icon-btn" id="wb-board-new-btn" title="${escapeHtml(t('whiteboard:board.newBoard'))}" aria-label="${escapeHtml(t('whiteboard:board.newBoard'))}">
            ${icon('plus', 16)}
          </button>
          <span class="wb-save-status" id="wb-save-status" role="status" aria-live="polite">${escapeHtml(t('whiteboard:save.saved'))}</span>
        </div>

        <div class="wb-topbar-right">
          <div class="wb-board-search-wrap" id="wb-board-search-wrap">
            <button type="button" class="wb-icon-btn wb-board-search-toggle" id="wb-board-search-toggle" title="${escapeHtml(t('whiteboard:search.open'))}" aria-label="${escapeHtml(t('whiteboard:search.open'))}" aria-expanded="false">
              ${icon('search', 16)}
            </button>
            <div class="wb-board-search-field">
              <span class="wb-board-search-icon" aria-hidden="true">${icon('search', 14)}</span>
              <input type="search" id="wb-board-search-input" class="wb-board-search-input" placeholder="${escapeHtml(t('whiteboard:search.placeholder'))}" aria-label="${escapeHtml(t('whiteboard:search.placeholder'))}" />
            </div>
            <div id="wb-board-search-results" class="wb-board-search-results hidden"></div>
          </div>

          <button type="button" class="wb-action-pill wb-action-pill-ai ai-action-btn hidden" id="wb-ai-fill-btn" title="${escapeHtml(t('whiteboard:autoBuild.fillTitle'))}">
            ${icon('edit3', 14)}
            <span>${escapeHtml(t('whiteboard:autoBuild.fillBtn'))}</span>
          </button>

          <button type="button" class="wb-action-pill wb-action-pill-ai ai-action-btn" id="wb-ai-build-btn" title="${escapeHtml(t('whiteboard:autoBuild.topbarTitle'))}">
            ${icon('layers', 14)}
            <span>${escapeHtml(t('whiteboard:autoBuild.topbarBtn'))}</span>
          </button>

          <button type="button" class="wb-icon-btn" id="wb-outline-toggle-btn" title="${escapeHtml(t('whiteboard:outline.toggle'))}" aria-label="${escapeHtml(t('whiteboard:outline.toggle'))}">
            ${icon('panelRight', 16)}
          </button>

          <div class="wb-kebab-wrap" id="wb-kebab-wrap">
            <button type="button" class="wb-icon-btn wb-kebab-trigger" id="wb-kebab-btn" title="${escapeHtml(t('whiteboard:menu.open'))}" aria-label="${escapeHtml(t('whiteboard:menu.open'))}" aria-haspopup="dialog" aria-expanded="false" aria-controls="wb-kebab-menu">
              ${icon('moreVertical', 16)}
              <span class="wb-kebab-dot hidden" id="wb-kebab-dot" aria-hidden="true"></span>
            </button>

            <div class="wb-kebab-menu hidden" id="wb-kebab-menu" role="dialog" aria-modal="false" aria-label="${escapeHtml(t('whiteboard:menu.open'))}">
              <div class="wb-kebab-section">
                <div class="wb-kebab-section-title" role="presentation">${escapeHtml(t('whiteboard:menu.aiModelLabel'))}</div>
                <div class="wb-kebab-ai-block">
                  <div id="wb-ai-model-picker"></div>
                </div>
              </div>

              <div class="wb-kebab-divider"></div>

              <div class="wb-kebab-section">
                <div class="wb-kebab-section-title" role="presentation">${escapeHtml(t('whiteboard:menu.sectionTools'))}</div>
                <button type="button" class="wb-kebab-item" id="wb-templates-btn" title="${escapeHtml(t('whiteboard:templates.buttonTitle'))}">
                  ${icon('layoutTemplate', 15)}
                  <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:templates.button'))}</span>
                </button>
                <button type="button" class="wb-kebab-item" id="wb-suggest-links-btn" title="${escapeHtml(t('whiteboard:graphLinks.buttonTitle'))}">
                  ${icon('gitBranch', 15)}
                  <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:graphLinks.button'))}</span>
                  <span class="wb-badge-count hidden" id="wb-suggest-links-count">0</span>
                </button>
                <button type="button" class="wb-kebab-item" id="wb-present-btn" title="${escapeHtml(t('whiteboard:present.startTitle'))}">
                  ${icon('play', 15)}
                  <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:present.startTitle'))}</span>
                </button>
                <button type="button" class="wb-kebab-item" id="wb-grid-toggle-btn" title="${escapeHtml(t('whiteboard:grid.toggle'))}">
                  ${icon('grid', 15)}
                  <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:grid.label'))}</span>
                  <span class="wb-kebab-meta" id="wb-grid-style-label"></span>
                </button>
              </div>

              <div class="wb-kebab-divider"></div>

              <div class="wb-kebab-section">
                <div class="wb-kebab-section-title" role="presentation">${escapeHtml(t('whiteboard:menu.sectionBoard'))}</div>
                <details class="wb-kebab-disclosure" id="wb-export-disclosure">
                  <summary class="wb-kebab-item" id="wb-export-btn">
                    ${icon('download', 15)}
                    <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:export.menu'))}</span>
                    <span class="wb-kebab-chevron" aria-hidden="true">${icon('chevronDown', 13)}</span>
                  </summary>
                  <div class="wb-kebab-sublist" id="wb-export-menu" role="menu">
                    <button type="button" class="wb-kebab-item wb-kebab-subitem" data-export="png" role="menuitem">${icon('image', 15)}<span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:export.png'))}</span></button>
                    <button type="button" class="wb-kebab-item wb-kebab-subitem" data-export="markdown" role="menuitem">${icon('fileText', 15)}<span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:export.markdown'))}</span></button>
                    <button type="button" class="wb-kebab-item wb-kebab-subitem" data-export="json" role="menuitem">${icon('fileCode', 15)}<span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:export.json'))}</span></button>
                  </div>
                </details>
                <button type="button" class="wb-kebab-item wb-kebab-item--danger" id="wb-board-del-btn">
                  ${icon('trash2', 15)}
                  <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:board.delete'))}</span>
                </button>
              </div>

              <div class="wb-kebab-divider"></div>

              <div class="wb-kebab-section">
                <div class="wb-kebab-section-title" role="presentation">${escapeHtml(t('whiteboard:menu.sectionHelp'))}</div>
                <button type="button" class="wb-kebab-item" id="wb-guide-btn" title="${escapeHtml(t('whiteboard:guide.buttonTitle'))}">
                  ${icon('bookOpen', 15)}
                  <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:guide.button'))}</span>
                </button>
                <button type="button" class="wb-kebab-item" id="wb-shortcuts-btn" title="${escapeHtml(t('whiteboard:shortcuts.openHelp'))}">
                  ${icon('helpCircle', 15)}
                  <span class="wb-kebab-item-label">${escapeHtml(t('whiteboard:shortcuts.title'))}</span>
                  <kbd class="wb-kebab-kbd">?</kbd>
                </button>
              </div>
            </div>
          </div>
        </div>
      </header>

      <section class="wb-home" id="wb-home" aria-labelledby="wb-home-title">
        <div class="wb-home-inner">
          <div class="wb-home-head">
            <h2 class="wb-home-title" id="wb-home-title">${escapeHtml(t('whiteboard:home.title'))}</h2>
            <button type="button" class="wb-action-pill wb-action-pill-ai ai-action-btn" id="wb-home-ai-build-btn" title="${escapeHtml(t('whiteboard:autoBuild.topbarTitle'))}">
              ${icon('layers', 14)}
              <span>${escapeHtml(t('whiteboard:autoBuild.topbarBtn'))}</span>
            </button>
          </div>
          <div class="wb-home-grid" id="wb-home-grid">
            ${skeletonLabel(t('common:status.loading'))}
            ${`<div class="skel-wb-card skel-card"><span class="skel" style="aspect-ratio:16/9;height:auto;margin-bottom:4px"></span>${skel('68%', 14)}${skel('44%', 11)}</div>`.repeat(4)}
          </div>
        </div>
      </section>

      <div class="wb-workspace-body" id="wb-workspace-body">
        <div class="wb-canvas-area" id="wb-canvas-area">
          <div class="wb-selection-bar hidden" id="wb-selection-bar" role="toolbar"></div>
          <div class="wb-context-menu hidden" id="wb-context-menu" role="menu"></div>
          <div class="wb-present-hud hidden" id="wb-present-hud"></div>
          <div class="wb-ai-build-hud hidden" id="wb-ai-build-hud" role="status" aria-live="polite"></div>
          <div class="wb-tool-subbar hidden" id="wb-tool-subbar"></div>
          <div class="wb-tool-dock" id="wb-tool-dock" role="toolbar" aria-label="${escapeHtml(t('whiteboard:tools.dockAria'))}">
            <button type="button" class="wb-tool-btn active" data-tool="select" title="${escapeHtml(t('whiteboard:tools.select'))} (V)">${icon('mousePointer', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="hand" title="${escapeHtml(t('whiteboard:tools.hand'))} (H)">${icon('hand', 16)}</button>
            <div class="wb-dock-divider"></div>
            <button type="button" class="wb-tool-btn" data-tool="connector" title="${escapeHtml(t('whiteboard:tools.connector'))} (C)">${icon('gitBranch', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="sticky" title="${escapeHtml(t('whiteboard:tools.sticky'))} (N)">${icon('stickyNote', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="markdown" title="${escapeHtml(t('whiteboard:tools.markdown'))} (M)">${icon('fileCode', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="matrix" title="${escapeHtml(t('whiteboard:tools.matrix'))} (B)">${icon('table2', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="text" title="${escapeHtml(t('whiteboard:tools.text'))} (T)">${icon('type', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="shape" title="${escapeHtml(t('whiteboard:tools.shape'))} (R)">${icon('square', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="frame" title="${escapeHtml(t('whiteboard:tools.frame'))} (F)">${icon('frame', 16)}</button>
            <div class="wb-dock-divider"></div>
            <button type="button" class="wb-tool-btn" data-tool="crop" title="${escapeHtml(t('whiteboard:tools.crop'))} (S)">${icon('crop', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="pen" title="${escapeHtml(t('whiteboard:tools.pen'))} (P)">${icon('penTool', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="highlighter" title="${escapeHtml(t('whiteboard:tools.highlighter'))} (G)">${icon('highlighter', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="eraser" title="${escapeHtml(t('whiteboard:tools.eraser'))} (E)">${icon('eraser', 16)}</button>
            <button type="button" class="wb-tool-btn" data-tool="laser" title="${escapeHtml(t('whiteboard:tools.laser'))} (L)">${icon('crosshair', 16)}</button>
            <div class="wb-dock-divider"></div>
            <button type="button" class="wb-tool-btn" id="wb-undo-btn" title="${escapeHtml(t('whiteboard:tools.undo'))} (Ctrl+Z)" disabled>${icon('undo2', 16)}</button>
            <button type="button" class="wb-tool-btn" id="wb-redo-btn" title="${escapeHtml(t('whiteboard:tools.redo'))} (Ctrl+Shift+Z)" disabled>${icon('redo2', 16)}</button>
          </div>
        </div>
        <aside class="wb-outline-panel" id="wb-outline-panel" aria-label="${escapeHtml(t('whiteboard:outline.title'))}">
          <div class="wb-outline-header">
            <span class="wb-outline-title">${icon('panelRight', 14)}<span>${escapeHtml(t('whiteboard:outline.title'))}</span></span>
            <button type="button" class="wb-icon-btn" id="wb-outline-close-btn" title="${escapeHtml(t('whiteboard:common.close'))}" aria-label="${escapeHtml(t('whiteboard:common.close'))}">${icon('x', 14)}</button>
          </div>
          <div class="wb-outline-body" id="wb-outline-body"></div>
        </aside>
      </div>
    </div>
  `

  const shell = root.querySelector('.wb-shell')
  const homeTitleEl = root.querySelector('#wb-home-title')
  const homeGrid = root.querySelector('#wb-home-grid')
  const workspaceBody = root.querySelector('#wb-workspace-body')
  const canvasArea = root.querySelector('#wb-canvas-area')
  const drawerToggleBtn = root.querySelector('#wb-drawer-toggle-btn')
  const boardPicker = root.querySelector('.wb-board-picker')
  const boardSelectBtn = root.querySelector('#wb-board-select-btn')
  const boardSelectLabel = root.querySelector('#wb-board-select-label')
  const boardDropdown = root.querySelector('#wb-board-dropdown')
  const saveStatusEl = root.querySelector('#wb-save-status')
  const searchWrap = root.querySelector('#wb-board-search-wrap')
  const searchToggleBtn = root.querySelector('#wb-board-search-toggle')
  const searchInput = root.querySelector('#wb-board-search-input')
  const searchResultsEl = root.querySelector('#wb-board-search-results')
  const kebabWrap = root.querySelector('#wb-kebab-wrap')
  const kebabBtn = root.querySelector('#wb-kebab-btn')
  const kebabMenu = root.querySelector('#wb-kebab-menu')
  const kebabDot = root.querySelector('#wb-kebab-dot')
  const aiModelPickerEl = root.querySelector('#wb-ai-model-picker')
  const suggestLinksBtn = root.querySelector('#wb-suggest-links-btn')
  const suggestLinksCountEl = root.querySelector('#wb-suggest-links-count')
  const aiBuildBtn = root.querySelector('#wb-ai-build-btn')
  const aiFillBtn = root.querySelector('#wb-ai-fill-btn')
  const aiBuildHudEl = root.querySelector('#wb-ai-build-hud')
  const templatesBtn = root.querySelector('#wb-templates-btn')
  const guideBtn = root.querySelector('#wb-guide-btn')
  const presentBtn = root.querySelector('#wb-present-btn')
  const gridToggleBtn = root.querySelector('#wb-grid-toggle-btn')
  const gridStyleLabelEl = root.querySelector('#wb-grid-style-label')
  const outlineToggleBtn = root.querySelector('#wb-outline-toggle-btn')
  const outlinePanel = root.querySelector('#wb-outline-panel')
  const outlineBody = root.querySelector('#wb-outline-body')
  const outlineCloseBtn = root.querySelector('#wb-outline-close-btn')
  const shortcutsBtn = root.querySelector('#wb-shortcuts-btn')
  const exportDisclosure = root.querySelector('#wb-export-disclosure')
  const exportMenu = root.querySelector('#wb-export-menu')
  const selectionBar = root.querySelector('#wb-selection-bar')
  const contextMenuEl = root.querySelector('#wb-context-menu')
  const presentHudEl = root.querySelector('#wb-present-hud')
  const toolSubbar = root.querySelector('#wb-tool-subbar')
  const toolDock = root.querySelector('#wb-tool-dock')
  const undoBtn = root.querySelector('#wb-undo-btn')
  const redoBtn = root.querySelector('#wb-redo-btn')

  if (aiModelPickerEl && typeof host.mountAiModelPicker === 'function') {
    host.mountAiModelPicker(aiModelPickerEl)
  }

  function closeKebabMenu() {
    if (!kebabMenu || kebabMenu.classList.contains('hidden')) return
    kebabMenu.classList.add('hidden')
    kebabBtn.classList.remove('active')
    kebabBtn.setAttribute('aria-expanded', 'false')
    kebabMenu.querySelectorAll('.provider-picker.open').forEach(p => p.classList.remove('open'))
    if (exportDisclosure) exportDisclosure.open = false
  }

  function toggleKebabMenu() {
    const isOpen = !kebabMenu.classList.contains('hidden')
    if (isOpen) {
      closeKebabMenu()
      return
    }
    searchResultsEl.classList.add('hidden')
    kebabMenu.classList.remove('hidden')
    kebabBtn.classList.add('active')
    kebabBtn.setAttribute('aria-expanded', 'true')
  }

  function setSearchExpanded(expanded, { focus = false } = {}) {
    searchWrap.classList.toggle('expanded', expanded)
    searchToggleBtn.setAttribute('aria-expanded', String(expanded))
    if (expanded && focus) {
      requestAnimationFrame(() => {
        searchInput.focus()
        searchInput.select()
      })
    } else if (!expanded) {
      searchResultsEl.classList.add('hidden')
    }
  }

  function syncGridStyleLabel() {
    if (!gridStyleLabelEl) return
    const style = boardState.gridStyle || 'dots'
    const map = {
      dots: t('whiteboard:grid.dots'),
      grid: t('whiteboard:grid.lines'),
      none: t('whiteboard:grid.none'),
    }
    gridStyleLabelEl.textContent = map[style] || map.dots
  }
  syncGridStyleLabel()

  kebabBtn.addEventListener('click', event => {
    event.stopPropagation()
    toggleKebabMenu()
  })

  searchToggleBtn.addEventListener('click', event => {
    event.stopPropagation()
    closeKebabMenu()
    setSearchExpanded(true, { focus: true })
  })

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
    const placed = getPlacedDocIds(boardState)
    drawer.setPlacedDocIds(placed)
    aiFillBtn.classList.toggle('hidden', placed.size === 0)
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
      error: t('whiteboard:save.error'),
    }
    saveStatusEl.textContent = labels[statusKey] || labels.saved
    saveStatusEl.dataset.state = statusKey
  }

  function armSaveTimer(delayMs = 1100) {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      void flushSave()
    }, delayMs)
  }

  function scheduleSave(immediate = false) {
    if (!activeBoardId) return
    dirty = true
    setSaveStatus('unsaved')
    if (immediate) void flushSave()
    else armSaveTimer()
  }

  async function flushSave({ keepalive = false } = {}) {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (savingPromise) await savingPromise
    if (!activeBoardId || !(dirty || viewportDirty)) return
    const targetId = activeBoardId
    // Where the user is looking is not an edit: it is stored without raising the board's version.
    const edited = dirty
    const payload = {
      viewport: { ...viewport },
      ...(edited && { title: boardTitle, state: boardState, expected_version: boardVersion }),
    }
    dirty = false
    viewportDirty = false
    if (edited) setSaveStatus('saving')
    savingPromise = updateWhiteboardAPI(targetId, payload, { keepalive })
      .then(updated => {
        if (!edited) return
        saveFailed = false
        const entry = boards.find(b => b.id === targetId)
        if (entry) {
          entry.title = updated.title
          entry.updated_at = updated.updated_at
          entry.paper_count = updated.paper_count
          entry.item_count = updated.item_count
        }
        if (activeBoardId === targetId) {
          boardVersion = updated.version
          setSaveStatus(dirty ? 'unsaved' : 'saved')
        }
      })
      .catch(err => {
        if (!edited) return
        if (err?.status === 409 || err?.status === 404) return keepEditsAsNewBoard(targetId)
        throw err
      })
      .catch(err => {
        dirty = true
        setSaveStatus('error')
        if (!saveFailed) toast(err?.message || t('whiteboard:save.error'), 'error')
        saveFailed = true
        // A board over the size limit is refused every time; wait for the next edit instead.
        if (err?.status !== 413) armSaveTimer(SAVE_RETRY_MS)
      })
      .finally(() => {
        savingPromise = null
      })
    await savingPromise
  }

  // Another window changed or deleted this board first. What is on screen moves to a new board,
  // so neither version is overwritten.
  async function keepEditsAsNewBoard(targetId) {
    const copy = await createWhiteboardAPI({
      title: t('whiteboard:save.conflictCopyTitle', { title: boardTitle }),
      viewport: { ...viewport },
      state: boardState,
    })
    boards.unshift({
      id: copy.id,
      title: copy.title,
      version: copy.version,
      updated_at: copy.updated_at,
      paper_count: copy.paper_count,
      item_count: copy.item_count,
    })
    saveFailed = false
    activeBoardId = copy.id
    boardTitle = copy.title
    boardVersion = copy.version
    renderBoardSelect()
    setSaveStatus(dirty ? 'unsaved' : 'saved')
    toast(t('whiteboard:save.conflictCopied', { title: copy.title }), 'warning')
    // Not when the user is already on the way to another board.
    if (routedBoardId === targetId) void host.navigate?.(boardRoute(copy.id))
    host.onAiTargetChange?.()
  }

  function confirmDialog(message, options) {
    return typeof host.showCustomConfirm === 'function'
      ? host.showCustomConfirm(message, { cancelText: t('whiteboard:common.cancel'), ...options })
      : Promise.resolve(globalThis.confirm?.(message) ?? true)
  }

  /** Saves the open board; when that fails, only an explicit "discard" lets the user leave it. */
  async function canLeaveBoard() {
    await flushSave()
    if (!activeBoardId || !dirty) return true
    const discard = await confirmDialog(t('whiteboard:save.leaveUnsaved'), {
      title: t('whiteboard:save.error'),
      confirmText: t('whiteboard:save.discard'),
      danger: true,
    })
    if (discard) dirty = false
    return discard
  }

  function handleMutate({ recordHistory = false, resetToolToSelect = false } = {}) {
    if (recordHistory) {
      history.push(boardState)
      syncUndoRedoUI()
    }
    if (resetToolToSelect) setTool('select')
    syncDrawerPlacedBadges()
    renderOutlinePanel()
    scheduleSave(false)
  }

  // ── Right Outline Panel ──────────────────────────────────────────────────

  function setOutlineOpen(nextOpen) {
    outlineOpen = Boolean(nextOpen)
    outlinePanel.classList.toggle('open', outlineOpen)
    outlineToggleBtn.classList.toggle('active', outlineOpen)
    if (outlineOpen) renderOutlinePanel()
  }

  function renderOutlinePanel() {
    if (!outlineOpen) return
    const outline = buildBoardOutline(boardState)
    const sections = []

    if (outline.savedViews.length > 0) {
      sections.push(`
        <div class="wb-outline-section">
          <div class="wb-outline-sec-head">${icon('bookmark', 12)}<span>${escapeHtml(t('whiteboard:views.bookmarks'))}</span><em>${outline.savedViews.length}</em></div>
          ${outline.savedViews.map(v => `<button type="button" class="wb-outline-row" data-ol-view="${escapeHtml(v.id)}"><span class="wb-outline-dot"></span><span>${escapeHtml(v.name)}</span></button>`).join('')}
        </div>
      `)
    }
    if (outline.groups.length > 0) {
      sections.push(`
        <div class="wb-outline-section">
          <div class="wb-outline-sec-head">${icon('bookOpen', 12)}<span>${escapeHtml(t('whiteboard:outline.papers'))}</span><em>${outline.groups.length}</em></div>
          ${outline.groups.map(g => `<button type="button" class="wb-outline-row" data-ol-group="${escapeHtml(g.id)}"><span class="wb-outline-dot wb-accent-${escapeHtml(g.color)}"></span><span class="wb-outline-text">${escapeHtml(g.title)}</span><small>${g.collapsed ? t('whiteboard:group.coverShort') : `${g.visibleCount}p`}</small></button>`).join('')}
        </div>
      `)
    }
    if (outline.frames.length > 0) {
      sections.push(`
        <div class="wb-outline-section">
          <div class="wb-outline-sec-head">${icon('frame', 12)}<span>${escapeHtml(t('whiteboard:outline.zones'))}</span><em>${outline.frames.length}</em></div>
          ${outline.frames.map(f => `<button type="button" class="wb-outline-row" data-ol-frame="${escapeHtml(f.id)}"><span class="wb-outline-dot wb-accent-${escapeHtml(f.color)}"></span><span class="wb-outline-text">${escapeHtml(f.title)}</span></button>`).join('')}
        </div>
      `)
    }
    if (outline.matrices.length > 0) {
      sections.push(`
        <div class="wb-outline-section">
          <div class="wb-outline-sec-head">${icon('table2', 12)}<span>${escapeHtml(t('whiteboard:outline.matrices'))}</span><em>${outline.matrices.length}</em></div>
          ${outline.matrices.map(m => `<button type="button" class="wb-outline-row" data-ol-item="${escapeHtml(m.id)}"><span class="wb-outline-dot"></span><span class="wb-outline-text">${escapeHtml(m.title)}</span><small>${m.rowCount}r</small></button>`).join('')}
        </div>
      `)
    }
    if (outline.markdowns.length > 0) {
      sections.push(`
        <div class="wb-outline-section">
          <div class="wb-outline-sec-head">${icon('fileCode', 12)}<span>${escapeHtml(t('whiteboard:outline.notes'))}</span><em>${outline.markdowns.length}</em></div>
          ${outline.markdowns.map(n => `<button type="button" class="wb-outline-row" data-ol-item="${escapeHtml(n.id)}"><span class="wb-outline-dot"></span><span class="wb-outline-text">${escapeHtml(n.title)}</span></button>`).join('')}
        </div>
      `)
    }
    if (outline.snippets.length > 0) {
      sections.push(`
        <div class="wb-outline-section">
          <div class="wb-outline-sec-head">${icon('crop', 12)}<span>${escapeHtml(t('whiteboard:outline.snippets'))}</span><em>${outline.snippets.length}</em></div>
          ${outline.snippets.map(s => `<button type="button" class="wb-outline-row" data-ol-item="${escapeHtml(s.id)}"><span class="wb-outline-dot"></span><span class="wb-outline-text">${escapeHtml(s.title)}</span></button>`).join('')}
        </div>
      `)
    }

    outlineBody.innerHTML = sections.length > 0
      ? sections.join('')
      : `<div class="wb-outline-empty">${escapeHtml(t('whiteboard:outline.empty'))}</div>`

    outlineBody.querySelectorAll('[data-ol-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        const view = (boardState.savedViews || []).find(v => v.id === btn.dataset.olView)
        if (view) canvas.animateToViewport({ x: view.x, y: view.y, zoom: view.zoom }, 380)
      })
    })
    outlineBody.querySelectorAll('[data-ol-group]').forEach(btn => {
      btn.addEventListener('click', () => {
        const grp = boardState.groups[btn.dataset.olGroup]
        if (!grp) return
        const attached = Object.values(boardState.items).filter(i => i.groupId === grp.id).map(i => i.id)
        const bounds = attached.length ? computeContentBounds(boardState, attached) : getGroupHeaderBounds(boardState, grp.id)
        if (bounds) canvas.focusBounds(bounds, grp.id)
      })
    })
    outlineBody.querySelectorAll('[data-ol-frame]').forEach(btn => {
      btn.addEventListener('click', () => {
        const frm = boardState.frames[btn.dataset.olFrame]
        if (frm) {
          canvas.selectFrame(frm.id)
          canvas.focusBounds({ x: frm.x, y: frm.y, w: frm.w, h: frm.h })
        }
      })
    })
    outlineBody.querySelectorAll('[data-ol-item]').forEach(btn => {
      btn.addEventListener('click', () => {
        const it = boardState.items[btn.dataset.olItem]
        if (it) {
          canvas.selectSingleItem(it.id)
          canvas.focusBounds({ x: it.x, y: it.y, w: it.w, h: it.h }, it.id)
        }
      })
    })
  }

  outlineToggleBtn.addEventListener('click', () => setOutlineOpen(!outlineOpen))
  outlineCloseBtn.addEventListener('click', () => setOutlineOpen(false))

  // ── Image Compression & Placement (Clipboard Paste / External File Drop) ─

  function readImageBlobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob)
      const img = new Image()
      img.onload = () => {
        try {
          const maxDim = 1400
          const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
          const w = Math.max(1, Math.round((img.naturalWidth || 320) * scale))
          const h = Math.max(1, Math.round((img.naturalHeight || 240) * scale))
          const c = document.createElement('canvas')
          c.width = w
          c.height = h
          const ctx = c.getContext('2d')
          ctx.drawImage(img, 0, 0, w, h)
          let dataUrl = c.toDataURL('image/webp', 0.86)
          if (!dataUrl || !dataUrl.startsWith('data:image/')) {
            dataUrl = c.toDataURL('image/png')
          }
          resolve({ dataUrl, width: w, height: h })
        } catch (err) {
          reject(err)
        } finally {
          URL.revokeObjectURL(url)
        }
      }
      img.onerror = err => {
        URL.revokeObjectURL(url)
        reject(err)
      }
      img.src = url
    })
  }

  async function placeImageFilesOnBoard(files, worldPt) {
    const center = worldPt || canvas.getViewportCenterWorld()
    const createdIds = []
    let offsetX = 0
    for (const file of files) {
      try {
        const { dataUrl, width, height } = await readImageBlobAsDataUrl(file)
        const name = file.name ? file.name.replace(/\.[^.]+$/, '') : t('whiteboard:image.defaultTitle')
        const item = createImageItem(boardState, {
          imageDataUrl: dataUrl,
          width,
          height,
          originX: center.x + offsetX,
          originY: center.y,
          title: name,
        })
        createdIds.push(item.id)
        offsetX += item.w + 28
      } catch {
        toast(t('whiteboard:image.loadError'), 'error')
      }
    }
    if (createdIds.length > 0) {
      canvas.renderItems()
      canvas.selectItems(createdIds)
      handleMutate({ recordHistory: true })
      toast(t('whiteboard:image.addedToast'), 'success')
    }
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
        pageGap: preset.pageGap,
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
    onViewportChanged: () => {
      if (activeBoardId) {
        viewportDirty = true
        armSaveTimer()
      }
      scheduleAiContextChange()
    },
    onSelectionChanged: sel => { renderSelectionBar(sel); host.onAiContextChange?.() },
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
      relayoutGroupInState(boardState, groupId, layoutMode, countN, dims, {
        pageGap: drawer.getPreset().pageGap,
      })
      canvas.renderAll()
      handleMutate({ recordHistory: true })
    },
    onFrameAction: (frameId, action) => {
      if (!boardState.frames[frameId]) return
      if (action === 'delete') {
        deleteFrameInState(boardState, frameId)
        canvas.clearSelection()
        canvas.renderAll()
        handleMutate({ recordHistory: true })
      }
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
      } else if (action === 'ai-expand') {
        openAutoBuildFlow({ scope: 'seed', seedDocId: group.docId, targetMode: 'append' })
      } else if (action === 'figures') {
        void openFigurePickerModal(group)
      } else if (action === 'memos') {
        void openMemoPickerModal(group)
      } else if (action === 'filter') {
        openPageFilterModal({
          groupTitle: group.title || group.filename || group.docId,
          totalPages: group.totalPages || 1,
          currentPages: group.visiblePages || null,
          onApply: async pages => {
            const dims = await getWhiteboardDocDimensions(group.docId).catch(() => null)
            filterGroupPagesInState(boardState, groupId, pages, dims)
            canvas.renderAll()
            handleMutate({ recordHistory: true })
          },
        })
      } else if (action === 'collapse') {
        void (async () => {
          const dims = await getWhiteboardDocDimensions(group.docId).catch(() => null)
          toggleGroupCoverCollapseInState(boardState, groupId, dims)
          canvas.renderAll()
          handleMutate({ recordHistory: true })
        })()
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
      handleMutate({ recordHistory: true })
      toast(t('whiteboard:views.savedToast', { name }), 'success')
    },
    onDeleteViewBookmark: viewId => {
      boardState.savedViews = (boardState.savedViews || []).filter(v => v.id !== viewId)
      handleMutate({ recordHistory: true })
    },
    onJumpToRef: (docId, pageNum) => {
      if (!focusPaperOnBoard(docId, pageNum)) {
        host.openDocumentPage?.(docId, pageNum || 1)
      }
    },
    onOpenQuickLook: (docId, pageNum) => {
      const doc = papersById.get(docId)
      const grp = Object.values(boardState.groups || {}).find(g => g.docId === docId)
      const totalPages = doc?.total_pages || grp?.totalPages || Math.max(1, pageNum || 1)
      openQuickLookModal({
        docId,
        docTitle: getDocTitle(docId),
        pageNum,
        totalPages,
        onLoadTranslation: async (dId, pNum) => {
          const opts = host.getTranslationOptions?.() || {}
          const data = await fetchLibraryTranslation(dId, pNum, opts)
          return data?.translation || data?.translated_text || null
        },
        onOpenInViewer: (dId, pNum) => {
          void flushSave()
          host.openDocumentPage?.(dId, pNum)
        },
      })
    },
    onStartCropTool: () => {
      setTool('crop')
      toast(t('whiteboard:snippet.dragHint'), 'info')
    },
    onContextMenu: info => openContextMenu(info),
    onDropImageFiles: (files, worldPt) => void placeImageFilesOnBoard(files, worldPt),
    onOpenAiAutoBuild: () => openAutoBuildFlow(),
    onApplyExample: () => applyResearchTemplate('example-guide'),
    onOpenGuide: () => openGuide(),
    getAvailablePapers: () => {
      const seen = new Set()
      const list = []
      for (const grp of Object.values(boardState.groups || {})) {
        if (!grp.docId || seen.has(grp.docId)) continue
        seen.add(grp.docId)
        list.push({ docId: grp.docId, title: grp.title || grp.filename || grp.docId })
      }
      for (const p of papers) {
        if (!p.id || seen.has(p.id)) continue
        seen.add(p.id)
        list.push({ docId: p.id, title: p.metadata?.title || p.filename || p.id })
      }
      return list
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
          <button type="button" class="wb-subbar-chip${toolOptions.shapeKind === 'diamond' ? ' active' : ''}" data-shape="diamond">${icon('diamond', 13)}<span>${escapeHtml(t('whiteboard:shape.diamond'))}</span></button>
          <button type="button" class="wb-subbar-chip${toolOptions.shapeKind === 'callout' ? ' active' : ''}" data-shape="callout">${icon('messageSquare', 13)}<span>${escapeHtml(t('whiteboard:shape.callout'))}</span></button>
          <button type="button" class="wb-subbar-chip${toolOptions.shapeKind === 'arrow' ? ' active' : ''}" data-shape="arrow">${icon('arrowRight', 13)}<span>${escapeHtml(t('whiteboard:shape.arrow'))}</span></button>
          <button type="button" class="wb-subbar-chip${toolOptions.shapeKind === 'divider' ? ' active' : ''}" data-shape="divider">${icon('minus', 13)}<span>${escapeHtml(t('whiteboard:shape.divider'))}</span></button>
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
    if (currentTool === 'crop') {
      toolSubbar.innerHTML = `<div class="wb-subbar-hint">${icon('crop', 13)}<span>${escapeHtml(t('whiteboard:snippet.dragHint'))}</span></div>`
      toolSubbar.classList.remove('hidden')
      return
    }
    if (currentTool === 'laser') {
      toolSubbar.innerHTML = `<div class="wb-subbar-hint">${icon('crosshair', 13)}<span>${escapeHtml(t('whiteboard:laser.hint'))}</span></div>`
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
    renderOutlinePanel()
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
    renderOutlinePanel()
    scheduleSave(false)
  }

  // ── Power Editing Actions (Copy/Paste/Duplicate/Lock/Layer/Tidy/Templates/Presentation) ──

  function copySelectedItems() {
    const sel = canvas.getSelection()
    if (sel.itemIds.size === 0) return false
    const payload = serializeItemsForClipboard(boardState, [...sel.itemIds])
    if (!payload) return false
    itemClipboard = payload
    pasteCount = 0
    toast(t('whiteboard:clipboard.copied', { count: payload.items.length }), 'info')
    return true
  }

  function pasteBoardClipboard(targetWorld = null) {
    if (!itemClipboard) return false
    pasteCount += 1
    const pastedIds = pasteItemsIntoState(boardState, itemClipboard, {
      targetWorld,
      offsetX: 32 * pasteCount,
      offsetY: 32 * pasteCount,
    })
    if (pastedIds.length === 0) return false
    canvas.renderAll()
    canvas.selectItems(pastedIds)
    handleMutate({ recordHistory: true })
    return true
  }

  function duplicateSelectedItems() {
    const sel = canvas.getSelection()
    if (sel.itemIds.size === 0) return false
    const createdIds = duplicateItemsInState(boardState, [...sel.itemIds], { offsetX: 36, offsetY: 36 })
    if (createdIds.length === 0) return false
    canvas.renderAll()
    canvas.selectItems(createdIds)
    handleMutate({ recordHistory: true })
    return true
  }

  function toggleLockSelected() {
    const sel = canvas.getSelection()
    if (sel.itemIds.size === 0) return
    const nextLocked = toggleLockItemsInState(boardState, [...sel.itemIds])
    if (nextLocked === null) return
    canvas.renderItems()
    renderSelectionBar(canvas.getSelection())
    handleMutate({ recordHistory: true })
    toast(nextLocked ? t('whiteboard:selection.lockedToast') : t('whiteboard:selection.unlockedToast'), 'info')
  }

  function reorderSelected(direction) {
    const sel = canvas.getSelection()
    if (sel.itemIds.size === 0) return
    if (!reorderItemsInState(boardState, [...sel.itemIds], direction)) return
    canvas.renderItems()
    handleMutate({ recordHistory: true })
  }

  function wrapSelectedItemsInZone() {
    const sel = canvas.getSelection()
    if (sel.itemIds.size === 0) return
    const frame = wrapSelectionInFrame(boardState, [...sel.itemIds], {
      title: t('whiteboard:frame.defaultTitle'),
      color: toolOptions.frameColor || 'blue',
    })
    if (!frame) return
    canvas.renderFrames()
    handleMutate({ recordHistory: true })
  }

  function tidyUpSelectedItems() {
    const sel = canvas.getSelection()
    if (sel.itemIds.size < 2) return
    if (!tidyUpItemsInState(boardState, [...sel.itemIds], { gap: drawer.getPreset().pageGap })) return
    canvas.renderAll()
    handleMutate({ recordHistory: true })
  }

  function openGuide() {
    openWhiteboardGuideModal({
      onApplyExample: () => applyResearchTemplate('example-guide'),
      onOpenShortcuts: () => openShortcutsModal(),
    })
  }

  function applyResearchTemplate(templateKey) {
    const center = canvas.getViewportCenterWorld()
    const created = createBoardTemplateInState(boardState, templateKey, center.x, center.y, {
      problemZone: t('whiteboard:templates.zoneProblem'),
      approachZone: t('whiteboard:templates.zoneApproach'),
      gapsZone: t('whiteboard:templates.zoneGaps'),
      baselineZone: t('whiteboard:templates.zoneBaseline'),
      proposedZone: t('whiteboard:templates.zoneProposed'),
      setupZone: t('whiteboard:templates.zoneSetup'),
      resultsZone: t('whiteboard:templates.zoneResults'),
      ablationZone: t('whiteboard:templates.zoneAblation'),
      reviewerZone: t('whiteboard:templates.zoneReviewer'),
      evidenceZone: t('whiteboard:templates.zoneEvidence'),
      actionZone: t('whiteboard:templates.zoneAction'),
      litMatrixTitle: t('whiteboard:templates.litReviewTitle'),
      matrixTitle: t('whiteboard:templates.methodCompareTitle'),
      ablationMatrixTitle: t('whiteboard:templates.ablationTitle'),
      litColumns: [
        t('whiteboard:matrix.colPaper'),
        t('whiteboard:templates.colYear'),
        t('whiteboard:matrix.colMethod'),
        t('whiteboard:matrix.colDataset'),
        t('whiteboard:matrix.colLimitations'),
      ],
      matrixColumns: [
        t('whiteboard:matrix.colPaper'),
        t('whiteboard:matrix.colMethod'),
        t('whiteboard:matrix.colDataset'),
        t('whiteboard:matrix.colMetric'),
        t('whiteboard:matrix.colLimitations'),
      ],
      ablationColumns: [
        t('whiteboard:templates.colVariant'),
        t('whiteboard:matrix.colMethod'),
        t('whiteboard:matrix.colMetric'),
        t('whiteboard:templates.colDelta'),
        t('whiteboard:templates.colTakeaway'),
      ],
      litNoteTitle: t('whiteboard:templates.synthesisTitle'),
      rebuttalNoteTitle: t('whiteboard:templates.rebuttalTitle'),
      exampleZoneBaseline: t('whiteboard:example.zoneBaseline'),
      exampleZoneApproaches: t('whiteboard:example.zoneApproaches'),
      exampleZoneSynthesis: t('whiteboard:example.zoneSynthesis'),
      examplePaper1Title: t('whiteboard:example.paper1Title'),
      examplePaper1Content: t('whiteboard:example.paper1Content'),
      examplePaper2Title: t('whiteboard:example.paper2Title'),
      examplePaper2Content: t('whiteboard:example.paper2Content'),
      examplePaper3Title: t('whiteboard:example.paper3Title'),
      examplePaper3Content: t('whiteboard:example.paper3Content'),
      exampleTip1: t('whiteboard:example.tip1'),
      exampleTip2: t('whiteboard:example.tip2'),
      exampleTip3: t('whiteboard:example.tip3'),
      exampleSynthTitle: t('whiteboard:example.synthTitle'),
      exampleSynthContent: t('whiteboard:example.synthContent'),
      exampleConnExtends: t('whiteboard:example.connExtends'),
      exampleConnCompares: t('whiteboard:example.connCompares'),
      exampleConnFlash: t('whiteboard:example.connFlash'),
      exampleConnMamba: t('whiteboard:example.connMamba'),
      exampleMatrixTitle: t('whiteboard:example.matrixTitle'),
      exampleMatrixColumns: [
        t('whiteboard:matrix.colPaper'),
        t('whiteboard:templates.colYear'),
        t('whiteboard:matrix.colMethod'),
        t('whiteboard:matrix.colMetric'),
        t('whiteboard:matrix.colLimitations'),
      ],
      exampleMatrixRows: [
        [
          'Attention Is All You Need (Vaswani et al.)',
          '2017',
          t('whiteboard:example.row1Method'),
          t('whiteboard:example.row1Metric'),
          t('whiteboard:example.row1Limit'),
        ],
        [
          'FlashAttention (Dao et al.)',
          '2022',
          t('whiteboard:example.row2Method'),
          t('whiteboard:example.row2Metric'),
          t('whiteboard:example.row2Limit'),
        ],
        [
          'Mamba (Gu & Dao)',
          '2023',
          t('whiteboard:example.row3Method'),
          t('whiteboard:example.row3Metric'),
          t('whiteboard:example.row3Limit'),
        ],
      ],
    })
    canvas.renderAll()
    const allBounds = computeContentBounds(boardState)
    if (allBounds) canvas.focusBounds(allBounds)
    handleMutate({ recordHistory: true })
    toast(
      templateKey === 'example-guide'
        ? t('whiteboard:guide.exampleLoadedToast')
        : t('whiteboard:templates.appliedToast'),
      'success',
    )
    return created
  }

  templatesBtn.addEventListener('click', () => {
    closeKebabMenu()
    openTemplatesModal({
      onApplyTemplate: key => applyResearchTemplate(key),
      onOpenGuide: () => openGuide(),
    })
  })
  aiBuildBtn.addEventListener('click', () => {
    closeKebabMenu()
    openAutoBuildFlow()
  })
  aiFillBtn.addEventListener('click', () => {
    closeKebabMenu()
    runBoardFill()
  })
  guideBtn.addEventListener('click', () => {
    closeKebabMenu()
    openGuide()
  })
  shortcutsBtn.addEventListener('click', () => {
    closeKebabMenu()
    openShortcutsModal()
  })

  // ── AI Auto-Whiteboard Builder (Declarative Command Stream Executor) ────

  function isCurrentBoardEmpty() {
    return (
      Object.keys(boardState.items || {}).length === 0 &&
      Object.keys(boardState.frames || {}).length === 0 &&
      (boardState.strokes || []).length === 0
    )
  }

  function isDefaultBoardTitle(title) {
    const clean = String(title || '').trim()
    if (!clean) return true
    return /^(Untitled Whiteboard|연구 보드 \d+|Research Board \d+)$/i.test(clean)
  }

  function renderAiBuildHud(statusText, summary = null) {
    if (!statusText) {
      aiBuildHudEl.classList.add('hidden')
      aiBuildHudEl.innerHTML = ''
      aiBuildBtn.disabled = false
      aiFillBtn.disabled = false
      return
    }
    aiBuildBtn.disabled = true
    aiFillBtn.disabled = true
    const countsHtml = summary
      ? `<span class="wb-ai-hud-counts">${escapeHtml(
          (summary.externalPapers || 0) > 0
            ? t('whiteboard:autoBuild.hudCountsWithExt', {
                zones: summary.zones || 0,
                papers: summary.papers || 0,
                external: summary.externalPapers || 0,
                notes: summary.notes || 0,
                connectors: summary.connectors || 0,
              })
            : t('whiteboard:autoBuild.hudCounts', {
                zones: summary.zones || 0,
                papers: summary.papers || 0,
                notes: summary.notes || 0,
                connectors: summary.connectors || 0,
              }),
        )}</span>`
      : ''
    aiBuildHudEl.innerHTML = `
      <span class="wb-ai-hud-spinner" aria-hidden="true"><span class="spinner"></span></span>
      <div class="wb-ai-hud-text">
        <strong>${escapeHtml(statusText)}</strong>
        ${countsHtml}
      </div>
      <button type="button" class="wb-sel-btn danger" id="wb-ai-hud-stop">${icon('x', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.stopBtn'))}</span></button>
    `
    aiBuildHudEl.querySelector('#wb-ai-hud-stop')?.addEventListener('click', () => {
      if (activeAutoBuildRun?.jobId) {
        void cancelBackgroundJobAPI(activeAutoBuildRun.jobId).catch(() => {})
      }
      activeAutoBuildAbort?.abort()
    })
    aiBuildHudEl.classList.remove('hidden')
  }

  function openAutoBuildFlow({ scope = null, seedDocId = null, targetMode = null } = {}) {
    if (isAutoBuilding || activeAutoBuildAbort) {
      toast(t('whiteboard:autoBuild.alreadyRunning'), 'info')
      return
    }
    const targetLanguage = getModeSetting('targetLang', 'research') || getLocale() || 'en'
    const pdfPapers = papers.filter(d => (d.content_kind || 'pdf') === 'pdf')
    const pdfIdSet = new Set(pdfPapers.map(d => d.id))
    // From the home the last board's state is still loaded; the build goes to a new board.
    const boardDocIds = activeBoardId ? [...getPlacedDocIds(boardState)].filter(id => pdfIdSet.has(id) || !papersById.has(id)) : []
    openAiAutoBuildModal({
      papers: pdfPapers,
      folders,
      boardDocIds,
      isBoardEmpty: !activeBoardId || isCurrentBoardEmpty(),
      initialScope: scope,
      initialSeedDocId: seedDocId,
      initialTargetMode: targetMode,
      fetchCandidates: payload => fetchAutoBuildCandidatesAPI({ ...payload, language: targetLanguage }),
      onStartBuild: config => void runAiAutoBuild(config),
    })
  }

  // Write AI content onto the current board as it is (see createWhiteboardFillExecutor).
  async function runBoardFill() {
    if (isAutoBuilding || activeAutoBuildAbort) {
      toast(t('whiteboard:autoBuild.alreadyRunning'), 'info')
      return
    }
    const pdfIds = new Set(papers.filter(d => (d.content_kind || 'pdf') === 'pdf').map(d => d.id))
    const docIds = [...getPlacedDocIds(boardState)].filter(id => pdfIds.has(id))
    if (docIds.length === 0) {
      toast(t('whiteboard:autoBuild.fillNoPapers'), 'info')
      return
    }
    if (docIds.length > FILL_MAX_PAPERS) {
      toast(t('whiteboard:autoBuild.fillTruncated', { count: FILL_MAX_PAPERS }), 'info')
    }
    const usedIds = new Set(docIds.slice(0, FILL_MAX_PAPERS))
    const writtenNotes = Object.values(boardState.items || {})
      .filter(it => it.type === 'markdown' && usedIds.has(it.sourceDocId) && !it.isExternalRecommendation && it.content?.trim())
    if (writtenNotes.length && !(await confirmDialog(t('whiteboard:autoBuild.fillOverwrite', { count: writtenNotes.length }), {
      title: t('whiteboard:autoBuild.fillBtn'),
      confirmText: t('whiteboard:autoBuild.fillBtn'),
      danger: false,
    }))) return
    const docByGroup = new Map(Object.values(boardState.groups || {}).map(g => [g.id, g.docId]))
    const boardLinks = Object.values(boardState.connectors || {})
      .map(c => ({
        from_doc_id: docByGroup.get(c.from?.targetId),
        to_doc_id: docByGroup.get(c.to?.targetId),
        label: String(c.label || '').slice(0, 120),
      }))
      .filter(l => usedIds.has(l.from_doc_id) && usedIds.has(l.to_doc_id) && l.from_doc_id !== l.to_doc_id)
      .slice(0, 60)
    void runAiAutoBuild({
      fill: true,
      scope: 'board',
      existingDocIds: [...usedIds],
      expandBoardRelated: false,
      maxPapers: FILL_MAX_PAPERS,
      targetMode: 'append',
      boardLinks,
      includeExternalRecommendations: false,
    })
  }

  async function runAiAutoBuild(config) {
    if (isAutoBuilding || activeAutoBuildAbort) return
    isAutoBuilding = true
    const targetLanguage = getModeSetting('targetLang', 'research') || getLocale() || 'en'
    let controller = null
    let runBoardId = activeBoardId

    try {
      canvas.clearSelection()
      // From the home there is no board to append to.
      if (config.targetMode === 'new-board' || !activeBoardId) {
        if (!(await canLeaveBoard())) return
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
        await loadBoard(created.id, { preserveAutoBuild: true })
        runBoardId = activeBoardId
        void host.navigate?.(boardRoute(created.id))
      }

      controller = new AbortController()
      activeAutoBuildAbort = controller

      const runState = boardState
      const runInitialTitle = boardTitle
      const wasEmpty = isCurrentBoardEmpty()
      const canAutoRename = config.targetMode === 'new-board' || ((wasEmpty || config.fill) && isDefaultBoardTitle(runInitialTitle))

      // Pre-populate any already-cached PDF page dimensions instantaneously (never block SSE start)
      const dimsByDoc = new Map()
      for (const p of papers) {
        const cached = getCachedDocDimensions(p.id)
        if (cached && cached.size > 0) dimsByDoc.set(p.id, cached)
      }

      const executor = config.fill
        ? createWhiteboardFillExecutor(runState, { papersById, pageDimensionsByDoc: dimsByDoc })
        : createWhiteboardCommandExecutor(runState, {
          papersById,
          pageDimensionsByDoc: dimsByDoc,
          paperDisplayMode: config.paperDisplayMode || 'cover-stack',
          reuseExistingPapers: config.targetMode !== 'new-board',
          originMode: wasEmpty ? 'origin' : 'append',
        })

      let stageLabel = t('whiteboard:autoBuild.stageStarting')
      const buildRun = {
        boardId: runBoardId,
        controller,
        jobId: null,
        runState,
        executor,
        getStageLabel: () => stageLabel,
      }
      activeAutoBuildRun = buildRun
      renderAiBuildHud(stageLabel, executor.getSummary())

      let lastRenderAt = 0
      let renderTimer = null
      let appliedCommands = 0
      let focusedOnce = false
      let wasAborted = false
      let buildError = null

      const flushVisualUpdate = (forceFocus = false) => {
        if (renderTimer) {
          clearTimeout(renderTimer)
          renderTimer = null
        }
        if (activeBoardId !== runBoardId) return
        canvas.renderAll()
        syncDrawerPlacedBadges()
        const summary = executor.getSummary()
        renderAiBuildHud(stageLabel, summary)
        if ((forceFocus || (!focusedOnce && summary.zones > 0 && summary.papers > 0)) && summary.bounds) {
          focusedOnce = true
          canvas.focusBounds(summary.bounds)
        }
      }

      const scheduleVisualUpdate = () => {
        if (activeBoardId !== runBoardId) return
        const now = performance.now()
        if (now - lastRenderAt > 85) {
          lastRenderAt = now
          flushVisualUpdate(false)
        } else if (!renderTimer) {
          renderTimer = setTimeout(() => {
            lastRenderAt = performance.now()
            flushVisualUpdate(false)
          }, 90)
        }
      }

      try {
        await streamAutoBuildWhiteboardAPI(
          {
            prompt: config.prompt || '',
            scope: config.scope || 'auto',
            doc_ids: config.docIds || [],
            folder_id: config.folderId || null,
            seed_doc_id: config.seedDocId || null,
            relation_mode: config.relationMode || 'all',
            existing_doc_ids: config.existingDocIds || [],
            expand_board_related: config.expandBoardRelated !== false,
            max_papers: config.maxPapers || 8,
            include_notes: config.includeNotes !== false,
            include_relations: config.includeRelations !== false,
            include_matrix: config.includeMatrix !== false,
            include_synthesis: config.includeSynthesis !== false,
            include_external_recommendations: Boolean(config.includeExternalRecommendations),
            skeleton: Boolean(config.skeleton),
            board_links: config.boardLinks || [],
            language: targetLanguage,
            board_id: runBoardId || null,
            board_title: runInitialTitle || null,
            mode: config.fill ? 'fill' : (config.skeleton ? 'skeleton' : 'build'),
          },
          {
            signal: controller.signal,
            onJobId: jobId => {
              buildRun.jobId = jobId
            },
            onStage: evt => {
              if (evt?.message) stageLabel = evt.message
              if (activeBoardId === runBoardId) {
                renderAiBuildHud(stageLabel, executor.getSummary())
              }
            },
            onWarning: evt => {
              const visibleOnScreen = !(root?.closest?.('.page-outlet') && !root?.classList?.contains?.('active'))
              if (activeBoardId === runBoardId && visibleOnScreen && evt?.message) {
                toast(evt.message, 'info')
              }
            },
            onCommand: cmd => {
              if (controller.signal.aborted) return
              const res = executor.applyCommand(cmd)
              if (res?.applied) {
                appliedCommands += 1
                scheduleVisualUpdate()
              }
            },
          },
        )
      } catch (err) {
        if (err?.name === 'AbortError') wasAborted = true
        // What was already written stays on the board, so it has to be saved and undoable below.
        else if (appliedCommands > 0) buildError = err
        else throw err
      } finally {
        if (renderTimer) clearTimeout(renderTimer)
      }

      const isBoardVisibleOnScreen = () => !(root?.closest?.('.page-outlet') && !root?.classList?.contains?.('active'))
      const summary = executor.getSummary()
      const viewingThisBoard = activeBoardId === runBoardId && isBoardVisibleOnScreen()

      // If user navigated to another board or Home while building, persist the finished board in the background.
      if (activeBoardId !== runBoardId) {
        if (appliedCommands > 0 && runBoardId) {
          try {
            const latest = await getWhiteboardAPI(runBoardId)
            const nextTitle = (!wasAborted && !buildError && canAutoRename && summary.suggestedTitle && summary.suggestedTitle !== runInitialTitle)
              ? summary.suggestedTitle
              : undefined
            const saved = await updateWhiteboardAPI(runBoardId, {
              ...(nextTitle ? { title: nextTitle } : {}),
              state: runState,
              expected_version: latest.version,
            })
            const entry = boards.find(b => b.id === runBoardId)
            if (entry) {
              if (nextTitle) entry.title = nextTitle
              if (saved?.version) entry.version = saved.version
            }
            if (shell.classList.contains('is-home')) {
              await fetchBoards()
              renderHome()
            } else {
              renderBoardSelect()
            }
          } catch (saveErr) {
            console.warn('[Whiteboard] Background auto-build save failed:', saveErr)
          }
        }
        return
      }

      if (appliedCommands > 0) {
        if (!wasAborted && !buildError && canAutoRename && summary.suggestedTitle && summary.suggestedTitle !== boardTitle) {
          boardTitle = summary.suggestedTitle
          const entry = boards.find(b => b.id === activeBoardId)
          if (entry) entry.title = boardTitle
          renderBoardSelect()
        }
        canvas.renderAll()
        if (summary.bounds) canvas.focusBounds(summary.bounds)
        handleMutate({ recordHistory: true })
        if (buildError) throw buildError
        if (!viewingThisBoard) return
        if (wasAborted) {
          toast(t('whiteboard:autoBuild.stoppedToast'), 'info')
        } else if (config.fill) {
          toast(t('whiteboard:autoBuild.fillDoneToast', { notes: summary.notes, connectors: summary.connectors }), 'success')
        } else if (config.skeleton) {
          toast(t('whiteboard:autoBuild.skeletonDoneToast', { papers: summary.papers, connectors: summary.connectors }), 'success')
        } else if ((summary.externalPapers || 0) > 0) {
          toast(
            t('whiteboard:autoBuild.completedToastWithExt', {
              zones: summary.zones,
              papers: summary.papers,
              external: summary.externalPapers,
              notes: summary.notes,
              connectors: summary.connectors,
            }),
            'success',
          )
        } else {
          toast(
            t('whiteboard:autoBuild.completedToast', {
              zones: summary.zones,
              papers: summary.papers,
              notes: summary.notes,
              connectors: summary.connectors,
            }),
            'success',
          )
        }
      } else if (wasAborted && viewingThisBoard) {
        toast(t('whiteboard:autoBuild.stoppedToast'), 'info')
      } else if (viewingThisBoard) {
        toast(t('whiteboard:autoBuild.emptyResult'), 'info')
      }
    } catch (err) {
      const visibleOnScreen = !(root?.closest?.('.page-outlet') && !root?.classList?.contains?.('active'))
      if (activeBoardId === runBoardId && visibleOnScreen) {
        toast(err?.message || t('whiteboard:autoBuild.failed'), 'error')
      }
    } finally {
      if (activeAutoBuildAbort === controller) {
        activeAutoBuildAbort = null
      }
      if (activeAutoBuildRun?.controller === controller) {
        activeAutoBuildRun = null
      }
      isAutoBuilding = false
      if (activeBoardId === runBoardId || !activeAutoBuildRun) {
        renderAiBuildHud(null)
      }
    }
  }

  // ── Presentation Tour Mode ───────────────────────────────────────────────

  function buildPresentationSlides() {
    const metrics = canvas.getStageMetrics()
    if ((boardState.savedViews || []).length > 0) {
      return boardState.savedViews.map(v => ({
        title: v.name,
        viewport: { x: v.x, y: v.y, zoom: v.zoom },
      }))
    }
    const frames = Object.values(boardState.frames || {}).sort((a, b) => a.x - b.x || a.y - b.y)
    if (frames.length > 0) {
      return frames.map(f => ({
        title: f.title || t('whiteboard:frame.defaultTitle'),
        viewport: computeFitViewport({ x: f.x, y: f.y, w: f.w, h: f.h }, metrics.localWidth, metrics.localHeight, 68),
      }))
    }
    const groups = Object.values(boardState.groups || {}).sort((a, b) => a.x - b.x || a.y - b.y)
    if (groups.length > 0) {
      return groups.map(g => {
        const ids = Object.values(boardState.items).filter(i => i.groupId === g.id).map(i => i.id)
        const b = ids.length ? computeContentBounds(boardState, ids) : getGroupHeaderBounds(boardState, g.id)
        return {
          title: g.title || g.filename || g.docId,
          viewport: computeFitViewport(b, metrics.localWidth, metrics.localHeight, 68),
        }
      })
    }
    return []
  }

  function renderPresentationHud() {
    if (!presentation) {
      presentHudEl.classList.add('hidden')
      presentHudEl.innerHTML = ''
      toolDock.classList.remove('hidden')
      presentBtn.classList.remove('active')
      return
    }
    const slide = presentation.slides[presentation.index]
    const total = presentation.slides.length
    presentBtn.classList.add('active')
    toolDock.classList.add('hidden')
    toolSubbar.classList.add('hidden')
    selectionBar.classList.add('hidden')
    presentHudEl.innerHTML = `
      <button type="button" class="wb-sel-btn" data-pres-prev="1" ${presentation.index <= 0 ? 'disabled' : ''}>${icon('chevronLeft', 14)}</button>
      <div class="wb-present-info">
        <span class="wb-present-counter">${presentation.index + 1} / ${total}</span>
        <span class="wb-present-title">${escapeHtml(slide?.title || '')}</span>
      </div>
      <button type="button" class="wb-sel-btn" data-pres-next="1" ${presentation.index >= total - 1 ? 'disabled' : ''}>${icon('chevronRight', 14)}</button>
      <div class="wb-subbar-divider"></div>
      <button type="button" class="wb-sel-btn${currentTool === 'laser' ? ' active' : ''}" data-pres-laser="1" title="${escapeHtml(t('whiteboard:tools.laser'))} (L)">${icon('crosshair', 14)}<span>${escapeHtml(t('whiteboard:tools.laser'))}</span></button>
      <button type="button" class="wb-sel-btn danger" data-pres-exit="1">${icon('x', 14)}<span>${escapeHtml(t('whiteboard:present.exit'))}</span></button>
    `
    presentHudEl.querySelector('[data-pres-prev]')?.addEventListener('click', () => stepPresentation(-1))
    presentHudEl.querySelector('[data-pres-next]')?.addEventListener('click', () => stepPresentation(1))
    presentHudEl.querySelector('[data-pres-laser]')?.addEventListener('click', () => {
      setTool(currentTool === 'laser' ? 'hand' : 'laser')
      renderPresentationHud()
    })
    presentHudEl.querySelector('[data-pres-exit]')?.addEventListener('click', () => stopPresentation())
    presentHudEl.classList.remove('hidden')
  }

  function stepPresentation(delta) {
    if (!presentation) return
    const nextIdx = Math.max(0, Math.min(presentation.slides.length - 1, presentation.index + delta))
    presentation.index = nextIdx
    const slide = presentation.slides[nextIdx]
    if (slide?.viewport) canvas.animateToViewport(slide.viewport, 420)
    renderPresentationHud()
  }

  function startPresentation() {
    if (presentation) {
      stopPresentation()
      return
    }
    const slides = buildPresentationSlides()
    if (slides.length === 0) {
      toast(t('whiteboard:present.noSlides'), 'info')
      return
    }
    closeContextMenu()
    canvas.clearSelection()
    presentation = { slides, index: 0, prevTool: currentTool }
    setTool('laser')
    canvas.animateToViewport(slides[0].viewport, 420)
    renderPresentationHud()
  }

  function stopPresentation() {
    if (!presentation) return
    const prevTool = presentation.prevTool || 'select'
    presentation = null
    setTool(prevTool)
    renderPresentationHud()
  }

  presentBtn.addEventListener('click', () => {
    closeKebabMenu()
    startPresentation()
  })

  // ── Right-Click Context Menu ─────────────────────────────────────────────

  function closeContextMenu() {
    contextMenuEl.classList.add('hidden')
    contextMenuEl.innerHTML = ''
  }

  function openContextMenu({ kind, id, clientX, clientY, worldPt }) {
    const sel = canvas.getSelection()
    const rows = []

    const addItem = (action, iconName, label, kbd = '', danger = false) => {
      rows.push(`<button type="button" class="wb-ctx-item${danger ? ' danger' : ''}" data-ctx-action="${action}" role="menuitem">${icon(iconName, 15)}<span class="wb-ctx-label">${escapeHtml(label)}</span>${kbd ? `<kbd class="wb-ctx-kbd">${escapeHtml(kbd)}</kbd>` : ''}</button>`)
    }
    const addSep = () => rows.push('<div class="wb-ctx-sep"></div>')

    if (kind === 'item') {
      const item = boardState.items[id]
      if (!item) return
      const multi = sel.itemIds.size > 1
      if (!multi && (item.type === 'page' || item.type === 'stack' || item.type === 'snippet')) {
        addItem('quicklook', 'eye', t('whiteboard:quicklook.open'), 'O')
        if (item.type === 'page' || item.type === 'stack') {
          addItem('crop', 'crop', t('whiteboard:tools.crop'), 'S')
          if (item.docId) {
            addItem('item-ai-expand', 'compass', t('whiteboard:group.findRelatedAi'))
          }
        }
        addSep()
      }
      addItem('copy', 'copy', t('whiteboard:ctx.copy'), '⌘C')
      addItem('duplicate', 'copy', t('whiteboard:ctx.duplicate'), '⌘D')
      addItem('lock', item.locked ? 'unlock' : 'lock', item.locked ? t('whiteboard:ctx.unlock') : t('whiteboard:ctx.lock'), '⌘L')
      addSep()
      addItem('front', 'bringToFront', t('whiteboard:ctx.bringFront'), '⌘⇧]')
      addItem('back', 'sendToBack', t('whiteboard:ctx.sendBack'), '⌘⇧[')
      addSep()
      addItem('wrap-frame', 'frame', t('whiteboard:selection.wrapFrame'), '⌘G')
      if (multi) addItem('tidy', 'layoutGrid', t('whiteboard:align.tidyUp'))
      addSep()
      addItem('delete', 'trash2', t('whiteboard:common.delete'), '⌫', true)
    } else if (kind === 'group') {
      const grp = boardState.groups[id]
      if (!grp) return
      addItem('group-ai-expand', 'compass', t('whiteboard:group.findRelatedAi'))
      addSep()
      addItem('group-filter', 'filter', t('whiteboard:group.filterPages'))
      addItem('group-collapse', grp.collapsed ? 'maximize2' : 'minimize2', grp.collapsed ? t('whiteboard:group.expandCover') : t('whiteboard:group.collapseCover'))
      addItem('group-open', 'externalLink', t('whiteboard:group.openViewer'))
      addSep()
      addItem('delete', 'trash2', t('whiteboard:common.delete'), '⌫', true)
    } else if (kind === 'frame' || kind === 'connector') {
      addItem('delete', 'trash2', t('whiteboard:common.delete'), '⌫', true)
    } else {
      if (itemClipboard) {
        addItem('paste', 'copy', t('whiteboard:ctx.paste'), '⌘V')
        addSep()
      }
      addItem('add-sticky', 'stickyNote', t('whiteboard:tools.sticky'), 'N')
      addItem('add-markdown', 'fileCode', t('whiteboard:tools.markdown'), 'M')
      addItem('add-matrix', 'table2', t('whiteboard:tools.matrix'), 'B')
      addItem('open-templates', 'layoutTemplate', t('whiteboard:templates.button'))
      addSep()
      addItem('select-all', 'mousePointer', t('whiteboard:shortcuts.selectAll'), '⌘A')
      addItem('fit-all', 'maximize2', t('whiteboard:zoom.fit'), '⇧1')
    }

    contextMenuEl.innerHTML = rows.join('')
    contextMenuEl.classList.remove('hidden')

    const metrics = canvas.getStageMetrics()
    const localX = (clientX - metrics.rect.left) / metrics.scaleX
    const localY = (clientY - metrics.rect.top) / metrics.scaleY
    const menuW = contextMenuEl.offsetWidth || 210
    const menuH = contextMenuEl.offsetHeight || 220
    const left = Math.max(8, Math.min(metrics.localWidth - menuW - 8, localX))
    const top = Math.max(8, Math.min(metrics.localHeight - menuH - 8, localY))
    contextMenuEl.style.left = `${left}px`
    contextMenuEl.style.top = `${top}px`

    contextMenuEl.querySelectorAll('[data-ctx-action]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation()
        const act = btn.dataset.ctxAction
        closeContextMenu()
        if (act === 'copy') copySelectedItems()
        else if (act === 'paste') pasteBoardClipboard(worldPt)
        else if (act === 'duplicate') duplicateSelectedItems()
        else if (act === 'lock') toggleLockSelected()
        else if (act === 'front') reorderSelected('front')
        else if (act === 'back') reorderSelected('back')
        else if (act === 'wrap-frame') wrapSelectedItemsInZone()
        else if (act === 'tidy') tidyUpSelectedItems()
        else if (act === 'delete') deleteSelected()
        else if (act === 'quicklook') {
          const it = boardState.items[id]
          if (it) {
            const pNum = it.type === 'stack' ? (it.pages?.[it.activeIndex || 0] ?? 1) : (it.pageNum || 1)
            const doc = papersById.get(it.docId)
            const grp = Object.values(boardState.groups || {}).find(g => g.docId === it.docId)
            openQuickLookModal({
              docId: it.docId,
              docTitle: getDocTitle(it.docId),
              pageNum: pNum,
              totalPages: doc?.total_pages || grp?.totalPages || pNum,
              onLoadTranslation: async (dId, p) => {
                const data = await fetchLibraryTranslation(dId, p, host.getTranslationOptions?.() || {})
                return data?.translation || data?.translated_text || null
              },
              onOpenInViewer: (dId, p) => { void flushSave(); host.openDocumentPage?.(dId, p) },
            })
          }
        } else if (act === 'crop') {
          setTool('crop')
          toast(t('whiteboard:snippet.dragHint'), 'info')
        } else if (act === 'item-ai-expand') {
          const it = boardState.items[id]
          if (it?.docId) {
            openAutoBuildFlow({ scope: 'seed', seedDocId: it.docId, targetMode: 'append' })
          }
        } else if (act === 'group-ai-expand') {
          const grp = boardState.groups[id]
          if (grp?.docId) {
            openAutoBuildFlow({ scope: 'seed', seedDocId: grp.docId, targetMode: 'append' })
          }
        } else if (act === 'group-filter') {
          const grp = boardState.groups[id]
          if (grp) {
            openPageFilterModal({
              groupTitle: grp.title || grp.filename || grp.docId,
              totalPages: grp.totalPages || 1,
              currentPages: grp.visiblePages || null,
              onApply: async pages => {
                const dims = await getWhiteboardDocDimensions(grp.docId).catch(() => null)
                filterGroupPagesInState(boardState, id, pages, dims)
                canvas.renderAll()
                handleMutate({ recordHistory: true })
              },
            })
          }
        } else if (act === 'group-collapse') {
          const grp = boardState.groups[id]
          if (grp) {
            void (async () => {
              const dims = await getWhiteboardDocDimensions(grp.docId).catch(() => null)
              toggleGroupCoverCollapseInState(boardState, id, dims)
              canvas.renderAll()
              handleMutate({ recordHistory: true })
            })()
          }
        } else if (act === 'group-open') {
          const grp = boardState.groups[id]
          if (grp) { void flushSave(); host.openDocumentPage?.(grp.docId, 1) }
        } else if (act === 'add-sticky') {
          const itemId = createId('sti')
          boardState.items[itemId] = {
            id: itemId, type: 'sticky', x: Math.round(worldPt.x - 105), y: Math.round(worldPt.y - 75),
            w: 210, h: 150, zIndex: nextZIndex(boardState), color: toolOptions.stickyColor || 'amber', text: '',
          }
          canvas.renderItems()
          canvas.selectSingleItem(itemId)
          handleMutate({ recordHistory: true })
        } else if (act === 'add-markdown') {
          const itemId = createId('mar')
          boardState.items[itemId] = {
            id: itemId, type: 'markdown', x: Math.round(worldPt.x - 170), y: Math.round(worldPt.y - 135),
            w: 340, h: 270, zIndex: nextZIndex(boardState), title: t('whiteboard:markdown.defaultTitle'),
            content: '', mode: 'edit', color: 'neutral', tags: [],
          }
          canvas.renderItems()
          canvas.selectSingleItem(itemId)
          handleMutate({ recordHistory: true })
        } else if (act === 'add-matrix') {
          const mtx = createMatrixItem(boardState, {
            title: t('whiteboard:matrix.defaultTitle'),
            columns: [
              t('whiteboard:matrix.colPaper'),
              t('whiteboard:matrix.colMethod'),
              t('whiteboard:matrix.colDataset'),
              t('whiteboard:matrix.colMetric'),
              t('whiteboard:matrix.colLimitations'),
            ],
            originX: worldPt.x,
            originY: worldPt.y,
          })
          canvas.renderItems()
          canvas.selectSingleItem(mtx.id)
          handleMutate({ recordHistory: true })
        } else if (act === 'open-templates') {
          openTemplatesModal({
            onApplyTemplate: key => applyResearchTemplate(key),
            onOpenGuide: () => openGuide(),
          })
        } else if (act === 'select-all') {
          canvas.selectAllItems()
        } else if (act === 'fit-all') {
          canvas.fitAll()
        }
      })
    })
  }

  // ── Floating Context Selection Bar ───────────────────────────────────────

  function renderSelectionBar(sel) {
    selectionBar.innerHTML = ''
    if (sel.connectorId && boardState.connectors[sel.connectorId]) {
      const conn = boardState.connectors[sel.connectorId]
      const descText = (conn.description || '').trim()
      selectionBar.innerHTML = `
        <div class="wb-sel-conn-wrap">
          <div class="wb-sel-conn-controls">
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
          </div>
          <div class="wb-sel-conn-desc-row">
            <span class="wb-sel-conn-desc-label">${icon('gitBranch', 12)}<span>${escapeHtml(t('whiteboard:connector.descriptionLabel'))}</span></span>
            <input type="text" class="wb-sel-conn-desc-input" id="wb-conn-desc-input" value="${escapeHtml(descText)}" maxlength="600" placeholder="${escapeHtml(t('whiteboard:connector.descriptionPlaceholder'))}" aria-label="${escapeHtml(t('whiteboard:connector.descriptionLabel'))}" />
          </div>
        </div>
      `
      selectionBar.querySelector('#wb-conn-rel-select').addEventListener('change', e => {
        conn.relationType = e.target.value
        canvas.renderConnectors()
        handleMutate({ recordHistory: true })
      })
      const descInput = selectionBar.querySelector('#wb-conn-desc-input')
      const commitDesc = () => {
        const nextDesc = descInput.value.trim()
        if (nextDesc === (conn.description || '').trim()) return
        conn.description = nextDesc
        canvas.renderConnectors()
        handleMutate({ recordHistory: true })
      }
      descInput.addEventListener('blur', commitDesc)
      descInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') descInput.blur()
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

    const selectedFrameIds = [...(sel.frameIds || (sel.frameId ? [sel.frameId] : []))].filter(id => Boolean(boardState.frames[id]))
    const ids = [...sel.itemIds].filter(id => Boolean(boardState.items[id]))

    if (selectedFrameIds.length > 0 && ids.length === 0) {
      const selectedFrames = selectedFrameIds.map(id => boardState.frames[id])
      const activeColor = selectedFrames.length === 1 ? selectedFrames[0].color : null
      selectionBar.innerHTML = `
        ${selectedFrames.length > 1 ? `<span class="wb-sel-count">${escapeHtml(t('whiteboard:selection.count', { count: selectedFrames.length }))}</span><div class="wb-subbar-divider"></div>` : ''}
        <div class="wb-subbar-group">
          ${FRAME_COLORS.map(c => `<button type="button" class="wb-color-dot wb-color-${c}${activeColor === c ? ' active' : ''}" data-fcolor="${c}" aria-label="${c}"></button>`).join('')}
        </div>
        <div class="wb-subbar-divider"></div>
        <button type="button" class="wb-sel-btn danger" data-fdelete="1">${icon('trash2', 13)}<span>${escapeHtml(t('whiteboard:common.delete'))}</span></button>
      `
      selectionBar.querySelectorAll('[data-fcolor]').forEach(btn => {
        btn.addEventListener('click', () => {
          for (const frame of selectedFrames) frame.color = btn.dataset.fcolor
          canvas.renderFrames()
          renderSelectionBar(canvas.getSelection())
          handleMutate({ recordHistory: true })
        })
      })
      selectionBar.querySelector('[data-fdelete]').addEventListener('click', () => {
        deleteSelected()
      })
      selectionBar.classList.remove('hidden')
      return
    }

    if (ids.length === 0) {
      selectionBar.classList.add('hidden')
      return
    }

    const selectedItems = ids.map(id => boardState.items[id])
    const uniqueDocIds = [...new Set(selectedItems.map(i => i.docId || i.sourceDocId).filter(Boolean))]

    if (ids.length === 1 && selectedFrameIds.length === 0) {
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
      } else if (item.type === 'page' || item.type === 'stack' || item.type === 'snippet') {
        extraHtml = `
          <button type="button" class="wb-sel-btn" data-ql-item="1">${icon('eye', 13)}<span>${escapeHtml(t('whiteboard:quicklook.open'))}</span></button>
          <div class="wb-subbar-divider"></div>
        `
      }
      selectionBar.innerHTML = `
        ${extraHtml}
        <button type="button" class="wb-sel-btn" data-dup-sel="1" title="${escapeHtml(t('whiteboard:ctx.duplicate'))}">${icon('copy', 13)}</button>
        <button type="button" class="wb-sel-btn${item.locked ? ' active' : ''}" data-lock-sel="1" title="${escapeHtml(item.locked ? t('whiteboard:ctx.unlock') : t('whiteboard:ctx.lock'))}">${icon(item.locked ? 'unlock' : 'lock', 13)}</button>
        <button type="button" class="wb-sel-btn" data-front-sel="1" title="${escapeHtml(t('whiteboard:ctx.bringFront'))}">${icon('bringToFront', 13)}</button>
        <button type="button" class="wb-sel-btn" data-back-sel="1" title="${escapeHtml(t('whiteboard:ctx.sendBack'))}">${icon('sendToBack', 13)}</button>
        <div class="wb-subbar-divider"></div>
        ${(item.type === 'page' || item.type === 'stack') && item.docId ? `<button type="button" class="wb-sel-btn wb-sel-accent ai-action-btn is-sm" data-ai-expand="1">${icon('compass', 14)}<span>${escapeHtml(t('whiteboard:autoBuild.expandFromPaper'))}</span></button>` : ''}
        <button type="button" class="wb-sel-btn ai-action-btn is-sm" data-ai-synth="1">${icon('alignLeft', 14)}<span>${escapeHtml(t('whiteboard:ai.synthesize'))}</span></button>
        <div class="wb-subbar-divider"></div>
        <button type="button" class="wb-sel-btn danger" data-idelete="1" title="${escapeHtml(t('whiteboard:common.delete'))}" aria-label="${escapeHtml(t('whiteboard:common.delete'))}">${icon('trash2', 13)}</button>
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
      selectionBar.querySelector('[data-ql-item]')?.addEventListener('click', () => {
        const pNum = item.type === 'stack' ? (item.pages?.[item.activeIndex || 0] ?? 1) : (item.pageNum || 1)
        const doc = papersById.get(item.docId)
        const grp = Object.values(boardState.groups || {}).find(g => g.docId === item.docId)
        openQuickLookModal({
          docId: item.docId,
          docTitle: getDocTitle(item.docId),
          pageNum: pNum,
          totalPages: doc?.total_pages || grp?.totalPages || pNum,
          onLoadTranslation: async (dId, p) => {
            const data = await fetchLibraryTranslation(dId, p, host.getTranslationOptions?.() || {})
            return data?.translation || data?.translated_text || null
          },
          onOpenInViewer: (dId, p) => { void flushSave(); host.openDocumentPage?.(dId, p) },
        })
      })
      selectionBar.querySelector('[data-dup-sel]')?.addEventListener('click', () => duplicateSelectedItems())
      selectionBar.querySelector('[data-lock-sel]')?.addEventListener('click', () => toggleLockSelected())
      selectionBar.querySelector('[data-front-sel]')?.addEventListener('click', () => reorderSelected('front'))
      selectionBar.querySelector('[data-back-sel]')?.addEventListener('click', () => reorderSelected('back'))
      selectionBar.querySelector('[data-ai-expand]')?.addEventListener('click', () => {
        if (item.docId) openAutoBuildFlow({ scope: 'seed', seedDocId: item.docId, targetMode: 'append' })
      })
      selectionBar.querySelector('[data-ai-synth]')?.addEventListener('click', () => openAiSynthesizeModal(selectedItems))
      selectionBar.querySelector('[data-idelete]')?.addEventListener('click', () => deleteSelected())
      selectionBar.classList.remove('hidden')
      return
    }

    // Multi-selection toolbar (items and/or frames)
    const totalSelected = ids.length + selectedFrameIds.length
    const canCompare = uniqueDocIds.length >= 2 && uniqueDocIds.length <= 5
    const allLocked = selectedItems.every(i => Boolean(i.locked))
    selectionBar.innerHTML = `
      <span class="wb-sel-count">${escapeHtml(t('whiteboard:selection.count', { count: totalSelected }))}</span>
      <div class="wb-subbar-divider"></div>
      <button type="button" class="wb-sel-btn" data-align="left" title="${escapeHtml(t('whiteboard:align.left'))}">${icon('alignLeft', 13)}</button>
      <button type="button" class="wb-sel-btn" data-align="top" title="${escapeHtml(t('whiteboard:align.top'))}">${icon('rows', 13)}</button>
      <button type="button" class="wb-sel-btn" data-align="distributeH" title="${escapeHtml(t('whiteboard:align.distributeH'))}">${icon('columns', 13)}</button>
      <button type="button" class="wb-sel-btn" data-tidy="1" title="${escapeHtml(t('whiteboard:align.tidyUp'))}">${icon('layoutGrid', 13)}</button>
      <button type="button" class="wb-sel-btn" data-dup-sel="1" title="${escapeHtml(t('whiteboard:ctx.duplicate'))}">${icon('copy', 13)}</button>
      <button type="button" class="wb-sel-btn${allLocked ? ' active' : ''}" data-lock-sel="1" title="${escapeHtml(allLocked ? t('whiteboard:ctx.unlock') : t('whiteboard:ctx.lock'))}">${icon(allLocked ? 'unlock' : 'lock', 13)}</button>
      <button type="button" class="wb-sel-btn" data-wrap-frame="1">${icon('frame', 13)}<span>${escapeHtml(t('whiteboard:selection.wrapFrame'))}</span></button>
      <div class="wb-subbar-divider"></div>
      ${canCompare ? `<button type="button" class="wb-sel-btn wb-sel-accent ai-action-btn is-sm" data-ai-compare="1">${icon('compare', 14)}<span>${escapeHtml(t('whiteboard:ai.comparePapers', { count: uniqueDocIds.length }))}</span></button>` : ''}
      <button type="button" class="wb-sel-btn wb-sel-accent ai-action-btn is-sm" data-ai-synth="1">${icon('alignLeft', 14)}<span>${escapeHtml(t('whiteboard:ai.synthesize'))}</span></button>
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
    selectionBar.querySelector('[data-tidy]')?.addEventListener('click', () => tidyUpSelectedItems())
    selectionBar.querySelector('[data-dup-sel]')?.addEventListener('click', () => duplicateSelectedItems())
    selectionBar.querySelector('[data-lock-sel]')?.addEventListener('click', () => toggleLockSelected())
    selectionBar.querySelector('[data-wrap-frame]')?.addEventListener('click', () => wrapSelectedItemsInZone())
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
    const frameIdsToDelete = [...(sel.frameIds || (sel.frameId ? [sel.frameId] : []))].filter(id => Boolean(boardState.frames[id]))
    if (frameIdsToDelete.length > 0) {
      if (deleteFramesInState(boardState, frameIdsToDelete).length > 0) {
        changed = true
      }
    }
    if (sel.groupId && boardState.groups[sel.groupId]) {
      deleteGroupInState(boardState, sel.groupId, false)
      changed = true
    }
    if (sel.itemIds.size > 0) {
      const removed = deleteItemsInState(boardState, [...sel.itemIds])
      if (removed.length > 0) {
        changed = true
      } else if (!changed) {
        toast(t('whiteboard:selection.lockedCannotDelete'), 'info')
      }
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
          <button type="button" class="wb-icon-btn wb-picker-close">${icon('x', 14)}</button>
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
          <button type="button" class="wb-icon-btn wb-picker-close">${icon('x', 14)}</button>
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
    kebabDot?.classList.toggle('hidden', visible.length === 0)
  }

  suggestLinksBtn.addEventListener('click', async () => {
    closeKebabMenu()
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
          <h3>${icon('alignLeft', 16)} ${escapeHtml(t('whiteboard:ai.synthModalTitle'))}</h3>
          <button type="button" class="wb-icon-btn wb-picker-close">${icon('x', 14)}</button>
        </div>
        <div class="wb-synth-body">
          <p class="wb-synth-context-summary">
            ${escapeHtml(t('whiteboard:ai.contextSummary', { papers: docsPayload.length, notes: notesPayload.length }))}
          </p>
          <textarea class="wb-synth-prompt-input" rows="4" placeholder="${escapeHtml(t('whiteboard:ai.promptPlaceholder'))}"></textarea>
        </div>
        <div class="wb-picker-footer">
          <button type="button" class="wb-btn-outline wb-picker-cancel">${escapeHtml(t('whiteboard:common.cancel'))}</button>
          <button type="button" class="wb-btn-primary wb-synth-run-btn ai-action-btn">${icon('alignLeft', 14)}<span>${escapeHtml(t('whiteboard:ai.generateNote'))}</span></button>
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
      const boardId = activeBoardId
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

      const synthBoardTitle = boardTitle
      let lastRender = 0
      try {
        const finalText = await streamSynthesizeNoteAPI(
          {
            prompt,
            docs: docsPayload,
            notes: notesPayload,
            language: getModeSetting('targetLang', 'research') || getLocale() || 'en',
            board_id: boardId || null,
            board_title: synthBoardTitle || null,
          },
          {
            onToken: (_token, full) => {
              noteItem.content = full
              const now = performance.now()
              if (now - lastRender > 90) {
                lastRender = now
                if (activeBoardId === boardId) canvas.refreshItem(noteItem)
              }
            },
          },
        )
        if (!finalText) throw new Error(t('whiteboard:ai.generateFailed'))
        noteItem.content = finalText
        if (activeBoardId === boardId) {
          // Undo and redo swap the whole state, so the note may no longer be in it.
          boardState.items[noteId] = noteItem
          canvas.renderItems()
          handleMutate({ recordHistory: true })
          const visibleOnScreen = !(root?.closest?.('.page-outlet') && !root?.classList?.contains?.('active'))
          if (visibleOnScreen) {
            toast(t('whiteboard:ai.generatedSuccess'), 'success')
          }
        } else {
          const board = await getWhiteboardAPI(boardId)
          board.state.items[noteId] = noteItem
          await updateWhiteboardAPI(boardId, { state: board.state, expected_version: board.version })
        }
      } catch (err) {
        noteItem.content = `${err?.partial ? `${err.partial}\n\n` : ''}> [!WARNING]\n> ${err?.message || t('whiteboard:ai.generateFailed')}`
        if (activeBoardId === boardId) {
          canvas.refreshItem(noteItem)
          const visibleOnScreen = !(root?.closest?.('.page-outlet') && !root?.classList?.contains?.('active'))
          if (visibleOnScreen) {
            toast(err?.message || t('whiteboard:ai.generateFailed'), 'error')
          }
        }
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
  searchInput.addEventListener('blur', () => {
    setTimeout(() => {
      if (!searchInput.value.trim() && !searchWrap.contains(document.activeElement)) {
        setSearchExpanded(false)
      }
    }, 120)
  })
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const first = searchResultsEl.querySelector('.wb-search-result-row')
      first?.click()
    } else if (e.key === 'Escape') {
      searchInput.value = ''
      searchResultsEl.classList.add('hidden')
      setSearchExpanded(false)
      searchInput.blur()
    }
  })

  // ── Grid Style Toggle & Export Menu ──────────────────────────────────────

  gridToggleBtn.addEventListener('click', () => {
    const order = ['dots', 'grid', 'none']
    const idx = order.indexOf(boardState.gridStyle || 'dots')
    boardState.gridStyle = order[(idx + 1) % order.length]
    syncGridStyleLabel()
    canvas.applyViewportTransform()
    handleMutate({ recordHistory: false })
  })

  exportMenu.querySelectorAll('[data-export]').forEach(btn => {
    btn.addEventListener('click', async () => {
      closeKebabMenu()
      const kind = btn.dataset.export
      if (kind === 'markdown') {
        downloadBoardMarkdown(boardTitle, boardState)
        toast(t('whiteboard:export.exportedMd'), 'success')
      } else if (kind === 'json') {
        downloadBoardJson(boardTitle, boardState, viewport)
        toast(t('whiteboard:export.exportedJson'), 'success')
      } else if (kind === 'png') {
        const sel = canvas.getSelection()
        const selectedItemIds = sel.itemIds.size > 0 ? sel.itemIds : null
        await canvas.renderPagesForExport(selectedItemIds)
        const ok = await downloadBoardPng({
          title: boardTitle,
          state: boardState,
          worldElement: canvas.worldElement,
          selectedItemIds,
        })
        toast(ok ? t('whiteboard:export.exportedPng') : t('whiteboard:export.emptyBoard'), ok ? 'success' : 'info')
      }
    })
  })

  const onDocClick = event => {
    if (!kebabWrap.contains(event.target)) {
      closeKebabMenu()
    }
    if (!searchWrap.contains(event.target)) {
      searchResultsEl.classList.add('hidden')
      if (!searchInput.value.trim()) {
        setSearchExpanded(false)
      }
    }
    if (!contextMenuEl.contains(event.target)) {
      closeContextMenu()
    }
  }
  document.addEventListener('click', onDocClick)

  // ── Multi-Board Switcher & CRUD ──────────────────────────────────────────

  function setBoardDropdownOpen(open) {
    boardDropdown.classList.toggle('hidden', !open)
    boardSelectBtn.classList.toggle('open', open)
    boardSelectBtn.setAttribute('aria-expanded', String(open))
  }

  function renderBoardSelect() {
    const active = boards.find(b => b.id === activeBoardId)
    boardSelectLabel.textContent = active?.title || boardTitle || ''
    boardDropdown.innerHTML = boards.map(b => {
      const isActive = b.id === activeBoardId
      const actions = isActive ? `
        <button type="button" class="wb-board-option-action" data-act="rename" title="${escapeHtml(t('whiteboard:board.rename'))}" aria-label="${escapeHtml(t('whiteboard:board.rename'))}">${icon('edit3', 13)}</button>
        <button type="button" class="wb-board-option-action" data-act="dup" title="${escapeHtml(t('whiteboard:board.duplicate'))}" aria-label="${escapeHtml(t('whiteboard:board.duplicate'))}">${icon('copy', 13)}</button>` : ''
      return `<div class="wb-board-option${isActive ? ' active' : ''}" role="option" aria-selected="${isActive}" data-board-id="${escapeHtml(b.id)}">
        <span class="wb-board-option-title">${escapeHtml(b.title)}</span>${actions}
      </div>`
    }).join('')
  }

  // ── AI panel context: the selection, else what is on screen, else the whole board ──
  let aiContextTimer = null
  function scheduleAiContextChange() {
    if (aiContextTimer) return
    aiContextTimer = setTimeout(() => { aiContextTimer = null; host.onAiContextChange?.() }, 300)
  }

  function getAiContext() {
    if (!activeBoardId) return null
    const items = Object.values(boardState.items || {})
    const sel = canvas.getSelection()
    const picked = new Set([...sel.itemIds, ...sel.frameIds])
    for (const frameId of sel.frameIds) {
      const frame = boardState.frames?.[frameId]
      if (frame) items.filter(i => i.x >= frame.x && i.y >= frame.y && i.x + i.w <= frame.x + frame.w && i.y + i.h <= frame.y + frame.h).forEach(i => picked.add(i.id))
    }
    if (sel.groupId) items.filter(i => i.groupId === sel.groupId).forEach(i => picked.add(i.id))
    if (picked.size) return { boardId: activeBoardId, title: boardTitle, state: boardState, itemIds: picked, scope: 'selection', count: picked.size }
    const zoom = clampZoom(viewport.zoom)
    const [x0, y0] = [-viewport.x / zoom, -viewport.y / zoom]
    const [x1, y1] = [(canvasArea.clientWidth - viewport.x) / zoom, (canvasArea.clientHeight - viewport.y) / zoom]
    const visible = canvasArea.clientWidth ? items.filter(i => i.x < x1 && i.x + i.w > x0 && i.y < y1 && i.y + i.h > y0) : []
    if (visible.length && visible.length < items.length) {
      return { boardId: activeBoardId, title: boardTitle, state: boardState, itemIds: new Set(visible.map(i => i.id)), scope: 'visible', count: visible.length }
    }
    return { boardId: activeBoardId, title: boardTitle, state: boardState, itemIds: null, scope: 'board', count: items.length }
  }

  async function loadBoard(boardId, { preserveAutoBuild = false, isCurrent = () => true } = {}) {
    await flushSave()
    const detail = await getWhiteboardAPI(boardId)
    if (!isCurrent()) return
    // Shown before rendering: a hidden canvas measures 0×0 and skips its PDF pages.
    shell.classList.remove('is-home')
    activeBoardId = detail.id
    boardTitle = detail.title
    boardVersion = detail.version
    viewport = detail.viewport || { x: 80, y: 60, zoom: 1 }
    const matchingRun = activeAutoBuildRun?.boardId === boardId ? activeAutoBuildRun : null
    boardState = matchingRun ? matchingRun.runState : normalizeBoardState(detail.state)
    dirty = false
    viewportDirty = false
    suggestedLinks = []
    dismissedLinkIds.clear()
    updateSuggestedLinkBadge()
    history.reset(boardState)
    syncUndoRedoUI()
    renderBoardSelect()
    syncDrawerPlacedBadges()
    stopPresentation()
    canvas.clearSelection()
    canvas.renderAll()
    renderOutlinePanel()
    syncGridStyleLabel()
    setSaveStatus('saved')
    if (matchingRun) {
      renderAiBuildHud(matchingRun.getStageLabel(), matchingRun.executor.getSummary())
    } else if (!preserveAutoBuild) {
      renderAiBuildHud(null)
    }
    host.onAiTargetChange?.()
  }

  // ── Home: every board as a card ──────────────────────────────────────────

  async function showHome(isCurrent = () => true) {
    renderAiBuildHud(null)
    await flushSave()
    await fetchBoards()
    if (!isCurrent()) return
    activeBoardId = null
    stopPresentation()
    canvas.clearSelection()
    shell.classList.add('is-home')
    renderHome()
    host.onAiTargetChange?.()
  }

  async function fetchBoards() {
    try {
      const res = await listWhiteboardsAPI()
      boards = Array.isArray(res?.whiteboards) ? res.whiteboards : []
    } catch (err) {
      toast(err?.message || t('whiteboard:board.loadError'), 'error')
    }
  }

  function renderHome() {
    homeTitleEl.textContent = t('whiteboard:home.title')
    const renameLabel = escapeHtml(t('whiteboard:board.rename'))
    const deleteLabel = escapeHtml(t('whiteboard:board.delete'))
    // The title button stretches over the whole card; the actions sit above it.
    const cards = boards.map(b => `
      <div class="wb-home-card" data-board-id="${escapeHtml(b.id)}">
        ${boardThumbnail(b.preview)}
        <button type="button" class="wb-home-card-open">${escapeHtml(b.title)}</button>
        <span class="wb-home-card-meta">${escapeHtml(t('whiteboard:home.counts', { papers: b.paper_count || 0, items: b.item_count || 0 }))}</span>
        ${b.updated_at ? `<span class="wb-home-card-date">${escapeHtml(t('whiteboard:home.edited', { time: formatRelativeTime(b.updated_at) }))}</span>` : ''}
        <div class="wb-home-card-actions">
          <button type="button" class="wb-home-card-action" data-act="rename" title="${renameLabel}" aria-label="${renameLabel}">${icon('edit3', 14)}</button>
          <button type="button" class="wb-home-card-action" data-act="delete" title="${deleteLabel}" aria-label="${deleteLabel}">${icon('trash2', 14)}</button>
        </div>
      </div>`)
    homeGrid.innerHTML = `
      <button type="button" class="wb-home-card wb-home-card--new" data-home-new>
        ${icon('plus', 20)}<span>${escapeHtml(t('whiteboard:board.newBoard'))}</span>
      </button>${cards.join('')}`
  }

  homeGrid.addEventListener('click', e => {
    if (e.target.closest('[data-home-new]')) return void createBoard()
    const card = e.target.closest('.wb-home-card[data-board-id]')
    if (!card) return
    const act = e.target.closest('[data-act]')?.dataset.act
    if (act === 'rename') startHomeRename(card)
    else if (act === 'delete') void deleteBoard(card.dataset.boardId).then(deleted => deleted && renderHome())
    else if (e.target.closest('.wb-home-card-open')) void openBoard(card.dataset.boardId)
  })

  root.querySelector('#wb-home-ai-build-btn').addEventListener('click', () => openAutoBuildFlow())

  function startHomeRename(card) {
    const entry = boards.find(b => b.id === card.dataset.boardId)
    const openBtn = card.querySelector('.wb-home-card-open')
    if (!entry || !openBtn) return
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'wb-home-card-input'
    input.maxLength = 120
    input.value = entry.title
    input.setAttribute('aria-label', t('whiteboard:board.rename'))
    openBtn.replaceWith(input)
    let done = false
    const finish = async commit => {
      if (done) return
      done = true
      const next = input.value.trim()
      if (commit && next && next !== entry.title) {
        try {
          const updated = await updateWhiteboardAPI(entry.id, { title: next, expected_version: entry.version })
          Object.assign(entry, { title: updated.title, version: updated.version, updated_at: updated.updated_at })
        } catch (err) {
          toast(err?.status === 409 ? t('whiteboard:save.conflictWarning') : err?.message || t('whiteboard:save.error'), 'error')
          await fetchBoards()
        }
      }
      renderHome()
    }
    input.addEventListener('blur', () => void finish(true))
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') void finish(true)
      if (e.key === 'Escape') void finish(false)
    })
    input.focus()
    input.select()
  }

  async function deleteBoard(id) {
    const title = boards.find(b => b.id === id)?.title ?? boardTitle
    const confirmMsg = t('whiteboard:board.confirmDelete', { title })
    if (!(await confirmDialog(confirmMsg, { title: t('whiteboard:board.delete'), confirmText: t('whiteboard:common.delete'), danger: true }))) return false
    try {
      await deleteWhiteboardAPI(id)
    } catch (err) {
      toast(err?.message || t('whiteboard:board.deleteError'), 'error')
      return false
    }
    boards = boards.filter(b => b.id !== id)
    toast(t('whiteboard:board.deleted'), 'success')
    return true
  }

  // Back/forward can outrun a board fetch; only the latest route may take the screen.
  let routeSeq = 0
  async function applyRoute(route) {
    const seq = ++routeSeq
    const isCurrent = () => seq === routeSeq
    const id = boardIdOfRoute(route)
    routedBoardId = id
    if (id && id === activeBoardId) return
    if (!(await canLeaveBoard())) {
      if (isCurrent()) void host.navigate?.(boardRoute(activeBoardId))
      return
    }
    if (!isCurrent()) return
    if (!id) return showHome(isCurrent)
    try {
      await loadBoard(id, { isCurrent })
    } catch (err) {
      toast(err?.message || t('whiteboard:board.loadError'), 'error')
      await showHome(isCurrent)
    }
  }

  // Through the workspace router, so back/forward can step between the home and boards.
  function openBoard(id) {
    return host.navigate ? host.navigate(boardRoute(id)) : applyRoute(boardRoute(id))
  }

  async function createBoard() {
    try {
      if (!(await canLeaveBoard())) return
      const created = await createWhiteboardAPI({
        title: t('whiteboard:board.defaultName', { index: boards.length + 1 }),
      })
      boards.unshift({
        id: created.id,
        title: created.title,
        version: created.version,
        updated_at: created.updated_at,
        paper_count: 0,
        item_count: 0,
      })
      await openBoard(created.id)
      toast(t('whiteboard:board.created'), 'success')
    } catch (err) {
      toast(err?.message || t('whiteboard:board.createError'), 'error')
    }
  }

  boardSelectBtn.addEventListener('click', () => {
    setBoardDropdownOpen(boardDropdown.classList.contains('hidden'))
  })
  document.addEventListener('click', e => {
    if (!boardPicker.contains(e.target)) setBoardDropdownOpen(false)
  })

  boardDropdown.addEventListener('click', async e => {
    const actBtn = e.target.closest('[data-act]')
    if (actBtn) {
      if (actBtn.dataset.act === 'rename') startRename()
      else if (actBtn.dataset.act === 'dup') { setBoardDropdownOpen(false); await duplicateBoard() }
      return
    }
    if (e.target.closest('.wb-board-option-input')) return
    const opt = e.target.closest('.wb-board-option')
    if (!opt) return
    setBoardDropdownOpen(false)
    const nextId = opt.dataset.boardId
    if (!nextId || nextId === activeBoardId) return
    await openBoard(nextId)
  })

  root.querySelector('#wb-board-new-btn').addEventListener('click', () => void createBoard())

  function startRename() {
    const row = boardDropdown.querySelector('.wb-board-option.active')
    const titleEl = row?.querySelector('.wb-board-option-title')
    if (!titleEl) return
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'wb-board-option-input'
    input.maxLength = 120
    input.value = boardTitle
    input.setAttribute('aria-label', t('whiteboard:board.rename'))
    titleEl.replaceWith(input)
    let done = false
    const finish = commit => {
      if (done) return
      done = true
      const next = input.value.trim()
      if (commit && next && next !== boardTitle) {
        boardTitle = next
        const entry = boards.find(b => b.id === activeBoardId)
        if (entry) entry.title = next
        scheduleSave(true)
        host.onAiTargetChange?.()
      }
      renderBoardSelect()
    }
    input.addEventListener('blur', () => finish(true))
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') finish(true)
      if (e.key === 'Escape') {
        e.stopPropagation()
        finish(false)
      }
    })
    input.focus()
    input.select()
  }

  async function duplicateBoard() {
    if (!activeBoardId) return
    try {
      if (!(await canLeaveBoard())) return
      const copy = await duplicateWhiteboardAPI(activeBoardId)
      boards.unshift({
        id: copy.id,
        title: copy.title,
        version: copy.version,
        updated_at: copy.updated_at,
        paper_count: copy.paper_count,
        item_count: copy.item_count,
      })
      await openBoard(copy.id)
      toast(t('whiteboard:board.duplicated'), 'success')
    } catch (err) {
      toast(err?.message || t('whiteboard:board.duplicateError'), 'error')
    }
  }

  root.querySelector('#wb-board-del-btn').addEventListener('click', async () => {
    closeKebabMenu()
    if (!activeBoardId || !(await deleteBoard(activeBoardId))) return
    activeBoardId = null
    dirty = false
    await (host.navigate ? host.navigate('#whiteboard') : showHome())
  })

  // ── Keyboard Shortcuts & Clipboard Paste ─────────────────────────────────

  const TOOL_SHORTCUT_CODES = {
    KeyV: 'select',
    KeyH: 'hand',
    KeyC: 'connector',
    KeyN: 'sticky',
    KeyM: 'markdown',
    KeyB: 'matrix',
    KeyT: 'text',
    KeyR: 'shape',
    KeyF: 'frame',
    KeyS: 'crop',
    KeyP: 'pen',
    KeyG: 'highlighter',
    KeyE: 'eraser',
    KeyL: 'laser',
  }

  const onPaste = event => {
    if (!activeBoardId || !root.classList.contains('active') || !root.closest('#library-screen.active')) return
    if (document.querySelector('.wb-modal-overlay, .modal-overlay.is-visible')) return
    if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return

    const dt = event.clipboardData
    const imageFiles = []
    if (dt?.items) {
      for (const item of dt.items) {
        if (item.kind === 'file' && item.type?.startsWith('image/')) {
          const blob = item.getAsFile()
          if (blob) imageFiles.push(blob)
        }
      }
    }
    if (imageFiles.length > 0) {
      event.preventDefault()
      void placeImageFilesOnBoard(imageFiles, canvas.getViewportCenterWorld())
      return
    }
    if (itemClipboard) {
      event.preventDefault()
      pasteBoardClipboard()
    }
  }
  window.addEventListener('paste', onPaste)

  const onKeyDown = event => {
    if (!activeBoardId || !root.classList.contains('active') || !root.closest('#library-screen.active')) return
    if (document.querySelector('.wb-modal-overlay, .modal-overlay.is-visible')) return

    if (presentation) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        stopPresentation()
        return
      }
      if (event.key === 'ArrowRight' || event.code === 'Space') {
        event.preventDefault()
        event.stopPropagation()
        stepPresentation(1)
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        event.stopPropagation()
        stepPresentation(-1)
        return
      }
      if (event.code === 'KeyL') {
        event.preventDefault()
        event.stopPropagation()
        setTool(currentTool === 'laser' ? 'hand' : 'laser')
        renderPresentationHud()
        return
      }
    }

    const mod = event.ctrlKey || event.metaKey
    if (mod && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')) {
      event.preventDefault()
      event.stopPropagation()
      closeKebabMenu()
      setSearchExpanded(true, { focus: true })
      return
    }
    if (isEditableTarget(event.target)) {
      // These inputs take Escape themselves, to put the old text back.
      if (event.key === 'Escape' && root.contains(event.target) && !event.target.matches('.wb-board-option-input, .wb-connector-label-input, .wb-frame-title-input')) {
        event.preventDefault()
        event.stopPropagation()
        event.target.blur?.()
        canvas.focusStage?.()
      }
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (!kebabMenu.classList.contains('hidden')) {
        const openPicker = kebabMenu.querySelector('.provider-picker.open')
        if (openPicker) {
          openPicker.classList.remove('open')
        } else {
          closeKebabMenu()
          kebabBtn.focus()
        }
      } else if (!contextMenuEl.classList.contains('hidden')) {
        closeContextMenu()
      } else if (currentTool !== 'select') {
        setTool('select')
      } else {
        canvas.clearSelection()
      }
      return
    }

    if (!mod && !event.altKey && (event.key === '?' || (event.shiftKey && event.code === 'Slash'))) {
      event.preventDefault()
      event.stopPropagation()
      openShortcutsModal()
      return
    }

    if (mod && event.code === 'KeyZ') {
      event.preventDefault()
      event.stopPropagation()
      if (event.shiftKey) performRedo()
      else performUndo()
      return
    }
    if (mod && event.code === 'KeyY') {
      event.preventDefault()
      event.stopPropagation()
      performRedo()
      return
    }
    if (mod && event.code === 'KeyC') {
      // Text selected elsewhere (the AI panel, a rendered note) is what the user means to copy.
      if (!String(window.getSelection() || '').trim() && copySelectedItems()) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    if (mod && event.code === 'KeyD') {
      event.preventDefault()
      event.stopPropagation()
      duplicateSelectedItems()
      return
    }
    if (mod && event.code === 'KeyA') {
      event.preventDefault()
      event.stopPropagation()
      canvas.selectAllItems()
      return
    }
    if (mod && event.code === 'KeyG') {
      event.preventDefault()
      event.stopPropagation()
      wrapSelectedItemsInZone()
      return
    }
    if (mod && event.code === 'KeyL') {
      event.preventDefault()
      event.stopPropagation()
      toggleLockSelected()
      return
    }
    if (mod && event.code === 'BracketRight') {
      event.preventDefault()
      event.stopPropagation()
      reorderSelected(event.shiftKey ? 'front' : 'forward')
      return
    }
    if (mod && event.code === 'BracketLeft') {
      event.preventDefault()
      event.stopPropagation()
      reorderSelected(event.shiftKey ? 'back' : 'backward')
      return
    }
    if (mod && event.code === 'Digit0') {
      event.preventDefault()
      event.stopPropagation()
      canvas.resetZoom()
      return
    }
    if (mod && (event.code === 'Equal' || event.code === 'NumpadAdd')) {
      event.preventDefault()
      event.stopPropagation()
      canvas.zoomByFactor(1.25)
      return
    }
    if (mod && (event.code === 'Minus' || event.code === 'NumpadSubtract')) {
      event.preventDefault()
      event.stopPropagation()
      canvas.zoomByFactor(1 / 1.25)
      return
    }

    if (event.key === 'Delete' || event.key === 'Backspace' || event.code === 'Backspace' || event.code === 'Delete') {
      event.preventDefault()
      event.stopPropagation()
      deleteSelected()
      return
    }

    if (!mod && !event.altKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      const sel = canvas.getSelection()
      if (sel.itemIds.size > 0) {
        event.preventDefault()
        event.stopPropagation()
        const step = event.shiftKey ? 40 : 10
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        if (nudgeItemsInState(boardState, [...sel.itemIds], dx, dy) > 0) {
          canvas.renderItems()
          canvas.renderConnectors()
          handleMutate({ recordHistory: true })
        }
        return
      }
    }

    if (!mod && !event.altKey && event.code === 'KeyO') {
      const sel = canvas.getSelection()
      if (sel.itemIds.size === 1) {
        const it = boardState.items[[...sel.itemIds][0]]
        if (it && (it.type === 'page' || it.type === 'stack' || it.type === 'snippet')) {
          event.preventDefault()
          event.stopPropagation()
          const pNum = it.type === 'stack' ? (it.pages?.[it.activeIndex || 0] ?? 1) : (it.pageNum || 1)
          const doc = papersById.get(it.docId)
          const grp = Object.values(boardState.groups || {}).find(g => g.docId === it.docId)
          openQuickLookModal({
            docId: it.docId,
            docTitle: getDocTitle(it.docId),
            pageNum: pNum,
            totalPages: doc?.total_pages || grp?.totalPages || pNum,
            onLoadTranslation: async (dId, p) => {
              const data = await fetchLibraryTranslation(dId, p, host.getTranslationOptions?.() || {})
              return data?.translation || data?.translated_text || null
            },
            onOpenInViewer: (dId, p) => { void flushSave(); host.openDocumentPage?.(dId, p) },
          })
          return
        }
      }
    }

    if (!mod && !event.altKey && (event.key === '[' || event.code === 'BracketLeft')) {
      event.preventDefault()
      event.stopPropagation()
      drawer.toggle()
      return
    }
    if (!mod && !event.altKey && (event.key === ']' || event.code === 'BracketRight')) {
      event.preventDefault()
      event.stopPropagation()
      setOutlineOpen(!outlineOpen)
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

  const onBeforeUnload = event => {
    const saving = saveStatusEl.dataset.state === 'saving'
    if (!activeBoardId || !(dirty || viewportDirty || saving)) return
    // A board too large for keepalive has to hold the window open until it is saved.
    const keepalive = !dirty || fitsKeepalive(JSON.stringify(boardState))
    if (saving || !keepalive) event.preventDefault()
    void flushSave({ keepalive })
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
    // The home fetches the list itself; a board needs it for the board picker.
    if (boardIdOfRoute(host.route)) await fetchBoards()
    await applyRoute(host.route)
  }

  return {
    root,
    init,
    applyRoute,
    refreshLibrary,
    openSeedAutoBuild: docId => openAutoBuildFlow({ scope: 'seed', seedDocId: docId, targetMode: 'new-board' }),
    flushSave,
    getAiContext,
    getActiveBoardId: () => activeBoardId,
    updateHost(nextHost) {
      host = nextHost || host
    },
    destroy() {
      if (activeAutoBuildAbort) {
        activeAutoBuildAbort.abort()
        activeAutoBuildAbort = null
      }
      if (saveTimer) clearTimeout(saveTimer)
      if (aiContextTimer) clearTimeout(aiContextTimer)
      document.removeEventListener('click', onDocClick)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('beforeunload', onBeforeUnload)
      canvas.destroy()
    },
  }
}
