import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, readerPoint, mockBaseRoutes, gotoApp, multipagePdf, waitForReaderReady } from './helpers.js'

test.use({ deviceScaleFactor: 2 })

test('long PDF loads lazily, bounds canvases and retains rendered pages', async ({ page }) => {
  test.setTimeout(240_000)
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'pane')
    window.easyEnglishTabWrites = 0
    new MutationObserver(records => {
      window.easyEnglishTabWrites += records.filter(record => record.target.matches('[data-tab="easy-english"]')).length
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['disabled', 'title'] })
  })
  const doc = { id: 'performance', filename: 'Long.pdf', total_pages: 500, metadata: { title: 'Long PDF' }, translated_pages: [1] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/performance/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(500) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/performance/translation/1**', route => route.fulfill({ json: { translation: 'Cached page one.', sentences: [] } }))
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_hydrated_performance', '1')
    localStorage.setItem('easypaper_memos_performance', JSON.stringify({ page_1: [{
      id: 'retained-memo', pageNum: 1, sentenceIdx: 0, sentenceText: 'Performance page 1', content: 'Keep this memo', x: 10, y: 10,
    }] }))
    location.hash = '#viewer?id=performance'
  })
  await waitForReaderReady(page, { text: false })
  const wrapper = number => activeReader(page).locator(`.pdf-page-wrapper[data-page="${number}"]`)
  const text = number => wrapper(number).locator('.textLayer')
  await expect(text(1)).toContainText('Performance page 1', { timeout: 20000 })
  await expect(activeReader(page).locator('.floating-memo[data-id="retained-memo"]')).toBeVisible()
  await expect(activeReader(page).locator('.pdf-page-wrapper')).toHaveCount(500)
  expect(await activeReader(page).locator('.trans-page-block .trans-tabs').count()).toBeLessThan(10)
  expect(await evaluateReader(page, () => window.easyEnglishTabWrites)).toBeLessThan(5000)
  expect(await activeReader(page).locator('.pdf-page-wrapper canvas').count()).toBeLessThanOrEqual(16)
  const emptySheet = wrapper(350).locator('.pdf-page-inner')
  await expect(emptySheet).toHaveAttribute('data-page', '350')
  expect(await emptySheet.evaluate(node => {
    const bounds = node.getBoundingClientRect()
    return bounds.width > 0 && bounds.height > 0 &&
      getComputedStyle(node).backgroundImage.includes('repeating-linear-gradient')
  })).toBe(true)
  const originalHeight = await wrapper(1).evaluate(node => node.getBoundingClientRect().height)

  for (const number of [4, 70, 150, 250, 350, 450, 499, 500]) {
    await wrapper(number).evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
    // Large documents may still be completing native text extraction after
    // the canvas appears. Match the initial page readiness budget.
    await expect(text(number)).toContainText(`Performance page ${number}`, { timeout: 20000 })
  }
  const anchorReads = await evaluateReader(page, () => {
    const original = Element.prototype.getBoundingClientRect
    let reads = 0
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches('.page-pair')) reads++
      return original.call(this)
    }
    try { window.__easypaperDocument.snapshot(); return reads }
    finally { Element.prototype.getBoundingClientRect = original }
  })
  expect(anchorReads).toBeLessThanOrEqual(12)
  const retainedCanvas = wrapper(1).locator('canvas[data-rendered]')
  await expect(retainedCanvas).toHaveCount(1)
  await expect.poll(() => retainedCanvas.evaluate(canvas => canvas.width)).toBe(
    await retainedCanvas.evaluate(canvas => Math.floor(parseFloat(canvas.style.width))),
  )
  await expect(activeReader(page).locator('.floating-memo[data-id="retained-memo"]')).toHaveCount(1)
  expect(await activeReader(page).locator('.pdf-page-wrapper canvas').count()).toBeLessThanOrEqual(250)
  expect(await wrapper(1).evaluate(node => node.getBoundingClientRect().height)).toBeCloseTo(originalHeight, 0)

  await wrapper(1).evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await expect(text(1)).toContainText('Performance page 1', { timeout: 20000 })
  expect(await wrapper(1).evaluate(node => node.querySelector('canvas[data-rendered]')?.width || 0)).toBeGreaterThan(0)
  await expect(activeReader(page).locator('.floating-memo[data-id="retained-memo"]')).toContainText('Keep this memo')
  await expect(activeReader(page).locator('.page-render-error')).toHaveCount(0)
  expect(errors).toEqual([])
})

