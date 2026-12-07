import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

const SINGLE_NODE_GRAPH = {
  folders: [{ id: 'f1', name: 'Agents', color: '#22c55e' }],
  nodes: [
    {
      id: 'paper:p1',
      type: 'paper',
      doc_id: 'p1',
      label: 'Attention Is All You Need',
      read: true,
      folder_id: 'f1',
      folder_name: 'Agents',
      folder_color: '#22c55e',
      importance: 8,
    },
  ],
  edges: [],
  pending_docs: [],
  pending_tag_docs: [],
}

for (const uiScale of [0.8, 1, 1.25]) {
  test(`research graph search bar sizing and pointer coordinates align at ${uiScale * 100}% UI scale`, async ({ page }) => {
    await mockBaseRoutes(page, { documents: [] })
    await page.route('**/api/library/graph**', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SINGLE_NODE_GRAPH),
      }),
    )
    await page.route('**/api/library/recommendations/cached', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ recommendations: [] }),
      }),
    )
    await page.addInitScript(scale => {
      localStorage.setItem('easypaper_ui_scale', String(scale))
    }, uiScale)

    await gotoApp(page)
    await page.locator('[data-page="graph"]').click()
    const canvas = page.locator('.rg-physics-canvas')
    await expect(canvas).toBeVisible()
    // Let initial layout settle
    await page.waitForTimeout(300)

    // 1. Search bar stays compact (34px logical height, never stretched by column flex-basis)
    const searchBox = await page.locator('.rg-hud-search').boundingBox()
    expect(searchBox).not.toBeNull()
    expect(searchBox.height).toBeGreaterThanOrEqual(24 * uiScale)
    expect(searchBox.height).toBeLessThanOrEqual(44 * uiScale)
    expect(searchBox.width).toBeGreaterThanOrEqual(160 * uiScale)
    expect(searchBox.width).toBeLessThanOrEqual(300 * uiScale)

    // 2. Hovering & clicking the visual center hits the centered node directly
    const canvasBox = await canvas.boundingBox()
    expect(canvasBox).not.toBeNull()
    const cx = canvasBox.x + canvasBox.width * 0.5
    const cy = canvasBox.y + canvasBox.height * 0.5

    await page.mouse.move(cx, cy)
    const hoverPreview = page.locator('#rg-hover-preview')
    await expect(hoverPreview).toBeVisible()
    await expect(hoverPreview).toContainText('Attention Is All You Need')

    // Click node to open inspector and pin it so we can drag to an off-center location
    await page.mouse.click(cx, cy)
    await expect(page.locator('#library-graph-detail-panel')).toContainText('Attention Is All You Need')
    await page.locator('#rg-pin-node-btn').click()
    await expect(page.locator('#rg-pin-node-btn')).toHaveAttribute('aria-pressed', 'true')
    await page.locator('#rg-inspector-toggle-btn').click()
    await expect(page.locator('#library-graph-row')).toHaveClass(/rg-inspector-collapsed/)

    // Drag the pinned node from visual center to off-center (72%, 68%)
    const tx = canvasBox.x + canvasBox.width * 0.72
    const ty = canvasBox.y + canvasBox.height * 0.68
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(tx, ty, { steps: 10 })
    await page.mouse.up()

    // Move away so hover clears, then move directly to the exact drop position (tx, ty)
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.15, canvasBox.y + canvasBox.height * 0.85)
    await expect(hoverPreview).toBeHidden()

    await page.mouse.move(tx, ty)
    await expect(hoverPreview).toBeVisible()
    await expect(hoverPreview).toContainText('Attention Is All You Need')
  })
}
