import { projectSourceRects, sourceMappingMatchesRevision, textContentPieces } from './pdfSentenceGeometry.js'
/**
 * PDF.js 기반 연속 스크롤 뷰어
 * - 모든 페이지를 세로로 쌓아 스크롤
 * - 텍스트 레이어로 드래그 선택 지원
 * - IntersectionObserver 기반 lazy 렌더링
 */

import { alignTextLayer, collectTextContent, recoveredTextContent } from './pdfTextLayer.js'
import { pdfResources } from './pdfResources.js'
import {
  percentToUnitRegion,
  computeTargetCropWidthPx,
  createBoundedCropCache,
  renderPageRegionToCanvas,
} from './pdfCrop.js'
import {
  drawCachedPageToCanvas,
  scheduleStoreRenderedPageCanvas,
  getCachedDocDimensions,
  setCachedDocDimensions,
  clearDocumentPageCache,
} from './pdfPageCache.js'
import { t } from './i18n.js'

import './pdfCompatibility.js'
import pdfWorkerUrl from './pdfWorker.js?worker&url'

let pdfjsLib = null
let pdfDoc = null
let currentDocId = null
let widestPageWidth = 0
let pageDimensions = new Map()
let pdfLoadingTask = null
let pdfTextUrl = null
const pdfTextRecoveryCache = new Map()
const pdfNativeTextContentCache = new Map()
const renderedTextLayers = new Map()
let currentScale = 1.5
let pageObserver = null
let loadGeneration = 0
let disposeScrollView = () => {}
let suspended = false
let lastScrollView = null
// renderScrollView가 호출될 때마다(문서 전환, 줌 변경) 증가하는 세대 카운터.
// pdf-page-wrapper DOM 노드는 문서를 바꿔도 새로 만들지 않고 재사용하는데,
// 이전 문서/줌에 대한 _renderPage 호출이 비동기 대기 중일 때 사용자가 빠르게
// 다른 문서를 열면, 그 이전 렌더링이 뒤늦게 끝나면서 이미 새 문서용으로
// 재사용된 wrapper에 옛 canvas/textLayer를 덮어써버리는 경쟁 조건이 있었다.
// 각 _renderPage 호출이 시작 시점의 세대를 기억해뒀다가, DOM을 건드리기 전에
// 현재 세대와 비교해서 다르면(그 사이 새로 renderScrollView가 호출됐다면)
// 조용히 중단한다.
let renderGeneration = 0
let scrollSettleTimer = null
let activeScrolling = false
let scrollSettleListeners = new Set()

function markScrollingActive() {
  activeScrolling = true
  clearTimeout(scrollSettleTimer)
  scrollSettleTimer = setTimeout(settleScrolling, 150)
}

function settleScrolling() {
  clearTimeout(scrollSettleTimer)
  activeScrolling = false
  const listeners = [...scrollSettleListeners]
  scrollSettleListeners.clear()
  for (const fn of listeners) fn()
}

function waitForScrollSettleOrImmediate(isUrgent, signal) {
  if (isUrgent || !activeScrolling || signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => {
      scrollSettleListeners.delete(done)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    scrollSettleListeners.add(done)
    signal?.addEventListener('abort', done, { once: true })
  })
}

export function isActivelyScrolling() {
  return activeScrolling
}

export function waitForScrollSettled(signal) {
  return waitForScrollSettleOrImmediate(false, signal)
}

// Desktop WebViews can lag behind browser releases. Use the matching
// compatibility builds for both the main module and its worker.
async function loadPDFJS() {
  if (pdfjsLib) return pdfjsLib
  pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs')
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  return pdfjsLib
}

export async function loadPDF(url, onProgress) {
  await loadPDFJS()
  const myGeneration = ++loadGeneration
  // WebKit은 파괴된 worker의 진행 중인 렌더를 즉시 reject할 수 있다.
  // 새 문서가 로드되기 시작한 시점부터 기존 렌더를 오래된 작업으로 표시해
  // 정상적인 취소가 페이지 오류나 콘솔 오류로 노출되지 않게 한다.
  renderGeneration++
  disposeScrollView()
  const previousLoadingTask = pdfLoadingTask
  const loadingTask = pdfjsLib.getDocument({ url, ...pdfResources })
  loadingTask.onProgress = progress => {
    if (myGeneration === loadGeneration) onProgress?.(progress)
  }
  pdfLoadingTask = loadingTask

  if (previousLoadingTask && previousLoadingTask !== loadingTask) {
    previousLoadingTask.destroy().catch(() => {})
  }

  let nextPdfDoc
  try {
    nextPdfDoc = await loadingTask.promise
  } catch (error) {
    if (myGeneration !== loadGeneration) return null
    throw error
  }
  if (myGeneration !== loadGeneration) {
    await loadingTask.destroy().catch(() => {})
    return null
  }
  renderGeneration++
  pdfDoc = nextPdfDoc
  widestPageWidth = 0
  const match = String(url).match(/\/api\/(?:pdf-file\/([^/?]+)|library\/([^/?]+)\/pdf)(?:\?|$)/)
  currentDocId = match ? (match[1] || match[2]) : null
  const cachedDims = currentDocId ? getCachedDocDimensions(currentDocId) : null
  pageDimensions = cachedDims || new Map()
  if (cachedDims && cachedDims.size > 0) {
    let maxW = 0
    for (const dim of cachedDims.values()) {
      if (dim.width > maxW) maxW = dim.width
    }
    widestPageWidth = maxW
  }
  pdfTextUrl = currentDocId ? `/api/pdf-text/${currentDocId}` : null
  pdfTextRecoveryCache.clear()
  pdfNativeTextContentCache.clear()
  figureCropCache.clear()
  return pdfDoc.numPages
}

// pageNum이 현재 화면에 렌더링되어 있지 않아도(가상 스크롤로 아직 마운트 전이거나
// 이미 스크롤을 벗어나 언마운트됐어도) 크롭할 수 있도록, DOM의 canvas에 의존하지
// 않고 pdfDoc에서 직접 해당 영역만 크롭 크기 캔버스로 벡터 래스터화한다.
// 문서 어디서든 본문이 "Figure 1"을 언급하면 그 그림이 실제로는 다른 페이지에
// 있을 수 있기 때문에 필요하다. 같은 좌표를 반복 호버할 때 매번 다시 렌더링하지
// 않도록 유한 LRU 캐시에 저장한다(문서를 새로 열면 loadPDF에서 캐시를 비운다).
const figureCropCache = createBoundedCropCache()

