/**
 * Infinite Canvas interaction & virtualized renderer for Research Whiteboard.
 * Supports unlimited 4-way pan/zoom, edge auto-panning, free-moving paper pages & stacks,
 * independent Markdown research notes, connectors, item-anchored pen/highlighter ink,
 * frames, marquee multi-select, and live minimap.
 */

import { icon } from '../icons.js'
import { skeletonLines } from '../statusState.js'
import { t } from '../i18n.js'
import { renderMemoMarkdownHtml } from '../memoMarkdown.js'
import {
  GROUP_HEADER_HEIGHT,
  buildConnectorGeometry,
  clampGroupCountN,
  clampZoom,
  computeContentBounds,
  computeFitViewport,
  computeSnapGuides,
  createId,
  createMatrixItem,
  createSnippetItem,
  findAnchorItemAtWorldPoint,
  getGroupHeaderBounds,
  moveFrameWithContents,
  moveGroupInState,
  moveItemInState,
  nextFrameZIndex,
  nextZIndex,
  pointsToSmoothSvgPath,
  screenToWorld,
  simplifyStrokePoints,
  strokeHitsPoint,
  worldToItemNormalized,
  zoomAtScreenPoint,
} from './whiteboardModel.js'
import { enqueuePdfPageRender, pickLodPixelWidth, renderPdfSnippetToCanvas } from './whiteboardPdfPool.js'
import { renderWhiteboardMarkdownHtml } from './whiteboardMarkdownModal.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isEditableElement(el) {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return !el.readOnly && !el.disabled
  return tag === 'SELECT' || Boolean(el.isContentEditable)
}

function canConsumeScroll(target, deltaY, deltaX) {
  let node = target
  while (node && node !== document.body) {
    if (node.classList?.contains('wb-stage')) return false
    const style = window.getComputedStyle(node)
    const oy = style.overflowY
    const ox = style.overflowX
    if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 2) {
      if ((deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1) ||
          (deltaY < 0 && node.scrollTop > 1)) {
        return true
      }
    }
    if ((ox === 'auto' || ox === 'scroll') && node.scrollWidth > node.clientWidth + 2) {
      if ((deltaX > 0 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1) ||
          (deltaX < 0 && node.scrollLeft > 1)) {
        return true
      }
    }
    node = node.parentElement
  }
  return false
}