async function openSchedulingPdf(page, id, count, { mode = 'research', textHandler, pageHeight } = {}) {
  const doc = { id, filename: 'Pages.pdf', document_mode: mode, total_pages: count, metadata: { primer_shown: true }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc], workspaceSettings: { preferred_workspace_mode: mode } })
  await page.route('**/api/library/' + id + '/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(count, undefined, pageHeight) }))
  if (textHandler) await page.route('**/api/pdf-text/**', textHandler)
  await gotoApp(page)
  await page.evaluate(id => { location.hash = '#viewer?id=' + id }, id)
  await waitForReaderReady(page, { text: false })
}

test('obsolete page fetches cannot occupy both destination paint slots', async ({ page }) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    window.heldPageRequests = []
    Worker.prototype.postMessage = function(message, ...rest) {
      const index = message.data?.pageIndex
      if (message.action === 'GetPage' && index >= 26 && index <= 34 && !window.releasePageRequests) {
        window.heldPageRequests.push(() => post.call(this, message, ...rest))
        return
      }
      return post.call(this, message, ...rest)
    }
  })
  await openSchedulingPdf(page, 'stale-paints', 80)
  const sheet = number => activeReader(page).locator('.pdf-page-wrapper[data-page="' + number + '"]')
  const jump = number => sheet(number).evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expect(sheet(1).locator('canvas[data-rendered]')).toBeVisible()
  await jump(30)
  await expect.poll(() => evaluateReader(page, () => window.heldPageRequests.length)).toBeGreaterThanOrEqual(2)
  try {
    await jump(60)
    await expect(sheet(60).locator('canvas[data-rendered]')).toBeVisible({ timeout: 10000 })
  } finally {
    await evaluateReader(page, () => {
      window.releasePageRequests = true
      window.heldPageRequests.forEach(send => send())
    })
  }
  await expect(sheet(30).locator('canvas')).toHaveCount(0)
  await jump(30)
  await expect(sheet(30).locator('canvas[data-rendered]')).toBeVisible()
})

for (const mode of ['general', 'research']) {
  test('visible Retina bitmap sharpens during pending text recovery in ' + mode, async ({ page }) => {
    let releaseText
    let requests = 0
    const gate = new Promise(resolve => { releaseText = resolve })
    const holdText = async route => {
      requests++
      await gate
      await route.fulfill({ json: { recovery: null } }).catch(() => {})
    }
    try {
      await openSchedulingPdf(page, 'retina-' + mode, 60, { mode, textHandler: holdText })
      await expect.poll(() => requests).toBeGreaterThan(0)
      const first = activeReader(page).locator('.pdf-page-wrapper[data-page="1"]')
      await expect.poll(() => first.locator('canvas[data-rendered]').evaluate(canvas =>
        canvas.width / parseFloat(canvas.style.width))).toBeGreaterThan(1.9)
      releaseText()
      await expect(first.locator('.textLayer')).toContainText('Performance page 1')
    } finally { releaseText() }
  })
}

test('sustained scrolling reclaims offscreen bitmaps before the gesture ends', async ({ page }) => {
  test.setTimeout(120_000)
  await openSchedulingPdf(page, 'scroll-budget', 180, { mode: 'general', pageHeight: 2376 })
  const reader = activeReader(page)
  const first = reader.locator('.pdf-page-wrapper[data-page="1"]')
  await expect(first.locator('canvas[data-rendered]')).toBeVisible()
  const result = await evaluateReader(page, async () => {
    const scroll = document.querySelector('#viewer-scroll-container')
    const sheets = scroll.querySelectorAll('.pdf-page-wrapper')
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    const mib = canvas => canvas.width * canvas.height * 4 / (1024 * 1024)
    let visitedMiB = 0
    let peakMiB = 0
    for (const sheet of sheets) {
      sheet.scrollIntoView({ behavior: 'instant', block: 'center' })
      let canvas
      do {
        await frame()
        canvas = sheet.querySelector('canvas[data-rendered]')
      } while (!canvas)
      visitedMiB += mib(canvas)
      const retained = [...scroll.querySelectorAll('canvas[data-rendered]')].reduce((sum, item) => sum + mib(item), 0)
      peakMiB = Math.max(peakMiB, retained)
      if (visitedMiB > 220) break
    }
    return { visitedMiB, peakMiB }
  })
  expect(result.visitedMiB).toBeGreaterThan(220)
  expect(result.peakMiB).toBeLessThanOrEqual(192)
  await expect(first.locator('canvas')).toHaveCount(0)
  await first.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expect(first.locator('canvas[data-rendered]')).toBeVisible()
})