function getDocumentUiScale() {
  return Number.parseFloat(document.documentElement?.style?.zoom) || 1
}

export async function renderFigureCrop(pageNum, imgPercent, options = {}) {
  const source = pdfDoc
  if (!source || options.signal?.aborted) return null
  const unitRegion = percentToUnitRegion(imgPercent)
  if (!unitRegion) return null

  const targetWidthPx = Number.isFinite(options.targetWidthPx) && options.targetWidthPx > 0
    ? options.targetWidthPx
    : computeTargetCropWidthPx({
      displayWidth: options.displayWidth,
      dpr: options.dpr ?? (window.devicePixelRatio || 1),
      uiScale: options.uiScale ?? getDocumentUiScale(),
    })

  const cacheKey = `${pageNum}:${unitRegion.left}:${unitRegion.top}:${unitRegion.width}:${unitRegion.height}`
  const cached = figureCropCache.getBest(cacheKey, targetWidthPx)
  if (cached) return cached.dataUrl

  try {
    const page = await source.getPage(pageNum)
    if (source !== pdfDoc || options.signal?.aborted) return null

    const rendered = await renderPageRegionToCanvas(page, unitRegion, {
      targetWidthPx,
      signal: options.signal,
    })
    if (!rendered) return null

    const { canvas, geometry } = rendered
    try {
      if (source !== pdfDoc || options.signal?.aborted) return null
      const dataUrl = canvas.toDataURL('image/png')
      figureCropCache.set(cacheKey, {
        dataUrl,
        width: geometry.width,
        maxedOut: geometry.maxedOut,
      })
      return dataUrl
    } finally {
      canvas.width = canvas.height = 0
    }
  } catch (e) {
    if (options.signal?.aborted || e?.name === 'RenderingCancelledException') return null
    console.error(`Figure crop render failed p.${pageNum}:`, e)
    return null
  }
}

// Text pieces of one page, in scale-1 page coordinates, whether or not it is on screen.
export async function getPageEquationPieces(pageNum) {
  const page = await pdfDoc.getPage(pageNum)
  const viewport = page.getViewport({ scale: 1 })
  const content = pdfNativeTextContentCache.get(pageNum) || await page.getTextContent()
  return { pieces: textContentPieces(content, viewport), width: viewport.width, height: viewport.height }
}

// A bounded, uncached high-res data URL snapshot for arbitrary user drag-captures (AI chat).
export async function renderRegionDataUrl(pageNum, region, options = {}) {
  const source = pdfDoc
  if (!source || options.signal?.aborted) return null
  const targetWidthPx = Number.isFinite(options.targetWidthPx) && options.targetWidthPx > 0
    ? options.targetWidthPx
    : computeTargetCropWidthPx({
      displayWidth: options.displayWidth ?? 640,
      dpr: options.dpr ?? (window.devicePixelRatio || 1),
      uiScale: options.uiScale ?? getDocumentUiScale(),
      minTargetWidth: 1280,
    })
  try {
    const page = await source.getPage(pageNum)
    if (source !== pdfDoc || options.signal?.aborted) return null
    const rendered = await renderPageRegionToCanvas(page, region, {
      targetWidthPx,
      signal: options.signal,
    })
    if (!rendered) return null
    const { canvas } = rendered
    try {
      if (source !== pdfDoc || options.signal?.aborted) return null
      return canvas.toDataURL('image/png')
    } finally {
      canvas.width = canvas.height = 0
    }
  } catch (e) {
    if (options.signal?.aborted || e?.name === 'RenderingCancelledException') return null
    console.error(`Region crop render failed p.${pageNum}:`, e)
    return null
  }
}

// A bounded, uncached snapshot: arbitrary user regions must not fill the figure cache.
export async function renderPinnedCapture(pageNum, region, options = {}) {
  const source = pdfDoc
  if (!source) throw new Error('No PDF loaded')
  const targetWidthPx = Number.isFinite(options.targetWidthPx) && options.targetWidthPx > 0
    ? options.targetWidthPx
    : computeTargetCropWidthPx({
      displayWidth: options.displayWidth ?? 400,
      dpr: options.dpr ?? (window.devicePixelRatio || 1),
      uiScale: options.uiScale ?? getDocumentUiScale(),
      minTargetWidth: 960,
    })
  const page = await source.getPage(pageNum)
  if (source !== pdfDoc) throw new Error('Document changed')
  if (options.signal?.aborted) {
    throw Object.assign(new Error('Capture aborted'), { name: 'AbortError' })
  }
  const rendered = await renderPageRegionToCanvas(page, region, {
    targetWidthPx,
    signal: options.signal,
  })
  if (options.signal?.aborted) {
    throw Object.assign(new Error('Capture aborted'), { name: 'AbortError' })
  }
  if (!rendered) throw new Error('Capture encoding failed')
  const { canvas } = rendered
  try {
    if (source !== pdfDoc) throw new Error('Document changed')
    return await new Promise((resolve, reject) => canvas.toBlob(blob =>
      blob ? resolve(blob) : reject(new Error('Capture encoding failed')), 'image/png'))
  } finally {
    canvas.width = canvas.height = 0
  }
}

/**
 * 연속 스크롤 뷰어 초기화
 * @param {HTMLElement} container  - 스크롤 컨테이너 (#pdf-scroll-container)
 * @param {number}      zoom       - 초기 배율
 * @param {Object}      callbacks
 *   onPageVisible(pageNum)  - 페이지가 뷰포트에 들어올 때마다 호출
 */
