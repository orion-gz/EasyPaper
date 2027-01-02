import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

for (const width of [390, 1280]) {
  test(`row menu stays in viewport and renames document at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const doc = { id: 'row-doc', filename: 'paper.pdf', metadata: { title: 'A very long document title for alignment validation' }, created_at: '2026-01-01T00:00:00Z', total_pages: 12, translated_pages: [] }
    await mockBaseRoutes(page, { documents: [doc] })
    await page.route('**/api/library/row-doc/title', r => { doc.metadata.title = r.request().postDataJSON().title; return r.fulfill({ json: { status: 'success', title: doc.metadata.title, metadata: doc.metadata } }) })
    await gotoApp(page)
    await page.getByRole('button', { name: '리스트 보기' }).click()
    const row = page.locator('.doc-list-row[data-id="row-doc"]')
    const trigger = row.locator('.doc-card-kebab-btn')
    await expect(row.locator('.doc-list-title')).toBeVisible()
    expect((await row.locator('.doc-list-title').boundingBox()).width).toBeGreaterThan(50)
    await trigger.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await trigger.press('ArrowDown')
    const menu = page.locator('.library-row-action-menu:visible')
    await expect(menu).toBeVisible()
    expect(await menu.evaluate(el => el.parentElement === document.body)).toBe(true)
    const rect = await menu.boundingBox()
    expect(rect.x).toBeGreaterThanOrEqual(0); expect(rect.y).toBeGreaterThanOrEqual(0)
    expect(rect.x + rect.width).toBeLessThanOrEqual(width)
    expect(rect.y + rect.height).toBeLessThanOrEqual(900)
    await expect(menu.locator('.doc-edit-btn')).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('library-row-menu.png'), fullPage: true })
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await trigger.click()
    await page.locator('.library-row-action-menu:visible .doc-edit-btn').click()
    const input = row.locator('.doc-list-title input')
    await expect(input).toBeFocused()
    await input.fill('Updated row title')
    await input.press('Enter')
    await expect(row.locator('.doc-list-title')).toHaveText('Updated row title')
    await trigger.click()
    await page.locator('#library-grid').dispatchEvent('scroll')
    await expect(page.locator('.library-row-action-menu:visible')).toHaveCount(0)
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })
}

for (const scale of [0.8, 1, 1.25]) {
  test(`library menus open at the pointer and under their button at a UI scale of ${scale}`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('easypaper_ui_scale', String(value)), scale)
    await mockBaseRoutes(page, { documents: [{ id: 'row-doc', filename: 'paper.pdf', metadata: { title: 'Paper' }, total_pages: 12, translated_pages: [] }] })
    await gotoApp(page)
    await page.getByRole('button', { name: '리스트 보기' }).click()
    const row = page.locator('.doc-list-row[data-id="row-doc"]')
    const contextMenu = page.locator('.library-context-menu')
    const settledBox = async menu => {
      await menu.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
      return menu.boundingBox()
    }
    const box = await row.boundingBox()
    const point = { x: box.x + 60, y: box.y + 10 }
    await page.mouse.click(point.x, point.y, { button: 'right' })
    const atPointer = await settledBox(contextMenu)
    expect(Math.abs(atPointer.x - point.x)).toBeLessThan(1)
    expect(Math.abs(atPointer.y - point.y)).toBeLessThan(1)
    await page.keyboard.press('Escape')

    await page.mouse.click(1270, 710, { button: 'right' })
    const inCorner = await settledBox(contextMenu)
    expect(Math.abs(1280 - inCorner.x - inCorner.width - 8 * scale)).toBeLessThan(1)
    expect(Math.abs(720 - inCorner.y - inCorner.height - 8 * scale)).toBeLessThan(1)
    await page.keyboard.press('Escape')

    const button = row.locator('.doc-card-kebab-btn')
    await button.click()
    const [b, m] = [await button.boundingBox(), await settledBox(page.locator('.library-row-action-menu:visible'))]
    expect(Math.abs((m.x + m.width) - (b.x + b.width))).toBeLessThan(1)
    expect(Math.abs(m.y - (b.y + b.height))).toBeLessThanOrEqual(8 * scale)
  })
}