test('rapid jumps cancel stale text requests and finish the destination page', async ({ page }) => {
  const doc = { id: 'rapid', filename: 'Rapid.pdf', total_pages: 60, metadata: { title: 'Rapid PDF' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/rapid/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(60) }))
  let releaseText
  const textGate = new Promise(resolve => { releaseText = resolve })
  await page.route('**/api/pdf-text/**', async route => {
    await textGate
    await new Promise(resolve => setTimeout(resolve, 400))
    await route.fulfill({ json: { recovery: null } }).catch(() => {})
  })
  await page.addInitScript(() => {
    const originalFetch = window.fetch
    window.pdfTextRequests = { active: 0, max: 0, cancelled: 0 }
    window.fetch = async (...args) => {
      if (!String(args[0]).includes('/api/pdf-text/')) return originalFetch(...args)
      const stats = window.pdfTextRequests
      stats.active++
      stats.max = Math.max(stats.max, stats.active)
      try { return await originalFetch(...args) }
      catch (error) { if (args[1]?.signal?.aborted) stats.cancelled++; throw error }
      finally { stats.active-- }
    }
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=rapid' })
  await waitForReaderReady(page, { text: false })
  await expect.poll(() => evaluateReader(page, () => window.pdfTextRequests.active)).toBeGreaterThan(0)
  for (const number of [20, 40, 60]) {
    await activeReader(page).locator(`.pdf-page-wrapper[data-page="${number}"]`).evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
    await page.waitForTimeout(50)
  }
  await expect.poll(() => evaluateReader(page, () => window.pdfTextRequests.cancelled)).toBeGreaterThan(0)
  releaseText()
  await expect(activeReader(page).locator('.pdf-page-wrapper[data-page="60"] .textLayer')).toContainText('Performance page 60')
  const stats = await evaluateReader(page, () => window.pdfTextRequests)
  expect(stats.max).toBeLessThanOrEqual(3)
  expect(stats.cancelled).toBeGreaterThan(0)
  await expect(activeReader(page).locator('.page-render-error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('jumping within a short paper paints the destination while text recovery is pending', async ({ page }) => {
  const doc = { id: 'short-jump', filename: 'Short.pdf', total_pages: 24, metadata: {}, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/short-jump/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(24) }))
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/pdf-text/**', async route => {
    await gate
    await route.fulfill({ json: { recovery: null } }).catch(() => {})
  })
  try {
    await gotoApp(page)
    await page.evaluate(() => { location.hash = '#viewer?id=short-jump' })
    await waitForReaderReady(page, { text: false })
    const destination = activeReader(page).locator('.pdf-page-wrapper[data-page="20"]')
    await destination.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
    await expect(destination.locator('canvas[data-rendered]')).toBeVisible()
  } finally { release() }
})

test('an unloaded sheet visibly moves before its bitmap is available', async ({ page }) => {
  const doc = { id: 'empty-sheet', filename: 'Sheets.pdf', total_pages: 60, metadata: {}, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/empty-sheet/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(60) }))
  await page.addInitScript(() => {
    // Hold the destination's PDF data until its unloaded sheet has been sampled.
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function(message, ...rest) {
      if (message.action === 'GetPage' && message.data?.pageIndex === 39 && !this.sheetReleased) {
        window.releaseSheet = () => {
          this.sheetReleased = true
          post.call(this, message, ...rest)
        }
        return
      }
      return post.call(this, message, ...rest)
    }
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function(name, ...args) {
      // Keep the bitmap cache cold and pending for every page in this frame.
      if (name === 'easypaper_pdf_page_cache_v1') return {}
      return open.call(this, name, ...args)
    }
  })
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=empty-sheet' })
  await waitForReaderReady(page, { text: false })
  const reader = activeReader(page)
  const sheet = reader.locator('.pdf-page-wrapper[data-page="40"] .pdf-page-inner')
  await sheet.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expect(sheet.locator('canvas')).toHaveCount(0)
  const box = await sheet.boundingBox()
  const viewport = await reader.locator('#viewer-scroll-container').boundingBox()
  const clip = {
    x: Math.round(Math.max(box.x, viewport.x) + 20),
    y: Math.round(Math.max(box.y, viewport.y) + Math.min(box.height, viewport.height) / 2),
    width: 10, height: 80,
  }
  const before = await page.screenshot({ clip })
  await sheet.evaluate(node => { node.closest('#viewer-scroll-container').scrollTop += 13 })
  const after = await page.screenshot({ clip })
  // Sample actual screen pixels midway down the paper, far from its edges.
  const readColumn = buffer => page.evaluate(async data => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + data
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const pixels = ctx.getImageData(0, 0, 1, img.height).data
    return Array.from({ length: img.height }, (_, y) => Array.from(pixels.slice(y * 4, y * 4 + 3)).join(','))
  }, buffer.toString('base64'))
  const first = await readColumn(before)
  const second = await readColumn(after)
  expect(new Set(first).size).toBeGreaterThan(1)
  expect(new Set(second).size).toBeGreaterThan(1)
  expect(second).not.toEqual(first)
  await expect.poll(() => evaluateReader(page, () => typeof window.releaseSheet)).toBe('function')
  await evaluateReader(page, () => window.releaseSheet())
  // The PDF should still paint if the persistent bitmap cache never answers.
  await expect(sheet.locator('canvas[data-rendered]')).toBeVisible()
})

test('dense page overlays batch layout and page hover keeps reading geometry stable', async ({ page, context, browserName }) => {
  const doc = { id: 'dense', filename: 'Dense.pdf', total_pages: 4, metadata: { title: 'Dense PDF' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  const pdf = multipagePdf(4, () => Array.from({ length: 45 }, (_, i) =>
    `BT /F1 10 Tf 15 ${750 - i * 15} Td (${100 + i}) Tj ET\nBT /F1 10 Tf 60 ${750 - i * 15} Td (Reading line ${i + 1} cites [1] and Figure 1.) Tj ET`
  ).join('\n'))
  await page.route('**/api/library/dense/pdf', route => route.fulfill({ contentType: 'application/pdf', body: pdf }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/dense/references', route => route.fulfill({ json: { references: { '1': 'Example reference.' } } }))
  await page.route('**/api/library/dense/images?**', route => route.fulfill({ json: { start: 1, end: 4, images: [
    { page: 1, label: 'Figure 1', left: 75, top: 90, width: 10, height: 5 },
  ] } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=dense' })
  await waitForReaderReady(page, { text: false })
  // Exercise a newly rendered page reached by scrolling, not just startup.
  const wrapper = activeReader(page).locator('.pdf-page-wrapper[data-page="4"]')
  await wrapper.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await expect(wrapper.locator('.citation-marker-box')).toHaveCount(45)
  await expect(wrapper.locator('.figure-ref-marker-box')).toHaveCount(45)
  await expect(wrapper.locator('.pdf-line-number-noise')).toHaveCount(45)
  await page.mouse.move(0, 0)
  await page.waitForTimeout(500)

  // Chromium's layout counter measures forced layout, without a machine-speed
  // dependent millisecond threshold. Rebuild the same dense page synchronously.
  if (browserName === 'chromium') {
    const cdp = await context.newCDPSession(page)
    await cdp.send('Performance.enable')
    const layoutCount = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'LayoutCount').value
    const before = await layoutCount()
    await wrapper.locator('.textLayer').evaluate(layer => window.onTextLayerRendered(layer, 4))
    const layouts = await layoutCount() - before
    console.log(`Dense page overlay rebuild: ${layouts} layouts`)
    expect(layouts).toBeLessThan(15)
    await cdp.detach()
  } else {
    await wrapper.locator('.textLayer').evaluate(layer => window.onTextLayerRendered(layer, 4))
  }
  await expect(wrapper.locator('.citation-marker-box')).toHaveCount(45)
  await expect(wrapper.locator('.figure-ref-marker-box')).toHaveCount(45)

  const card = wrapper.locator('..')
  const original = await card.boundingBox()
  const hoverPoint = await wrapper.evaluate(node => {
    const page = node.getBoundingClientRect()
    const viewport = node.closest('#viewer-scroll-container').getBoundingClientRect()
    return { x: Math.max(page.left, viewport.left) + 30, y: Math.max(page.top, viewport.top) + 30 }
  })
  const pointer = await readerPoint(page, hoverPoint.x, hoverPoint.y)
  await page.mouse.move(pointer.x, pointer.y)
  await page.waitForTimeout(500)
  expect(await card.evaluate(node => node.matches(':hover'))).toBe(true)
  const hovered = await card.boundingBox()
  expect(hovered.y).toBeCloseTo(original.y, 1)
  expect(await card.evaluate(node => getComputedStyle(node).transitionProperty)).not.toBe('all')
})


test('scrolling a loaded page does not revisit closed library folder menus', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('easypaper_ui_scale', '0.9') })
  const doc = { id: 'steady', filename: 'Steady.pdf', total_pages: 2, metadata: { title: 'Steady' }, translated_pages: [] }
  const folders = Array.from({ length: 100 }, (_, index) => ({ id: `folder-${index}`, name: `Folder ${index}`, color: '#888888', parent_id: null }))
  await mockBaseRoutes(page, { documents: [doc], folders })
  await page.route('**/api/library/steady/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(2) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=steady' })
  await expect(activeReader(page).locator('.textLayer').first()).toContainText('Performance page 1')
  await expect(page.locator('.folder-card-actions')).toHaveCount(100)
  await expect(activeReader(page).locator('.citation-marker-box, .figure-ref-marker-box')).toHaveCount(0)
  const viewer = activeReader(page).locator('#viewer-scroll-container')
  await page.evaluate(() => {
    window.steadyScroll = { events: 0, menuScans: 0, menuMutations: 0 }
    const query = document.querySelectorAll.bind(document)
    document.querySelectorAll = selector => {
      if (selector.includes('.folder-card-actions')) window.steadyScroll.menuScans++
      return query(selector)
    }
    const observer = new MutationObserver(records => { window.steadyScroll.menuMutations += records.length })
    for (const menu of query('.folder-card-actions')) observer.observe(menu, { attributes: true })
  })
  await viewer.evaluate(node => {
    window.steadyScrollEvents = 0
    node.addEventListener('scroll', () => window.steadyScrollEvents++, { passive: true })
  })
  const bounds = await viewer.boundingBox()
  await page.mouse.move(bounds.x + 100, bounds.y + 100)
  for (const delta of [100, 100, -100]) {
    const previous = await viewer.evaluate(node => node.scrollTop)
    await page.mouse.wheel(0, delta)
    await expect.poll(() => viewer.evaluate(node => node.scrollTop)).not.toBe(previous)
  }
  const stats = await page.evaluate(() => window.steadyScroll)
  expect(await evaluateReader(page, () => window.steadyScrollEvents)).toBeGreaterThanOrEqual(3)
  expect(stats.menuScans).toBe(0)
  expect(stats.menuMutations).toBe(0)
})

