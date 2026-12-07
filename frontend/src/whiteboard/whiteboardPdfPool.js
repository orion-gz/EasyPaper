/**
 * Multi-document PDF.js LRU pool + Viewport LOD renderer for Research Whiteboard.
 * Reuses EasyPaper's persistent L1/L2 pdfPageCache and local pdfResources bundle.
 */

import { pdfResources } from '../pdfResources.js'
import {
  drawCachedPageToCanvas,
  scheduleStoreRenderedPageCanvas,
  getCachedDocDimensions,
  setCachedDocDimensions,
} from '../pdfPageCache.js'
import '../pdfCompatibility.js'
import pdfWorkerUrl from '../pdfWorker.js?worker&url'

const MAX_OPEN_DOCS = 6
const MAX_CONCURRENT_RENDERS = 2

let pdfjsLib = null
const openDocs = new Map() // docId -> { promise, doc, loadingTask, lastUsed }
const dimPromises = new Map()
const renderQueue = []
let activeRenders = 0

async function ensurePdfJs() {
  if (pdfjsLib) return pdfjsLib
  pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs')
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  return pdfjsLib
}

function evictOldestDoc() {
  while (openDocs.size > MAX_OPEN_DOCS) {
    let oldestKey = null
    let oldestTime = Infinity
    for (const [key, entry] of openDocs.entries()) {
      if (entry.lastUsed < oldestTime) {
        oldestTime = entry.lastUsed
        oldestKey = key
      }
    }
    if (!oldestKey) break
    const evicted = openDocs.get(oldestKey)
    openDocs.delete(oldestKey)
    evicted?.loadingTask?.destroy?.().catch(() => {})
    evicted?.doc?.destroy?.().catch(() => {})
  }
}

export async function getPdfDocument(docId) {
  const existing = openDocs.get(docId)
  if (existing) {
    existing.lastUsed = Date.now()
    return existing.promise
  }
  const lib = await ensurePdfJs()
  const loadingTask = lib.getDocument({
    url: `/api/library/${encodeURIComponent(docId)}/pdf`,
    ...pdfResources,
  })
  const entry = {
    loadingTask,
    doc: null,
    lastUsed: Date.now(),
    promise: loadingTask.promise.then(doc => {
      entry.doc = doc
      return doc
    }).catch(err => {
      if (openDocs.get(docId) === entry) openDocs.delete(docId)
      throw err
    }),
  }
  openDocs.set(docId, entry)
  evictOldestDoc()
  return entry.promise
}

export async function getWhiteboardDocDimensions(docId) {
  const cached = getCachedDocDimensions(docId)
  if (cached && cached.size > 0) return cached
  if (dimPromises.has(docId)) return dimPromises.get(docId)

  const promise = (async () => {
    try {
      const pdfDoc = await getPdfDocument(docId)
      const dims = new Map()
      const total = pdfDoc.numPages || 0
      // Probe page 1 first, then remaining pages in small parallel batches
      for (let i = 1; i <= total; i++) {
        const page = await pdfDoc.getPage(i)
        const vp = page.getViewport({ scale: 1 })
        dims.set(i, { width: vp.width, height: vp.height })
      }
      if (dims.size > 0) setCachedDocDimensions(docId, dims)
      return dims
    } catch {
      return new Map()
    } finally {
      dimPromises.delete(docId)
    }
  })()
  dimPromises.set(docId, promise)
  return promise
}

/**
 * Bucket target pixel widths by zoom level so L1/L2 pdfPageCache achieves high hit rate.
 */
export function pickLodPixelWidth(worldWidth, zoom) {
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const screenPx = worldWidth * Math.max(0.1, zoom) * dpr
  if (screenPx <= 340) return 360
  if (screenPx <= 760) return 760
  if (screenPx <= 1220) return 1200
  return 1600
}

function pumpQueue() {
  while (activeRenders < MAX_CONCURRENT_RENDERS && renderQueue.length > 0) {
    const job = renderQueue.shift()
    if (!job || job.cancelled || job.signal?.aborted) {
      job?.resolve(false)
      continue
    }
    activeRenders += 1
    runRenderJob(job).finally(() => {
      activeRenders -= 1
      pumpQueue()
    })
  }
}

