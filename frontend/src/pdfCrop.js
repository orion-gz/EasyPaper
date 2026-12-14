export const DEFAULT_CROP_MIN_SCALE = 2.5
export const DEFAULT_CROP_MAX_SCALE = 8
export const DEFAULT_CROP_MAX_DIMENSION = 2400
export const DEFAULT_CROP_MAX_PIXELS = 6_000_000
export const DEFAULT_CROP_CACHE_LIMIT = 32
export const DEFAULT_CROP_CACHE_MAX_BYTES = 24 * 1024 * 1024

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

export function normalizeUnitRegion(region) {
  if (!region || typeof region !== 'object') return null
  const rawLeft = Number(region.left)
  const rawTop = Number(region.top)
  const rawWidth = Number(region.width)
  const rawHeight = Number(region.height)
  if (!Number.isFinite(rawLeft) || !Number.isFinite(rawTop) || !Number.isFinite(rawWidth) || !Number.isFinite(rawHeight)) {
    return null
  }
  if (rawWidth <= 0 || rawHeight <= 0) return null
  const left = clamp(rawLeft, 0, 1)
  const top = clamp(rawTop, 0, 1)
  const right = clamp(rawLeft + rawWidth, left, 1)
  const bottom = clamp(rawTop + rawHeight, top, 1)
  const width = right - left
  const height = bottom - top
  if (width <= 0 || height <= 0) return null
  return { left, top, width, height }
}

export function percentToUnitRegion(imgPercent) {
  if (!imgPercent || typeof imgPercent !== 'object') return null
  return normalizeUnitRegion({
    left: Number(imgPercent.left) / 100,
    top: Number(imgPercent.top) / 100,
    width: Number(imgPercent.width) / 100,
    height: Number(imgPercent.height) / 100,
  })
}

export function computeTargetCropWidthPx({
  displayWidth = 0,
  dpr = 1,
  uiScale = 1,
  minTargetWidth = 960,
  maxTargetWidth = 2200,
  bucket = 128,
} = {}) {
  const safeDisplay = Number.isFinite(displayWidth) && displayWidth > 0 ? displayWidth : 0
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const safeUiScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : 1
  const raw = Math.ceil(safeDisplay * safeDpr * safeUiScale)
  if (raw <= minTargetWidth) return minTargetWidth
  const bucketed = bucket > 1 ? Math.ceil(raw / bucket) * bucket : raw
  return Math.min(maxTargetWidth, bucketed)
}

export function computeCropRenderGeometry(
  baseWidth,
  baseHeight,
  unitRegion,
  {
    targetWidthPx = 960,
    minScale = DEFAULT_CROP_MIN_SCALE,
    maxScale = DEFAULT_CROP_MAX_SCALE,
    maxDimension = DEFAULT_CROP_MAX_DIMENSION,
    maxPixels = DEFAULT_CROP_MAX_PIXELS,
  } = {},
) {
  if (!Number.isFinite(baseWidth) || !Number.isFinite(baseHeight) || baseWidth <= 0 || baseHeight <= 0) {
    return null
  }
  const region = normalizeUnitRegion(unitRegion)
  if (!region) return null

  const cropWidthPt = baseWidth * region.width
  const cropHeightPt = baseHeight * region.height
  if (cropWidthPt <= 0 || cropHeightPt <= 0) return null

  const safeTarget = Number.isFinite(targetWidthPx) && targetWidthPx > 0 ? targetWidthPx : 960
  const desiredScale = Math.max(minScale, safeTarget / cropWidthPt)
  const maxAllowedScale = Math.min(
    maxScale,
    maxDimension / cropWidthPt,
    maxDimension / cropHeightPt,
    Math.sqrt(maxPixels / (cropWidthPt * cropHeightPt)),
  )
  if (!Number.isFinite(maxAllowedScale) || maxAllowedScale <= 0) return null

  const scale = Math.min(desiredScale, maxAllowedScale)
  const fullW = baseWidth * scale
  const fullH = baseHeight * scale
  const offsetX = Math.floor(region.left * fullW)
  const offsetY = Math.floor(region.top * fullH)
  const rightPx = Math.ceil((region.left + region.width) * fullW)
  const bottomPx = Math.ceil((region.top + region.height) * fullH)
  const width = Math.max(1, Math.min(maxDimension, rightPx - offsetX))
  const height = Math.max(1, Math.min(maxDimension, bottomPx - offsetY))

  return {
    scale,
    offsetX,
    offsetY,
    width,
    height,
    transform: [1, 0, 0, 1, -offsetX, -offsetY],
    maxedOut: desiredScale >= maxAllowedScale - 1e-6,
  }
}