export async function renderScrollView(container, zoom, { onPageVisible, onWindowSettled, onLayout, initialPage, preserveCanvas = false } = {}) {
  lastScrollView = { container, zoom, onPageVisible, onWindowSettled }
  if (!pdfDoc || suspended) return
  disposeScrollView(preserveCanvas)
  currentScale = zoom
  renderedTextLayers.clear()
  renderGeneration++
  const myGeneration = renderGeneration

  if (pageObserver) { pageObserver.disconnect(); pageObserver = null }

  const numPages = pdfDoc.numPages
  const jobs = new Map()
  const queue = new Map()
  let pumpTimer = null
  let reconcileFrame = null
  let renderTargets = []
  let resizeObserver
  let renderPriorityPage = 1
  let lastNotifiedPage = null
  const isCurrent = () => myGeneration === renderGeneration

  function release(job, preserveCanvas = false) {
    job.cancelled = true
    painting.delete(job)
    job.hiResController?.abort()
    job.controller.abort()
    job.renderTask?.cancel()
    job.textLayer?.cancel()
    // Release PDF.js operator/image caches as well as the DOM canvas.
    // cleanup() defers while a render is active; retry when cancellation settles.
    job.page?.cleanup()
    renderedTextLayers.delete(job.pageNum)
    // Keep the measured footprint so evicting a page cannot move the scrollbar.
    const inner = job.wrapper.querySelector('.pdf-page-inner')
    if (inner) {
      window.onTextLayerReleased?.(inner.querySelector('.textLayer'), job.pageNum)
      const retained = preserveCanvas ? inner.querySelector('canvas[data-rendered]') : null
      inner.querySelectorAll('canvas').forEach(canvas => {
        if (canvas !== retained) { canvas.width = 0; canvas.height = 0 }
      })
      inner.replaceChildren(...(retained ? [retained] : []))
    }
    if (!preserveCanvas) recordCanvas(job.pageNum, null)
    jobs.delete(job.pageNum)
  }

  const painting = new Set()
  const textJobs = new Set()
  let hiResJob = null
  let evictionFrame = null
  const canvasBytes = new Map()
  const canvasBudget = 192 * 1024 * 1024
  const reclaimThreshold = canvasBudget - 12 * 1024 * 1024
  let retainedBytes = 0
  let previousWindow = ''
  let visibleEnd = 1
  let direction = 1
  let idleTimer = null
  let requestedTextPage = 0

  function recordCanvas(pageNum, canvas) {
    const bytes = canvas ? canvas.width * canvas.height * 4 : 0
    retainedBytes += bytes - (canvasBytes.get(pageNum) || 0)
    if (bytes) canvasBytes.set(pageNum, bytes)
    else canvasBytes.delete(pageNum)
  }

  // Leave room for incoming visible pages. Reclaim at most one backing store
  // per frame, including old-scale bitmaps still displayed after a zoom.
  function scheduleEviction() {
    if (evictionFrame !== null || (retainedBytes <= reclaimThreshold && canvasBytes.size <= 250)) return
    evictionFrame = requestAnimationFrame(() => {
      evictionFrame = null
      if (!isCurrent()) return
      for (const pageNum of canvasBytes.keys()) {
        if (pageNum >= renderPriorityPage - 2 && pageNum <= visibleEnd + 2) continue
        const wrapper = wrappers[pageNum - 1]
        const job = jobs.get(pageNum)
        if ((job && (!job.done || textJobs.has(job) || job === hiResJob)) ||
            protectedPage(wrapper) || wrapper.querySelector('.floating-memo')) continue
        if (job) release(job)
        else {
          const canvas = wrapper.querySelector('canvas[data-rendered]')
          if (canvas) {
            canvas.width = 0
            canvas.height = 0
            canvas.remove()
          }
          recordCanvas(pageNum, null)
        }
        scheduleEviction()
        break
      }
    })
  }
  let initialPageReadyResolve = null
  const initialPageReadyPromise = new Promise(resolve => {
    initialPageReadyResolve = resolve
  })
  const markInitialPageReady = () => {
    if (initialPageReadyResolve) {
      const resolve = initialPageReadyResolve
      initialPageReadyResolve = null
      resolve()
    }
  }
  setTimeout(markInitialPageReady, 1500)

  function releaseTextLayerOnly(job) {
    if (!job || !job.textLayerMounted) return
    job.textLayer?.cancel()
    job.textLayer = null
    job.textAttempted = false
    job.textLayerMounted = false
    renderedTextLayers.delete(job.pageNum)
    const inner = job.wrapper.querySelector('.pdf-page-inner')
    if (inner) {
      const tl = inner.querySelector('.textLayer')
      if (tl) {
        window.onTextLayerReleased?.(tl, job.pageNum)
        tl.replaceChildren()
        delete tl.dataset.segmented
      }
      inner.querySelector('.pdf-highlight-overlay')?.remove()
      inner.querySelector('.pdf-image-overlay-layer')?.remove()
      inner.querySelector('.pdf-citation-overlay-layer')?.remove()
      inner.querySelector('.pdf-figure-ref-overlay-layer')?.remove()
    }
  }

  function downgradeCanvasTo1x(job) {
    if (!job || !job.hiResRendered || !job.viewport) return
    const inner = job.wrapper.querySelector('.pdf-page-inner')
    const currentCanvas = inner?.querySelector('canvas[data-rendered]')
    if (!currentCanvas) return
    const w1x = Math.floor(job.viewport.width)
    const h1x = Math.floor(job.viewport.height)
    if (currentCanvas.width <= w1x && currentCanvas.height <= h1x) {
      job.hiResRendered = false
      job.hiResAttempted = false
      job.needsHiResUpgrade = (job.dpr || 1) > 1.15
      return
    }
    try {
      const downscaled = document.createElement('canvas')
      downscaled.width = w1x
      downscaled.height = h1x
      downscaled.style.width = `${job.viewport.width}px`
      downscaled.style.height = `${job.viewport.height}px`
      downscaled.dataset.rendered = 'true'
      const ctx = downscaled.getContext('2d')
      if (ctx) {
        ctx.drawImage(currentCanvas, 0, 0, w1x, h1x)
        inner.replaceChild(downscaled, currentCanvas)
        currentCanvas.width = 0
        currentCanvas.height = 0
        job.hiResRendered = false
        job.hiResAttempted = false
        job.needsHiResUpgrade = (job.dpr || 1) > 1.15
      }
    } catch {}
  }

  function protectedPage(wrapper) {
    if (wrapper.contains(document.activeElement)) return true
    const selection = window.getSelection()
    return selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(wrapper)
  }

  let lastToolsWindow = ''
  function idleWork() {
    idleTimer = null
    if (!isCurrent() || activeScrolling) return
    if (lastToolsWindow !== previousWindow) {
      lastToolsWindow = previousWindow
      onWindowSettled?.(renderPriorityPage, visibleEnd)
    }
    // Only one expensive operation per task, including bitmap downsampling.
    for (const job of jobs.values()) {
      if (!job.done || textJobs.has(job) || job === hiResJob || protectedPage(job.wrapper)) continue
      const distance = Math.max(renderPriorityPage - job.pageNum, job.pageNum - visibleEnd)
      if (distance <= 2) continue
      if (job.hiResRendered) {
        downgradeCanvasTo1x(job)
        recordCanvas(job.pageNum, job.wrapper.querySelector('canvas[data-rendered]'))
        if (job.hiResRendered) continue
      } else if (distance > 3 && job.textLayerMounted && !job.wrapper.querySelector('.floating-memo')) {
        releaseTextLayerOnly(job)
      } else continue
      scheduleIdle()
      break
    }
    scheduleDetails()
  }

  function scheduleIdle() {
    if (!isCurrent()) return
    if (activeScrolling) scrollSettleListeners.add(scheduleIdle)
    else if (idleTimer === null) idleTimer = setTimeout(idleWork, 16)
  }

  function scheduleDetails() {
    if (!isCurrent()) return
    const pages = new Set([requestedTextPage])
    for (let page = renderPriorityPage; page <= visibleEnd; page++) pages.add(page)
    for (const page of [visibleEnd + 1, renderPriorityPage - 1]) pages.add(page)
    for (const page of pages) {
      const job = jobs.get(page)
      if (!job?.done || !job.canvasRendered) continue
      if (!activeScrolling && !hiResJob && job.needsHiResUpgrade && !job.hiResAttempted &&
          page >= renderPriorityPage && page <= visibleEnd) {
        hiResJob = job
        job.hiResAttempted = true
        const controller = new AbortController()
        job.hiResController = controller
        _upgradeDeferredHiResCanvas(job, myGeneration, controller.signal).finally(() => {
          hiResJob = null
          job.hiResController = null
          if (!isCurrent()) return
          if (!job.cancelled) {
            if (controller.signal.aborted) job.hiResAttempted = false
            recordCanvas(page, job.wrapper.querySelector('canvas[data-rendered]'))
          }
          scheduleEviction()
          scheduleIdle()
        })
      }
      if (job.textLayerMounted || job.textAttempted || (activeScrolling && requestedTextPage !== page)) continue
      if (textJobs.size >= (requestedTextPage === page ? 2 : 1)) continue
      textJobs.add(job)
      job.textAttempted = true
      _mountDeferredTextLayer(job, myGeneration).finally(() => {
        textJobs.delete(job)
        if (!isCurrent() || job.cancelled) return
        if (job.controller.signal.aborted) {
          job.controller = new AbortController()
          job.textLayerDiv.replaceChildren()
          job.textLayer = null
          job.textAttempted = false
          job.wrapper.querySelectorAll('.pdf-text-recovery-notice').forEach(notice => notice.remove())
        }
        if (requestedTextPage === page) requestedTextPage = 0
        job.interactive = false
        scheduleEviction()
        scheduleIdle()
      })
    }
  }

  function requestText(event) {
    const wrapper = event.target.closest?.('.pdf-page-wrapper')
    if (!wrapper) return
    requestedTextPage = Number(wrapper.dataset.page)
    const job = jobs.get(requestedTextPage)
    if (job?.textLayerMounted) {
      requestedTextPage = 0
      return
    }
    if (job) job.interactive = true
    scheduleDetails()
  }

  function scheduleRender() {
    if (pumpTimer !== null || !queue.size || !isCurrent()) return
    pumpTimer = setTimeout(() => {
      pumpTimer = null
      while (painting.size < 2 && queue.size && isCurrent()) {
        const [pageNum, wrapper] = queue.entries().next().value
        queue.delete(pageNum)
        if (jobs.has(pageNum)) continue
        if (retainedBytes >= canvasBudget && (pageNum < renderPriorityPage || pageNum > visibleEnd)) continue
        const job = { wrapper, pageNum, controller: new AbortController() }
        jobs.set(pageNum, job)
        painting.add(job)
        _renderPage(wrapper, pageNum, myGeneration, job, canvas => {
          recordCanvas(pageNum, canvas)
          scheduleEviction()
          if (pageNum >= renderPriorityPage && pageNum <= visibleEnd) markInitialPageReady()
        }).finally(() => {
          painting.delete(job)
          if (job.cancelled && !jobs.has(pageNum)) job.page?.cleanup()
          if (!isCurrent()) return
          if (!job.cancelled) {
            job.done = true
            scheduleEviction()
            scheduleIdle()
          }
          scheduleRender()
        })
      }
    }, 0)
  }

  function reconcileRenderWindow() {
    reconcileFrame = null
    if (!isCurrent() || !renderTargets.length) return
    const viewport = container.getBoundingClientRect()
    if (!viewport.height) return
    let low = 0
    let high = renderTargets.length - 1
    while (low < high) {
      const middle = (low + high) >>> 1
      if (renderTargets[middle].getBoundingClientRect().bottom <= viewport.top) low = middle + 1
      else high = middle
    }
    const first = low + 1
    let last = first
    while (last < numPages && renderTargets[last].getBoundingClientRect().top < viewport.bottom) last++
    if (first !== renderPriorityPage) direction = Math.sign(first - renderPriorityPage)
    const key = first + '/' + last + '/' + direction
    if (key === previousWindow) return
    // Scrolling before the first frame only held the zoom anchor or went to the saved page.
    // The reader is not scrolling, so it must not hold back this render.
    if (!previousWindow) settleScrolling()
    previousWindow = key
    renderPriorityPage = first
    visibleEnd = last
    const firstQueued = Math.max(1, first - (direction < 0 ? 3 : 1))
    const lastQueued = Math.min(numPages, last + (direction > 0 ? 3 : 1))
    queue.clear()
    function enqueue(page) {
      if (!jobs.has(page)) queue.set(page, wrappers[page - 1])
    }
    for (let page = first; page <= last; page++) enqueue(page)
    const waitingForVisible = queue.size > 0
    for (let step = 1; step <= 3; step++) {
      if (direction > 0 && last + step <= lastQueued) enqueue(last + step)
      if (direction < 0 && first - step >= firstQueued) enqueue(first - step)
    }
    if (direction > 0 && firstQueued < first) enqueue(firstQueued)
    if (direction < 0 && lastQueued > last) enqueue(lastQueued)
    const outside = job => job.pageNum < firstQueued || job.pageNum > lastQueued
    for (const job of painting) {
      const visible = job.pageNum >= first && job.pageNum <= last
      if (visible || protectedPage(job.wrapper)) continue
      if (outside(job) || (waitingForVisible && painting.size >= 2)) {
        // PDF.js getPage() is shared and cannot be aborted. Its late result is
        // ignored, and the destination can use the slot immediately.
        release(job, true)
        if (!outside(job)) enqueue(job.pageNum)
      }
    }
    for (const job of textJobs) {
      if (!outside(job) || job.controller.signal.aborted || protectedPage(job.wrapper)) continue
      job.controller.abort()
      job.textLayer?.cancel()
    }
    if (hiResJob && (hiResJob.pageNum < first || hiResJob.pageNum > last)) {
      hiResJob.hiResController.abort()
      hiResJob.renderTask?.cancel()
    }
    scheduleEviction()
    scheduleRender()
    scheduleIdle()
    if (first !== lastNotifiedPage) {
      lastNotifiedPage = first
      onPageVisible?.(first)
    }
  }

  function requestReconcile() {
    if (reconcileFrame === null && isCurrent()) reconcileFrame = requestAnimationFrame(reconcileRenderWindow)
  }
  function onScroll() {
    markScrollingActive()
    scrollSettleListeners.add(scheduleIdle)
    requestReconcile()
  }

  disposeScrollView = (preserveCanvas = false) => {
    pageObserver?.disconnect()
    clearTimeout(idleTimer)
    scrollSettleListeners.delete(scheduleIdle)
    container.removeEventListener('pointerdown', requestText)
    clearTimeout(pumpTimer)
    cancelAnimationFrame(reconcileFrame)
    cancelAnimationFrame(evictionFrame)
    container.removeEventListener('scroll', onScroll)
    resizeObserver?.disconnect()
    queue.clear()
    for (const job of jobs.values()) release(job, preserveCanvas)
    // Also release retained pages that have not entered the new render queue.
    if (!preserveCanvas) {
      container.querySelectorAll('.pdf-page-inner canvas').forEach(canvas => {
        canvas.width = 0
        canvas.height = 0
        canvas.remove()
      })
    }
  }

  // Reserve each page's real dimensions before restoring a saved position.
  // If localStorage already has page 1's dimensions for this document, compute all
  // viewports synchronously in 0ms without awaiting any PDF.js worker getPage() calls!
  // On first-ever open of a large document (>32 pages), measure only page 1 immediately
  // so first screen paint is not delayed by 8 sequential worker round-trips.
  const renderingDoc = pdfDoc
  let viewports
  try {
    const dimensions = pageDimensions
    viewports = []
    let dimensionsChanged = false
    const hasCachedPrimaryDim = dimensions.has(1)
    const sampleLimit = hasCachedPrimaryDim
      ? 0
      : (numPages > 32 ? 1 : numPages)
    for (let start = 1; start <= sampleLimit; start += 16) {
      if (!isCurrent()) return
      let requested = false
      const batch = await Promise.all(Array.from({ length: Math.min(16, sampleLimit - start + 1) }, async (_, index) => {
        const pageNum = start + index
        if (!dimensions.has(pageNum)) {
          requested = true
          const page = await renderingDoc.getPage(pageNum)
          const { width, height } = page.getViewport({ scale: 1 })
          dimensions.set(pageNum, { width, height })
          dimensionsChanged = true
        }
        const { width, height } = dimensions.get(pageNum)
        return { width: width * zoom, height: height * zoom }
      }))
      viewports.push(...batch)
      if (requested && start + 16 <= sampleLimit) await new Promise(resolve => setTimeout(resolve, 0))
    }
    if (numPages > sampleLimit) {
      const fallbackDim = dimensions.get(1) || { width: 595, height: 841 }
      for (let pageNum = sampleLimit + 1; pageNum <= numPages; pageNum++) {
        const dim = dimensions.get(pageNum) || fallbackDim
        viewports.push({ width: dim.width * zoom, height: dim.height * zoom })
      }
    }
    if (dimensionsChanged && currentDocId) {
      setCachedDocDimensions(currentDocId, dimensions)
    }
  } catch (error) {
    if (!isCurrent()) return
    throw error
  }
  if (!isCurrent()) return

  widestPageWidth = viewports.reduce((maximum, viewport) => Math.max(maximum, viewport.width / zoom), 0)
  let wrappers = container.querySelectorAll('.pdf-page-wrapper')

  const wrapperShapeMatches = wrappers.length === numPages
    && Array.from(wrappers).every((wrapper, index) => Number(wrapper.dataset.page) === index + 1)
  if (!wrapperShapeMatches) {
    container.querySelectorAll('.pdf-page-wrapper').forEach(wrapper => wrapper.remove())
    wrappers = container.querySelectorAll('.pdf-page-wrapper')
  }

  if (wrappers.length === 0) {
    // ─── placeholder 생성 (기존에 없는 경우만) ───────────────────────────
    for (let i = 1; i <= numPages; i++) {
      const wrapper = document.createElement('div')
      wrapper.className = 'pdf-page-wrapper'
      wrapper.dataset.page = i

      const inner = document.createElement('div')
      inner.className = 'pdf-page-inner'
      inner.dataset.page = i
      wrapper.appendChild(inner)
      container.appendChild(wrapper)
    }
    wrappers = container.querySelectorAll('.pdf-page-wrapper')
  }

  wrappers.forEach((wrapper, index) => {
    const { width, height } = viewports[index]
    wrapper.style.minHeight = `${height}px`
    const inner = wrapper.querySelector('.pdf-page-inner')
    const retained = preserveCanvas ? inner.querySelector('canvas[data-rendered]') : null
    inner.replaceChildren(...(retained ? [retained] : []))
    if (retained) {
      recordCanvas(index + 1, retained)
      retained.style.width = `${width}px`
      retained.style.height = `${height}px`
    }
    inner.style.boxSizing = 'content-box'
    inner.style.width = `${width}px`
    inner.style.height = `${height}px`
    const transBlock = wrapper.parentElement?.querySelector('.trans-page-block')
    if (transBlock) transBlock.style.height = `${Math.floor(height)}px`
  })
  // Runs before the browser can paint the new page sizes.
  onLayout?.()

  if (initialPage > 1) scrollToPage(container, initialPage, { instant: true })
  pageObserver = new IntersectionObserver(requestReconcile, { root: container, threshold: [0, 0.01, 1] })
  renderTargets = Array.from(wrappers, wrapper => wrapper.closest('.page-pair') || wrapper)
  container.addEventListener('scroll', onScroll, { passive: true })
  container.addEventListener('pointerdown', requestText, { passive: true })
  resizeObserver = new ResizeObserver(requestReconcile)
  resizeObserver.observe(container)
  requestReconcile()
  wrappers.forEach(w => {
    // Margin memos may extend below or beside the PDF itself. Keep the page
    // alive while any part of its reading row is in the render window.
    pageObserver.observe(w.closest('.page-pair') || w)
  })
  await initialPageReadyPromise
}