// Match the reported light theme, UI scale and Retina display. Wheel over the
// translation itself: scrolling dispatches hover events without mouse movement.
test('translation scrolling pauses hover repaint and hover resumes after scrolling', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_ui_scale', '0.9')
    localStorage.setItem('easypaper_theme_research', 'light')
  })
  const doc = { id: 'hover-scroll', filename: 'Hover.pdf', total_pages: 2, metadata: { title: 'Hover' }, translated_pages: [1] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/hover-scroll/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(2) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/hover-scroll/translation/1**', route => route.fulfill({ json: {
    translation: Array.from({ length: 50 }, (_, i) => `Paragraph ${i + 1} describes the scientific findings in detail. Another sentence explains the methods and results.`).join('\n\n'), sentences: [],
  } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=hover-scroll' })
  await waitForReaderReady(page, { text: false })
  const sentence = activeReader(page).locator('.trans-sentence').first()
  const pane = activeReader(page).locator('#trans-content-1')
  await expect(sentence).toBeVisible()
  await sentence.scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  await sentence.hover()
  await expect(sentence).toHaveClass(/sentence-highlight/)
  const initial = await pane.evaluate(node => node.scrollTop)
  await page.mouse.wheel(0, 40)
  await expect.poll(() => pane.evaluate(node => node.scrollTop)).toBeGreaterThan(initial)
  await expect(activeReader(page).locator('.trans-sentence.sentence-highlight')).toHaveCount(0)
  await pane.evaluate(node => {
    window.hoverWritesDuringScroll = 0
    new MutationObserver(records => {
      window.hoverWritesDuringScroll += records.filter(record => record.target.classList?.contains('trans-sentence')).length
    }).observe(node, { subtree: true, attributes: true, attributeFilter: ['class'] })
  })
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, 35)
    await page.waitForTimeout(30)
  }
  expect(await evaluateReader(page, () => window.hoverWritesDuringScroll)).toBe(0)
  // A real mouse move over the same sentence after scrolling must restore hover,
  // even if the pointer never left that sentence's DOM element.
  await pane.evaluate(node => { node.scrollTop = 0 })
  await page.waitForTimeout(200)
  await sentence.hover()
  await expect(sentence).toHaveClass(/sentence-highlight/)
})

