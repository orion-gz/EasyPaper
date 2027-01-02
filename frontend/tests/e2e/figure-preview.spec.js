import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp } from './helpers.js'

function multipagePdf(count, contentForPage, toUnicode) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica${toUnicode ? ` /ToUnicode ${4 + count * 2} 0 R` : ''} >>`,
  ]
  for (let i = 0; i < count; i++) {
    const content = contentForPage?.(i + 1) ?? `BT /F1 18 Tf 50 700 Td (Performance page ${i + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  if (toUnicode) objects.push(`<< /Length ${toUnicode.length} >>\nstream\n${toUnicode}\nendstream`)
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${object}\nendobj\n` })
  const xref = pdf.length
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  pdf += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf)
}


async function openDocument(page, trigger = 'hover', labels = ['Figure 1', 'Table 1', 'Equation 1'], indexed = labels, figurePage = 2) {
  const doc = { id: 'preview', filename: 'Preview.pdf', total_pages: 2, metadata: { title: 'Preview' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.addInitScript(trigger => localStorage.setItem('easypaper_figure_overlay_trigger_research', trigger), trigger)
  await page.route('**/api/library/preview/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(2,
    () => `BT /F1 16 Tf 50 600 Td (See ${labels.join(', ')}.) Tj ET`) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/preview/images?**', route => route.fulfill({ json: { start: 1, end: 2, images:
    indexed.map(label => ({ page: figurePage, label, left: 10, top: 20, width: 30, height: 20 }))
  } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=preview' })
  const reader = activeReader(page)
  const markers = reader.locator('.pdf-page-wrapper[data-page="1"] .figure-ref-marker-box')
  await expect(markers).toHaveCount(3)
  return { reader, markers }
}

test('click previews stay open, pin independently, move, collapse and close', async ({ page }) => {
  const { reader, markers } = await openDocument(page, 'click')
  await markers.first().hover()
  await expect(reader.locator('.figure-preview-tooltip:not(.hidden)')).toHaveCount(0)
  for (let i = 0; i < 3; i++) {
    await markers.nth(i).click()
    const preview = reader.locator('.figure-preview-tooltip:not(.pinned):not(.hidden)')
    await expect(preview).toBeVisible()
    await page.mouse.move(0, 0)
    await page.waitForTimeout(300)
    await expect(preview).toBeVisible()
    await preview.locator('.figure-preview-pin').click()
    const pinned = reader.locator('.figure-preview-tooltip.pinned').nth(i)
    await expect(pinned.locator('.figure-preview-tooltip-img')).toBeVisible()
    const drag = pinned.locator('.figure-preview-drag')
    const before = await pinned.boundingBox()
    await drag.focus()
    await drag.press('ArrowRight')
    expect((await pinned.boundingBox()).x).toBeGreaterThan(before.x)
    await pinned.locator('.figure-preview-collapse').click()
    await expect(pinned.locator('.figure-preview-tooltip-items')).toBeHidden()
    // Move each collapsed panel out of the way of the next reference.
    await pinned.evaluate((el, i) => { el.style.left = '8px'; el.style.top = `${8 + i * 55}px` }, i)
  }
  await expect(reader.locator('.figure-preview-tooltip.pinned')).toHaveCount(3)
  const pinned = reader.locator('.figure-preview-tooltip.pinned').first()
  const handle = pinned.locator('.figure-preview-drag')
  const start = await handle.boundingBox()
  await page.mouse.move(start.x + 20, start.y + 12)
  await page.mouse.down()
  await page.mouse.move(start.x + 100, start.y + 62)
  await page.mouse.up()
  expect((await pinned.boundingBox()).x).toBeGreaterThan(50)
  await pinned.locator('.figure-preview-collapse').click()
  await expect(pinned.locator('.figure-preview-tooltip-items')).toBeVisible()
  await reader.locator('#viewer-scroll-container').evaluate(el => el.dispatchEvent(new Event('scroll')))
  await expect(pinned).toBeVisible()
  await pinned.locator('.figure-preview-close').click()
  await expect(reader.locator('.figure-preview-tooltip.pinned')).toHaveCount(2)
  await page.evaluate(() => localStorage.setItem('easypaper_disable_figure_overlay_research', 'true'))
  await expect(reader.locator('.figure-preview-tooltip.pinned')).toHaveCount(0)
  await expect(markers).toHaveCount(0)
})

test('a preview that cannot be drawn says so instead of loading forever', async ({ page }) => {
  const { reader, markers } = await openDocument(page, 'click', undefined, undefined, 9)
  await markers.first().click()
  await expect(reader.locator('.figure-preview-tooltip-loading')).toHaveText('미리보기를 불러올 수 없습니다.')
})

test('default hover preview dismisses and keyboard activation stays open until Escape', async ({ page }) => {
  const { reader, markers } = await openDocument(page)
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  // The reader ignores hovers while a page is still scrolling into place after loading.
  await expect(async () => {
    await page.mouse.move(0, 0)
    await markers.first().hover()
    await expect(preview).toBeVisible({ timeout: 1000 })
  }).toPass()
  await page.mouse.move(0, 0)
  await expect(preview).toHaveCount(0)
  await markers.first().focus()
  await markers.first().press('Enter')
  await expect(preview).toBeVisible()
  await page.waitForTimeout(300)
  await expect(preview).toBeVisible()
  await preview.locator('.figure-preview-close').press('Escape')
  await expect(preview).toHaveCount(0)
  await expect(markers.first()).toBeFocused()
})

test('changing the saved trigger updates an open reader and outside click dismisses', async ({ page }) => {
  const { reader, markers } = await openDocument(page)
  await page.evaluate(() => localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click'))
  await markers.first().hover()
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  await expect(preview).toHaveCount(0)
  await markers.first().click()
  await expect(preview).toBeVisible()
  await reader.locator('#viewer-scroll-container').dispatchEvent('pointerdown')
  await expect(preview).toHaveCount(0)
  await markers.first().click()
  await expect(preview).toBeVisible()
  await preview.locator('.figure-preview-tooltip-item').click()
  await expect(preview).toHaveCount(0)
  await expect(reader.locator('.pdf-page-wrapper[data-page="2"]')).toBeInViewport()
})

test('unpin restores a collapsed preview and supports repinning and dismissal', async ({ page }) => {
  const { reader, markers } = await openDocument(page, 'click')
  const transient = reader.locator('.figure-preview-tooltip:not(.pinned):not(.hidden)')
  const pinned = reader.locator('.figure-preview-tooltip.pinned')
  await markers.first().click()
  await transient.locator('.figure-preview-pin').click()
  await expect(pinned.locator('.figure-preview-pin')).toHaveAttribute('aria-pressed', 'true')
  await expect(pinned.locator('.figure-preview-pin')).toHaveAttribute('aria-label', /Unpin|고정 해제/)
  await pinned.locator('.figure-preview-collapse').click()
  await pinned.evaluate(el => { el.style.left = '8px'; el.style.top = '8px' })
  // Replace another transient preview without leaving an orphan panel.
  await markers.nth(1).click()
  await expect(transient).toBeVisible()
  await pinned.locator('.figure-preview-pin').click()
  await expect(pinned).toHaveCount(0)
  await expect(reader.locator('.figure-preview-tooltip')).toHaveCount(1)
  await expect(transient.locator('.figure-preview-tooltip-items')).toBeVisible()
  await expect(transient.locator('.figure-preview-pin')).toHaveAttribute('aria-pressed', 'false')
  await expect(transient.locator('.figure-preview-drag')).toBeDisabled()
  await expect(transient.locator('.figure-preview-collapse')).toBeHidden()
  await expect(markers.first()).toHaveAttribute('aria-expanded', 'true')
  await expect(markers.nth(1)).toHaveAttribute('aria-expanded', 'false')
  await transient.locator('.figure-preview-pin').click()
  await expect(pinned.locator('.figure-preview-collapse')).toHaveAttribute('aria-expanded', 'true')
  await pinned.locator('.figure-preview-pin').click()
  await transient.locator('.figure-preview-pin').press('Escape')
  await expect(transient).toHaveCount(0)
  await expect(markers.first()).toBeFocused()
  await markers.nth(2).click()
  await transient.locator('.figure-preview-pin').click()
  await pinned.locator('.figure-preview-pin').click()
  await reader.locator('#viewer-scroll-container').dispatchEvent('pointerdown')
  await expect(transient).toHaveCount(0)
})

test('bookmark overlay appears before neighboring pages finish', async ({ page }) => {
  const doc = { id: 'book', filename: 'Book.pdf', total_pages: 40,
    metadata: { title: 'Book', last_page: 20 }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/book/pdf', route => route.fulfill({
    contentType: 'application/pdf', body: multipagePdf(40),
  }))
  let releaseNeighbors
  const neighbors = new Promise(resolve => { releaseNeighbors = resolve })
  const requests = []
  await page.route('**/api/library/book/images?**', async route => {
    const query = new URL(route.request().url()).searchParams
    const center = Number(query.get('page'))
    const single = query.get('single') === 'true'
    requests.push([center, single])
    if (!single) await neighbors
    await route.fulfill({ json: {
      start: single ? center : Math.max(1, center - 15),
      end: single ? center : Math.min(40, center + 15),
      images: [{ page: center, left: 10, top: 10, width: 30, height: 20 }],
    } })
  })
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=book' })
  try {
    const wrapper = activeReader(page).locator('.pdf-page-wrapper[data-page="20"]')
    const indicator = activeReader(page).locator('#image-extract-indicator')
    await expect(wrapper.locator('.pdf-figure-overlay')).toHaveCount(1, { timeout: 20_000 })
    await expect.poll(() => requests).toContainEqual([20, false])
    expect(requests[0]).toEqual([20, true])
    // In-progress extraction shows green dot with page and percent in tooltip
    await expect(indicator).toHaveAttribute('data-state', 'running')
    const refreshBox = await activeReader(page).locator('#viewer-refresh-btn').boundingBox()
    const dotBox = await indicator.boundingBox()
    expect(dotBox.x).toBeGreaterThanOrEqual(refreshBox.x + refreshBox.width - 1)
    await indicator.hover()
    await expect(indicator.locator('#image-extract-tooltip')).toBeVisible()
    await expect(indicator.locator('#image-extract-tooltip-text')).toContainText('20')
    await expect(indicator.locator('#image-extract-tooltip-text')).toContainText('%')
  } finally {
    releaseNeighbors()
  }
  await expect(activeReader(page).locator('#image-extract-indicator')).toHaveAttribute('data-state', 'idle')
})


test('chapter figure clicks open the exact label when Figure 1 also exists', async ({ page }) => {
  const labels = ['Figure 1', 'Figure 1.1', 'Figure 1.2']
  const { reader, markers } = await openDocument(page, 'click', labels)
  for (const index of [1, 2]) {
    await markers.nth(index).click()
    const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
    await expect(preview.locator('.figure-preview-drag')).toHaveText(labels[index])
    await preview.locator('.figure-preview-close').click()
  }
})


test('missing chapter figure is resolved on click and reused', async ({ page }) => {
  const requests = []
  const { reader, markers } = await openDocument(page, 'click', ['Figure 1', 'Fig 1-2', 'Figure 1.2'], ['Figure 1'])
  await page.route('**/api/library/preview/figure-reference?**', route => {
    const label = new URL(route.request().url()).searchParams.get('label')
    requests.push(label)
    return route.fulfill({ json: { image: { label, page: 2, left: 10, top: 20, width: 30, height: 20 } } })
  })
  expect(requests).toEqual([])
  for (const index of [1, 1, 2]) {
    await markers.nth(index).click()
    const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
    await expect(preview.locator('.figure-preview-drag')).toHaveText(index === 1 ? 'Figure 1-2' : 'Figure 1.2')
    await preview.locator('.figure-preview-close').click()
  }
  expect(requests).toEqual(['Figure 1-2', 'Figure 1.2'])
})


test('narrow equation and figure overlays render crisp at Retina resolution, match PDF region pixels, and upgrade on resize', async ({ browser }) => {
  const context = await browser.newContext({ deviceScaleFactor: 2 })
  const page = await context.newPage()
  try {
    const doc = { id: 'hires-preview', filename: 'HiRes.pdf', total_pages: 2, metadata: { title: 'HiRes' }, translated_pages: [] }
    await mockBaseRoutes(page, { documents: [doc] })
    await page.addInitScript(() => localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click'))
    // Draw a dark rectangle specifically inside each cropped region (PDF origin is bottom-left, 612x792):
    // - Equation 1 on p.2: left 20%, top 25%, width 20%, height 5% -> x=[122..245], y_pdf=[554..594]
    // - Figure 1 on p.2:   left 10%, top 40%, width 40%, height 20% -> x=[61..306], y_pdf=[317..475]
    // - On-page Figure 2 on p.1: left 55%, top 40%, width 25%, height 15% -> x=[336..490], y_pdf=[356..475]
    const pdfBytes = multipagePdf(2, pageNum => (
      pageNum === 1
        ? 'BT /F1 16 Tf 50 700 Td (See Equation 1 and Figure 1.) Tj ET 0 0 0 rg 360 390 100 50 re f'
        : '0 0 0 rg 140 562 80 20 re f 100 360 150 70 re f'
    ))
    await page.route('**/api/library/hires-preview/pdf', route => route.fulfill({ contentType: 'application/pdf', body: pdfBytes }))
    await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
    await page.route('**/api/library/hires-preview/images?**', route => route.fulfill({ json: {
      start: 1,
      end: 2,
      images: [
        { page: 1, label: 'Figure 2', left: 55, top: 40, width: 25, height: 15 },
        { page: 2, label: 'Equation 1', left: 20, top: 25, width: 20, height: 5 },
        { page: 2, label: 'Figure 1', left: 10, top: 40, width: 40, height: 20 },
      ],
    } }))
    await gotoApp(page)
    await page.evaluate(() => { location.hash = '#viewer?id=hires-preview' })
    const reader = activeReader(page)
    const markers = reader.locator('.pdf-page-wrapper[data-page="1"] .figure-ref-marker-box')
    await expect(markers).toHaveCount(2, { timeout: 20_000 })

    const countDarkPixels = img => {
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const data = ctx.getImageData(0, 0, c.width, c.height).data
      let dark = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) dark++
      }
      return { width: img.naturalWidth, height: img.naturalHeight, dark }
    }

    // 1. Narrow equation (20% width): old scale 2.5 only yielded ~306px; must now render >= 900px with actual ink
    await markers.nth(0).click()
    const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
    const eqImg = preview.locator('.figure-preview-tooltip-img')
    await expect(eqImg).toBeVisible()
    await expect.poll(() => eqImg.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)
    const eqStats = await eqImg.evaluate(countDarkPixels)
    expect(eqStats.width).toBeGreaterThanOrEqual(900)
    expect(eqStats.dark).toBeGreaterThan(500)
    await preview.locator('.figure-preview-close').click()

    // 2. Single-column figure (40% width): starts >= 960px and upgrades higher when tooltip is resized wider
    await markers.nth(1).click()
    const figImg = preview.locator('.figure-preview-tooltip-img')
    await expect(figImg).toBeVisible()
    await expect.poll(() => figImg.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)
    const initialStats = await figImg.evaluate(countDarkPixels)
    expect(initialStats.width).toBeGreaterThanOrEqual(960)
    expect(initialStats.dark).toBeGreaterThan(1000)

    // Drag northwest resize handle to widen tooltip by +360px on 2x Retina -> triggers sharp re-render on pointerup
    // and must NOT jump back to the anchor position once the higher-res image finishes loading.
    await preview.evaluate(el => { el.style.left = '420px'; el.style.top = '260px' })
    const handle = preview.locator('.figure-preview-tooltip-resize-handle.handle-nw')
    const box = await handle.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 - 360, box.y + box.height / 2 - 60, { steps: 5 })
    await page.mouse.up()
    const afterDragPos = await preview.evaluate(el => ({
      left: parseFloat(el.style.left),
      top: parseFloat(el.style.top),
    }))
    await expect.poll(() => figImg.evaluate(img => img.naturalWidth)).toBeGreaterThan(initialStats.width)
    const afterUpgradePos = await preview.evaluate(el => ({
      left: parseFloat(el.style.left),
      top: parseFloat(el.style.top),
    }))
    expect(Math.abs(afterUpgradePos.left - afterDragPos.left)).toBeLessThanOrEqual(1)
    expect(Math.abs(afterUpgradePos.top - afterDragPos.top)).toBeLessThanOrEqual(1)
    const upgradedStats = await figImg.evaluate(countDarkPixels)
    expect(upgradedStats.width).toBeGreaterThanOrEqual(1300)
    expect(upgradedStats.dark).toBeGreaterThan(initialStats.dark)
    await preview.locator('.figure-preview-close').click()

    // 3. Clicking on-page .pdf-figure-overlay in crop mode produces a crisp high-res AI chat quote (independent of DOM canvas size)
    await reader.locator('#capture-area-btn').click()
    const figureOverlay = reader.locator('.pdf-page-wrapper[data-page="1"] .pdf-figure-overlay').first()
    await expect(figureOverlay).toBeVisible()
    await figureOverlay.click()
    const quoteImg = page.locator('#ai-panel-chips .ai-panel-quote img')
    await expect(quoteImg).toBeVisible({ timeout: 10_000 })
    await expect.poll(() => quoteImg.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)
    const quoteStats = await quoteImg.evaluate(countDarkPixels)
    expect(quoteStats.width).toBeGreaterThanOrEqual(1200)
    expect(quoteStats.dark).toBeGreaterThan(1000)
  } finally {
    await context.close()
  }
})


test('hover preview is suppressed while actively scrolling and works after scroll settles', async ({ page }) => {
  const { reader, markers } = await openDocument(page, 'hover')
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  await reader.locator('#viewer-scroll-container').evaluate(el => {
    el.dispatchEvent(new Event('scroll'))
  })
  await markers.first().dispatchEvent('mouseenter')
  await expect(preview).toHaveCount(0)
  await page.waitForTimeout(220)
  await markers.first().hover()
  await expect(preview).toBeVisible()
  await expect(preview.locator('.figure-preview-tooltip-img')).toBeVisible()
})

for (const [language, letters, line, expected] of [
  // The first capital letters of the page read as these characters.
  ['Korean', '표식과은개', 'A 2-1D x, B \\(4\\)C \\(5\\), A 4-6, A 9E',
    [['Table 2-1'], ['Equation 4', 'Equation 5'], ['Table 4', 'Table 5', 'Table 6']]],
  ['Chinese', '表式（）５如个', 'FA 4, FBCEDFBC4D, A 9G',
    [['Table 4'], ['Equation 5'], ['Equation 4']]],
]) {
  test(`${language} table and equation references link to their targets`, async ({ page }) => {
    const hex = value => value.toString(16).toUpperCase().padStart(4, '0')
    const after = 0x41 + letters.length
    const toUnicode = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <00> <FF> endcodespacerange
2 beginbfrange <20> <40> <0020> <${hex(after).slice(2)}> <7E> <${hex(after)}> endbfrange
${letters.length} beginbfchar ${[...letters].map((c, i) => `<${hex(0x41 + i).slice(2)}> <${hex(c.charCodeAt(0))}>`).join(' ')} endbfchar
endcmap end end`
    await mockBaseRoutes(page, { documents: [
      { id: 'cjk', filename: 'CJK.pdf', total_pages: 2, metadata: { title: 'CJK' }, translated_pages: [] }] })
    await page.route('**/api/library/cjk/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(2,
      () => `BT /F1 16 Tf 50 600 Td (${line}) Tj ET`, toUnicode) }))
    await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
    const labels = ['Table 1', 'Table 2', 'Table 2-1', 'Table 4', 'Table 5', 'Table 6', 'Table 9', 'Equation 4', 'Equation 5']
    await page.route('**/api/library/cjk/images?**', route => route.fulfill({ json: { start: 1, end: 2, images:
      labels.map(label => ({ page: 2, label, left: 10, top: 20, width: 30, height: 20 })) } }))
    await gotoApp(page)
    await page.evaluate(() => { location.hash = '#viewer?id=cjk' })
    const markers = activeReader(page).locator('.pdf-page-wrapper[data-page="1"] .figure-ref-marker-box')
    await expect(markers).toHaveCount(3)
    const names = await markers.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label').match(/(Table|Equation) [\d-]+/g)))
    expect(names).toEqual(expected)
  })
}
