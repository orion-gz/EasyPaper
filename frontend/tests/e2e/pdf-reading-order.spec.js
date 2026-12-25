import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import { activeReader, evaluateReader, readerPoint, mockBaseRoutes, gotoApp } from './helpers.js'

for (const rotation of [0, 90]) {
  for (const unresolved of [false, true]) {
    for (const focus of unresolved ? [false] : [false, true]) {
    test(`source provenance selects repeated phrases, rotation ${rotation}, unresolved ${unresolved}, focus ${focus}`, async ({ page }) => {
      await page.setViewportSize({ width: 1600, height: 1200 })
      await page.route(/^https:\/\//, route => route.fulfill({
        contentType: route.request().url().includes('.js') && !route.request().url().includes('.css') ? 'text/javascript' : 'text/css', body: '',
      }))
      const fixture = JSON.parse(fs.readFileSync(new URL(`./fixtures/reading-order-${rotation}.json`, import.meta.url)))
      const pdf = fs.readFileSync(new URL(`./fixtures/reading-order-${rotation}.pdf`, import.meta.url))
      if (unresolved) fixture.sentences[1].source_mapping = { status: 'unresolved', segments: [] }
      await mockBaseRoutes(page, { documents: [{ id: 'order', filename: 'order.pdf', total_pages: 1,
        metadata: { title: 'Reading order' }, translated_pages: [1] }] })
      await page.route('**/api/library/order/pdf', route => route.fulfill({ contentType: 'application/pdf', body: pdf }))
      await page.route('**/api/library/order/translation/1**', route => route.fulfill({ json: {
        translation: fixture.sentences.map(s => s.trans).join('\n\n'), sentences: fixture.sentences,
      } }))
      await page.route('**/api/pdf-text/order/1?nonblocking=true', route => route.fulfill({ json: {
        layout: { ...fixture.layout, needs_review: unresolved, reasons: unresolved ? ['source_mapping_failed'] : [] }, spans: [],
      } }))
      await gotoApp(page)
      await page.evaluate(focus => {
        localStorage.setItem('easypaper_focus_mode_enabled_research', String(focus))
        localStorage.setItem('easypaper_focus_scale_research', '100')
        location.hash = '#viewer?id=order'
      }, focus)
      await expect(activeReader(page).locator('.textLayer[data-segmented="true"]')).toBeVisible({ timeout: 15_000 })
      await expect(activeReader(page).locator('.trans-sentence').first()).toBeVisible()
      for (let i = 0; i < 2; i++) {
        await activeReader(page).locator(`.trans-sentence[data-sentence-idx="${i}"]`).first().hover()
        if (unresolved && i === 1) {
          // A repeated phrase is never guessed, and a mapping gap alone is not an order doubt.
          await expect(activeReader(page).locator('.sentence-hover-box')).toHaveCount(0)
          await expect(activeReader(page).locator('.pdf-text-recovery-notice')).toHaveCount(0)
          continue
        }
        await expect(activeReader(page).locator('.sentence-hover-box').first()).toBeAttached()
        const rectangles = await Promise.all((await activeReader(page).locator('.sentence-hover-box').all()).map(box => box.boundingBox()))
        const x0 = Math.min(...rectangles.map(r => r.x)), y0 = Math.min(...rectangles.map(r => r.y))
        const box = { x: x0, y: y0, width: Math.max(...rectangles.map(r => r.x + r.width)) - x0,
          height: Math.max(...rectangles.map(r => r.y + r.height)) - y0 }
        const canvas = await activeReader(page).locator('.pdf-page-inner canvas').first().boundingBox()
        const scale = canvas.width / (rotation ? 800 : 600)
        const x = i ? 340 : 40, y = i ? 180 : 80
        // Native glyph boxes begin slightly above the insertion baseline.
        const expectedX = rotation ? 800 - y - 4 : x
        const expectedY = rotation ? x : y - 13
        expect(Math.abs(box.x - canvas.x - expectedX * scale)).toBeLessThan(3)
        expect(Math.abs(box.y - canvas.y - expectedY * scale)).toBeLessThan(3)
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await expect(activeReader(page).locator(`.trans-sentence[data-sentence-idx="${i}"]`).first()).toHaveClass(/sentence-highlight/)
        if (focus) await expect(activeReader(page).locator('.focus-mode-layer')).toBeVisible()
      }
    })
  }
}
}

test('a translation opened during the analysis finds its sentences when the analysis is ready', async ({ page }) => {
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/reading-order-0.json', import.meta.url)))
  const pdf = fs.readFileSync(new URL('./fixtures/reading-order-0.pdf', import.meta.url))
  const old = fixture.sentences.map(s => ({ ...s, source_mapping: { ...s.source_mapping, layout_revision: 'old' } }))
  let ready = false
  await mockBaseRoutes(page, { documents: [{ id: 'order', filename: 'order.pdf', total_pages: 1,
    metadata: { title: 'Reading order' }, translated_pages: [1], preparation: { status: 'running' } }] })
  await page.route('**/api/library/order/pdf', route => route.fulfill({ contentType: 'application/pdf', body: pdf }))
  await page.route('**/api/library/order/preparation', route => route.fulfill({ json: { status: ready ? 'ready' : 'running' } }))
  await page.route('**/api/library/order/translation/1**', route => route.fulfill({ json: {
    translation: fixture.sentences.map(s => s.trans).join('\n\n'), sentences: ready ? fixture.sentences : old,
  } }))
  await page.route('**/api/pdf-text/order/1?nonblocking=true', route => route.fulfill({ json: {
    spans: [], ...(ready ? { layout: { ...fixture.layout, reasons: [] } } : { preparation: { status: 'running' } }),
  } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=order' })
  const reader = activeReader(page)
  await expect(reader.locator('.trans-sentence')).toHaveCount(fixture.sentences.length, { timeout: 15_000 })
  ready = true
  await expect(reader.locator('#viewer-preparation-status')).toHaveCount(0, { timeout: 15_000 })
  // Without its place a repeated phrase is never guessed.
  await expect(async () => {
    await page.mouse.move(5, 5)
    await reader.locator('.trans-sentence[data-sentence-idx="1"]').first().hover()
    await expect(reader.locator('.sentence-hover-box').first()).toBeAttached({ timeout: 1000 })
  }).toPass({ timeout: 15_000 })
})
