import test from 'node:test'
import assert from 'node:assert/strict'
import {
  percentToUnitRegion,
  normalizeUnitRegion,
  computeTargetCropWidthPx,
  computeCropRenderGeometry,
  createBoundedCropCache,
  renderPageRegionToCanvas,
} from '../src/pdfCrop.js'

test('percentToUnitRegion and normalizeUnitRegion clamp bounds and reject empty regions', () => {
  const unit = percentToUnitRegion({ left: -5, top: 20, width: 35, height: 100 })
  assert.deepEqual(unit, { left: 0, top: 0.2, width: 0.3, height: 0.8 })

  const clamped = normalizeUnitRegion({ left: 0.9, top: 0.1, width: 0.3, height: 0.2 })
  assert.ok(Math.abs(clamped.left - 0.9) < 1e-9)
  assert.ok(Math.abs(clamped.width - 0.1) < 1e-9)
  assert.ok(Math.abs(clamped.top - 0.1) < 1e-9)
  assert.ok(Math.abs(clamped.height - 0.2) < 1e-9)

  assert.equal(percentToUnitRegion({ left: 10, top: 10, width: 0, height: 20 }), null)
  assert.equal(percentToUnitRegion({ left: 10, top: 10, width: NaN, height: 20 }), null)
  assert.equal(normalizeUnitRegion({ left: 1.2, top: 0, width: 0.2, height: 0.2 }), null)
})

test('computeTargetCropWidthPx accounts for display width, dpr, uiScale, bounds, and bucketing', () => {
  // Default 352px CSS on 1x or 2x Retina clamps up to the sharp minimum floor (960px)
  assert.equal(computeTargetCropWidthPx({ displayWidth: 352, dpr: 1, uiScale: 1 }), 960)
  assert.equal(computeTargetCropWidthPx({ displayWidth: 352, dpr: 2, uiScale: 1 }), 960)

  // Resized 600px CSS tooltip on 2x Retina buckets upward to avoid cache thrashing
  const resized600 = computeTargetCropWidthPx({ displayWidth: 572, dpr: 2, uiScale: 1 })
  assert.ok(resized600 >= 1144 && resized600 % 128 === 0)

  // Max-width 900px CSS tooltip on 2x Retina stays crisp and bounded
  const resized900 = computeTargetCropWidthPx({ displayWidth: 872, dpr: 2, uiScale: 1 })
  assert.ok(resized900 >= 1744 && resized900 <= 2200)

  // Extreme DPR + UI scale never exceeds the maxTargetWidth cap
  assert.equal(computeTargetCropWidthPx({ displayWidth: 1200, dpr: 3, uiScale: 1.25 }), 2200)
})

test('computeCropRenderGeometry boosts scale for narrow equations and aligns integer crop pixels', () => {
  // 2-column US Letter equation: 20% wide, 4% tall (old fixed scale 2.5 produced only 306x79px)
  const eq = computeCropRenderGeometry(612, 792, { left: 0.1, top: 0.4, width: 0.2, height: 0.04 }, {
    targetWidthPx: 960,
  })
  assert.ok(eq)
  assert.ok(eq.scale > 7, `expected dynamic scale > 7, got ${eq.scale}`)
  assert.ok(eq.scale <= 8)
  assert.ok(eq.width >= 960, `expected crisp equation width >= 960px, got ${eq.width}`)
  assert.ok(Number.isInteger(eq.offsetX) && Number.isInteger(eq.offsetY))
  assert.ok(Number.isInteger(eq.width) && Number.isInteger(eq.height))
  assert.deepEqual(eq.transform, [1, 0, 0, 1, -eq.offsetX, -eq.offsetY])
  assert.equal(eq.maxedOut, false)
})

test('computeCropRenderGeometry enforces maxScale, maxDimension, and maxPixels caps cleanly', () => {
  // Very narrow sliver hits maxScale without runaway zoom
  const sliver = computeCropRenderGeometry(612, 792, { left: 0.2, top: 0.2, width: 0.05, height: 0.02 }, {
    targetWidthPx: 1400,
  })
  assert.equal(sliver.scale, 8)
  assert.equal(sliver.maxedOut, true)

  // Tall narrow strip is constrained by maxDimension on height
  const tall = computeCropRenderGeometry(612, 792, { left: 0.1, top: 0.02, width: 0.15, height: 0.95 }, {
    targetWidthPx: 1800,
    maxDimension: 2400,
  })
  assert.ok(tall.height <= 2400)
  assert.equal(tall.maxedOut, true)

  // Full-page figure is bounded by maxPixels and maxDimension
  const full = computeCropRenderGeometry(612, 792, { left: 0, top: 0, width: 1, height: 1 }, {
    targetWidthPx: 2200,
    maxDimension: 2400,
    maxPixels: 6_000_000,
  })
  assert.ok(full.width <= 2400 && full.height <= 2400)
  assert.ok(full.width * full.height <= 6_100_000)
})

test('createBoundedCropCache evicts LRU entries and upgrades resolution on demand', () => {
  const cache = createBoundedCropCache(2)
  cache.set('p1:a', { dataUrl: 'data:low', width: 960, maxedOut: false })
  cache.set('p2:b', { dataUrl: 'data:b', width: 1200, maxedOut: false })

  // Requesting <= cached width hits and refreshes recency of p1:a
  assert.equal(cache.getBest('p1:a', 960)?.dataUrl, 'data:low')

  // Requesting higher width on non-maxed entry misses so caller can upgrade
  assert.equal(cache.getBest('p1:a', 1536), null)

  // Overwriting with higher-res version keeps cache size at 2 and satisfies smaller requests too
  cache.set('p1:a', { dataUrl: 'data:hi', width: 1536, maxedOut: false })
  assert.equal(cache.size, 2)
  assert.equal(cache.getBest('p1:a', 960)?.dataUrl, 'data:hi')

  // Inserting a 3rd entry evicts the least-recently-used entry (p2:b)
  cache.set('p3:c', { dataUrl: 'data:c', width: 480, maxedOut: true })
  assert.equal(cache.size, 2)
  assert.equal(cache.getBest('p2:b', 960), null)

  // A maxed-out narrow crop satisfies wider requests without endless re-renders
  assert.equal(cache.getBest('p3:c', 1800)?.dataUrl, 'data:c')
})