test('wheel zoom batches input and eases toward the final scale', async ({ page }) => {
  const doc = { id: 'wheel-zoom', filename: 'Zoom.pdf', total_pages: 2, metadata: { title: 'Zoom' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/wheel-zoom/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(2) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=wheel-zoom' })
  const wrapper = activeReader(page).locator('.pdf-page-wrapper[data-page="1"]')
  await expect(wrapper.locator('.textLayer')).toContainText('Performance page 1')
  await wrapper.evaluate(node => {
    window.zoomBlankFrames = 0
    window.zoomObserver = new MutationObserver(() => {
      const canvas = node.querySelector('canvas')
      if (!canvas || !canvas.width || canvas.dataset.rendered !== 'true') window.zoomBlankFrames++
    })
    window.zoomObserver.observe(node, { childList: true, subtree: true })
  })
  const initialWidth = await wrapper.evaluate(node => node.getBoundingClientRect().width)
  const preview = await wrapper.evaluate(async node => {
    const scroll = node.closest('#viewer-scroll-container')
    let writes = 0
    const observer = new MutationObserver(records => { writes += records.length })
    observer.observe(node, { attributes: true, attributeFilter: ['style'] })
    for (let i = 0; i < 10; i++) {
      scroll.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -5, bubbles: true, cancelable: true }))
    }
    const immediate = node.style.transform
    await new Promise(requestAnimationFrame)
    await Promise.resolve()
    const firstFrame = Number(node.style.transform.match(/scale\((.+)\)/)?.[1])
    observer.disconnect()
    return { immediate, firstFrame, writes }
  })
  expect(preview.immediate).toBe('')
  expect(preview.firstFrame).toBeGreaterThan(1)
  expect(preview.firstFrame).toBeLessThan(Math.exp(0.5))
  expect(preview.writes).toBeLessThanOrEqual(3)
  // The 1px border on both sides does not zoom.
  await expect.poll(() => wrapper.evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo((initialWidth - 2) * Math.exp(0.5) + 2, 0)
  await expect(wrapper).toHaveCSS('transform', 'none')
  await expect(wrapper.locator('.textLayer')).toContainText('Performance page 1')
  await wrapper.evaluate(node => {
    for (let i = 0; i < 10; i++) {
      node.closest('#viewer-scroll-container').dispatchEvent(new WheelEvent('wheel', {
        ctrlKey: true, deltaY: 5, bubbles: true, cancelable: true,
      }))
    }
  })
  await expect.poll(() => wrapper.evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(initialWidth, 0)
  await expect(wrapper).toHaveCSS('transform', 'none')
  await expect(wrapper.locator('.textLayer')).toContainText('Performance page 1')
  expect(await wrapper.evaluate(() => {
    window.zoomObserver.disconnect()
    return window.zoomBlankFrames
  })).toBe(0)
})

test('wheel zoom resizes the page frame with the page and commits without a jump', async ({ page }) => {
  const doc = { id: 'zoom-frame', filename: 'Zoom.pdf', total_pages: 4, metadata: { title: 'Zoom' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/zoom-frame/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(4) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=zoom-frame' })
  const wrapper = activeReader(page).locator('.pdf-page-wrapper[data-page="2"]')
  await expect(wrapper.locator('canvas[data-rendered]')).toHaveCount(1)
  await wrapper.evaluate(node => node.closest('.page-pair').scrollIntoView({ block: 'start', behavior: 'instant' }))
  const result = await wrapper.evaluate(async node => {
    const scroll = node.closest('#viewer-scroll-container')
    const pair = node.closest('.page-pair')
    const box = scroll.getBoundingClientRect()
    const focusY = box.top + box.height * 0.4
    const focusX = node.getBoundingClientRect().left + node.getBoundingClientRect().width * 0.8
    const samples = []
    let sampling = true
    const sample = () => {
      const page = node.getBoundingClientRect()
      samples.push({
        page: page.width,
        frame: pair.getBoundingClientRect().width - page.width,
        translation: pair.querySelector('.trans-page-block').getBoundingClientRect().height - page.height,
        focus: (focusY - page.top) / page.height,
        focusX: (focusX - page.left) / page.width,
      })
      if (sampling) requestAnimationFrame(sample)
    }
    for (let i = 0; i < 15; i++) {
      scroll.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -3, clientX: focusX, clientY: focusY, bubbles: true, cancelable: true }))
      // The first input ends "fit to width", which gives the translation its full width back.
      if (i === 0) sample()
      await new Promise(resolve => setTimeout(resolve, 16))
    }
    while (node.style.transform) await new Promise(requestAnimationFrame)
    for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame)
    sampling = false
    const spread = key => Math.max(...samples.map(s => s[key])) - Math.min(...samples.map(s => s[key]))
    return {
      frame: spread('frame'), translation: spread('translation'), focus: spread('focus'), focusX: spread('focusX'),
      grew: samples.at(-1).page / samples[0].page, overshoot: Math.max(...samples.map(s => s.page)) - samples.at(-1).page,
    }
  })
  expect(result.grew).toBeGreaterThan(1.2)
  // The card frame and translation block move with the page in every frame.
  expect(result.frame).toBeLessThan(3)
  expect(result.translation).toBeLessThan(6)
  // The point under the pointer stays put, and the commit does not rescale the page twice.
  expect(result.focus).toBeLessThan(0.01)
  expect(result.focusX).toBeLessThan(0.02)
  expect(result.overshoot).toBeLessThan(3)
})