export function createBoundedCropCache(
  maxEntries = DEFAULT_CROP_CACHE_LIMIT,
  maxBytes = DEFAULT_CROP_CACHE_MAX_BYTES,
) {
  const limit = Math.max(1, Number(maxEntries) || DEFAULT_CROP_CACHE_LIMIT)
  const byteLimit = Math.max(1, Number(maxBytes) || DEFAULT_CROP_CACHE_MAX_BYTES)
  const entries = new Map()
  let totalBytes = 0

  const entryBytes = entry => (typeof entry?.dataUrl === 'string' ? entry.dataUrl.length : 0)

  function touch(key, entry) {
    entries.delete(key)
    entries.set(key, entry)
  }

  return {
    get size() {
      return entries.size
    },
    get bytes() {
      return totalBytes
    },
    getBest(key, minWidthPx = 0) {
      const entry = entries.get(key)
      if (!entry) return null
      if (!entry.maxedOut && entry.width < minWidthPx) return null
      touch(key, entry)
      return entry
    },
    set(key, entry) {
      const nextBytes = entryBytes(entry)
      if (nextBytes > byteLimit) return
      const prev = entries.get(key)
      if (prev && ((prev.maxedOut && !entry.maxedOut) || prev.width > entry.width)) {
        touch(key, prev)
        return
      }
      if (prev) totalBytes -= entryBytes(prev)
      totalBytes += nextBytes
      touch(key, entry)
      while (entries.size > limit || totalBytes > byteLimit) {
        const oldest = entries.entries().next().value
        if (!oldest) break
        const [oldestKey, oldestEntry] = oldest
        entries.delete(oldestKey)
        totalBytes = Math.max(0, totalBytes - entryBytes(oldestEntry))
      }
    },
    clear() {
      entries.clear()
      totalBytes = 0
    },
  }
}

export async function renderPageRegionToCanvas(
  page,
  unitRegion,
  {
    targetWidthPx = 960,
    minScale = DEFAULT_CROP_MIN_SCALE,
    maxScale = DEFAULT_CROP_MAX_SCALE,
    maxDimension = DEFAULT_CROP_MAX_DIMENSION,
    maxPixels = DEFAULT_CROP_MAX_PIXELS,
    signal,
    createCanvas = () => document.createElement('canvas'),
  } = {},
) {
  if (!page || signal?.aborted) return null
  const base = page.getViewport({ scale: 1 })
  const geometry = computeCropRenderGeometry(base.width, base.height, unitRegion, {
    targetWidthPx,
    minScale,
    maxScale,
    maxDimension,
    maxPixels,
  })
  if (!geometry || signal?.aborted) return null

  const canvas = createCanvas()
  canvas.width = geometry.width
  canvas.height = geometry.height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    canvas.width = canvas.height = 0
    return null
  }

  let renderTask = null
  const onAbort = () => {
    try {
      renderTask?.cancel?.()
    } catch {}
  }

  try {
    const viewport = page.getViewport({ scale: geometry.scale })
    renderTask = page.render({
      canvasContext: ctx,
      viewport,
      transform: geometry.transform,
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      canvas.width = canvas.height = 0
      return null
    }
    await renderTask.promise
    if (signal?.aborted) {
      canvas.width = canvas.height = 0
      return null
    }
    return { canvas, geometry }
  } catch (error) {
    canvas.width = canvas.height = 0
    if (signal?.aborted || error?.name === 'RenderingCancelledException') return null
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