async function _mountDeferredTextLayer(job, generation) {
  const stale = () => generation !== renderGeneration || job.cancelled || job.controller.signal.aborted
  if (stale() || job.textLayerMounted || !job.page || !job.viewport || !job.textLayerDiv) return
  const { pageNum, page, viewport, textLayerDiv, wrapper } = job
  const inner = wrapper.querySelector('.pdf-page-inner')
  if (!inner) return
  const textUrl = pdfTextUrl
  try {
    let textContent
    let recovery
    if (textUrl) {
      if (pdfTextRecoveryCache.has(pageNum)) {
        recovery = pdfTextRecoveryCache.get(pageNum)
      } else {
        try {
          const response = await fetch(`${textUrl}/${pageNum}?nonblocking=true`, { signal: job.controller.signal })
          if (!response.ok) throw new Error(`PDF text recovery: HTTP ${response.status}`)
          recovery = await response.json()
          if (recovery && !recovery.pending) {
            pdfTextRecoveryCache.set(pageNum, recovery)
          }
        } catch (error) {
          if (stale()) return
          console.warn(`PDF text recovery p.${pageNum}; using native text:`, error)
          textLayerDiv.dataset.recoveryError = 'parser_unavailable'
        }
        if (stale()) return
      }
    }
    textLayerDiv.dataset.sourceRevision = recovery?.layout?.layout_revision || recovery?.layout?.source_revision || ''
    // Unmapped glyphs alone (e.g. MinerU LaTeX) fall back to text alignment and
    // keep the parser's order; only an actual order doubt needs the reader's review.
    if (recovery?.layout?.reasons?.some(reason => reason !== 'source_mapping_failed')) {
      const notice = document.createElement('div')
      notice.className = 'pdf-text-recovery-notice'
      notice.setAttribute('role', 'status')
      notice.textContent = t('errors:pdf_reading_order_review')
      inner.appendChild(notice)
    }
    if (recovery?.recovery) {
      textContent = recoveredTextContent(recovery.spans || [], viewport)
      textLayerDiv.dataset.recovery = recovery.recovery
      if (recovery.error) {
        textLayerDiv.dataset.recoveryError = recovery.error
        const notice = document.createElement('div')
        notice.className = 'pdf-text-recovery-notice'
        notice.setAttribute('role', 'status')
        notice.textContent = t(`errors:${recovery.error}`)
        inner.appendChild(notice)
      }
    } else if (pdfNativeTextContentCache.has(pageNum)) {
      textContent = pdfNativeTextContentCache.get(pageNum)
    } else {
      try {
        textContent = await page.getTextContent()
      } catch (error) {
        console.warn('getTextContent failed, trying streamTextContent:', error)
        textContent = await collectTextContent(page.streamTextContent())
      }
      if (textContent) pdfNativeTextContentCache.set(pageNum, textContent)
    }
    if (stale()) return
    // A recovery response can arrive in the middle of a new scroll gesture.
    await waitForScrollSettleOrImmediate(job.interactive, job.controller.signal)
    if (stale()) return
    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container: textLayerDiv,
      viewport,
    })
    job.textLayer = textLayer
    await textLayer.render()
    textLayerDiv.style.width = `${viewport.rawDims.pageWidth * viewport.scale * viewport.userUnit}px`
    textLayerDiv.style.height = `${viewport.rawDims.pageHeight * viewport.scale * viewport.userUnit}px`
    if (stale()) return
    await waitForScrollSettleOrImmediate(job.interactive, job.controller.signal)
    if (stale()) return
    alignTextLayer(textLayer, textContent, viewport, textLayerDiv)
    job.textLayerMounted = true
    renderedTextLayers.set(pageNum, { textLayer, textContent, viewport, container: textLayerDiv, generation })

    if (!stale() && window.onTextLayerRendered) {
      window.onTextLayerRendered(textLayerDiv, pageNum)
    }
  } catch (e) {
    if (stale()) return
    console.warn(`TextLayer p.${pageNum}:`, e.message)
  }
}