async function runRenderJob(job) {
  const { docId, pageNum, canvas, pixelWidth, signal, resolve } = job
  if (signal?.aborted || !canvas.isConnected) {
    resolve(false)
    return
  }

  try {
    // Check cached dimensions so we can hit L1/L2 bitmap cache without opening PDF.js
    const cachedDims = getCachedDocDimensions(docId)
    const cachedDim = cachedDims?.get(pageNum)
    if (cachedDim && cachedDim.width > 0 && cachedDim.height > 0) {
      const targetH = Math.round(pixelWidth * (cachedDim.height / cachedDim.width))
      const hit = await drawCachedPageToCanvas(docId, pageNum, pixelWidth, targetH, canvas)
      if (hit) {
        resolve(true)
        return
      }
    }

    if (signal?.aborted || !canvas.isConnected) {
      resolve(false)
      return
    }

    const pdfDoc = await getPdfDocument(docId)
    if (signal?.aborted || !canvas.isConnected) {
      resolve(false)
      return
    }
    const page = await pdfDoc.getPage(pageNum)
    if (signal?.aborted || !canvas.isConnected) {
      resolve(false)
      return
    }

    const baseVp = page.getViewport({ scale: 1 })
    const scale = pixelWidth / Math.max(1, baseVp.width)
    const viewport = page.getViewport({ scale })
    const targetW = Math.max(1, Math.round(viewport.width))
    const targetH = Math.max(1, Math.round(viewport.height))

    // Second cache check using exact page dimensions
    const hitAfterMeta = await drawCachedPageToCanvas(docId, pageNum, targetW, targetH, canvas)
    if (hitAfterMeta) {
      resolve(true)
      return
    }

    const offscreen = document.createElement('canvas')
    offscreen.width = targetW
    offscreen.height = targetH
    const offCtx = offscreen.getContext('2d', { alpha: false })
    offCtx.fillStyle = '#ffffff'
    offCtx.fillRect(0, 0, targetW, targetH)

    const renderTask = page.render({ canvasContext: offCtx, viewport })
    const onAbort = () => {
      try { renderTask.cancel() } catch {}
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await renderTask.promise
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }

    if (signal?.aborted || !canvas.isConnected) {
      resolve(false)
      return
    }

    canvas.width = targetW
    canvas.height = targetH
    const ctx = canvas.getContext('2d', { alpha: false })
    ctx.drawImage(offscreen, 0, 0)
    scheduleStoreRenderedPageCanvas(docId, pageNum, targetW, targetH, offscreen)
    resolve(true)
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') {
      console.warn('[WhiteboardPdfPool] Page render error:', docId, pageNum, err)
    }
    resolve(false)
  }
}

export function enqueuePdfPageRender({ docId, pageNum, canvas, worldWidth, zoom, signal }) {
  const pixelWidth = pickLodPixelWidth(worldWidth, zoom)
  return new Promise(resolve => {
    const job = { docId, pageNum, canvas, pixelWidth, signal, cancelled: false, resolve }
    signal?.addEventListener('abort', () => { job.cancelled = true }, { once: true })
    renderQueue.push(job)
    pumpQueue()
  })
}

export async function renderPdfSnippetToCanvas({ docId, pageNum, cropRect, canvas, signal }) {
  if (!canvas || !docId || !cropRect || signal?.aborted) return false
  try {
    const pdfDoc = await getPdfDocument(docId)
    if (signal?.aborted || !canvas.isConnected) return false
    const page = await pdfDoc.getPage(pageNum)
    if (signal?.aborted || !canvas.isConnected) return false

    const baseVp = page.getViewport({ scale: 1 })
    const fullW = 1400
    const scale = fullW / Math.max(1, baseVp.width)
    const viewport = page.getViewport({ scale })
    const targetW = Math.max(1, Math.round(viewport.width))
    const targetH = Math.max(1, Math.round(viewport.height))

    const offscreen = document.createElement('canvas')
    offscreen.width = targetW
    offscreen.height = targetH
    const hit = await drawCachedPageToCanvas(docId, pageNum, targetW, targetH, offscreen)
    if (!hit) {
      const offCtx = offscreen.getContext('2d', { alpha: false })
      offCtx.fillStyle = '#ffffff'
      offCtx.fillRect(0, 0, targetW, targetH)
      const renderTask = page.render({ canvasContext: offCtx, viewport })
      const onAbort = () => { try { renderTask.cancel() } catch {} }
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        await renderTask.promise
      } finally {
        signal?.removeEventListener('abort', onAbort)
      }
      if (signal?.aborted || !canvas.isConnected) return false
      scheduleStoreRenderedPageCanvas(docId, pageNum, targetW, targetH, offscreen)
    }

    const sx = Math.max(0, Math.min(targetW - 2, Math.round((cropRect.nx || 0) * targetW)))
    const sy = Math.max(0, Math.min(targetH - 2, Math.round((cropRect.ny || 0) * targetH)))
    const sw = Math.max(2, Math.min(targetW - sx, Math.round((cropRect.nw || 0.5) * targetW)))
    const sh = Math.max(2, Math.min(targetH - sy, Math.round((cropRect.nh || 0.3) * targetH)))

    canvas.width = sw
    canvas.height = sh
    const ctx = canvas.getContext('2d', { alpha: false })
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, sw, sh)
    ctx.drawImage(offscreen, sx, sy, sw, sh, 0, 0, sw, sh)
    return true
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') {
      console.warn('[WhiteboardPdfPool] Snippet render error:', docId, pageNum, err)
    }
    return false
  }
}

export function disposeWhiteboardPdfPool() {
  for (const job of renderQueue) {
    job.cancelled = true
    job.resolve(false)
  }
  renderQueue.length = 0
  for (const entry of openDocs.values()) {
    entry.loadingTask?.destroy?.().catch(() => {})
    entry.doc?.destroy?.().catch(() => {})
  }
  openDocs.clear()
}