test('createBoundedCropCache never downgrades a sharper entry and enforces maxBytes cap', () => {
  const cache = createBoundedCropCache(10, 30)
  cache.set('p1:a', { dataUrl: 'a'.repeat(12), width: 1400, maxedOut: false })
  // Lower-resolution concurrent write must not overwrite sharper cached entry
  cache.set('p1:a', { dataUrl: 'b'.repeat(10), width: 960, maxedOut: false })
  assert.equal(cache.getBest('p1:a', 960)?.width, 1400)
  assert.equal(cache.getBest('p1:a', 960)?.dataUrl, 'a'.repeat(12))

  // Maxed-out entry must not be overwritten by a non-maxed entry
  cache.set('p2:b', { dataUrl: 'c'.repeat(10), width: 480, maxedOut: true })
  cache.set('p2:b', { dataUrl: 'd'.repeat(10), width: 480, maxedOut: false })
  assert.equal(cache.getBest('p2:b', 1800)?.maxedOut, true)

  // Adding a 3rd entry pushing total bytes over maxBytes (12 + 10 + 15 = 37 > 30) evicts oldest LRU (p1:a)
  cache.set('p3:c', { dataUrl: 'e'.repeat(15), width: 1000, maxedOut: false })
  assert.equal(cache.getBest('p1:a', 960), null)
  assert.equal(cache.getBest('p2:b', 1800)?.dataUrl, 'c'.repeat(10))
  assert.equal(cache.getBest('p3:c', 1000)?.dataUrl, 'e'.repeat(15))

  // Single entry larger than maxBytes is not stored and does not corrupt existing cache
  cache.set('p4:huge', { dataUrl: 'x'.repeat(40), width: 2400, maxedOut: true })
  assert.equal(cache.getBest('p4:huge', 960), null)
  assert.equal(cache.size, 2)
})

test('renderPageRegionToCanvas releases canvas memory on synchronous throw and non-abort rejection', async () => {
  const created = []
  const makeCanvas = () => {
    const c = { width: 0, height: 0, getContext: () => ({ canvas: c }) }
    created.push(c)
    return c
  }

  const syncThrowPage = {
    getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale, scale }),
    render: () => { throw new Error('sync boom') },
  }
  await assert.rejects(
    renderPageRegionToCanvas(syncThrowPage, { left: 0.1, top: 0.1, width: 0.2, height: 0.1 }, { createCanvas: makeCanvas }),
    /sync boom/,
  )
  assert.equal(created[0].width, 0)
  assert.equal(created[0].height, 0)

  const asyncRejectPage = {
    getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale, scale }),
    render: () => ({ promise: Promise.reject(new Error('async boom')), cancel() {} }),
  }
  await assert.rejects(
    renderPageRegionToCanvas(asyncRejectPage, { left: 0.1, top: 0.1, width: 0.2, height: 0.1 }, { createCanvas: makeCanvas }),
    /async boom/,
  )
  assert.equal(created[1].width, 0)
  assert.equal(created[1].height, 0)
})

test('renderPageRegionToCanvas renders only the clipped crop canvas and cancels on abort', async () => {
  const created = []
  const makeCanvas = () => {
    const c = {
      width: 0,
      height: 0,
      getContext: () => ({ canvas: c }),
    }
    created.push(c)
    return c
  }

  let capturedRenderArgs = null
  const page = {
    getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale, scale }),
    render: (args) => {
      capturedRenderArgs = args
      return {
        promise: Promise.resolve(),
        cancel() {},
      }
    },
  }

  const res = await renderPageRegionToCanvas(
    page,
    { left: 0.1, top: 0.3, width: 0.25, height: 0.06 },
    { targetWidthPx: 1024, createCanvas: makeCanvas },
  )
  assert.ok(res)
  assert.equal(created.length, 1, 'should allocate only a single crop-sized canvas, not a full-page canvas')
  assert.equal(res.canvas.width, res.geometry.width)
  assert.equal(res.canvas.height, res.geometry.height)
  assert.ok(res.canvas.width < 612 * res.geometry.scale, 'crop canvas must be smaller than the full scaled page')
  assert.deepEqual(capturedRenderArgs.transform, res.geometry.transform)

  // Abort during in-flight render cancels PDF.js renderTask and releases canvas memory
  let cancelCalled = false
  let rejectRender
  const slowPage = {
    getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale, scale }),
    render: () => ({
      promise: new Promise((_, reject) => { rejectRender = reject }),
      cancel() {
        cancelCalled = true
        rejectRender(Object.assign(new Error('Rendering cancelled'), { name: 'RenderingCancelledException' }))
      },
    }),
  }
  const ac = new AbortController()
  const pending = renderPageRegionToCanvas(
    slowPage,
    { left: 0.1, top: 0.3, width: 0.25, height: 0.06 },
    { targetWidthPx: 1024, signal: ac.signal, createCanvas: makeCanvas },
  )
  ac.abort()
  const abortedResult = await pending
  assert.equal(cancelCalled, true)
  assert.equal(abortedResult, null)
  const abortedCanvas = created[created.length - 1]
  assert.equal(abortedCanvas.width, 0)
  assert.equal(abortedCanvas.height, 0)
})