test('a pinch zooms as far as the fingers move and a wheel notch stays moderate', async ({ page }) => {
  const doc = { id: 'zoom-speed', filename: 'Zoom.pdf', total_pages: 2, metadata: { title: 'Zoom' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/zoom-speed/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(2) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=zoom-speed' })
  const wrapper = activeReader(page).locator('.pdf-page-wrapper[data-page="1"]')
  await expect(wrapper.locator('.textLayer')).toContainText('Performance page 1')
  const zoomBy = deltas => wrapper.evaluate(async (node, deltas) => {
    const before = node.getBoundingClientRect().width
    for (const deltaY of deltas) {
      node.closest('#viewer-scroll-container').dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY, bubbles: true, cancelable: true }))
    }
    do await new Promise(requestAnimationFrame)
    while (node.style.transform)
    return node.getBoundingClientRect().width / before
  }, deltas)
  // Browsers send a pinch of scale s as ctrl+wheel events that add up to deltaY = -100 * ln(s).
  const pinch = scale => Array(12).fill(-100 * Math.log(scale) / 12)
  expect(await zoomBy(pinch(1.5))).toBeCloseTo(1.5, 1)
  expect(await zoomBy(pinch(1 / 1.5))).toBeCloseTo(1 / 1.5, 1)
  // A real wheel sends the same event with far larger deltas, as one notch or as many fine steps.
  const expectModerate = async deltas => {
    expect(await zoomBy(deltas)).toBeCloseTo(1.35, 1)
    expect(await zoomBy(deltas.map(delta => -delta))).toBeCloseTo(1 / 1.35, 1)
  }
  await expectModerate([-100])
  // Its Ctrl key is reported only where the keyboard focus is: outside the reader at first, then in it.
  for (const focused of ['shell', 'reader']) {
    if (focused === 'reader') await activeReader(page).locator('#viewer-scroll-container').focus()
    await page.keyboard.down('Control')
    await expectModerate([-100])
    await expectModerate(Array(10).fill(-10))
    await page.keyboard.up('Control')
  }
})