export function createWhiteboardCanvas({
  container,
  getState,
  getViewport,
  setViewport,
  getTool,
  getToolOptions,
  getDropPreset,
  getSuggestedLinks,
  getDocTitle,
  onMutate,
  onViewportChanged,
  onSelectionChanged,
  onDropPaper,
  onOpenDocumentPage,
  onOpenMarkdownModal,
  onDownloadMarkdownNote,
  onRelayoutGroup,
  onPopStackPage,
  onExpandStack,
  onGroupAction,
  onFrameAction,
  onLoadPageTranslation,
  onAcceptSuggestedLink,
  onDismissSuggestedLink,
  onSaveViewBookmark,
  onDeleteViewBookmark,
  onJumpToRef,
  onOpenQuickLook,
  onStartCropTool,
  onContextMenu,
  onDropImageFiles,
  onOpenAiAutoBuild,
  onApplyExample,
  onOpenGuide,
  getAvailablePapers,
}) {
  const stage = document.createElement('div')
  stage.className = 'wb-stage'
  stage.tabIndex = 0
  stage.innerHTML = `
    <div class="wb-world">
      <div class="wb-frames-layer"></div>
      <svg class="wb-connectors-svg" aria-hidden="true">
        <defs>
          <marker id="wb-arrow-end" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="context-stroke"></path>
          </marker>
          <marker id="wb-arrow-start" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
            <path d="M 9 1.5 L 1.5 5 L 9 8.5 z" fill="context-stroke"></path>
          </marker>
        </defs>
        <g class="wb-suggested-links-group"></g>
        <g class="wb-connectors-group"></g>
        <path class="wb-connector-draft hidden" fill="none"></path>
      </svg>
      <div class="wb-items-layer"></div>
      <svg class="wb-snap-guides-svg" aria-hidden="true"></svg>
      <svg class="wb-ink-svg" aria-hidden="true">
        <g class="wb-ink-strokes-group"></g>
        <path class="wb-ink-draft hidden" fill="none" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>
      <svg class="wb-laser-svg" aria-hidden="true">
        <g class="wb-laser-group"></g>
      </svg>
    </div>
    <div class="wb-marquee hidden"></div>
    <div class="wb-crop-box hidden"></div>
    <div class="wb-drop-ghost hidden"></div>
    <div class="wb-empty-canvas-hint hidden">
      <div class="wb-empty-canvas-card">
        <div class="wb-empty-canvas-icon">${icon('whiteboard', 26)}</div>
        <h3>${escapeHtml(t('whiteboard:empty.title'))}</h3>
        <p>${escapeHtml(t('whiteboard:empty.description'))}</p>
        <div class="wb-empty-canvas-tips">
          <span>${escapeHtml(t('whiteboard:empty.tipDrag'))}</span>
          <span>${escapeHtml(t('whiteboard:empty.tipPan'))}</span>
          <span>${escapeHtml(t('whiteboard:empty.tipFreeMove'))}</span>
        </div>
        <div class="wb-empty-canvas-actions">
          <button type="button" class="wb-btn-primary wb-empty-ai-build-btn ai-action-btn">${icon('sparkles', 14)}<span>${escapeHtml(t('whiteboard:autoBuild.emptyCta'))}</span></button>
          <button type="button" class="wb-btn-outline wb-empty-example-btn">${icon('layoutTemplate', 14)}<span>${escapeHtml(t('whiteboard:guide.loadExampleBtn'))}</span></button>
          <button type="button" class="wb-btn-outline wb-empty-guide-btn">${icon('bookOpen', 14)}<span>${escapeHtml(t('whiteboard:guide.openGuideBtn'))}</span></button>
        </div>
      </div>
    </div>
    <div class="wb-hud-bottom-right">
      <div class="wb-minimap-wrap" id="wb-minimap-wrap">
        <div class="wb-minimap-head">
          <span>${escapeHtml(t('whiteboard:minimap.title'))}</span>
          <button type="button" class="wb-mini-icon-btn wb-minimap-toggle-btn" title="${escapeHtml(t('whiteboard:minimap.toggle'))}" aria-label="${escapeHtml(t('whiteboard:minimap.toggle'))}">
            ${icon('chevronDown', 12)}
          </button>
        </div>
        <canvas class="wb-minimap-canvas" width="188" height="122"></canvas>
      </div>
      <div class="wb-zoom-bar">
        <div class="wb-views-dropdown-wrap">
          <button type="button" class="wb-zoom-btn wb-views-btn" title="${escapeHtml(t('whiteboard:views.bookmarks'))}" aria-label="${escapeHtml(t('whiteboard:views.bookmarks'))}">
            ${icon('bookmark', 14)}
          </button>
          <div class="wb-views-popover hidden"></div>
        </div>
        <button type="button" class="wb-zoom-btn wb-zoom-out-btn" title="${escapeHtml(t('whiteboard:zoom.out'))}" aria-label="${escapeHtml(t('whiteboard:zoom.out'))}">${icon('zoomOut', 14)}</button>
        <button type="button" class="wb-zoom-pct-btn" title="${escapeHtml(t('whiteboard:zoom.reset'))}">100%</button>
        <button type="button" class="wb-zoom-btn wb-zoom-in-btn" title="${escapeHtml(t('whiteboard:zoom.in'))}" aria-label="${escapeHtml(t('whiteboard:zoom.in'))}">${icon('zoomIn', 14)}</button>
        <button type="button" class="wb-zoom-btn wb-zoom-fit-btn" title="${escapeHtml(t('whiteboard:zoom.fit'))}" aria-label="${escapeHtml(t('whiteboard:zoom.fit'))}">${icon('maximize2', 14)}</button>
      </div>
    </div>
  `
  container.appendChild(stage)

  const worldEl = stage.querySelector('.wb-world')
  const framesLayer = stage.querySelector('.wb-frames-layer')
  const connectorsSvg = stage.querySelector('.wb-connectors-svg')
  const suggestedLinksGroup = stage.querySelector('.wb-suggested-links-group')
  const connectorsGroup = stage.querySelector('.wb-connectors-group')
  const connectorDraftPath = stage.querySelector('.wb-connector-draft')
  const itemsLayer = stage.querySelector('.wb-items-layer')
  const snapGuidesSvg = stage.querySelector('.wb-snap-guides-svg')
  const inkStrokesGroup = stage.querySelector('.wb-ink-strokes-group')
  const inkDraftPath = stage.querySelector('.wb-ink-draft')
  const laserGroup = stage.querySelector('.wb-laser-group')
  const marqueeEl = stage.querySelector('.wb-marquee')
  const cropBoxEl = stage.querySelector('.wb-crop-box')
  const dropGhostEl = stage.querySelector('.wb-drop-ghost')
  const emptyHintEl = stage.querySelector('.wb-empty-canvas-hint')
  const minimapWrap = stage.querySelector('#wb-minimap-wrap')
  const minimapCanvas = stage.querySelector('.wb-minimap-canvas')
  const minimapToggleBtn = stage.querySelector('.wb-minimap-toggle-btn')
  const zoomPctBtn = stage.querySelector('.wb-zoom-pct-btn')
  const viewsBtn = stage.querySelector('.wb-views-btn')
  const viewsPopover = stage.querySelector('.wb-views-popover')

  // Selection state
  const selection = {
    itemIds: new Set(),
    groupId: null,
    frameIds: new Set(),
    connectorId: null,
  }

  function getPrimaryFrameId() {
    return selection.frameIds.size === 1 ? [...selection.frameIds][0] : null
  }

  let spacePressed = false
  let minimapCollapsed = false
  let minimapTransform = null // { scale, offsetX, offsetY, minX, minY }
  let zoomSettleTimer = null
  let minimapFrame = null
  let edgePanFrame = null
  let activeDrag = null
  let highlightedTargetId = null
  let highlightTimer = null
  let cameraAnimFrame = null
  let laserTrail = [] // { x, y, t }
  let laserFrame = null
  let lastAltKey = false

  function cancelCameraAnimation() {
    if (cameraAnimFrame !== null) {
      cancelAnimationFrame(cameraAnimFrame)
      cameraAnimFrame = null
    }
  }

  function renderSnapGuides(guides = []) {
    if (!guides || guides.length === 0) {
      snapGuidesSvg.replaceChildren()
      return
    }
    const frag = document.createDocumentFragment()
    for (const g of guides) {
      const line = document.createElementNS(SVG_NS, 'line')
      line.setAttribute('class', 'wb-snap-guide-line')
      if (g.axis === 'x') {
        line.setAttribute('x1', String(g.pos))
        line.setAttribute('x2', String(g.pos))
        line.setAttribute('y1', String(g.start))
        line.setAttribute('y2', String(g.end))
      } else {
        line.setAttribute('x1', String(g.start))
        line.setAttribute('x2', String(g.end))
        line.setAttribute('y1', String(g.pos))
        line.setAttribute('y2', String(g.pos))
      }
      frag.appendChild(line)
    }
    snapGuidesSvg.replaceChildren(frag)
  }

  function pumpLaserAnimation() {
    const now = performance.now()
    const maxAge = 850
    laserTrail = laserTrail.filter(pt => now - pt.t < maxAge)
    laserGroup.replaceChildren()

    if (laserTrail.length === 0) {
      laserFrame = null
      return
    }
    const vp = getViewport()
    const invZoom = 1 / Math.max(0.25, vp.zoom)

    for (let i = 1; i < laserTrail.length; i++) {
      const prev = laserTrail[i - 1]
      const cur = laserTrail[i]
      if (cur.breakStart) continue
      const age = (now - cur.t) / maxAge
      const alpha = Math.max(0, 1 - age)
      const seg = document.createElementNS(SVG_NS, 'line')
      seg.setAttribute('x1', String(prev.x))
      seg.setAttribute('y1', String(prev.y))
      seg.setAttribute('x2', String(cur.x))
      seg.setAttribute('y2', String(cur.y))
      seg.setAttribute('stroke', '#ef4444')
      seg.setAttribute('stroke-width', String((2.5 + alpha * 5.5) * invZoom))
      seg.setAttribute('stroke-opacity', String((alpha * 0.88).toFixed(3)))
      seg.setAttribute('stroke-linecap', 'round')
      seg.setAttribute('class', 'wb-laser-segment')
      laserGroup.appendChild(seg)
    }

    const tip = laserTrail[laserTrail.length - 1]
    const tipAlpha = Math.max(0, 1 - (now - tip.t) / maxAge)
    if (tipAlpha > 0.05) {
      const glow = document.createElementNS(SVG_NS, 'circle')
      glow.setAttribute('cx', String(tip.x))
      glow.setAttribute('cy', String(tip.y))
      glow.setAttribute('r', String(11 * invZoom))
      glow.setAttribute('fill', '#ef4444')
      glow.setAttribute('fill-opacity', String((tipAlpha * 0.32).toFixed(3)))
      laserGroup.appendChild(glow)

      const dot = document.createElementNS(SVG_NS, 'circle')
      dot.setAttribute('cx', String(tip.x))
      dot.setAttribute('cy', String(tip.y))
      dot.setAttribute('r', String(4.5 * invZoom))
      dot.setAttribute('fill', '#ffffff')
      dot.setAttribute('stroke', '#ef4444')
      dot.setAttribute('stroke-width', String(2.5 * invZoom))
      dot.setAttribute('opacity', String(tipAlpha.toFixed(3)))
      laserGroup.appendChild(dot)
    }

    laserFrame = requestAnimationFrame(pumpLaserAnimation)
  }

  function pushLaserPoint(wx, wy, breakStart = false) {
    laserTrail.push({ x: wx, y: wy, t: performance.now(), breakStart })
    if (laserFrame === null) {
      laserFrame = requestAnimationFrame(pumpLaserAnimation)
    }
  }

  // Track rendered page canvases to avoid redundant PDF.js work
  // key: `${itemId}:${pageNum}` -> { lodWidth, abortController }
  const renderedPageMap = new Map()
  // Cache loaded translation text: `${docId}:${pageNum}` -> string | null
  const translationCache = new Map()

  function notifySelection() {
    onSelectionChanged?.({
      itemIds: new Set(selection.itemIds),
      groupId: selection.groupId,
      frameId: getPrimaryFrameId(),
      frameIds: new Set(selection.frameIds),
      connectorId: selection.connectorId,
    })
  }

  function clearSelection(silent = false) {
    selection.itemIds.clear()
    selection.groupId = null
    selection.frameIds.clear()
    selection.connectorId = null
    syncSelectionClasses()
    if (!silent) notifySelection()
  }

  function selectSingleItem(itemId, additive = false) {
    if (!additive) {
      selection.itemIds.clear()
      selection.groupId = null
      selection.frameIds.clear()
      selection.connectorId = null
    }
    if (additive && selection.itemIds.has(itemId)) {
      selection.itemIds.delete(itemId)
    } else {
      selection.itemIds.add(itemId)
    }
    syncSelectionClasses()
    notifySelection()
  }

  function selectGroup(groupId) {
    selection.itemIds.clear()
    selection.frameIds.clear()
    selection.connectorId = null
    selection.groupId = groupId
    syncSelectionClasses()
    notifySelection()
  }

  function selectFrame(frameId, additive = false) {
    if (!additive) {
      selection.itemIds.clear()
      selection.groupId = null
      selection.frameIds.clear()
      selection.connectorId = null
    } else {
      selection.groupId = null
      selection.connectorId = null
    }
    if (additive && selection.frameIds.has(frameId)) {
      selection.frameIds.delete(frameId)
    } else if (frameId) {
      selection.frameIds.add(frameId)
    }
    syncSelectionClasses()
    notifySelection()
  }

  function selectConnector(connectorId) {
    selection.itemIds.clear()
    selection.groupId = null
    selection.frameIds.clear()
    selection.connectorId = connectorId
    syncSelectionClasses()
    notifySelection()
  }

  function syncSelectionClasses() {
    itemsLayer.querySelectorAll('.wb-item').forEach(el => {
      el.classList.toggle('is-selected', selection.itemIds.has(el.dataset.itemId))
    })
    itemsLayer.querySelectorAll('.wb-group-header').forEach(el => {
      el.classList.toggle('is-selected', el.dataset.groupId === selection.groupId)
    })
    framesLayer.querySelectorAll('.wb-frame').forEach(el => {
      el.classList.toggle('is-selected', selection.frameIds.has(el.dataset.frameId))
    })
    connectorsGroup.querySelectorAll('.wb-connector-hit, .wb-connector-path, .wb-connector-label').forEach(el => {
      el.classList.toggle('is-selected', el.dataset.connectorId === selection.connectorId)
    })
  }

  function getStageMetrics() {
    const rect = stage.getBoundingClientRect()
    const cssZoom = Number(document.documentElement.style.zoom) || 1
    const clientW = stage.clientWidth
    const clientH = stage.clientHeight
    const scaleX = clientW > 0 && rect.width > 0 ? rect.width / clientW : cssZoom
    const scaleY = clientH > 0 && rect.height > 0 ? rect.height / clientH : cssZoom
    return {
      rect,
      scaleX: Number.isFinite(scaleX) && scaleX > 0 ? scaleX : 1,
      scaleY: Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1,
      localWidth: clientW > 0 ? clientW : rect.width / (cssZoom || 1),
      localHeight: clientH > 0 ? clientH : rect.height / (cssZoom || 1),
    }
  }

  function clientToLocal(clientX, clientY, metrics = getStageMetrics()) {
    return {
      x: (clientX - metrics.rect.left) / metrics.scaleX,
      y: (clientY - metrics.rect.top) / metrics.scaleY,
    }
  }

  function clientToWorld(clientX, clientY, vp = getViewport(), metrics = getStageMetrics()) {
    return screenToWorld(clientX, clientY, metrics.rect, vp, metrics.scaleX, metrics.scaleY)
  }

  function focusStageForShortcuts(target = null) {
    if (target && isEditableElement(target)) return
    const active = document.activeElement
    if (active && active !== stage && isEditableElement(active)) {
      active.blur()
    }
    if (document.activeElement !== stage) {
      try {
        stage.focus({ preventScroll: true })
      } catch {
        stage.focus()
      }
    }
  }

  function applyViewportTransform() {
    const vp = getViewport()
    const state = getState()
    worldEl.style.transform = `translate3d(${vp.x}px, ${vp.y}px, 0) scale(${vp.zoom})`
    const gridStyle = state?.gridStyle || 'dots'
    stage.dataset.gridStyle = gridStyle
    const baseGap = gridStyle === 'grid' ? 32 : 24
    const scaledGap = Math.max(10, baseGap * vp.zoom)
    stage.style.setProperty('--wb-grid-size', `${scaledGap}px`)
    stage.style.setProperty('--wb-grid-ox', `${vp.x}px`)
    stage.style.setProperty('--wb-grid-oy', `${vp.y}px`)
    zoomPctBtn.textContent = `${Math.round(vp.zoom * 100)}%`
    scheduleMinimapDraw()
  }

  function schedulePdfVisibilityCheck(delay = 140) {
    if (zoomSettleTimer) clearTimeout(zoomSettleTimer)
    zoomSettleTimer = setTimeout(() => {
      zoomSettleTimer = null
      renderVisiblePdfPages()
    }, delay)
  }

  // ── Viewport Culling + LOD PDF Rendering ──────────────────────────────────

  function isRectInViewport(x, y, w, h, margin = 420) {
    const metrics = getStageMetrics()
    if (!metrics.rect.width || !metrics.rect.height) return false
    const vp = getViewport()
    const minW = clientToWorld(metrics.rect.left - margin * metrics.scaleX, metrics.rect.top - margin * metrics.scaleY, vp, metrics)
    const maxW = clientToWorld(metrics.rect.right + margin * metrics.scaleX, metrics.rect.bottom + margin * metrics.scaleY, vp, metrics)
    return x + w >= minW.x && x <= maxW.x && y + h >= minW.y && y <= maxW.y
  }

  function renderVisiblePdfPages() {
    const state = getState()
    if (!state) return
    const vp = getViewport()
    const visibleKeys = new Set()

    for (const item of Object.values(state.items || {})) {
      if (item.type === 'snippet') {
        const cr = item.cropRect || { nx: 0, ny: 0, nw: 1, nh: 1 }
        const key = `snp:${item.id}:${item.pageNum}:${cr.nx}:${cr.ny}:${cr.nw}:${cr.nh}`
        const inView = isRectInViewport(item.x, item.y, item.w, item.h)
        if (!inView) {
          const existing = renderedPageMap.get(key)
          if (existing?.abortController) {
            existing.abortController.abort()
            renderedPageMap.delete(key)
          }
          continue
        }
        visibleKeys.add(key)
        const cardEl = itemsLayer.querySelector(`[data-item-id="${CSS.escape(item.id)}"]`)
        const canvasEl = cardEl?.querySelector('canvas.wb-snippet-canvas')
        if (!canvasEl) continue
        const existing = renderedPageMap.get(key)
        if (existing && existing.canvas === canvasEl && (existing.done || existing.pending)) continue
        if (existing?.abortController) existing.abortController.abort()
        const ac = new AbortController()
        const record = { lodWidth: 1400, canvas: canvasEl, abortController: ac, pending: true, done: false }
        renderedPageMap.set(key, record)
        renderPdfSnippetToCanvas({
          docId: item.docId,
          pageNum: item.pageNum,
          cropRect: cr,
          canvas: canvasEl,
          signal: ac.signal,
        }).then(ok => {
          record.pending = false
          record.done = Boolean(ok)
          if (ok && cardEl.isConnected) cardEl.classList.add('has-rendered-pdf')
        })
        continue
      }
      if (item.type !== 'page' && item.type !== 'stack') continue
      const activePageNum = item.type === 'stack'
        ? (item.pages?.[item.activeIndex || 0] ?? item.pages?.[0])
        : item.pageNum
      if (!activePageNum || item.showTranslation) continue

      const key = `${item.id}:${activePageNum}`
      const inView = isRectInViewport(item.x, item.y, item.w, item.h)
      if (!inView) {
        const existing = renderedPageMap.get(key)
        if (existing?.abortController) {
          existing.abortController.abort()
          renderedPageMap.delete(key)
        }
        continue
      }

      visibleKeys.add(key)
      const desiredLod = pickLodPixelWidth(item.w, vp.zoom)
      const existing = renderedPageMap.get(key)
      const cardEl = itemsLayer.querySelector(`[data-item-id="${CSS.escape(item.id)}"]`)
      const canvasEl = cardEl?.querySelector('canvas.wb-page-canvas')
      if (!canvasEl) continue

      if (existing && existing.lodWidth === desiredLod && existing.canvas === canvasEl && (existing.done || existing.pending)) {
        continue
      }
      if (existing?.abortController) existing.abortController.abort()

      const ac = new AbortController()
      const record = { lodWidth: desiredLod, canvas: canvasEl, abortController: ac, pending: true, done: false }
      renderedPageMap.set(key, record)
      cardEl.classList.add('is-loading-pdf')

      enqueuePdfPageRender({
        docId: item.docId,
        pageNum: activePageNum,
        canvas: canvasEl,
        worldWidth: item.w,
        zoom: vp.zoom,
        signal: ac.signal,
      }).then(ok => {
        record.pending = false
        record.done = Boolean(ok)
        if (ok && cardEl.isConnected) {
          cardEl.classList.remove('is-loading-pdf')
          cardEl.classList.add('has-rendered-pdf')
        }
      })
    }

    // Cancel renders for removed items
    for (const [key, rec] of renderedPageMap.entries()) {
      if (!visibleKeys.has(key) && rec.pending) {
        rec.abortController?.abort()
        renderedPageMap.delete(key)
      }
    }
  }

  // An image export also needs the pages and snippets that were never on screen.
  async function renderPagesForExport(itemIds = null) {
    await Promise.all(Object.values(getState().items || {}).map(async item => {
      if (itemIds && !itemIds.has(item.id)) return
      const cardEl = itemsLayer.querySelector(`[data-item-id="${CSS.escape(item.id)}"]`)
      const canvasEl = cardEl?.querySelector('canvas.wb-page-canvas, canvas.wb-snippet-canvas')
      if (!canvasEl || cardEl.classList.contains('has-rendered-pdf')) return
      const pageNum = item.type === 'stack' ? (item.pages?.[item.activeIndex || 0] ?? item.pages?.[0]) : item.pageNum
      const ok = item.type === 'snippet'
        ? await renderPdfSnippetToCanvas({ docId: item.docId, pageNum, cropRect: item.cropRect || { nx: 0, ny: 0, nw: 1, nh: 1 }, canvas: canvasEl })
        : await enqueuePdfPageRender({ docId: item.docId, pageNum, canvas: canvasEl, worldWidth: item.w, zoom: 1 })
      if (ok) cardEl.classList.add('has-rendered-pdf')
    }))
  }

  // ── Render Layers ─────────────────────────────────────────────────────────

  function renderFrames() {
    const state = getState()
    framesLayer.replaceChildren()
    const frag = document.createDocumentFragment()
    const frames = Object.values(state.frames || {}).sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0))
    for (const frame of frames) {
      const el = document.createElement('div')
      el.className = `wb-frame wb-tint-${frame.color || 'blue'}` + (selection.frameIds.has(frame.id) ? ' is-selected' : '')
      el.dataset.frameId = frame.id
      el.style.left = `${frame.x}px`
      el.style.top = `${frame.y}px`
      el.style.width = `${frame.w}px`
      el.style.height = `${frame.h}px`
      el.style.zIndex = String(frame.zIndex || 1)
      const titleLen = (frame.title || '').length
      const titleCh = Math.max(12, Math.min(44, titleLen + 3))
      const descText = (frame.description || '').trim()
      el.innerHTML = `
        <div class="wb-frame-header" data-drag-kind="frame" data-frame-id="${escapeHtml(frame.id)}">
          <span class="wb-frame-icon">${icon('frame', 13)}</span>
          <input type="text" class="wb-frame-title-input" style="width:${titleCh}ch" value="${escapeHtml(frame.title || '')}" placeholder="${escapeHtml(t('whiteboard:frame.titlePlaceholder'))}" readonly title="${escapeHtml(t('whiteboard:frame.doubleClickRename'))}" />
          <button type="button" class="wb-frame-delete-btn" data-frame-action="delete" title="${escapeHtml(t('whiteboard:common.delete'))}" aria-label="${escapeHtml(t('whiteboard:common.delete'))}">${icon('trash2', 12)}</button>
        </div>
        ${descText ? `<div class="wb-frame-desc" title="${escapeHtml(descText)}">${escapeHtml(descText)}</div>` : ''}
        ${renderPortsHtml('frame', frame.id)}
        <div class="wb-resize-handle" data-resize-kind="frame" data-frame-id="${escapeHtml(frame.id)}"></div>
      `
      const titleInput = el.querySelector('.wb-frame-title-input')
      const commitTitle = () => {
        if (titleInput.readOnly) return
        titleInput.readOnly = true
        titleInput.classList.remove('is-editing')
        const nextTitle = titleInput.value.trim()
        if (nextTitle !== (frame.title || '')) {
          frame.title = nextTitle
          onMutate?.({ recordHistory: true })
        }
      }
      titleInput.addEventListener('pointerdown', e => {
        if (!titleInput.readOnly) e.stopPropagation()
      })
      titleInput.addEventListener('dblclick', e => {
        e.stopPropagation()
        titleInput.readOnly = false
        titleInput.classList.add('is-editing')
        titleInput.focus()
        titleInput.select()
      })
      titleInput.addEventListener('keydown', e => {
        if (titleInput.readOnly) return
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          if (e.key === 'Escape') {
            titleInput.value = frame.title || ''
          }
          commitTitle()
          titleInput.blur()
          focusStageForShortcuts(null)
        }
      })
      titleInput.addEventListener('blur', commitTitle)

      const delBtn = el.querySelector('[data-frame-action="delete"]')
      delBtn.addEventListener('pointerdown', e => e.stopPropagation())
      delBtn.addEventListener('click', e => {
        e.stopPropagation()
        onFrameAction?.(frame.id, 'delete')
      })

      frag.appendChild(el)
    }
    framesLayer.appendChild(frag)
  }

  function renderPortsHtml(targetType, targetId) {
    return ['top', 'right', 'bottom', 'left']
      .map(side => `<button type="button" class="wb-port wb-port-${side}" data-port-type="${targetType}" data-port-id="${escapeHtml(targetId)}" data-port-side="${side}" title="${escapeHtml(t('whiteboard:connector.dragToConnect'))}" aria-label="${escapeHtml(t('whiteboard:connector.dragToConnect'))}"></button>`)
      .join('')
  }

  function renderAnchoredStrokesSvg(item, state, activePageNum = null) {
    const vw = Math.max(1, Number(item.w) || 1)
    const vh = Math.max(1, Number(item.h) || 1)
    const strokes = (state.strokes || []).filter(s => {
      if (s.anchorItemId !== item.id) return false
      if (item.type === 'stack' && s.anchorPageNum != null && activePageNum != null) {
        return s.anchorPageNum === activePageNum
      }
      return true
    })
    const paths = strokes.map(s => {
      const d = pointsToSmoothSvgPath(s.points, vw, vh)
      const strokeW = Math.max(1, Number(s.width) || (s.tool === 'highlighter' ? 18 : 3))
      const opacity = s.opacity ?? (s.tool === 'highlighter' ? 0.36 : 1)
      return `<path d="${d}" fill="none" stroke="${escapeHtml(s.color || '#ef4444')}" stroke-width="${strokeW}" stroke-opacity="${opacity}" stroke-linecap="round" stroke-linejoin="round"></path>`
    }).join('')
    return `<svg class="wb-item-ink-svg" viewBox="0 0 ${vw} ${vh}" preserveAspectRatio="none" aria-hidden="true">${paths}</svg>`
  }

  function renderGroupHeaders(state) {
    const frag = document.createDocumentFragment()
    for (const group of Object.values(state.groups || {})) {
      const hb = getGroupHeaderBounds(state, group.id)
      if (!hb) continue
      const el = document.createElement('div')
      el.className = `wb-group-header wb-accent-${group.color || 'blue'}` +
        (selection.groupId === group.id ? ' is-selected' : '') +
        (highlightedTargetId === group.id ? ' is-search-flash' : '')
      el.dataset.groupId = group.id
      el.dataset.dragKind = 'group'
      el.style.left = `${hb.x}px`
      el.style.top = `${hb.y}px`
      el.style.minWidth = `${Math.min(460, hb.w)}px`
      el.style.height = `${GROUP_HEADER_HEIGHT}px`
      const currentN = group.layoutMode === 'stack' ? (group.stackSize || 5) : (group.gridColumns || 5)
      const hasFilter = Array.isArray(group.visiblePages) && group.visiblePages.length > 0 && group.visiblePages.length < (group.totalPages || 1)
      const pagesPillText = group.collapsed
        ? `${t('whiteboard:group.coverShort')} · ${group.totalPages || 1}p`
        : hasFilter
          ? `${group.visiblePages.length}/${group.totalPages || 1}p`
          : `${group.totalPages || 1}p`
      el.innerHTML = `
        <div class="wb-group-title-area">
          <span class="wb-group-dot"></span>
          <span class="wb-group-title" title="${escapeHtml(group.title)}">${escapeHtml(group.title)}</span>
          <span class="wb-group-pages-pill">${escapeHtml(pagesPillText)}</span>
        </div>
        <div class="wb-group-actions">
          <div class="wb-group-layout-pills" role="group">
            <button type="button" class="wb-group-mini-btn${group.layoutMode === 'horizontal' && !group.collapsed ? ' active' : ''}" data-group-layout="horizontal" title="${escapeHtml(t('whiteboard:layout.horizontal'))}">${icon('columns', 12)}</button>
            <button type="button" class="wb-group-mini-btn${group.layoutMode === 'vertical' && !group.collapsed ? ' active' : ''}" data-group-layout="vertical" title="${escapeHtml(t('whiteboard:layout.vertical'))}">${icon('rows', 12)}</button>
            <button type="button" class="wb-group-mini-btn${group.layoutMode === 'grid' && !group.collapsed ? ' active' : ''}" data-group-layout="grid" title="${escapeHtml(t('whiteboard:layout.grid'))}">${icon('grid', 12)}</button>
            <button type="button" class="wb-group-mini-btn${group.layoutMode === 'stack' && !group.collapsed ? ' active' : ''}" data-group-layout="stack" title="${escapeHtml(t('whiteboard:layout.stack'))}">${icon('layers', 12)}</button>
            <input type="number" class="wb-group-n-input" min="2" max="20" value="${currentN}" title="${escapeHtml(t('whiteboard:drawer.pagesPerGroup'))}" aria-label="${escapeHtml(t('whiteboard:drawer.pagesPerGroup'))}" />
          </div>
          <button type="button" class="wb-group-mini-btn${hasFilter ? ' active' : ''}" data-group-action="filter" title="${escapeHtml(t('whiteboard:group.filterPages'))}">${icon('filter', 12)}</button>
          <button type="button" class="wb-group-mini-btn${group.collapsed ? ' active' : ''}" data-group-action="collapse" title="${escapeHtml(group.collapsed ? t('whiteboard:group.expandCover') : t('whiteboard:group.collapseCover'))}">${icon(group.collapsed ? 'maximize2' : 'minimize2', 12)}</button>
          <button type="button" class="wb-group-mini-btn wb-group-ai-btn" data-group-action="ai-expand" title="${escapeHtml(t('whiteboard:group.findRelatedAi'))}">${icon('sparkles', 12)}</button>
          <button type="button" class="wb-group-mini-btn" data-group-action="figures" title="${escapeHtml(t('whiteboard:group.importFigures'))}">${icon('image', 12)}</button>
          <button type="button" class="wb-group-mini-btn" data-group-action="memos" title="${escapeHtml(t('whiteboard:group.importMemos'))}">${icon('stickyNote', 12)}</button>
          <button type="button" class="wb-group-mini-btn" data-group-action="open" title="${escapeHtml(t('whiteboard:group.openViewer'))}">${icon('externalLink', 12)}</button>
          <button type="button" class="wb-group-mini-btn danger" data-group-action="delete" title="${escapeHtml(t('whiteboard:common.delete'))}">${icon('trash2', 12)}</button>
        </div>
        ${renderPortsHtml('group', group.id)}
      `

      el.querySelectorAll('[data-group-layout]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          const nInput = el.querySelector('.wb-group-n-input')
          onRelayoutGroup?.(group.id, btn.dataset.groupLayout, clampGroupCountN(nInput.value))
        })
      })
      const nInput = el.querySelector('.wb-group-n-input')
      nInput.addEventListener('pointerdown', e => e.stopPropagation())
      nInput.addEventListener('change', e => {
        e.stopPropagation()
        const nVal = clampGroupCountN(nInput.value)
        nInput.value = String(nVal)
        const targetMode = group.layoutMode === 'stack' ? 'stack' : 'grid'
        onRelayoutGroup?.(group.id, targetMode, nVal)
      })
      el.querySelectorAll('[data-group-action]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          onGroupAction?.(group.id, btn.dataset.groupAction)
        })
      })
      frag.appendChild(el)
    }
    return frag
  }

  function hydratePageTranslation(item, pageNum, bodyEl) {
    const cacheKey = `${item.docId}:${pageNum}`
    if (translationCache.has(cacheKey)) {
      const text = translationCache.get(cacheKey)
      bodyEl.innerHTML = text
        ? `<div class="wb-translation-prose">${renderMemoMarkdownHtml(text)}</div>`
        : `<div class="wb-translation-empty">${escapeHtml(t('whiteboard:page.noTranslation'))}</div>`
      return
    }
    bodyEl.innerHTML = skeletonLines(t('whiteboard:page.loadingTranslation'), ['100%', '92%', '97%', '86%', '94%', '58%'])
    Promise.resolve(onLoadPageTranslation?.(item.docId, pageNum)).then(text => {
      translationCache.set(cacheKey, text || null)
      if (!bodyEl.isConnected) return
      bodyEl.innerHTML = text
        ? `<div class="wb-translation-prose">${renderMemoMarkdownHtml(text)}</div>`
        : `<div class="wb-translation-empty">${escapeHtml(t('whiteboard:page.noTranslation'))}</div>`
    }).catch(() => {
      if (!bodyEl.isConnected) return
      bodyEl.innerHTML = `<div class="wb-translation-empty">${escapeHtml(t('whiteboard:page.noTranslation'))}</div>`
    })
  }

  function buildItemElement(item, state) {
    const el = document.createElement('div')
    const classes = ['wb-item', `wb-item-${item.type}`]
    if (selection.itemIds.has(item.id)) classes.push('is-selected')
    if (item.detached) classes.push('is-detached')
    if (item.locked) classes.push('is-locked')
    if (item.isExternalRecommendation) classes.push('is-external-rec')
    if (highlightedTargetId === item.id) classes.push('is-search-flash')
    if (item.color) classes.push(`wb-tint-${item.color}`)
    el.className = classes.join(' ')
    el.dataset.itemId = item.id
    el.dataset.itemType = item.type
    if (item.docId) el.dataset.docId = item.docId
    if (item.pageNum) el.dataset.pageNum = String(item.pageNum)
    el.style.left = `${item.x}px`
    el.style.top = `${item.y}px`
    el.style.width = `${item.w}px`
    el.style.height = `${item.h}px`
    el.style.zIndex = String(item.zIndex || 10)

    if (item.type === 'page') {
      const grpTitle = (item.groupId && state.groups?.[item.groupId]?.title) || getDocTitle?.(item.docId) || ''
      el.innerHTML = `
        <div class="wb-page-topbar" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
          <span class="wb-page-num-badge">p.${item.pageNum}</span>
          ${item.detached ? `<span class="wb-page-detached-chip" title="${escapeHtml(grpTitle)}">${escapeHtml(grpTitle.slice(0, 22))}</span>` : ''}
          <div class="wb-page-mini-actions">
            <button type="button" class="wb-mini-icon-btn" data-page-action="quicklook" title="${escapeHtml(t('whiteboard:quicklook.open'))}">${icon('eye', 12)}</button>
            <button type="button" class="wb-mini-icon-btn" data-page-action="crop" title="${escapeHtml(t('whiteboard:tools.crop'))}">${icon('crop', 12)}</button>
            <button type="button" class="wb-mini-icon-btn${item.showTranslation ? ' active' : ''}" data-page-action="translation" title="${escapeHtml(t('whiteboard:page.toggleTranslation'))}">${icon('languages', 12)}</button>
            <button type="button" class="wb-mini-icon-btn" data-page-action="open" title="${escapeHtml(t('whiteboard:page.openInViewer'))}">${icon('externalLink', 12)}</button>
            ${item.groupId ? `<button type="button" class="wb-mini-icon-btn${item.detached ? ' active' : ''}" data-page-action="detach" title="${escapeHtml(item.detached ? t('whiteboard:page.reattach') : t('whiteboard:page.detach'))}">${icon(item.detached ? 'link2' : 'unlink', 12)}</button>` : ''}
          </div>
        </div>
        <div class="wb-page-surface">
          <canvas class="wb-page-canvas${item.showTranslation ? ' hidden' : ''}"></canvas>
          <div class="wb-page-placeholder${item.showTranslation ? ' hidden' : ''}">p.${item.pageNum}</div>
          <div class="wb-page-translation-overlay${item.showTranslation ? '' : ' hidden'}"></div>
        </div>
        ${renderAnchoredStrokesSvg(item, state, item.pageNum)}
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      if (item.showTranslation) {
        hydratePageTranslation(item, item.pageNum, el.querySelector('.wb-page-translation-overlay'))
      }
      el.addEventListener('dblclick', e => {
        if (e.target.closest('button')) return
        onOpenDocumentPage?.(item.docId, item.pageNum)
      })
      el.querySelectorAll('[data-page-action]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          const action = btn.dataset.pageAction
          if (action === 'open') onOpenDocumentPage?.(item.docId, item.pageNum)
          else if (action === 'quicklook') onOpenQuickLook?.(item.docId, item.pageNum)
          else if (action === 'crop') onStartCropTool?.()
          else if (action === 'translation') {
            item.showTranslation = !item.showTranslation
            btn.classList.toggle('active', item.showTranslation)
            const canvasEl = el.querySelector('.wb-page-canvas')
            const phEl = el.querySelector('.wb-page-placeholder')
            const overlayEl = el.querySelector('.wb-page-translation-overlay')
            canvasEl?.classList.toggle('hidden', item.showTranslation)
            phEl?.classList.toggle('hidden', item.showTranslation)
            overlayEl?.classList.toggle('hidden', !item.showTranslation)
            if (item.showTranslation && overlayEl) hydratePageTranslation(item, item.pageNum, overlayEl)
            else renderVisiblePdfPages()
            onMutate?.({ recordHistory: false })
          } else if (action === 'detach') {
            item.detached = !item.detached
            renderItems()
            onMutate?.({ recordHistory: true })
          }
        })
      })
    } else if (item.type === 'stack') {
      const pages = Array.isArray(item.pages) && item.pages.length ? item.pages : [1]
      const activeIdx = Math.max(0, Math.min(pages.length - 1, item.activeIndex || 0))
      const currentPage = pages[activeIdx]
      const rangeText = pages.length > 1 ? `p.${pages[0]}–${pages[pages.length - 1]}` : `p.${pages[0]}`
      el.innerHTML = `
        <div class="wb-stack-backdrop wb-stack-layer-2" aria-hidden="true"></div>
        <div class="wb-stack-backdrop wb-stack-layer-1" aria-hidden="true"></div>
        <div class="wb-stack-card-inner">
          <div class="wb-page-topbar" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
            <span class="wb-page-num-badge">${escapeHtml(rangeText)}</span>
            <div class="wb-page-mini-actions">
              <button type="button" class="wb-mini-icon-btn" data-stack-action="quicklook" title="${escapeHtml(t('whiteboard:quicklook.open'))}">${icon('eye', 12)}</button>
              <button type="button" class="wb-mini-icon-btn" data-stack-action="crop" title="${escapeHtml(t('whiteboard:tools.crop'))}">${icon('crop', 12)}</button>
              <button type="button" class="wb-mini-icon-btn${item.showTranslation ? ' active' : ''}" data-stack-action="translation" title="${escapeHtml(t('whiteboard:page.toggleTranslation'))}">${icon('languages', 12)}</button>
              <button type="button" class="wb-mini-icon-btn" data-stack-action="pop" title="${escapeHtml(t('whiteboard:stack.popOut'))}">${icon('externalLink', 12)}</button>
              <button type="button" class="wb-mini-icon-btn" data-stack-action="expand" title="${escapeHtml(t('whiteboard:stack.expandAll'))}">${icon('expand', 12)}</button>
            </div>
          </div>
          <div class="wb-page-surface">
            <canvas class="wb-page-canvas${item.showTranslation ? ' hidden' : ''}"></canvas>
            <div class="wb-page-placeholder${item.showTranslation ? ' hidden' : ''}">p.${currentPage}</div>
            <div class="wb-page-translation-overlay${item.showTranslation ? '' : ' hidden'}"></div>
          </div>
          <div class="wb-stack-footer">
            <button type="button" class="wb-stack-nav-btn" data-stack-nav="-1" ${activeIdx <= 0 ? 'disabled' : ''} aria-label="${escapeHtml(t('whiteboard:stack.prevPage'))}">${icon('chevronLeft', 13)}</button>
            <span class="wb-stack-indicator">p.${currentPage} <em>(${activeIdx + 1}/${pages.length})</em></span>
            <button type="button" class="wb-stack-nav-btn" data-stack-nav="1" ${activeIdx >= pages.length - 1 ? 'disabled' : ''} aria-label="${escapeHtml(t('whiteboard:stack.nextPage'))}">${icon('chevronRight', 13)}</button>
          </div>
          ${renderAnchoredStrokesSvg(item, state, currentPage)}
        </div>
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      if (item.showTranslation) {
        hydratePageTranslation(item, currentPage, el.querySelector('.wb-page-translation-overlay'))
      }
      el.addEventListener('dblclick', e => {
        if (e.target.closest('button')) return
        onOpenDocumentPage?.(item.docId, currentPage)
      })
      el.querySelectorAll('[data-stack-nav]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          const delta = Number(btn.dataset.stackNav) || 0
          const nextIdx = Math.max(0, Math.min(pages.length - 1, activeIdx + delta))
          if (nextIdx === activeIdx) return
          item.activeIndex = nextIdx
          renderItems()
          renderVisiblePdfPages()
          onMutate?.({ recordHistory: false })
        })
      })
      el.querySelectorAll('[data-stack-action]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          const act = btn.dataset.stackAction
          if (act === 'quicklook') {
            onOpenQuickLook?.(item.docId, currentPage)
          } else if (act === 'crop') {
            onStartCropTool?.()
          } else if (act === 'translation') {
            item.showTranslation = !item.showTranslation
            btn.classList.toggle('active', item.showTranslation)
            const canvasEl = el.querySelector('.wb-page-canvas')
            const phEl = el.querySelector('.wb-page-placeholder')
            const overlayEl = el.querySelector('.wb-page-translation-overlay')
            canvasEl?.classList.toggle('hidden', item.showTranslation)
            phEl?.classList.toggle('hidden', item.showTranslation)
            overlayEl?.classList.toggle('hidden', !item.showTranslation)
            if (item.showTranslation && overlayEl) hydratePageTranslation(item, currentPage, overlayEl)
            else renderVisiblePdfPages()
            onMutate?.({ recordHistory: false })
          } else if (act === 'pop') {
            onPopStackPage?.(item.id, activeIdx)
          } else if (act === 'expand') {
            onExpandStack?.(item.id)
          }
        })
      })
    } else if (item.type === 'sticky') {
      el.innerHTML = `
        <div class="wb-sticky-grip" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
          <span class="wb-sticky-label">${item.sourcePage ? `p.${item.sourcePage}` : t('whiteboard:tools.sticky')}</span>
        </div>
        <textarea class="wb-sticky-textarea" placeholder="${escapeHtml(t('whiteboard:sticky.placeholder'))}">${escapeHtml(item.text || '')}</textarea>
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      const ta = el.querySelector('.wb-sticky-textarea')
      ta.addEventListener('pointerdown', e => e.stopPropagation())
      ta.addEventListener('input', () => {
        item.text = ta.value
        onMutate?.({ recordHistory: false })
      })
      ta.addEventListener('blur', () => onMutate?.({ recordHistory: true }))
    } else if (item.type === 'markdown') {
      const isEditing = item.mode === 'edit'
      const tags = Array.isArray(item.tags) ? item.tags : []
      const safeExternalUrl = typeof item.externalUrl === 'string' && /^https?:\/\//i.test(item.externalUrl) ? item.externalUrl : ''
      const isArxivUrl = /arxiv\.org/i.test(safeExternalUrl)
      const externalBadgeLabel = item.isExternalRecommendation
        ? (item.externalVerified && isArxivUrl ? 'arXiv' : t('whiteboard:autoBuild.externalBadge'))
        : ''
      el.innerHTML = `
        <div class="wb-md-card-header" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
          <span class="wb-md-card-icon">${icon(item.isExternalRecommendation ? 'bookOpen' : 'fileCode', 13)}</span>
          ${externalBadgeLabel ? `<span class="wb-md-ext-badge${item.externalVerified ? ' is-verified' : ''}">${escapeHtml(externalBadgeLabel)}</span>` : ''}
          <input type="text" class="wb-md-card-title" value="${escapeHtml(item.title || '')}" placeholder="${escapeHtml(t('whiteboard:markdown.titlePlaceholder'))}" />
          <div class="wb-md-card-actions">
            ${safeExternalUrl ? `<button type="button" class="wb-mini-icon-btn wb-md-ext-open-btn" data-md-action="open-external" title="${escapeHtml(t('whiteboard:autoBuild.openExternalLink'))}">${icon('externalLink', 12)}</button>` : ''}
            <button type="button" class="wb-mini-icon-btn${isEditing ? ' active' : ''}" data-md-action="toggle-edit" title="${escapeHtml(isEditing ? t('whiteboard:markdown.modePreview') : t('whiteboard:markdown.modeEdit'))}">${icon(isEditing ? 'eye' : 'edit3', 12)}</button>
            <button type="button" class="wb-mini-icon-btn" data-md-action="expand" title="${escapeHtml(t('whiteboard:markdown.openFullEditor'))}">${icon('maximize2', 12)}</button>
            <button type="button" class="wb-mini-icon-btn" data-md-action="download" title="${escapeHtml(t('whiteboard:markdown.downloadMd'))}">${icon('download', 12)}</button>
          </div>
        </div>
        <div class="wb-md-card-body">
          ${isEditing
            ? `<textarea class="wb-md-card-textarea" placeholder="${escapeHtml(t('whiteboard:markdown.contentPlaceholder'))}">${escapeHtml(item.content || '')}</textarea>`
            : `<div class="wb-md-card-rendered">${renderWhiteboardMarkdownHtml(item.content || '', { docTitleResolver: getDocTitle }) || `<p class="wb-md-preview-empty">${escapeHtml(t('whiteboard:markdown.clickToEdit'))}</p>`}</div>`}
        </div>
        ${tags.length ? `<div class="wb-md-card-tags">${tags.map(tag => `<span class="wb-md-tag">#${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      const titleInput = el.querySelector('.wb-md-card-title')
      titleInput.addEventListener('pointerdown', e => e.stopPropagation())
      titleInput.addEventListener('input', () => {
        item.title = titleInput.value
        onMutate?.({ recordHistory: false })
      })
      titleInput.addEventListener('blur', () => onMutate?.({ recordHistory: true }))

      const inlineTa = el.querySelector('.wb-md-card-textarea')
      if (inlineTa) {
        inlineTa.addEventListener('pointerdown', e => e.stopPropagation())
        inlineTa.addEventListener('input', () => {
          item.content = inlineTa.value
          onMutate?.({ recordHistory: false })
        })
        inlineTa.addEventListener('blur', () => onMutate?.({ recordHistory: true }))
      }
      const renderedEl = el.querySelector('.wb-md-card-rendered')
      if (renderedEl) {
        renderedEl.querySelectorAll('a[href]').forEach(a => {
          const href = a.getAttribute('href') || ''
          if (/^https?:\/\//i.test(href)) {
            a.setAttribute('target', '_blank')
            a.setAttribute('rel', 'noopener noreferrer')
          }
        })
        renderedEl.addEventListener('pointerdown', e => {
          if (e.target.closest('a[href], .wb-md-ref-chip')) {
            e.stopPropagation()
          }
        })
        renderedEl.addEventListener('click', e => {
          if (e.target.closest('a[href]')) {
            e.stopPropagation()
            return
          }
          const chip = e.target.closest('.wb-md-ref-chip')
          if (chip) {
            e.stopPropagation()
            onJumpToRef?.(chip.dataset.refDocId, chip.dataset.refPage ? Number(chip.dataset.refPage) : null)
          }
        })
        renderedEl.addEventListener('dblclick', e => {
          if (e.target.closest('.wb-md-ref-chip, a[href]')) return
          e.stopPropagation()
          onOpenMarkdownModal?.(item.id)
        })
      }
      el.querySelectorAll('[data-md-action]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          const act = btn.dataset.mdAction
          if (act === 'open-external' && safeExternalUrl) {
            window.open(safeExternalUrl, '_blank', 'noopener,noreferrer')
          } else if (act === 'toggle-edit') {
            item.mode = item.mode === 'edit' ? 'preview' : 'edit'
            renderItems()
            if (item.mode === 'edit') {
              itemsLayer.querySelector(`[data-item-id="${CSS.escape(item.id)}"] .wb-md-card-textarea`)?.focus()
            }
          } else if (act === 'expand') {
            onOpenMarkdownModal?.(item.id)
          } else if (act === 'download') {
            onDownloadMarkdownNote?.(item)
          }
        })
      })
    } else if (item.type === 'figure') {
      const imgUrl = `/api/library/${encodeURIComponent(item.docId)}/figure-image/${encodeURIComponent(item.figureIndex)}`
      el.innerHTML = `
        <div class="wb-figure-header" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
          <span class="wb-figure-badge">${escapeHtml(item.label || `Figure · p.${item.pageNum || '?'}`)}</span>
          <button type="button" class="wb-mini-icon-btn" data-fig-open="1" title="${escapeHtml(t('whiteboard:page.openInViewer'))}">${icon('externalLink', 12)}</button>
        </div>
        <div class="wb-figure-body">
          <img class="wb-figure-img" src="${imgUrl}" alt="${escapeHtml(item.caption || item.label || 'Figure')}" draggable="false" onerror="this.style.display='none'" />
        </div>
        ${item.caption ? `<div class="wb-figure-caption" title="${escapeHtml(item.caption)}">${escapeHtml(item.caption)}</div>` : ''}
        ${renderAnchoredStrokesSvg(item, state)}
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      el.querySelector('[data-fig-open]')?.addEventListener('pointerdown', e => e.stopPropagation())
      el.querySelector('[data-fig-open]')?.addEventListener('click', e => {
        e.stopPropagation()
        onOpenDocumentPage?.(item.docId, item.pageNum || 1)
      })
    } else if (item.type === 'snippet') {
      el.innerHTML = `
        <div class="wb-figure-header" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
          <span class="wb-snippet-icon">${icon('crop', 12)}</span>
          <input type="text" class="wb-snippet-label-input" value="${escapeHtml(item.label || `Snippet · p.${item.pageNum || 1}`)}" />
          <div class="wb-page-mini-actions">
            <button type="button" class="wb-mini-icon-btn" data-snp-action="quicklook" title="${escapeHtml(t('whiteboard:quicklook.open'))}">${icon('eye', 12)}</button>
            <button type="button" class="wb-mini-icon-btn" data-snp-action="open" title="${escapeHtml(t('whiteboard:page.openInViewer'))}">${icon('externalLink', 12)}</button>
          </div>
        </div>
        <div class="wb-snippet-body">
          <canvas class="wb-snippet-canvas"></canvas>
          <div class="wb-page-placeholder">p.${item.pageNum || 1}</div>
        </div>
        <input type="text" class="wb-snippet-caption-input" value="${escapeHtml(item.caption || '')}" placeholder="${escapeHtml(t('whiteboard:snippet.captionPlaceholder'))}" />
        ${renderAnchoredStrokesSvg(item, state)}
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      const lblIn = el.querySelector('.wb-snippet-label-input')
      lblIn.addEventListener('pointerdown', e => e.stopPropagation())
      lblIn.addEventListener('input', () => { item.label = lblIn.value; onMutate?.({ recordHistory: false }) })
      lblIn.addEventListener('blur', () => onMutate?.({ recordHistory: true }))

      const capIn = el.querySelector('.wb-snippet-caption-input')
      capIn.addEventListener('pointerdown', e => e.stopPropagation())
      capIn.addEventListener('input', () => { item.caption = capIn.value; onMutate?.({ recordHistory: false }) })
      capIn.addEventListener('blur', () => onMutate?.({ recordHistory: true }))

      el.querySelectorAll('[data-snp-action]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          if (btn.dataset.snpAction === 'quicklook') onOpenQuickLook?.(item.docId, item.pageNum || 1)
          else onOpenDocumentPage?.(item.docId, item.pageNum || 1)
        })
      })
    } else if (item.type === 'image') {
      el.innerHTML = `
        <div class="wb-figure-header" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
          <span class="wb-snippet-icon">${icon('image', 12)}</span>
          <input type="text" class="wb-snippet-label-input" value="${escapeHtml(item.title || t('whiteboard:image.defaultTitle'))}" />
        </div>
        <div class="wb-figure-body">
          <img class="wb-image-el" src="${escapeHtml(item.imageDataUrl || '')}" alt="${escapeHtml(item.title || 'Image')}" draggable="false" />
        </div>
        ${renderAnchoredStrokesSvg(item, state)}
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      const titleIn = el.querySelector('.wb-snippet-label-input')
      titleIn.addEventListener('pointerdown', e => e.stopPropagation())
      titleIn.addEventListener('input', () => { item.title = titleIn.value; onMutate?.({ recordHistory: false }) })
      titleIn.addEventListener('blur', () => onMutate?.({ recordHistory: true }))
    } else if (item.type === 'matrix') {
      const cols = Array.isArray(item.columns) && item.columns.length > 0 ? item.columns : ['Paper', 'Method', 'Dataset', 'Metric']
      const rows = Array.isArray(item.rows) ? item.rows : []
      const paperChoices = getAvailablePapers?.() || []
      el.innerHTML = `
        <div class="wb-matrix-header" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}">
          <span class="wb-md-card-icon">${icon('table2', 13)}</span>
          <input type="text" class="wb-md-card-title" value="${escapeHtml(item.title || t('whiteboard:matrix.defaultTitle'))}" placeholder="${escapeHtml(t('whiteboard:matrix.titlePlaceholder'))}" />
          <div class="wb-matrix-header-actions">
            <button type="button" class="wb-matrix-pill-btn" data-mtx-action="add-row" title="${escapeHtml(t('whiteboard:matrix.addRow'))}">${icon('plus', 11)}<span>${escapeHtml(t('whiteboard:matrix.rowShort'))}</span></button>
            <button type="button" class="wb-matrix-pill-btn" data-mtx-action="add-col" title="${escapeHtml(t('whiteboard:matrix.addCol'))}">${icon('plus', 11)}<span>${escapeHtml(t('whiteboard:matrix.colShort'))}</span></button>
          </div>
        </div>
        <div class="wb-matrix-body">
          <table class="wb-matrix-table">
            <thead>
              <tr>
                ${cols.map((col, ci) => `
                  <th>
                    <div class="wb-matrix-th-inner">
                      <input type="text" class="wb-matrix-col-input" data-col-idx="${ci}" value="${escapeHtml(col)}" />
                      ${cols.length > 1 ? `<button type="button" class="wb-matrix-del-btn" data-del-col="${ci}" title="${escapeHtml(t('whiteboard:matrix.removeCol'))}">×</button>` : ''}
                    </div>
                  </th>
                `).join('')}
                <th class="wb-matrix-row-ctrl-th"></th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((row, ri) => `
                <tr>
                  ${cols.map((_, ci) => `
                    <td>
                      <div class="wb-matrix-cell-wrap">
                        <textarea class="wb-matrix-cell-input" data-row-idx="${ri}" data-col-idx="${ci}" rows="2" placeholder="...">${escapeHtml(row?.[ci] ?? '')}</textarea>
                        ${ci === 0 && paperChoices.length > 0 ? `
                          <select class="wb-matrix-paper-pick" data-pick-row="${ri}" title="${escapeHtml(t('whiteboard:matrix.pickPaper'))}" aria-label="${escapeHtml(t('whiteboard:matrix.pickPaper'))}">
                            <option value="">+</option>
                            ${paperChoices.map(p => `<option value="${escapeHtml(p.title)}">${escapeHtml(p.title.slice(0, 42))}</option>`).join('')}
                          </select>
                        ` : ''}
                      </div>
                    </td>
                  `).join('')}
                  <td class="wb-matrix-row-ctrl-td">
                    ${rows.length > 1 ? `<button type="button" class="wb-matrix-del-btn" data-del-row="${ri}" title="${escapeHtml(t('whiteboard:matrix.removeRow'))}">×</button>` : ''}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      const titleInput = el.querySelector('.wb-md-card-title')
      titleInput.addEventListener('pointerdown', e => e.stopPropagation())
      titleInput.addEventListener('input', () => { item.title = titleInput.value; onMutate?.({ recordHistory: false }) })
      titleInput.addEventListener('blur', () => onMutate?.({ recordHistory: true }))

      el.querySelectorAll('.wb-matrix-col-input').forEach(inp => {
        inp.addEventListener('pointerdown', e => e.stopPropagation())
        inp.addEventListener('input', () => {
          item.columns[Number(inp.dataset.colIdx)] = inp.value
          onMutate?.({ recordHistory: false })
        })
        inp.addEventListener('blur', () => onMutate?.({ recordHistory: true }))
      })
      el.querySelectorAll('.wb-matrix-cell-input').forEach(ta => {
        ta.addEventListener('pointerdown', e => e.stopPropagation())
        ta.addEventListener('input', () => {
          const ri = Number(ta.dataset.rowIdx)
          const ci = Number(ta.dataset.colIdx)
          if (!Array.isArray(item.rows[ri])) item.rows[ri] = cols.map(() => '')
          item.rows[ri][ci] = ta.value
          onMutate?.({ recordHistory: false })
        })
        ta.addEventListener('blur', () => onMutate?.({ recordHistory: true }))
      })
      el.querySelectorAll('.wb-matrix-paper-pick').forEach(sel => {
        sel.addEventListener('pointerdown', e => e.stopPropagation())
        sel.addEventListener('change', () => {
          const val = sel.value
          if (!val) return
          const ri = Number(sel.dataset.pickRow)
          if (!Array.isArray(item.rows[ri])) item.rows[ri] = cols.map(() => '')
          item.rows[ri][0] = val
          sel.value = ''
          renderItems()
          onMutate?.({ recordHistory: true })
        })
      })
      el.querySelectorAll('[data-mtx-action]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          if (btn.dataset.mtxAction === 'add-row') {
            item.rows.push(item.columns.map(() => ''))
            item.h = Math.max(item.h, 90 + item.rows.length * 52)
          } else if (btn.dataset.mtxAction === 'add-col') {
            item.columns.push(`${t('whiteboard:matrix.colShort')} ${item.columns.length + 1}`)
            item.rows.forEach(r => r.push(''))
            item.w = Math.min(1100, Math.max(item.w, item.columns.length * 136))
          }
          renderItems()
          onMutate?.({ recordHistory: true })
        })
      })
      el.querySelectorAll('[data-del-col]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          const ci = Number(btn.dataset.delCol)
          if (item.columns.length <= 1) return
          item.columns.splice(ci, 1)
          item.rows.forEach(r => r.splice(ci, 1))
          renderItems()
          onMutate?.({ recordHistory: true })
        })
      })
      el.querySelectorAll('[data-del-row]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.stopPropagation())
        btn.addEventListener('click', e => {
          e.stopPropagation()
          const ri = Number(btn.dataset.delRow)
          if (item.rows.length <= 1) return
          item.rows.splice(ri, 1)
          renderItems()
          onMutate?.({ recordHistory: true })
        })
      })
    } else if (item.type === 'text') {
      el.innerHTML = `
        <div class="wb-text-handle" data-drag-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
        <textarea class="wb-text-input" style="font-size:${Number(item.fontSize) || 18}px;color:${escapeHtml(item.color || 'var(--text-primary)')}" placeholder="${escapeHtml(t('whiteboard:text.placeholder'))}">${escapeHtml(item.text || '')}</textarea>
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      const ta = el.querySelector('.wb-text-input')
      ta.addEventListener('pointerdown', e => e.stopPropagation())
      ta.addEventListener('input', () => {
        item.text = ta.value
        onMutate?.({ recordHistory: false })
      })
      ta.addEventListener('blur', () => onMutate?.({ recordHistory: true }))
    } else if (item.type === 'shape') {
      const strokeC = escapeHtml(item.strokeColor || 'var(--control-accent)')
      const fillC = escapeHtml(item.fillColor || 'color-mix(in srgb, var(--control-accent) 10%, transparent)')
      const sw = Number(item.strokeWidth) || 2
      const kind = item.shape || 'rect'
      let bodyHtml = ''
      if (kind === 'diamond') {
        bodyHtml = `
          <div class="wb-shape-body wb-shape-svg-wrap">
            <svg class="wb-shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <polygon points="50,3 97,50 50,97 3,50" fill="${fillC}" stroke="${strokeC}" stroke-width="${sw}" vector-effect="non-scaling-stroke"></polygon>
            </svg>
            <input type="text" class="wb-shape-label-input" value="${escapeHtml(item.label || '')}" placeholder="${escapeHtml(t('whiteboard:shape.labelPlaceholder'))}" />
          </div>
        `
      } else if (kind === 'callout') {
        bodyHtml = `
          <div class="wb-shape-body wb-shape-svg-wrap wb-shape-callout-wrap">
            <svg class="wb-shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path d="M 8,4 H 92 Q 96,4 96,10 V 72 Q 96,78 92,78 H 38 L 16,96 L 22,78 H 8 Q 4,78 4,72 V 10 Q 4,4 8,4 Z" fill="${fillC}" stroke="${strokeC}" stroke-width="${sw}" vector-effect="non-scaling-stroke"></path>
            </svg>
            <input type="text" class="wb-shape-label-input" value="${escapeHtml(item.label || '')}" placeholder="${escapeHtml(t('whiteboard:shape.labelPlaceholder'))}" />
          </div>
        `
      } else if (kind === 'arrow') {
        bodyHtml = `
          <div class="wb-shape-body wb-shape-svg-wrap wb-shape-arrow-wrap">
            <svg class="wb-shape-svg" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
              <line x1="2" y1="20" x2="88" y2="20" stroke="${strokeC}" stroke-width="${Math.max(2.5, sw)}" vector-effect="non-scaling-stroke"></line>
              <polygon points="98,20 84,11 84,29" fill="${strokeC}"></polygon>
            </svg>
            <input type="text" class="wb-shape-label-input wb-shape-arrow-label" value="${escapeHtml(item.label || '')}" placeholder="${escapeHtml(t('whiteboard:shape.labelPlaceholder'))}" />
          </div>
        `
      } else if (kind === 'divider') {
        bodyHtml = `
          <div class="wb-shape-body wb-shape-divider-wrap">
            <span class="wb-shape-divider-line" style="border-color:${strokeC}"></span>
            <input type="text" class="wb-shape-label-input wb-shape-divider-label" value="${escapeHtml(item.label || '')}" placeholder="${escapeHtml(t('whiteboard:shape.dividerPlaceholder'))}" />
            <span class="wb-shape-divider-line" style="border-color:${strokeC}"></span>
          </div>
        `
      } else {
        const shapeClass = kind === 'ellipse' ? 'wb-shape-ellipse' : 'wb-shape-rect'
        bodyHtml = `
          <div class="wb-shape-body ${shapeClass}" style="border-color:${strokeC};background:${fillC};border-width:${sw}px;">
            <input type="text" class="wb-shape-label-input" value="${escapeHtml(item.label || '')}" placeholder="${escapeHtml(t('whiteboard:shape.labelPlaceholder'))}" />
          </div>
        `
      }
      el.innerHTML = `
        ${bodyHtml}
        ${renderPortsHtml('item', item.id)}
        <div class="wb-resize-handle" data-resize-kind="item" data-item-id="${escapeHtml(item.id)}"></div>
      `
      const labelInput = el.querySelector('.wb-shape-label-input')
      labelInput.addEventListener('pointerdown', e => e.stopPropagation())
      labelInput.addEventListener('input', () => {
        item.label = labelInput.value
        onMutate?.({ recordHistory: false })
      })
      labelInput.addEventListener('blur', () => onMutate?.({ recordHistory: true }))
    }

    if (item.locked) {
      const lockBadge = document.createElement('span')
      lockBadge.className = 'wb-lock-badge'
      lockBadge.title = t('whiteboard:selection.locked')
      lockBadge.innerHTML = icon('lock', 11)
      el.appendChild(lockBadge)
    }

    return el
  }

  function renderItems() {
    const state = getState()
    itemsLayer.replaceChildren()
    itemsLayer.appendChild(renderGroupHeaders(state))

    const frag = document.createDocumentFragment()
    const items = Object.values(state.items || {}).sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0))
    for (const item of items) {
      frag.appendChild(buildItemElement(item, state))
    }
    itemsLayer.appendChild(frag)

    const isEmpty = Object.keys(state.items || {}).length === 0 &&
      Object.keys(state.frames || {}).length === 0 &&
      (state.strokes || []).length === 0
    emptyHintEl.classList.toggle('hidden', !isEmpty)
    renderVisiblePdfPages()
    scheduleMinimapDraw()
  }

  /** Redraws one card, leaving the others (and a cursor in them) alone. */
  function refreshItem(item) {
    const state = getState()
    if (state.items[item.id] !== item) return
    itemsLayer.querySelector(`.wb-item[data-item-id="${CSS.escape(item.id)}"]`)?.replaceWith(buildItemElement(item, state))
  }

  function renderConnectors() {
    const state = getState()
    connectorsGroup.replaceChildren()
    suggestedLinksGroup.replaceChildren()

    // 1. Research Graph Suggested Links (dashed preview connectors)
    const suggested = getSuggestedLinks?.() || []
    if (suggested.length > 0) {
      const groupByDoc = new Map()
      for (const grp of Object.values(state.groups || {})) {
        if (grp.docId && !groupByDoc.has(grp.docId)) groupByDoc.set(grp.docId, grp.id)
      }
      // Group suggestions by unordered paper-group pair so multiple links between the same pair never overlap
      const pairTotals = new Map()
      const pairIndex = new Map()
      const resolvedLinks = []
      for (const link of suggested) {
        const fromGroupId = groupByDoc.get(link.from_doc_id)
        const toGroupId = groupByDoc.get(link.to_doc_id)
        if (!fromGroupId || !toGroupId || fromGroupId === toGroupId) continue
        const pairKey = [fromGroupId, toGroupId].sort().join('::')
        pairTotals.set(pairKey, (pairTotals.get(pairKey) || 0) + 1)
        resolvedLinks.push({ link, fromGroupId, toGroupId, pairKey })
      }
      for (const { link, fromGroupId, toGroupId, pairKey } of resolvedLinks) {
        const geom = buildConnectorGeometry(state, {
          from: { targetType: 'group', targetId: fromGroupId, anchor: 'auto' },
          to: { targetType: 'group', targetId: toGroupId, anchor: 'auto' },
          style: 'curved',
        })
        if (!geom) continue
        const total = pairTotals.get(pairKey) || 1
        const idx = pairIndex.get(pairKey) || 0
        pairIndex.set(pairKey, idx + 1)
        const ySpread = (idx - (total - 1) / 2) * 38

        const g = document.createElementNS(SVG_NS, 'g')
        g.setAttribute('class', 'wb-suggested-link')
        const path = document.createElementNS(SVG_NS, 'path')
        path.setAttribute('d', geom.path)
        path.setAttribute('class', 'wb-suggested-link-path')
        path.setAttribute('marker-end', 'url(#wb-arrow-end)')
        g.appendChild(path)

        const fo = document.createElementNS(SVG_NS, 'foreignObject')
        fo.setAttribute('x', String(geom.labelX - 96))
        fo.setAttribute('y', String(geom.labelY - 15 + ySpread))
        fo.setAttribute('width', '192')
        fo.setAttribute('height', '32')
        fo.innerHTML = `
          <div xmlns="http://www.w3.org/1999/xhtml" class="wb-suggested-pill" title="${escapeHtml(link.reason || '')}">
            <span class="wb-suggested-pill-text">${escapeHtml(link.label || link.relation_type)}</span>
            <button type="button" class="wb-suggested-accept-btn" title="${escapeHtml(t('whiteboard:graphLinks.accept'))}">+</button>
            <button type="button" class="wb-suggested-dismiss-btn" title="${escapeHtml(t('whiteboard:graphLinks.dismiss'))}">×</button>
          </div>
        `
        fo.querySelector('.wb-suggested-pill')?.addEventListener('pointerdown', e => e.stopPropagation())
        fo.querySelector('.wb-suggested-accept-btn')?.addEventListener('pointerdown', e => e.stopPropagation())
        fo.querySelector('.wb-suggested-dismiss-btn')?.addEventListener('pointerdown', e => e.stopPropagation())
        fo.querySelector('.wb-suggested-accept-btn')?.addEventListener('click', e => {
          e.stopPropagation()
          onAcceptSuggestedLink?.(link, fromGroupId, toGroupId)
        })
        fo.querySelector('.wb-suggested-dismiss-btn')?.addEventListener('click', e => {
          e.stopPropagation()
          onDismissSuggestedLink?.(link.id)
        })
        g.appendChild(fo)
        suggestedLinksGroup.appendChild(g)
      }
    }

    // 2. Confirmed Connectors
    for (const conn of Object.values(state.connectors || {})) {
      const geom = buildConnectorGeometry(state, conn)
      if (!geom) continue
      const selected = selection.connectorId === conn.id
      const strokeColor = !conn.color || conn.color === 'accent' ? 'var(--control-accent)' : conn.color

      const hit = document.createElementNS(SVG_NS, 'path')
      hit.setAttribute('d', geom.path)
      hit.setAttribute('class', 'wb-connector-hit' + (selected ? ' is-selected' : ''))
      hit.dataset.connectorId = conn.id

      const path = document.createElementNS(SVG_NS, 'path')
      path.setAttribute('d', geom.path)
      path.setAttribute('class', 'wb-connector-path' + (selected ? ' is-selected' : ''))
      path.setAttribute('stroke', strokeColor)
      if (conn.strokeStyle === 'dashed') path.setAttribute('stroke-dasharray', '7 5')
      if (conn.arrow !== 'none') path.setAttribute('marker-end', 'url(#wb-arrow-end)')
      if (conn.arrow === 'both') path.setAttribute('marker-start', 'url(#wb-arrow-start)')
      path.dataset.connectorId = conn.id

      connectorsGroup.appendChild(hit)
      connectorsGroup.appendChild(path)

      const relLabels = {
        related: t('whiteboard:relations.related'),
        cites: t('whiteboard:relations.cites'),
        extends: t('whiteboard:relations.extends'),
        compares: t('whiteboard:relations.compares'),
        contradicts: t('whiteboard:relations.contradicts'),
        supports: t('whiteboard:relations.supports'),
      }
      const labelText = (conn.label || '').trim() || (conn.relationType && conn.relationType !== 'related' ? (relLabels[conn.relationType] || conn.relationType) : '')
      const hasDescription = Boolean((conn.description || '').trim())
      if (labelText || hasDescription || selected) {
        const fo = document.createElementNS(SVG_NS, 'foreignObject')
        fo.setAttribute('x', String(geom.labelX - 104))
        fo.setAttribute('y', String(geom.labelY - 15))
        fo.setAttribute('width', '208')
        fo.setAttribute('height', '30')
        const descDot = hasDescription ? '<span class="wb-connector-desc-dot" aria-hidden="true"></span>' : ''
        const titleAttr = hasDescription ? ` title="${escapeHtml(conn.description)}"` : ''
        fo.innerHTML = `<div xmlns="http://www.w3.org/1999/xhtml" class="wb-connector-label-wrap"><span class="wb-connector-label${selected ? ' is-selected' : ''}${hasDescription ? ' has-description' : ''}" data-connector-id="${escapeHtml(conn.id)}"${titleAttr}>${descDot}<span class="wb-connector-label-text">${escapeHtml(labelText || t('whiteboard:connector.addLabel'))}</span></span></div>`
        const labelEl = fo.querySelector('.wb-connector-label')
        labelEl.addEventListener('pointerdown', e => {
          e.stopPropagation()
          focusStageForShortcuts(e.target)
          selectConnector(conn.id)
        })
        labelEl.addEventListener('dblclick', e => {
          e.stopPropagation()
          openInlineConnectorLabelEdit(conn, fo)
        })
        connectorsGroup.appendChild(fo)
      }
    }
  }

  function openInlineConnectorLabelEdit(conn, fo) {
    fo.innerHTML = `<div xmlns="http://www.w3.org/1999/xhtml" class="wb-connector-label-wrap"><input type="text" class="wb-connector-label-input" value="${escapeHtml(conn.label || '')}" placeholder="${escapeHtml(t('whiteboard:connector.labelPlaceholder'))}" /></div>`
    const input = fo.querySelector('input')
    input.focus()
    input.select()
    let done = false
    const finish = save => {
      if (done) return
      done = true
      const label = input.value.trim()
      const changed = save && label !== (conn.label || '')
      if (changed) conn.label = label
      renderConnectors()
      if (changed) onMutate?.({ recordHistory: true })
    }
    input.addEventListener('pointerdown', e => e.stopPropagation())
    input.addEventListener('blur', () => finish(true))
    input.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Enter') finish(true)
      if (e.key === 'Escape') finish(false)
    })
  }

  function renderWorldInk() {
    const state = getState()
    inkStrokesGroup.replaceChildren()
    for (const stroke of state.strokes || []) {
      if (stroke.anchorItemId) continue
      const d = pointsToSmoothSvgPath(stroke.points)
      if (!d) continue
      const path = document.createElementNS(SVG_NS, 'path')
      path.setAttribute('d', d)
      path.setAttribute('fill', 'none')
      path.setAttribute('stroke', stroke.color || '#ef4444')
      path.setAttribute('stroke-width', String(stroke.width || (stroke.tool === 'highlighter' ? 16 : 3)))
      path.setAttribute('stroke-opacity', String(stroke.opacity ?? (stroke.tool === 'highlighter' ? 0.36 : 1)))
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('stroke-linejoin', 'round')
      inkStrokesGroup.appendChild(path)
    }
  }

  function renderAll() {
    applyViewportTransform()
    renderFrames()
    renderItems()
    renderConnectors()
    renderWorldInk()
    renderVisiblePdfPages()
    scheduleMinimapDraw()
  }

  // ── Live Minimap ──────────────────────────────────────────────────────────

  function scheduleMinimapDraw() {
    if (minimapCollapsed || minimapFrame !== null) return
    minimapFrame = requestAnimationFrame(() => {
      minimapFrame = null
      drawMinimap()
    })
  }

  function drawMinimap() {
    if (minimapCollapsed || !minimapCanvas) return
    const ctx = minimapCanvas.getContext('2d')
    const w = minimapCanvas.width
    const h = minimapCanvas.height
    ctx.clearRect(0, 0, w, h)

    const state = getState()
    const vp = getViewport()
    const metrics = getStageMetrics()
    const viewTopLeft = clientToWorld(metrics.rect.left, metrics.rect.top, vp, metrics)
    const viewBottomRight = clientToWorld(metrics.rect.right, metrics.rect.bottom, vp, metrics)

    const content = computeContentBounds(state)
    const minX = Math.min(viewTopLeft.x, content ? content.x : viewTopLeft.x) - 180
    const minY = Math.min(viewTopLeft.y, content ? content.y : viewTopLeft.y) - 180
    const maxX = Math.max(viewBottomRight.x, content ? content.x + content.w : viewBottomRight.x) + 180
    const maxY = Math.max(viewBottomRight.y, content ? content.y + content.h : viewBottomRight.y) + 180
    const spanW = Math.max(200, maxX - minX)
    const spanH = Math.max(150, maxY - minY)

    const pad = 8
    const scale = Math.min((w - pad * 2) / spanW, (h - pad * 2) / spanH)
    const offsetX = pad + (w - pad * 2 - spanW * scale) / 2
    const offsetY = pad + (h - pad * 2 - spanH * scale) / 2
    minimapTransform = { scale, offsetX, offsetY, minX, minY }

    const mapX = wx => offsetX + (wx - minX) * scale
    const mapY = wy => offsetY + (wy - minY) * scale

    // Frames
    for (const frame of Object.values(state.frames || {})) {
      ctx.fillStyle = 'rgba(59, 130, 246, 0.14)'
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.5)'
      ctx.lineWidth = 1
      ctx.fillRect(mapX(frame.x), mapY(frame.y), Math.max(3, frame.w * scale), Math.max(3, frame.h * scale))
      ctx.strokeRect(mapX(frame.x), mapY(frame.y), Math.max(3, frame.w * scale), Math.max(3, frame.h * scale))
    }

    // Items
    for (const item of Object.values(state.items || {})) {
      if (item.type === 'page' || item.type === 'stack') ctx.fillStyle = 'rgba(148, 163, 184, 0.72)'
      else if (item.type === 'markdown') ctx.fillStyle = 'rgba(99, 102, 241, 0.85)'
      else if (item.type === 'sticky') ctx.fillStyle = 'rgba(245, 158, 11, 0.85)'
      else if (item.type === 'figure') ctx.fillStyle = 'rgba(16, 185, 129, 0.82)'
      else ctx.fillStyle = 'rgba(161, 161, 170, 0.7)'
      ctx.fillRect(mapX(item.x), mapY(item.y), Math.max(2.5, item.w * scale), Math.max(2.5, item.h * scale))
    }

    // Current viewport box
    const vx = mapX(viewTopLeft.x)
    const vy = mapY(viewTopLeft.y)
    const vw = (viewBottomRight.x - viewTopLeft.x) * scale
    const vh = (viewBottomRight.y - viewTopLeft.y) * scale
    ctx.fillStyle = 'rgba(59, 130, 246, 0.12)'
    ctx.strokeStyle = '#3b82f6'
    ctx.lineWidth = 1.5
    ctx.fillRect(vx, vy, vw, vh)
    ctx.strokeRect(vx, vy, vw, vh)
  }

  function jumpMinimapFromPointer(event) {
    if (!minimapTransform) return
    const rect = minimapCanvas.getBoundingClientRect()
    const mx = (event.clientX - rect.left) * (minimapCanvas.width / rect.width)
    const my = (event.clientY - rect.top) * (minimapCanvas.height / rect.height)
    const wx = minimapTransform.minX + (mx - minimapTransform.offsetX) / minimapTransform.scale
    const wy = minimapTransform.minY + (my - minimapTransform.offsetY) / minimapTransform.scale
    const metrics = getStageMetrics()
    const vp = getViewport()
    setViewport({
      x: metrics.localWidth / 2 - wx * vp.zoom,
      y: metrics.localHeight / 2 - wy * vp.zoom,
      zoom: vp.zoom,
    })
    applyViewportTransform()
    schedulePdfVisibilityCheck(80)
    onViewportChanged?.()
  }

  minimapCanvas.addEventListener('pointerdown', event => {
    event.stopPropagation()
    minimapCanvas.setPointerCapture(event.pointerId)
    jumpMinimapFromPointer(event)
    const onMove = moveEv => jumpMinimapFromPointer(moveEv)
    const onUp = () => {
      minimapCanvas.removeEventListener('pointermove', onMove)
      minimapCanvas.removeEventListener('pointerup', onUp)
    }
    minimapCanvas.addEventListener('pointermove', onMove)
    minimapCanvas.addEventListener('pointerup', onUp)
  })

  minimapToggleBtn.addEventListener('click', () => {
    minimapCollapsed = !minimapCollapsed
    minimapWrap.classList.toggle('is-collapsed', minimapCollapsed)
    minimapToggleBtn.innerHTML = icon(minimapCollapsed ? 'chevronUp' : 'chevronDown', 12)
    if (!minimapCollapsed) scheduleMinimapDraw()
  })

  // ── Zoom & Saved Views Bar ────────────────────────────────────────────────

  function animateToViewport(targetVp, durationMs = 360) {
    cancelCameraAnimation()
    const startVp = { ...getViewport() }
    const endVp = {
      x: Number(targetVp.x) || 0,
      y: Number(targetVp.y) || 0,
      zoom: clampZoom(targetVp.zoom),
    }
    if (durationMs <= 0) {
      setViewport(endVp)
      applyViewportTransform()
      schedulePdfVisibilityCheck(50)
      onViewportChanged?.()
      return
    }
    const startTime = performance.now()
    const tick = now => {
      const rawT = Math.min(1, (now - startTime) / durationMs)
      const ease = 1 - Math.pow(1 - rawT, 3)
      setViewport({
        x: startVp.x + (endVp.x - startVp.x) * ease,
        y: startVp.y + (endVp.y - startVp.y) * ease,
        zoom: startVp.zoom + (endVp.zoom - startVp.zoom) * ease,
      })
      applyViewportTransform()
      if (rawT < 1) {
        cameraAnimFrame = requestAnimationFrame(tick)
      } else {
        cameraAnimFrame = null
        schedulePdfVisibilityCheck(60)
        onViewportChanged?.()
      }
    }
    cameraAnimFrame = requestAnimationFrame(tick)
  }

  function fitToBounds(bounds, { smooth = false } = {}) {
    const metrics = getStageMetrics()
    const next = computeFitViewport(bounds, metrics.localWidth, metrics.localHeight, 72)
    if (smooth) {
      animateToViewport(next, 380)
      return
    }
    cancelCameraAnimation()
    setViewport(next)
    applyViewportTransform()
    schedulePdfVisibilityCheck(50)
    onViewportChanged?.()
  }

  function fitAll() {
    const bounds = computeContentBounds(getState())
    fitToBounds(bounds)
  }

  function fitSelection() {
    const state = getState()
    if (selection.itemIds.size === 0 && selection.frameIds.size === 0) return fitAll()
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    const expand = (x, y, w, h) => {
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x + w > maxX) maxX = x + w
      if (y + h > maxY) maxY = y + h
    }
    for (const id of selection.itemIds) {
      const it = state.items?.[id]
      if (it) expand(it.x, it.y, it.w, it.h)
    }
    for (const id of selection.frameIds) {
      const f = state.frames?.[id]
      if (f) expand(f.x, f.y, f.w, f.h)
    }
    if (!Number.isFinite(minX)) return fitAll()
    fitToBounds({ x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) })
  }

  function focusBounds(bounds, flashId = null, { smooth = true } = {}) {
    if (!bounds) return
    fitToBounds(bounds, { smooth })
    if (flashId) {
      highlightedTargetId = flashId
      if (highlightTimer) clearTimeout(highlightTimer)
      renderItems()
      highlightTimer = setTimeout(() => {
        highlightedTargetId = null
        // Not renderItems(): rebuilding the cards would drop the cursor of someone already typing.
        itemsLayer.querySelectorAll('.is-search-flash').forEach(el => el.classList.remove('is-search-flash'))
      }, 1500)
    }
  }

  function zoomByFactor(factor) {
    cancelCameraAnimation()
    const metrics = getStageMetrics()
    const vp = getViewport()
    const next = zoomAtScreenPoint(vp, metrics.rect.left + metrics.rect.width / 2, metrics.rect.top + metrics.rect.height / 2, metrics.rect, vp.zoom * factor, metrics.scaleX, metrics.scaleY)
    setViewport({ x: next.x, y: next.y, zoom: next.zoom })
    applyViewportTransform()
    schedulePdfVisibilityCheck()
    onViewportChanged?.()
  }

  function resetZoom() {
    cancelCameraAnimation()
    const metrics = getStageMetrics()
    const vp = getViewport()
    const next = zoomAtScreenPoint(vp, metrics.rect.left + metrics.rect.width / 2, metrics.rect.top + metrics.rect.height / 2, metrics.rect, 1.0, metrics.scaleX, metrics.scaleY)
    setViewport({ x: next.x, y: next.y, zoom: next.zoom })
    applyViewportTransform()
    schedulePdfVisibilityCheck()
    onViewportChanged?.()
  }

  stage.querySelector('.wb-zoom-in-btn').addEventListener('click', () => zoomByFactor(1.25))
  stage.querySelector('.wb-zoom-out-btn').addEventListener('click', () => zoomByFactor(1 / 1.25))
  zoomPctBtn.addEventListener('click', resetZoom)
  stage.querySelector('.wb-zoom-fit-btn').addEventListener('click', fitAll)

  function renderViewsPopover() {
    const views = getState()?.savedViews || []
    viewsPopover.innerHTML = `
      <div class="wb-views-pop-head">
        <span>${escapeHtml(t('whiteboard:views.bookmarks'))}</span>
        <button type="button" class="wb-views-add-btn">${icon('plus', 12)} ${escapeHtml(t('whiteboard:views.saveCurrent'))}</button>
      </div>
      <div class="wb-views-list">
        ${views.length === 0
          ? `<div class="wb-views-empty">${escapeHtml(t('whiteboard:views.empty'))}</div>`
          : views.map(v => `
              <div class="wb-views-row">
                <button type="button" class="wb-views-jump-btn" data-view-id="${escapeHtml(v.id)}">${escapeHtml(v.name)}</button>
                <button type="button" class="wb-mini-icon-btn danger wb-views-del-btn" data-del-view="${escapeHtml(v.id)}">${icon('x', 11)}</button>
              </div>
            `).join('')}
      </div>
    `
    viewsPopover.querySelector('.wb-views-add-btn')?.addEventListener('click', () => {
      onSaveViewBookmark?.()
      renderViewsPopover()
    })
    viewsPopover.querySelectorAll('.wb-views-jump-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const view = views.find(v => v.id === btn.dataset.viewId)
        if (!view) return
        animateToViewport({ x: view.x, y: view.y, zoom: clampZoom(view.zoom) }, 380)
        viewsPopover.classList.add('hidden')
      })
    })
    viewsPopover.querySelectorAll('.wb-views-del-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        onDeleteViewBookmark?.(btn.dataset.delView)
        renderViewsPopover()
      })
    })
  }

  viewsBtn.addEventListener('click', event => {
    event.stopPropagation()
    const willOpen = viewsPopover.classList.contains('hidden')
    if (willOpen) renderViewsPopover()
    viewsPopover.classList.toggle('hidden', !willOpen)
  })
  document.addEventListener('click', event => {
    if (!viewsPopover.contains(event.target) && event.target !== viewsBtn && !viewsBtn.contains(event.target)) {
      viewsPopover.classList.add('hidden')
    }
  })

  // ── Edge Auto-Pan Loop (true infinite drag in all 4 directions) ──────────

  function stopEdgeAutoPan() {
    if (edgePanFrame !== null) {
      cancelAnimationFrame(edgePanFrame)
      edgePanFrame = null
    }
  }

  function startEdgeAutoPan() {
    if (edgePanFrame !== null) return
    const tick = () => {
      if (!activeDrag || !['item', 'group', 'frame', 'connector', 'marquee'].includes(activeDrag.kind)) {
        edgePanFrame = null
        return
      }
      const metrics = getStageMetrics()
      const rect = metrics.rect
      const edgeX = 44 * metrics.scaleX
      const edgeY = 44 * metrics.scaleY
      const speed = 14
      let panX = 0
      let panY = 0
      if (activeDrag.lastClientX < rect.left + edgeX) panX = speed
      else if (activeDrag.lastClientX > rect.right - edgeX) panX = -speed
      if (activeDrag.lastClientY < rect.top + edgeY) panY = speed
      else if (activeDrag.lastClientY > rect.bottom - edgeY) panY = -speed

      if (panX !== 0 || panY !== 0) {
        const vp = getViewport()
        setViewport({ x: vp.x + panX, y: vp.y + panY, zoom: vp.zoom })
        applyViewportTransform()
        applyDragPointer(activeDrag.lastClientX, activeDrag.lastClientY)
      }
      edgePanFrame = requestAnimationFrame(tick)
    }
    edgePanFrame = requestAnimationFrame(tick)
  }

  // ── Wheel Pan & Pinch Zoom ────────────────────────────────────────────────

  stage.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey && canConsumeScroll(event.target, event.deltaY, event.deltaX)) {
      return
    }
    cancelCameraAnimation()
    event.preventDefault()
    const metrics = getStageMetrics()
    const vp = getViewport()
    if (event.ctrlKey || event.metaKey) {
      const factor = Math.exp(-event.deltaY * 0.004)
      const next = zoomAtScreenPoint(vp, event.clientX, event.clientY, metrics.rect, vp.zoom * factor, metrics.scaleX, metrics.scaleY)
      setViewport({ x: next.x, y: next.y, zoom: next.zoom })
    } else {
      setViewport({
        x: vp.x - event.deltaX / metrics.scaleX,
        y: vp.y - event.deltaY / metrics.scaleY,
        zoom: vp.zoom,
      })
    }
    applyViewportTransform()
    schedulePdfVisibilityCheck(130)
    onViewportChanged?.()
  }, { passive: false })

  // ── Drag & Drop from Left Paper Drawer ────────────────────────────────────

  stage.addEventListener('dragover', event => {
    const types = event.dataTransfer?.types || []
    const isPaperDrag = types.includes('application/x-easypaper-wb-doc')
    const isFileDrag = !isPaperDrag && types.includes('Files')
    if (!isPaperDrag && !isFileDrag) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    const localPt = clientToLocal(event.clientX, event.clientY)
    dropGhostEl.classList.remove('hidden')
    dropGhostEl.style.left = `${localPt.x + 12}px`
    dropGhostEl.style.top = `${localPt.y + 12}px`
    if (isFileDrag) {
      dropGhostEl.textContent = t('whiteboard:canvas.dropImageHere')
      return
    }
    const preset = getDropPreset?.()
    const modeLabel = preset ? ({
      horizontal: t('whiteboard:layout.horizontalShort'),
      vertical: t('whiteboard:layout.verticalShort'),
      grid: `${preset.countN} · ${t('whiteboard:layout.gridShort')}`,
      stack: `${preset.countN} · ${t('whiteboard:layout.stackShort')}`,
    }[preset.layoutMode] || '') : ''
    const gapSuffix = preset && Number.isFinite(Number(preset.pageGap)) ? ` · ${preset.pageGap}px` : ''
    dropGhostEl.textContent = modeLabel
      ? `${t('whiteboard:canvas.dropPaperHere')} (${modeLabel}${gapSuffix})`
      : t('whiteboard:canvas.dropPaperHere')
  })

  stage.addEventListener('dragleave', event => {
    if (stage.contains(event.relatedTarget)) return
    dropGhostEl.classList.add('hidden')
  })

  stage.addEventListener('drop', event => {
    dropGhostEl.classList.add('hidden')
    const raw = event.dataTransfer?.getData('application/x-easypaper-wb-doc')
    if (raw) {
      event.preventDefault()
      try {
        const parsed = JSON.parse(raw)
        const worldPt = clientToWorld(event.clientX, event.clientY)
        onDropPaper?.(parsed.docId, {
          originX: worldPt.x,
          originY: worldPt.y,
          layoutMode: parsed.layoutMode,
          countN: parsed.countN,
          pageGap: parsed.pageGap,
        })
      } catch {}
      return
    }
    const files = [...(event.dataTransfer?.files || [])].filter(f => f.type?.startsWith('image/'))
    if (files.length > 0) {
      event.preventDefault()
      const worldPt = clientToWorld(event.clientX, event.clientY)
      onDropImageFiles?.(files, worldPt)
    }
  })

  // ── Pointer Interactions (Pan, Move, Resize, Draw, Erase, Connect, Marquee) ──

  function updateDomPositionForItem(item) {
    const el = itemsLayer.querySelector(`[data-item-id="${CSS.escape(item.id)}"]`)
    if (!el) return
    el.style.left = `${item.x}px`
    el.style.top = `${item.y}px`
    el.style.width = `${item.w}px`
    el.style.height = `${item.h}px`
  }

  function updateDomPositionForGroup(group) {
    const el = itemsLayer.querySelector(`[data-group-id="${CSS.escape(group.id)}"]`)
    if (!el) return
    el.style.left = `${group.x}px`
    el.style.top = `${group.y}px`
  }

  function updateDomPositionForFrame(frame) {
    const el = framesLayer.querySelector(`[data-frame-id="${CSS.escape(frame.id)}"]`)
    if (!el) return
    el.style.left = `${frame.x}px`
    el.style.top = `${frame.y}px`
    el.style.width = `${frame.w}px`
    el.style.height = `${frame.h}px`
  }

  function applyDragPointer(clientX, clientY) {
    if (!activeDrag) return
    const metrics = getStageMetrics()
    const vp = getViewport()
    const state = getState()
    const worldPt = clientToWorld(clientX, clientY, vp, metrics)

    if (activeDrag.kind === 'pan') {
      const dx = (clientX - activeDrag.startClientX) / metrics.scaleX
      const dy = (clientY - activeDrag.startClientY) / metrics.scaleY
      setViewport({
        x: activeDrag.startVpX + dx,
        y: activeDrag.startVpY + dy,
        zoom: vp.zoom,
      })
      applyViewportTransform()
      return
    }

    if (activeDrag.kind === 'item') {
      const totalDx = worldPt.x - activeDrag.startWorldX
      const totalDy = worldPt.y - activeDrag.startWorldY
      if (Math.abs(totalDx) < 0.5 && Math.abs(totalDy) < 0.5 && !activeDrag.moved) return
      activeDrag.moved = true

      let snapDx = 0
      let snapDy = 0
      if (!lastAltKey && activeDrag.startBounds) {
        const proposed = {
          x: activeDrag.startBounds.x + totalDx,
          y: activeDrag.startBounds.y + totalDy,
          w: activeDrag.startBounds.w,
          h: activeDrag.startBounds.h,
        }
        const snap = computeSnapGuides(state, activeDrag.itemIds, proposed, 8 / Math.max(0.35, vp.zoom))
        snapDx = snap.dx
        snapDy = snap.dy
        renderSnapGuides(snap.guides)
      } else {
        renderSnapGuides([])
      }

      const finalDx = Math.round(totalDx + snapDx)
      const finalDy = Math.round(totalDy + snapDy)
      for (const id of activeDrag.itemIds) {
        const item = state.items[id]
        const orig = activeDrag.originPositions.get(id)
        if (!item || !orig) continue
        const stepX = orig.x + finalDx - item.x
        const stepY = orig.y + finalDy - item.y
        if (stepX !== 0 || stepY !== 0) {
          moveItemInState(state, id, stepX, stepY)
          updateDomPositionForItem(item)
        }
      }
      renderConnectors()
      scheduleMinimapDraw()
      return
    }

    if (activeDrag.kind === 'group') {
      const dx = worldPt.x - activeDrag.lastWorldX
      const dy = worldPt.y - activeDrag.lastWorldY
      activeDrag.lastWorldX = worldPt.x
      activeDrag.lastWorldY = worldPt.y
      if (dx === 0 && dy === 0) return
      activeDrag.moved = true
      const movedIds = moveGroupInState(state, activeDrag.groupId, dx, dy)
      if (state.groups[activeDrag.groupId]) updateDomPositionForGroup(state.groups[activeDrag.groupId])
      for (const id of movedIds) {
        if (state.items[id]) updateDomPositionForItem(state.items[id])
      }
      renderConnectors()
      scheduleMinimapDraw()
      return
    }

    if (activeDrag.kind === 'frame') {
      const dx = worldPt.x - activeDrag.lastWorldX
      const dy = worldPt.y - activeDrag.lastWorldY
      activeDrag.lastWorldX = worldPt.x
      activeDrag.lastWorldY = worldPt.y
      if (dx === 0 && dy === 0) return
      activeDrag.moved = true
      const moved = moveFrameWithContents(state, activeDrag.frameId, dx, dy)
      if (state.frames[activeDrag.frameId]) updateDomPositionForFrame(state.frames[activeDrag.frameId])
      for (const id of moved.items) if (state.items[id]) updateDomPositionForItem(state.items[id])
      for (const gid of moved.groups) if (state.groups[gid]) updateDomPositionForGroup(state.groups[gid])
      renderConnectors()
      renderWorldInk()
      scheduleMinimapDraw()
      return
    }

    if (activeDrag.kind === 'resize') {
      const dx = worldPt.x - activeDrag.startWorldX
      const dy = worldPt.y - activeDrag.startWorldY
      activeDrag.moved = true
      const minW = activeDrag.targetKind === 'frame' ? 240 : 120
      const minH = activeDrag.targetKind === 'frame' ? 160 : 80
      if (activeDrag.targetKind === 'frame') {
        const frame = state.frames[activeDrag.targetId]
        if (!frame) return
        frame.w = Math.max(minW, Math.round(activeDrag.startW + dx))
        frame.h = Math.max(minH, Math.round(activeDrag.startH + dy))
        updateDomPositionForFrame(frame)
      } else {
        const item = state.items[activeDrag.targetId]
        if (!item) return
        item.w = Math.max(minW, Math.round(activeDrag.startW + dx))
        if (item.type === 'page' || item.type === 'stack') {
          const ratio = activeDrag.startH / Math.max(1, activeDrag.startW)
          item.h = Math.max(minH, Math.round(item.w * ratio))
        } else {
          item.h = Math.max(minH, Math.round(activeDrag.startH + dy))
        }
        updateDomPositionForItem(item)
      }
      renderConnectors()
      scheduleMinimapDraw()
      return
    }

    if (activeDrag.kind === 'connector') {
      const fromPt = activeDrag.fromWorld
      connectorDraftPath.classList.remove('hidden')
      connectorDraftPath.setAttribute('d', `M ${fromPt.x} ${fromPt.y} L ${worldPt.x} ${worldPt.y}`)
      return
    }

    if (activeDrag.kind === 'draw') {
      const last = activeDrag.worldPoints[activeDrag.worldPoints.length - 1]
      if (!last || Math.hypot(worldPt.x - last[0], worldPt.y - last[1]) >= 2.2 / vp.zoom) {
        activeDrag.worldPoints.push([worldPt.x, worldPt.y])
        inkDraftPath.classList.remove('hidden')
        inkDraftPath.setAttribute('d', pointsToSmoothSvgPath(activeDrag.worldPoints))
      }
      return
    }

    if (activeDrag.kind === 'erase') {
      const radius = 16 / Math.max(0.25, vp.zoom)
      const before = state.strokes.length
      let touchedAnchor = false
      state.strokes = state.strokes.filter(stroke => {
        const hit = strokeHitsPoint(state, stroke, worldPt.x, worldPt.y, radius)
        if (hit && stroke.anchorItemId) touchedAnchor = true
        return !hit
      })
      if (state.strokes.length !== before) {
        activeDrag.erased = true
        renderWorldInk()
        if (touchedAnchor) renderItems()
      }
      return
    }

    if (activeDrag.kind === 'laser') {
      pushLaserPoint(worldPt.x, worldPt.y, false)
      return
    }

    if (activeDrag.kind === 'crop') {
      const sRect = activeDrag.surfaceRect
      const clampedX = Math.max(sRect.left, Math.min(sRect.right, clientX))
      const clampedY = Math.max(sRect.top, Math.min(sRect.bottom, clientY))
      const localStart = clientToLocal(activeDrag.startClientX, activeDrag.startClientY, metrics)
      const localCur = clientToLocal(clampedX, clampedY, metrics)
      const x1 = Math.min(localStart.x, localCur.x)
      const y1 = Math.min(localStart.y, localCur.y)
      const w = Math.abs(localCur.x - localStart.x)
      const h = Math.abs(localCur.y - localStart.y)
      cropBoxEl.classList.remove('hidden')
      cropBoxEl.style.left = `${x1}px`
      cropBoxEl.style.top = `${y1}px`
      cropBoxEl.style.width = `${w}px`
      cropBoxEl.style.height = `${h}px`
      return
    }

    if (activeDrag.kind === 'marquee') {
      const localStart = clientToLocal(activeDrag.startClientX, activeDrag.startClientY, metrics)
      const localCur = clientToLocal(clientX, clientY, metrics)
      const x1 = Math.min(localStart.x, localCur.x)
      const y1 = Math.min(localStart.y, localCur.y)
      const w = Math.abs(localCur.x - localStart.x)
      const h = Math.abs(localCur.y - localStart.y)
      marqueeEl.classList.remove('hidden')
      marqueeEl.style.left = `${x1}px`
      marqueeEl.style.top = `${y1}px`
      marqueeEl.style.width = `${w}px`
      marqueeEl.style.height = `${h}px`
    }
  }

  stage.addEventListener('pointerdown', event => {
    if (event.target.closest('.wb-hud-bottom-right, .wb-suggested-pill, .wb-empty-canvas-actions')) return
    cancelCameraAnimation()
    focusStageForShortcuts(event.target)
    const tool = getTool()
    const opts = getToolOptions?.() || {}
    const state = getState()
    const metrics = getStageMetrics()
    const vp = getViewport()
    const worldPt = clientToWorld(event.clientX, event.clientY, vp, metrics)
    lastAltKey = Boolean(event.altKey)

    // Middle mouse, Space+drag, or Hand tool => infinite pan
    if (event.button === 1 || spacePressed || tool === 'hand') {
      event.preventDefault()
      stage.classList.add('is-panning')
      stage.setPointerCapture(event.pointerId)
      activeDrag = {
        kind: 'pan',
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        startVpX: vp.x,
        startVpY: vp.y,
      }
      return
    }

    if (event.button !== 0) return

    // Drawing tools (pen / highlighter)
    if (tool === 'pen' || tool === 'highlighter') {
      event.preventDefault()
      stage.setPointerCapture(event.pointerId)
      const anchorItem = findAnchorItemAtWorldPoint(state, worldPt.x, worldPt.y)
      const color = tool === 'highlighter' ? (opts.highlighterColor || '#facc15') : (opts.penColor || '#ef4444')
      const width = tool === 'highlighter' ? (opts.highlighterWidth || 18) : (opts.penWidth || 3)
      const opacity = tool === 'highlighter' ? 0.36 : 1
      inkDraftPath.setAttribute('stroke', color)
      inkDraftPath.setAttribute('stroke-width', String(width))
      inkDraftPath.setAttribute('stroke-opacity', String(opacity))
      inkDraftPath.setAttribute('d', `M ${worldPt.x} ${worldPt.y} L ${worldPt.x + 0.1} ${worldPt.y + 0.1}`)
      inkDraftPath.classList.remove('hidden')
      activeDrag = {
        kind: 'draw',
        pointerId: event.pointerId,
        tool,
        color,
        width,
        opacity,
        anchorItemId: anchorItem?.id || null,
        worldPoints: [[worldPt.x, worldPt.y]],
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      }
      return
    }

    // Eraser tool
    if (tool === 'eraser') {
      event.preventDefault()
      stage.setPointerCapture(event.pointerId)
      activeDrag = {
        kind: 'erase',
        pointerId: event.pointerId,
        erased: false,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      }
      applyDragPointer(event.clientX, event.clientY)
      return
    }

    // Laser Pointer tool (ephemeral presentation trail)
    if (tool === 'laser') {
      event.preventDefault()
      stage.setPointerCapture(event.pointerId)
      pushLaserPoint(worldPt.x, worldPt.y, true)
      activeDrag = {
        kind: 'laser',
        pointerId: event.pointerId,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      }
      return
    }

    // PDF Region Crop tool (extracts an independent snippet card from a PDF page or stack)
    if (tool === 'crop') {
      const surfaceEl = event.target.closest('.wb-page-surface')
      const itemEl = surfaceEl?.closest('.wb-item')
      const item = itemEl ? state.items[itemEl.dataset.itemId] : null
      if (surfaceEl && item && (item.type === 'page' || item.type === 'stack')) {
        event.preventDefault()
        stage.setPointerCapture(event.pointerId)
        const surfaceRect = surfaceEl.getBoundingClientRect()
        const clampedX = Math.max(surfaceRect.left, Math.min(surfaceRect.right, event.clientX))
        const clampedY = Math.max(surfaceRect.top, Math.min(surfaceRect.bottom, event.clientY))
        activeDrag = {
          kind: 'crop',
          pointerId: event.pointerId,
          sourceItemId: item.id,
          surfaceRect,
          startClientX: clampedX,
          startClientY: clampedY,
          lastClientX: clampedX,
          lastClientY: clampedY,
        }
        return
      }
    }

    // Creation tools on click (sticky / markdown / text / shape / frame / matrix)
    if (['sticky', 'markdown', 'text', 'shape', 'frame', 'matrix'].includes(tool)) {
      event.preventDefault()
      if (tool === 'frame') {
        const frameId = createId('frm')
        state.frames[frameId] = {
          id: frameId,
          title: t('whiteboard:frame.defaultTitle'),
          x: Math.round(worldPt.x - 240),
          y: Math.round(worldPt.y - 160),
          w: 520,
          h: 360,
          color: opts.frameColor || 'blue',
          zIndex: nextFrameZIndex(state),
        }
        renderFrames()
        selectFrame(frameId)
        onMutate?.({ recordHistory: true, resetToolToSelect: true })
        return
      }
      const itemId = createId(tool.slice(0, 3))
      const z = nextZIndex(state)
      if (tool === 'matrix') {
        const mtx = createMatrixItem(state, {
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
        renderItems()
        selectSingleItem(mtx.id)
        onMutate?.({ recordHistory: true, resetToolToSelect: true })
        return
      }
      if (tool === 'sticky') {
        state.items[itemId] = {
          id: itemId,
          type: 'sticky',
          x: Math.round(worldPt.x - 105),
          y: Math.round(worldPt.y - 75),
          w: 210,
          h: 150,
          zIndex: z,
          color: opts.stickyColor || 'amber',
          text: '',
        }
      } else if (tool === 'markdown') {
        state.items[itemId] = {
          id: itemId,
          type: 'markdown',
          x: Math.round(worldPt.x - 170),
          y: Math.round(worldPt.y - 135),
          w: 340,
          h: 270,
          zIndex: z,
          title: t('whiteboard:markdown.defaultTitle'),
          content: '',
          mode: 'edit',
          color: 'neutral',
          tags: [],
        }
      } else if (tool === 'text') {
        state.items[itemId] = {
          id: itemId,
          type: 'text',
          x: Math.round(worldPt.x - 110),
          y: Math.round(worldPt.y - 28),
          w: 220,
          h: 56,
          zIndex: z,
          text: '',
          fontSize: 16,
          color: '',
        }
      } else if (tool === 'shape') {
        const kind = opts.shapeKind || 'rect'
        const isLinear = kind === 'arrow' || kind === 'divider'
        const w = isLinear ? 260 : 180
        const h = isLinear ? 48 : (kind === 'diamond' ? 140 : 110)
        state.items[itemId] = {
          id: itemId,
          type: 'shape',
          shape: kind,
          x: Math.round(worldPt.x - w / 2),
          y: Math.round(worldPt.y - h / 2),
          w,
          h,
          zIndex: z,
          strokeColor: opts.penColor || '#3b82f6',
          fillColor: 'color-mix(in srgb, var(--control-accent) 10%, transparent)',
          strokeWidth: 2,
          label: '',
        }
      }
      renderItems()
      renderVisiblePdfPages()
      selectSingleItem(itemId)
      onMutate?.({ recordHistory: true, resetToolToSelect: true })
      const focusable = itemsLayer.querySelector(`[data-item-id="${CSS.escape(itemId)}"] textarea, [data-item-id="${CSS.escape(itemId)}"] input`)
      focusable?.focus()
      return
    }

    // Connection port drag
    const portEl = event.target.closest('.wb-port')
    if (portEl) {
      event.preventDefault()
      event.stopPropagation()
      stage.setPointerCapture(event.pointerId)
      activeDrag = {
        kind: 'connector',
        pointerId: event.pointerId,
        from: {
          targetType: portEl.dataset.portType,
          targetId: portEl.dataset.portId,
          anchor: portEl.dataset.portSide,
        },
        fromWorld: worldPt,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      }
      startEdgeAutoPan()
      return
    }

    // Connector tool clicked directly on an item/group/frame
    if (tool === 'connector') {
      const targetItem = event.target.closest('.wb-item')
      const targetGroup = event.target.closest('.wb-group-header')
      const targetFrame = event.target.closest('.wb-frame')
      const fromTarget = targetItem
        ? { targetType: 'item', targetId: targetItem.dataset.itemId, anchor: 'auto' }
        : targetGroup
          ? { targetType: 'group', targetId: targetGroup.dataset.groupId, anchor: 'auto' }
          : targetFrame
            ? { targetType: 'frame', targetId: targetFrame.dataset.frameId, anchor: 'auto' }
            : null
      if (fromTarget) {
        event.preventDefault()
        stage.setPointerCapture(event.pointerId)
        activeDrag = {
          kind: 'connector',
          pointerId: event.pointerId,
          from: fromTarget,
          fromWorld: worldPt,
          lastClientX: event.clientX,
          lastClientY: event.clientY,
        }
        startEdgeAutoPan()
        return
      }
    }

    // Resize handle
    const resizeEl = event.target.closest('.wb-resize-handle')
    if (resizeEl) {
      event.preventDefault()
      event.stopPropagation()
      stage.setPointerCapture(event.pointerId)
      const targetKind = resizeEl.dataset.resizeKind
      const targetId = targetKind === 'frame' ? resizeEl.dataset.frameId : resizeEl.dataset.itemId
      const target = targetKind === 'frame' ? state.frames[targetId] : state.items[targetId]
      if (!target || target.locked) return
      activeDrag = {
        kind: 'resize',
        pointerId: event.pointerId,
        targetKind,
        targetId,
        startWorldX: worldPt.x,
        startWorldY: worldPt.y,
        startW: target.w,
        startH: target.h,
        moved: false,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      }
      return
    }

    // Connector click selection
    const connEl = event.target.closest('[data-connector-id]')
    if (connEl) {
      event.stopPropagation()
      selectConnector(connEl.dataset.connectorId)
      return
    }

    // Paper group header drag (moves all attached pages together)
    const groupEl = event.target.closest('.wb-group-header')
    if (groupEl) {
      event.preventDefault()
      stage.setPointerCapture(event.pointerId)
      const groupId = groupEl.dataset.groupId
      selectGroup(groupId)
      activeDrag = {
        kind: 'group',
        pointerId: event.pointerId,
        groupId,
        lastWorldX: worldPt.x,
        lastWorldY: worldPt.y,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        moved: false,
      }
      startEdgeAutoPan()
      return
    }

    // Individual item drag (pages, stacks, stickies, markdown notes, figures, shapes, text — ALL freely movable!)
    const itemEl = event.target.closest('.wb-item')
    if (itemEl) {
      event.preventDefault()
      stage.setPointerCapture(event.pointerId)
      const itemId = itemEl.dataset.itemId
      if (event.shiftKey) {
        selectSingleItem(itemId, true)
      } else if (!selection.itemIds.has(itemId)) {
        selectSingleItem(itemId, false)
      }
      // Bring dragged item forward (if unlocked)
      const item = state.items[itemId]
      if (item && !item.locked) {
        item.zIndex = nextZIndex(state)
        itemEl.style.zIndex = String(item.zIndex)
      }
      const movableIds = [...selection.itemIds].filter(id => state.items[id] && !state.items[id].locked)
      if (movableIds.length === 0) return
      const originPositions = new Map(movableIds.map(id => [id, { x: state.items[id].x, y: state.items[id].y }]))
      const startBounds = computeContentBounds(state, movableIds)
      activeDrag = {
        kind: 'item',
        pointerId: event.pointerId,
        itemIds: movableIds,
        originPositions,
        startBounds,
        startWorldX: worldPt.x,
        startWorldY: worldPt.y,
        lastWorldX: worldPt.x,
        lastWorldY: worldPt.y,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        moved: false,
      }
      startEdgeAutoPan()
      return
    }

    // Frame header drag (moves frame + interior contents together)
    const frameHeaderEl = event.target.closest('.wb-frame-header')
    if (frameHeaderEl) {
      event.preventDefault()
      stage.setPointerCapture(event.pointerId)
      const frameId = frameHeaderEl.dataset.frameId
      if (event.shiftKey) {
        selectFrame(frameId, true)
      } else if (!selection.frameIds.has(frameId) || selection.itemIds.size > 0) {
        selectFrame(frameId, false)
      }
      activeDrag = {
        kind: 'frame',
        pointerId: event.pointerId,
        frameId,
        lastWorldX: worldPt.x,
        lastWorldY: worldPt.y,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        moved: false,
      }
      startEdgeAutoPan()
      return
    }

    // Empty canvas (or frame interior/border) -> click selects frame, drag starts marquee multi-select
    const clickedFrameEl = event.target.closest('.wb-frame')
    const clickedFrameId = clickedFrameEl?.dataset?.frameId || null
    if (!event.shiftKey) clearSelection()
    stage.setPointerCapture(event.pointerId)
    activeDrag = {
      kind: 'marquee',
      pointerId: event.pointerId,
      clickedFrameId,
      shiftKey: Boolean(event.shiftKey),
      startClientX: event.clientX,
      startClientY: event.clientY,
      startWorldX: worldPt.x,
      startWorldY: worldPt.y,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
    }
    startEdgeAutoPan()
  })

  stage.addEventListener('pointermove', event => {
    if (!activeDrag || event.pointerId !== activeDrag.pointerId) return
    lastAltKey = Boolean(event.altKey)
    activeDrag.lastClientX = event.clientX
    activeDrag.lastClientY = event.clientY
    applyDragPointer(event.clientX, event.clientY)
  })

  stage.addEventListener('contextmenu', event => {
    const isActivelyEditing = isEditableElement(event.target) && !event.target.readOnly
    if (isActivelyEditing) return
    if (event.target.closest('.wb-hud-bottom-right')) return
    event.preventDefault()
    focusStageForShortcuts(event.target)
    const worldPt = clientToWorld(event.clientX, event.clientY)
    const itemEl = event.target.closest('.wb-item')
    const groupEl = event.target.closest('.wb-group-header')
    const frameEl = event.target.closest('.wb-frame')
    const connEl = event.target.closest('[data-connector-id]')

    if (itemEl) {
      const id = itemEl.dataset.itemId
      if (!selection.itemIds.has(id)) selectSingleItem(id, false)
      onContextMenu?.({ kind: 'item', id, clientX: event.clientX, clientY: event.clientY, worldPt })
    } else if (groupEl) {
      const id = groupEl.dataset.groupId
      selectGroup(id)
      onContextMenu?.({ kind: 'group', id, clientX: event.clientX, clientY: event.clientY, worldPt })
    } else if (connEl) {
      const id = connEl.dataset.connectorId
      selectConnector(id)
      onContextMenu?.({ kind: 'connector', id, clientX: event.clientX, clientY: event.clientY, worldPt })
    } else if (frameEl) {
      const id = frameEl.dataset.frameId
      if (!selection.frameIds.has(id)) selectFrame(id, false)
      onContextMenu?.({ kind: 'frame', id, clientX: event.clientX, clientY: event.clientY, worldPt })
    } else {
      onContextMenu?.({ kind: 'canvas', id: null, clientX: event.clientX, clientY: event.clientY, worldPt })
    }
  })

  function finishActiveDrag(event) {
    if (!activeDrag) return
    const drag = activeDrag
    activeDrag = null
    stopEdgeAutoPan()
    renderSnapGuides([])
    stage.classList.remove('is-panning')
    if (drag.pointerId !== undefined) {
      try { stage.releasePointerCapture(drag.pointerId) } catch {}
    }

    const state = getState()
    const metrics = getStageMetrics()
    const vp = getViewport()

    if (drag.kind === 'pan') {
      schedulePdfVisibilityCheck(90)
      onViewportChanged?.()
      return
    }

    if (drag.kind === 'item' || drag.kind === 'group' || drag.kind === 'frame' || drag.kind === 'resize') {
      if (drag.moved) {
        if (drag.kind === 'resize' && drag.targetKind === 'item' && (state.strokes || []).some(s => s.anchorItemId === drag.targetId)) {
          renderItems()
        }
        onMutate?.({ recordHistory: true })
        schedulePdfVisibilityCheck(90)
      }
      return
    }

    if (drag.kind === 'connector') {
      connectorDraftPath.classList.add('hidden')
      if (!event) return
      const elUnder = document.elementFromPoint(event.clientX, event.clientY)
      const portUnder = elUnder?.closest('.wb-port')
      const itemUnder = elUnder?.closest('.wb-item')
      const groupUnder = elUnder?.closest('.wb-group-header')
      const frameUnder = elUnder?.closest('.wb-frame')
      let to = null
      if (portUnder) {
        to = { targetType: portUnder.dataset.portType, targetId: portUnder.dataset.portId, anchor: portUnder.dataset.portSide }
      } else if (itemUnder) {
        to = { targetType: 'item', targetId: itemUnder.dataset.itemId, anchor: 'auto' }
      } else if (groupUnder) {
        to = { targetType: 'group', targetId: groupUnder.dataset.groupId, anchor: 'auto' }
      } else if (frameUnder) {
        to = { targetType: 'frame', targetId: frameUnder.dataset.frameId, anchor: 'auto' }
      }
      if (to && !(to.targetType === drag.from.targetType && to.targetId === drag.from.targetId)) {
        const opts = getToolOptions?.() || {}
        const connId = createId('con')
        state.connectors[connId] = {
          id: connId,
          from: drag.from,
          to,
          label: '',
          relationType: opts.relationType || 'related',
          style: opts.connectorStyle || 'curved',
          strokeStyle: opts.connectorStroke || 'solid',
          arrow: opts.connectorArrow || 'end',
          color: opts.connectorColor || 'accent',
          source: 'user',
        }
        renderConnectors()
        selectConnector(connId)
        onMutate?.({ recordHistory: true })
      }
      return
    }

    if (drag.kind === 'draw') {
      inkDraftPath.classList.add('hidden')
      const simplified = simplifyStrokePoints(drag.worldPoints, 1.4 / Math.max(0.25, vp.zoom))
      if (simplified.length > 0) {
        const anchorItem = drag.anchorItemId ? state.items[drag.anchorItemId] : null
        const anchorPageNum = anchorItem?.type === 'stack'
          ? (anchorItem.pages?.[anchorItem.activeIndex || 0] ?? anchorItem.pages?.[0] ?? null)
          : null
        const points = anchorItem
          ? simplified.map(pt => worldToItemNormalized(anchorItem, pt[0], pt[1]))
          : simplified.map(pt => [Math.round(pt[0] * 10) / 10, Math.round(pt[1] * 10) / 10])
        state.strokes.push({
          id: createId('str'),
          tool: drag.tool,
          color: drag.color,
          width: drag.width,
          opacity: drag.opacity,
          anchorItemId: anchorItem ? anchorItem.id : null,
          ...(anchorPageNum != null ? { anchorPageNum } : {}),
          points,
        })
        if (anchorItem) renderItems()
        else renderWorldInk()
        onMutate?.({ recordHistory: true })
      }
      return
    }

    if (drag.kind === 'erase') {
      if (drag.erased) onMutate?.({ recordHistory: true })
      return
    }

    if (drag.kind === 'laser') {
      return
    }

    if (drag.kind === 'crop') {
      cropBoxEl.classList.add('hidden')
      if (!event) return
      const sRect = drag.surfaceRect
      const endX = Math.max(sRect.left, Math.min(sRect.right, event.clientX))
      const endY = Math.max(sRect.top, Math.min(sRect.bottom, event.clientY))
      const x1 = Math.min(drag.startClientX, endX)
      const x2 = Math.max(drag.startClientX, endX)
      const y1 = Math.min(drag.startClientY, endY)
      const y2 = Math.max(drag.startClientY, endY)
      if (x2 - x1 < 12 || y2 - y1 < 12) return
      const srcItem = state.items[drag.sourceItemId]
      if (!srcItem) return
      const pageNum = srcItem.type === 'stack'
        ? (srcItem.pages?.[srcItem.activeIndex || 0] ?? srcItem.pages?.[0] ?? 1)
        : (srcItem.pageNum || 1)
      const nx = (x1 - sRect.left) / Math.max(1, sRect.width)
      const ny = (y1 - sRect.top) / Math.max(1, sRect.height)
      const nw = (x2 - x1) / Math.max(1, sRect.width)
      const nh = (y2 - y1) / Math.max(1, sRect.height)
      const aspect = Math.max(0.25, Math.min(4, (y2 - y1) / Math.max(1, x2 - x1)))
      const snpW = Math.max(220, Math.min(440, Math.round(srcItem.w * nw * 1.15)))
      const snpH = Math.max(130, Math.round(snpW * aspect) + 56)
      const grpTitle = (srcItem.groupId && state.groups?.[srcItem.groupId]?.title) || getDocTitle?.(srcItem.docId) || ''
      const shortTitle = grpTitle ? `${grpTitle.slice(0, 22)} · p.${pageNum}` : `Snippet · p.${pageNum}`
      const created = createSnippetItem(state, {
        docId: srcItem.docId,
        pageNum,
        cropRect: { nx, ny, nw, nh },
        originX: srcItem.x + srcItem.w + 36,
        originY: srcItem.y + Math.round(ny * srcItem.h),
        w: snpW,
        h: snpH,
        label: shortTitle,
      })
      renderItems()
      selectSingleItem(created.id)
      onMutate?.({ recordHistory: true, resetToolToSelect: true })
      return
    }

    if (drag.kind === 'marquee') {
      marqueeEl.classList.add('hidden')
      if (!event) return
      const endWorld = clientToWorld(event.clientX, event.clientY, vp, metrics)
      const minX = Math.min(drag.startWorldX, endWorld.x)
      const maxX = Math.max(drag.startWorldX, endWorld.x)
      const minY = Math.min(drag.startWorldY, endWorld.y)
      const maxY = Math.max(drag.startWorldY, endWorld.y)
      if (maxX - minX < 6 && maxY - minY < 6) {
        if (drag.clickedFrameId && state.frames?.[drag.clickedFrameId]) {
          selectFrame(drag.clickedFrameId, drag.shiftKey)
        }
        return
      }
      if (!drag.shiftKey) {
        selection.itemIds.clear()
        selection.frameIds.clear()
      }
      selection.groupId = null
      selection.connectorId = null
      for (const item of Object.values(state.items || {})) {
        const intersects = item.x + item.w >= minX && item.x <= maxX && item.y + item.h >= minY && item.y <= maxY
        if (intersects) selection.itemIds.add(item.id)
      }
      for (const frame of Object.values(state.frames || {})) {
        const intersects = frame.x + frame.w >= minX && frame.x <= maxX && frame.y + frame.h >= minY && frame.y <= maxY
        const strictlyInsideBody = minX > frame.x + 8 && maxX < frame.x + frame.w - 8 && minY > frame.y + 44 && maxY < frame.y + frame.h - 8
        if (intersects && !strictlyInsideBody) selection.frameIds.add(frame.id)
      }
      syncSelectionClasses()
      notifySelection()
    }
  }

  stage.addEventListener('pointerup', finishActiveDrag)
  stage.addEventListener('pointercancel', finishActiveDrag)

  // Keep item/frame selection synced when focusing an inline editor (sticky, markdown, text, shape, frame)
  stage.addEventListener('focusin', event => {
    const itemEl = event.target?.closest?.('.wb-item')
    if (itemEl && !selection.itemIds.has(itemEl.dataset.itemId)) {
      selectSingleItem(itemEl.dataset.itemId, false)
      return
    }
    const frameEl = event.target?.closest?.('.wb-frame')
    if (frameEl && !selection.frameIds.has(frameEl.dataset.frameId)) {
      selectFrame(frameEl.dataset.frameId, false)
    }
  })

  emptyHintEl.querySelector('.wb-empty-ai-build-btn')?.addEventListener('click', e => {
    e.stopPropagation()
    onOpenAiAutoBuild?.()
  })
  emptyHintEl.querySelector('.wb-empty-example-btn')?.addEventListener('click', e => {
    e.stopPropagation()
    onApplyExample?.()
  })
  emptyHintEl.querySelector('.wb-empty-guide-btn')?.addEventListener('click', e => {
    e.stopPropagation()
    onOpenGuide?.()
  })

  // Space-to-pan keyboard listeners
  const onKeyDown = event => {
    if (event.code === 'Space' && !isEditableElement(document.activeElement) && stage.isConnected && !stage.closest('.workspace-page:not(.active)') && !stage.closest('#library-screen:not(.active)')) {
      if (!spacePressed) {
        spacePressed = true
        stage.classList.add('space-pan-ready')
      }
      event.preventDefault()
    }
  }
  const onKeyUp = event => {
    if (event.code === 'Space') {
      spacePressed = false
      stage.classList.remove('space-pan-ready')
    }
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)

  const resizeObserver = new ResizeObserver(() => {
    scheduleMinimapDraw()
    schedulePdfVisibilityCheck(150)
  })
  resizeObserver.observe(stage)

  return {
    element: stage,
    worldElement: worldEl,
    renderAll,
    renderItems,
    refreshItem,
    renderFrames,
    renderConnectors,
    renderWorldInk,
    applyViewportTransform,
    renderVisiblePdfPages,
    renderPagesForExport,
    scheduleMinimapDraw,
    getSelection: () => ({
      itemIds: new Set(selection.itemIds),
      groupId: selection.groupId,
      frameId: getPrimaryFrameId(),
      frameIds: new Set(selection.frameIds),
      connectorId: selection.connectorId,
    }),
    clearSelection,
    selectSingleItem,
    selectFrame,
    selectItems(ids) {
      selection.itemIds.clear()
      selection.groupId = null
      selection.frameIds.clear()
      selection.connectorId = null
      for (const id of ids || []) selection.itemIds.add(id)
      syncSelectionClasses()
      notifySelection()
    },
    selectAllItems() {
      const state = getState()
      selection.itemIds.clear()
      selection.groupId = null
      selection.frameIds.clear()
      selection.connectorId = null
      for (const id of Object.keys(state.items || {})) selection.itemIds.add(id)
      for (const id of Object.keys(state.frames || {})) selection.frameIds.add(id)
      syncSelectionClasses()
      notifySelection()
    },
    fitAll,
    fitSelection,
    focusBounds,
    animateToViewport,
    zoomByFactor,
    resetZoom,
    getStageMetrics,
    getViewportCenterWorld() {
      const metrics = getStageMetrics()
      return clientToWorld(metrics.rect.left + metrics.rect.width / 2, metrics.rect.top + metrics.rect.height / 2, getViewport(), metrics)
    },
    focusStage: () => focusStageForShortcuts(null),
    setToolClass(tool) {
      stage.dataset.tool = tool
    },
    destroy() {
      stopEdgeAutoPan()
      cancelCameraAnimation()
      if (laserFrame) cancelAnimationFrame(laserFrame)
      if (zoomSettleTimer) clearTimeout(zoomSettleTimer)
      if (minimapFrame) cancelAnimationFrame(minimapFrame)
      resizeObserver.disconnect()
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      for (const rec of renderedPageMap.values()) rec.abortController?.abort()
      renderedPageMap.clear()
    },
  }
}