async function _upgradeDeferredHiResCanvas(job, generation, signal) {
  const stale = () => generation !== renderGeneration || job.cancelled || signal.aborted
  if (stale() || !job.needsHiResUpgrade || !job.renderCanvasAtScale || !job.dpr) return
  const inner = job.wrapper?.querySelector('.pdf-page-inner')
  if (!inner) return
  try {
    const hiResCanvas = document.createElement('canvas')
    const hiOk = await job.renderCanvasAtScale(hiResCanvas, job.dpr, signal)
    if (!hiOk || stale()) {
      hiResCanvas.width = 0
      hiResCanvas.height = 0
      return
    }
    hiResCanvas.dataset.rendered = 'true'
    const currentCanvas = inner.querySelector('canvas[data-rendered]')
    if (currentCanvas && currentCanvas.parentNode === inner) {
      inner.replaceChild(hiResCanvas, currentCanvas)
      currentCanvas.width = 0
      currentCanvas.height = 0
    }
    job.needsHiResUpgrade = false
    job.hiResRendered = true
  } catch {}
}

async function _renderPage(wrapper, pageNum, generation, job, onCanvasReady) {
  const stale = () => generation !== renderGeneration || job.cancelled
  if (stale()) return
  const inner = wrapper.querySelector('.pdf-page-inner')
  const docId = currentDocId
  // Paint offscreen; the previous bitmap remains visible until replacement.
  try {
    const dpr = window.devicePixelRatio || 1
    const useTwoStagePreview = dpr > 1.15
    const firstPassRatio = useTwoStagePreview ? 1 : dpr
    const cachedDim = pageDimensions.get(pageNum) || pageDimensions.get(1)
    let earlyCacheRendered = false
    let canvas = null
    let textLayerDiv = null
    // After a zoom the old bitmap still fills the page. A first pass with fewer pixels would only
    // blur it until the full-resolution render, so let the old bitmap stand in for the first pass.
    const previous = inner.querySelector('canvas[data-rendered]')
    const keepsBitmap = Boolean(useTwoStagePreview && cachedDim && previous?.width >= Math.floor(cachedDim.width * currentScale))

    // Fast path: if we know the page dimensions and have a cached bitmap in L1/IndexedDB,
    // draw and mount the cached canvas BEFORE awaiting pdfDoc.getPage(pageNum) from the worker!
    if (docId && cachedDim && !keepsBitmap) {
      const estWidth = cachedDim.width * currentScale
      const estHeight = cachedDim.height * currentScale
      const targetPixelW = Math.floor(estWidth * firstPassRatio)
      const targetPixelH = Math.floor(estHeight * firstPassRatio)
      const fastCanvas = document.createElement('canvas')
      fastCanvas.style.width = `${estWidth}px`
      fastCanvas.style.height = `${estHeight}px`
      const hit = await drawCachedPageToCanvas(docId, pageNum, fastCanvas, targetPixelW, targetPixelH)
      if (stale()) {
        fastCanvas.width = 0
        fastCanvas.height = 0
        return
      }
      if (hit) {
        earlyCacheRendered = true
        canvas = fastCanvas
        textLayerDiv = document.createElement('div')
        textLayerDiv.className = 'textLayer'
        textLayerDiv.style.width = `${estWidth}px`
        textLayerDiv.style.height = `${estHeight}px`
        textLayerDiv.style.setProperty('--scale-factor', currentScale)
        textLayerDiv.style.setProperty('--user-unit', 1)
        job.textLayerDiv = textLayerDiv

        inner.style.width = `${estWidth}px`
        inner.style.height = `${estHeight}px`
        wrapper.style.minHeight = ''
        const transBlock = wrapper.parentElement?.querySelector('.trans-page-block')
        // A zoom preview (main.js) owns the translation height while the page is transformed.
        if (transBlock && !wrapper.style.transform) transBlock.style.height = `${Math.floor(estHeight)}px`

        canvas.dataset.rendered = 'true'
        job.canvasRendered = true
        job.dpr = dpr
        job.needsHiResUpgrade = useTwoStagePreview
        job.hiResRendered = !useTwoStagePreview && dpr > 1.15
        window.onTextLayerReleased?.(inner.querySelector('.textLayer'), pageNum)
        inner.querySelectorAll('canvas').forEach(previous => { previous.width = 0; previous.height = 0 })
        inner.replaceChildren(canvas, textLayerDiv)
        onCanvasReady?.(canvas)
      }
    }

    const page = await pdfDoc.getPage(pageNum)
    if (stale()) return
    job.page = page
    const baseViewport = page.getViewport({ scale: 1 })
    const prevDim = pageDimensions.get(pageNum)
    const dimMismatch = !prevDim
      || Math.abs(prevDim.width - baseViewport.width) > 0.5
      || Math.abs(prevDim.height - baseViewport.height) > 0.5
    if (dimMismatch) {
      pageDimensions.set(pageNum, { width: baseViewport.width, height: baseViewport.height })
      if (docId) setCachedDocDimensions(docId, pageDimensions)
    }
    const viewport = page.getViewport({ scale: currentScale })
    job.viewport = viewport

    if (earlyCacheRendered && (canvas.width !== Math.floor(viewport.width * firstPassRatio)
      || canvas.height !== Math.floor(viewport.height * firstPassRatio))) {
      // Page dimensions differed from fallback page 1 dimension; sync layout & re-render at exact viewport
      earlyCacheRendered = false
    }

    if (!earlyCacheRendered) {
      // 캔버스
      canvas = keepsBitmap ? previous : document.createElement('canvas')
      canvas.style.width  = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`

      // 텍스트 레이어 (드래그 선택)
      textLayerDiv = document.createElement('div')
      textLayerDiv.className = 'textLayer'
      textLayerDiv.style.width  = `${viewport.width}px`
      textLayerDiv.style.height = `${viewport.height}px`
      textLayerDiv.style.setProperty('--scale-factor', viewport.scale)
      textLayerDiv.style.setProperty('--user-unit', viewport.userUnit)
      job.textLayerDiv = textLayerDiv

      inner.style.width = `${viewport.width}px`
      inner.style.height = `${viewport.height}px`
      wrapper.style.minHeight = ''

      // 번역 블록의 높이를 실제 렌더링된 PDF 높이와 동기화
      const transBlock = wrapper.parentElement?.querySelector('.trans-page-block')
      if (transBlock && !wrapper.style.transform) {
        transBlock.style.height = `${Math.floor(viewport.height)}px`
      }
    } else if (textLayerDiv) {
      textLayerDiv.style.setProperty('--scale-factor', viewport.scale)
      textLayerDiv.style.setProperty('--user-unit', viewport.userUnit)
    }

    // 캔버스 렌더링: 전공서적 등 대형 문서에서는 1x 해상도(픽셀 수 1/4, 약 4배 빠른 속도)로
    // 먼저 즉시 화면에 띄워 빈 페이지 대기 시간을 없애고, 스크롤이 멈춘 뒤 현재 보고 있는
    // 페이지일 때만 Retina(dpr) 고해상도로 조용히 업그레이드한다 (네이티브 PDF 뷰어 2단계 타일링 원리).
    const renderCanvasAtScale = async (targetCanvas, pixelRatio, signal = job.controller.signal) => {
      const targetW = Math.floor(viewport.width * pixelRatio)
      const targetH = Math.floor(viewport.height * pixelRatio)
      targetCanvas.width = targetW
      targetCanvas.height = targetH
      targetCanvas.style.width = `${viewport.width}px`
      targetCanvas.style.height = `${viewport.height}px`

      const triedPreviewSize = cachedDim && pixelRatio === firstPassRatio
        && Math.floor(cachedDim.width * currentScale * pixelRatio) === targetW
        && Math.floor(cachedDim.height * currentScale * pixelRatio) === targetH
      if (docId && !triedPreviewSize) {
        const cachedHit = await drawCachedPageToCanvas(docId, pageNum, targetCanvas, targetW, targetH)
        if (stale() || signal.aborted) return false
        if (cachedHit) return true
      }

      let renderedOffscreen = false
      if (typeof OffscreenCanvas === 'function') {
        try {
          const offscreen = new OffscreenCanvas(targetW, targetH)
          const offCtx = offscreen.getContext('2d')
          if (offCtx) {
            offCtx.scale(pixelRatio, pixelRatio)
            job.renderTask = page.render({ canvasContext: offCtx, viewport })
            await job.renderTask.promise
            if (stale()) return false
            const bitmap = offscreen.transferToImageBitmap()
            const ctx = targetCanvas.getContext('2d')
            if (ctx) {
              ctx.drawImage(bitmap, 0, 0)
              bitmap.close?.()
              renderedOffscreen = true
            } else {
              bitmap.close?.()
            }
          }
        } catch {
          renderedOffscreen = false
        }
      }
      if (stale() || signal.aborted) return false
      if (!renderedOffscreen) {
        const ctx = targetCanvas.getContext('2d')
        ctx.scale(pixelRatio, pixelRatio)
        job.renderTask = page.render({ canvasContext: ctx, viewport })
        await job.renderTask.promise
      }
      if (stale()) return false
      if (docId) {
        scheduleStoreRenderedPageCanvas(docId, pageNum, targetCanvas, targetW, targetH)
      }
      return true
    }

    job.renderCanvasAtScale = renderCanvasAtScale
    job.dpr = dpr
    job.needsHiResUpgrade = useTwoStagePreview
    if (!earlyCacheRendered) {
      const firstOk = keepsBitmap || await renderCanvasAtScale(canvas, firstPassRatio)
      if (!firstOk || stale()) { canvas.width = 0; canvas.height = 0; return }

      canvas.dataset.rendered = 'true'
      job.canvasRendered = true
      job.hiResRendered = keepsBitmap && canvas.width > Math.floor(viewport.width)
      window.onTextLayerReleased?.(inner.querySelector('.textLayer'), pageNum)
      inner.querySelectorAll('canvas').forEach(old => { if (old !== canvas) { old.width = 0; old.height = 0 } })
      inner.replaceChildren(canvas, textLayerDiv)
      onCanvasReady?.(canvas)
    }


  } catch (e) {
    if (stale()) return
    if (!inner.querySelector('canvas[data-rendered]')) {
      inner.innerHTML = `<div class="page-render-error">페이지 ${pageNum} 오류</div>`
    }
    console.error(`Render p.${pageNum}:`, e)
  }
}

/** Re-measure native text after UI/browser zoom without replacing selection nodes. */
export function refreshTextLayerGeometry(onUpdated) {
  for (const [pageNum, layer] of renderedTextLayers) {
    if (layer.generation !== renderGeneration || !layer.container.isConnected) {
      renderedTextLayers.delete(pageNum)
      continue
    }
    alignTextLayer(layer.textLayer, layer.textContent, layer.viewport, layer.container)
    onUpdated?.(layer.container, pageNum)
  }
}

/** 특정 페이지 wrapper로 스크롤 */
export function scrollToPage(container, pageNum, { instant = false } = {}) {
  const el = container.querySelector(`[data-page="${pageNum}"]`)
  if (el) el.scrollIntoView({ behavior: instant ? 'instant' : 'smooth', block: 'start' })
}

/** 줌 변경 후 전체 재렌더링 */
export async function reRenderAll(container, newZoom, callbacks) {
  currentScale = newZoom
  await renderScrollView(container, newZoom, { ...callbacks, preserveCanvas: true })
}

export function clearPdfTextRecoveryCache(docId = null) {
  pdfTextRecoveryCache.clear()
  if (docId) {
    void clearDocumentPageCache(docId)
  }
}

export function setScale(s) { currentScale = s }
export function getScale()  { return currentScale }
export function getTotalPages() { return pdfDoc ? pdfDoc.numPages : 0 }

/** PDF.js 목차(Outline) 비동기 추출 함수 */
export async function getPDFOutline() {
  if (!pdfDoc) return null
  try {
    const outline = await pdfDoc.getOutline()
    if (!outline || outline.length === 0) return null

    async function resolveItems(items) {
      const resolved = []
      for (const item of items) {
        let pageNum = null
        if (item.dest) {
          try {
            let destObj = item.dest
            if (typeof destObj === 'string') {
              destObj = await pdfDoc.getDestination(destObj)
            }
            if (Array.isArray(destObj) && destObj.length > 0) {
              const ref = destObj[0]
              if (ref && typeof ref === 'object') {
                const pageIndex = await pdfDoc.getPageIndex(ref)
                pageNum = pageIndex + 1
              } else if (typeof ref === 'number') {
                pageNum = ref + 1
              }
            }
          } catch (e) {
            console.warn("Failed to resolve destination for outline item:", item.title, e)
          }
        }
        const subItems = (item.items && item.items.length > 0) ? await resolveItems(item.items) : []
        resolved.push({
          title: item.title,
          pageNum: pageNum,
          items: subItems
        })
      }
      return resolved
    }

    return await resolveItems(outline)
  } catch (err) {
    console.error("Error loading PDF outline:", err)
    return null
  }
}

export function sourceMappingRects(pageNum, mapping) {
  const layer = renderedTextLayers.get(Number(pageNum))
  if (!layer || !sourceMappingMatchesRevision(mapping, layer.container.dataset.sourceRevision)) return []
  return projectSourceRects(mapping, layer.viewport)
}


export function suspendPDFRendering() {
  suspended = true
  renderGeneration++
  disposeScrollView()
  renderedTextLayers.clear()
  figureCropCache.clear()
}
export async function resumePDFRendering() {
  if (!suspended) return
  suspended = false
  if (!lastScrollView) return
  const { container, zoom, onPageVisible, onWindowSettled } = lastScrollView
  const top = container.scrollTop
  const resuming = renderScrollView(container, zoom, { onPageVisible, onWindowSettled })
  const token = renderGeneration
  await resuming
  if (token !== renderGeneration || suspended) return
  container.scrollTop = top
}
export async function renderPDFThumbnail(pageNum, canvas) {
  if (!pdfDoc || suspended) return
  const source = pdfDoc
  const page = await source.getPage(pageNum)
  if (source !== pdfDoc || suspended || !canvas.isConnected) return
  const viewport = page.getViewport({ scale: 110 / page.getViewport({ scale: 1 }).width })
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
}

// Read text independently of lazy canvas rendering for workspace find.
export async function getPDFPageText(pageNumber, signal) {
  const document = pdfDoc
  if (!document) return ''
  const rendered = renderedTextLayers.get(pageNumber)?.textContent
  if (rendered) return rendered.items.map(item => item.str + (item.hasEOL ? ' ' : '')).join('')
  if (pdfTextUrl) {
    try {
      const response = await fetch(`${pdfTextUrl}/${pageNumber}?nonblocking=true`, { signal })
      if (response.ok) {
        const recovered = await response.json()
        if (recovered.recovery && recovered.spans?.length) return recovered.spans.map(span => span.text + (span.hasEOL ? ' ' : '')).join('')
      }
    } catch (error) { if (signal?.aborted) throw error }
  }
  const page = await document.getPage(pageNumber)
  const content = await page.getTextContent()
  return content.items.map(item => item.str + (item.hasEOL ? ' ' : '')).join('')
}
export function getPDFPageDimensions(pageNumber) {
  return pageDimensions.get(pageNumber) || pageDimensions.get(1) || { width: 595, height: 841 }
}

export async function getPDFPageWidth(pageNumber = 1) {
  if (!pdfDoc) return null
  return widestPageWidth || (await pdfDoc.getPage(pageNumber)).getViewport({ scale: 1 }).width
}