test('zoom buttons ease to the new size and the page never turns blurrier on the way', async ({ page }) => {
  const doc = { id: 'zoom-button', filename: 'Zoom.pdf', total_pages: 2, metadata: { title: 'Zoom' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/zoom-button/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(2) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=zoom-button' })
  const wrapper = activeReader(page).locator('.pdf-page-wrapper[data-page="1"]')
  const sharpness = () => wrapper.evaluate(node => node.querySelector('canvas[data-rendered]')?.width / node.getBoundingClientRect().width)
  for (const button of ['#zoom-in-btn', '#zoom-out-btn']) {
    await expect.poll(sharpness).toBeGreaterThan(1.9)
    const result = await wrapper.evaluate(async (node, button) => {
      const samples = []
      const sample = () => {
        const width = node.getBoundingClientRect().width
        const canvas = node.querySelector('canvas[data-rendered]')
        samples.push({ width, sharpness: canvas ? canvas.width / width : 0 })
      }
      sample()
      document.querySelector(button).click()
      const start = performance.now()
      while (performance.now() - start < 1200) { await new Promise(requestAnimationFrame); sample() }
      const from = samples[0].width, to = samples.at(-1).width
      const progress = samples.map(s => (s.width - from) / (to - from))
      return {
        growth: to / from, between: progress.filter(p => p > 0.02 && p < 0.98).length,
        blurriest: Math.min(...samples.map(s => s.sharpness)), stretched: samples[0].sharpness * Math.min(1, from / to), final: samples.at(-1).sharpness,
      }
    }, button)
    expect(Math.abs(result.growth - 1)).toBeGreaterThan(0.1)
    expect(result.between).toBeGreaterThan(0)
    // The old bitmap stays until the new full-resolution one replaces it.
    expect(result.blurriest).toBeGreaterThan(result.stretched - 0.05)
    expect(result.final).toBeGreaterThan(1.9)
  }
})

test('expanded memo margins retain their footprint while scrolling away and back', async ({ page }) => {
  test.setTimeout(60000)
  const doc = { id: 'margin-pages', filename: 'Margins.pdf', total_pages: 60, metadata: {}, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/margin-pages/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(60) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_hydrated_margin-pages', '1')
    localStorage.setItem('easypaper_memos_margin-pages', JSON.stringify({ page_1: Array.from({ length: 12 }, (_, index) => ({
      id: `margin-${index}`, pageNum: 1, sentenceIdx: 0, charStart: index, content: `Memo ${index}`,
      x: 10, y: 10, alignment: 'left', autoSize: false, width: 260, height: 400,
    })) }))
    location.hash = '#viewer?id=margin-pages'
  })
  const reader = activeReader(page)
  await waitForReaderReady(page, { text: false })
  const first = reader.locator('.page-pair[data-page="1"]')
  await expect(first.locator('.memo-margin-left .floating-memo')).toHaveCount(12)
  const height = await first.evaluate(el => el.offsetHeight)
  expect(height).toBeGreaterThan(4800)
  await first.locator('[data-id="margin-11"]').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expect(first.locator('.textLayer')).toContainText('Performance page 1')
  await expect(first.locator('[data-id="margin-11"]')).toBeVisible()
  for (const number of [18, 36, 54, 60]) {
    const wrapper = reader.locator(`.pdf-page-wrapper[data-page="${number}"]`)
    await wrapper.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
    await expect(wrapper.locator('.textLayer')).toContainText(`Performance page ${number}`)
  }
  await expect(first.locator('canvas[data-rendered]')).toHaveCount(1)
  expect(await first.evaluate(el => el.offsetHeight)).toBe(height)
  await first.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await expect(first.locator('.memo-margin-left .floating-memo')).toHaveCount(12)
  await expect.poll(() => first.evaluate(el => el.offsetHeight)).toBe(height)
})

test('scroll reconciliation renders pages when intersection notifications are missing', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeObserver = window.IntersectionObserver
    window.IntersectionObserver = class extends NativeObserver {
      constructor(callback, options) {
        // Simulate a delayed rendering observer while keeping visibility tracking.
        super(options?.rootMargin === '600px 0px' ? () => {} : callback, options)
      }
    }
  })
  const doc = { id: 'observer-gap', filename: 'Observer.pdf', total_pages: 60, metadata: { last_page: 15 }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/observer-gap/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(60) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=observer-gap' })
  const reader = activeReader(page)
  const wrapper = number => reader.locator(`.pdf-page-wrapper[data-page="${number}"]`)
  await expect(wrapper(15).locator('.textLayer')).toContainText('Performance page 15', { timeout: 20000 })
  for (const number of [60, 1, 30]) {
    await wrapper(number).evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
    await expect(wrapper(number).locator('.textLayer')).toContainText(`Performance page ${number}`)
  }
  expect(await reader.locator('.pdf-page-wrapper canvas').count()).toBeLessThanOrEqual(40)
})
