import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

function makeDocs(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `doc-${index + 1}`,
    filename: `paper-${index + 1}.pdf`,
    total_pages: 10,
    translated_pages: [1, 2],
    created_at: `2026-01-${String(count - index).padStart(2, '0')}T00:00:00Z`,
    folder_id: null,
    document_mode: 'research',
    metadata: { title: `Library Paper ${index + 1}`, authors: 'Author', year: 2026, tags: [] },
  }))
}

for (const uiScale of [0.8, 0.9, 1, 1.1, 1.25]) {
  test(`library drag selection marquee aligns with cursor at ${Math.round(uiScale * 100)}% UI scale`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await mockBaseRoutes(page, { documents: makeDocs(6) })
    await page.addInitScript(scale => {
      localStorage.setItem('easypaper_ui_scale', String(scale))
    }, uiScale)
    await gotoApp(page)

    const cards = page.locator('#library-grid .doc-card')
    const firstCard = cards.nth(0)
    const secondCard = cards.nth(1)
    await expect(firstCard).toBeVisible()
    await expect(secondCard).toBeVisible()

    const outletBox = await page.locator('#page-outlet').boundingBox()
    const filterBox = await page.locator('#library-filter-row').boundingBox()
    const card1Box = await firstCard.boundingBox()
    const card2Box = await secondCard.boundingBox()

    // Forward drag from left empty margin of #page-outlet into first card (without reaching second card).
    const startX = Math.round(outletBox.x + 8)
    const startY = Math.round(Math.max(card1Box.y + 12, filterBox.y + filterBox.height + 12))
    const endX = Math.round(card1Box.x + card1Box.width * 0.5)
    const endY = Math.round(card1Box.y + card1Box.height * 0.5)

    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(endX, endY, { steps: 6 })

    const marquee = page.locator('.library-selection-marquee')
    await expect(marquee).toBeVisible()
    const marqueeBox = await marquee.boundingBox()

    expect(Math.abs(marqueeBox.x - startX)).toBeLessThanOrEqual(2)
    expect(Math.abs(marqueeBox.y - startY)).toBeLessThanOrEqual(2)
    expect(Math.abs((marqueeBox.x + marqueeBox.width) - endX)).toBeLessThanOrEqual(2)
    expect(Math.abs((marqueeBox.y + marqueeBox.height) - endY)).toBeLessThanOrEqual(2)

    await expect(firstCard).toHaveClass(/doc-card-selected/)
    await expect(secondCard).not.toHaveClass(/doc-card-selected/)
    await page.mouse.up()
    await expect(marquee).toHaveCount(0)

    // Reverse drag from the empty row gap below the second card up-left into the second card only.
    const revStartX = Math.round(card2Box.x + card2Box.width - 12)
    const revStartY = Math.round(card2Box.y + card2Box.height + Math.max(4, Math.round(6 * uiScale)))
    const revEndX = Math.round(card2Box.x + card2Box.width * 0.5)
    const revEndY = Math.round(card2Box.y + 12)

    await page.mouse.move(revStartX, revStartY)
    await page.mouse.down()
    await page.mouse.move(revEndX, revEndY, { steps: 6 })

    await expect(marquee).toBeVisible()
    const revBox = await marquee.boundingBox()
    expect(Math.abs(revBox.x - revEndX)).toBeLessThanOrEqual(2)
    expect(Math.abs(revBox.y - revEndY)).toBeLessThanOrEqual(2)
    expect(Math.abs((revBox.x + revBox.width) - revStartX)).toBeLessThanOrEqual(2)
    expect(Math.abs((revBox.y + revBox.height) - revStartY)).toBeLessThanOrEqual(2)

    await expect(secondCard).toHaveClass(/doc-card-selected/)
    await expect(firstCard).not.toHaveClass(/doc-card-selected/)
    await page.mouse.up()
  })
}

test('scrolled library grid does not select cards hidden above the grid when dragging upward', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockBaseRoutes(page, { documents: makeDocs(24) })
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_ui_scale', '0.9')
  })
  await gotoApp(page)

  const grid = page.locator('#library-grid')
  const topCard = page.locator('#library-grid .doc-card').first()
  await expect(topCard).toBeVisible()

  // Scroll until the first card sits just above the visible top edge of #library-grid,
  // still inside the viewport behind the filter/search bar.
  const hiddenCardRect = await page.evaluate(() => {
    const gridEl = document.querySelector('#library-grid')
    const cardEl = document.querySelector('#library-grid .doc-card')
    const initialCard = cardEl.getBoundingClientRect()
    const gridRect = gridEl.getBoundingClientRect()
    const zoom = Number(document.documentElement.style.zoom) || 1
    const neededViewportDelta = (initialCard.bottom - gridRect.top) + 20
    gridEl.scrollTop = Math.ceil(neededViewportDelta / zoom)
    const cardRect = cardEl.getBoundingClientRect()
    return {
      hidden: cardRect.bottom <= gridRect.top,
      left: cardRect.left,
      top: cardRect.top,
      right: cardRect.right,
      bottom: cardRect.bottom,
    }
  })
  expect(hiddenCardRect.hidden).toBe(true)
  expect(hiddenCardRect.bottom).toBeGreaterThan(20)

  const outletBox = await page.locator('#page-outlet').boundingBox()
  const gridBox = await grid.boundingBox()
  const startX = Math.round(outletBox.x + 8)
  const startY = Math.round(gridBox.y + 12)
  // Drag upward right over where the scrolled-away top card is clipped behind the header.
  const endX = Math.round((hiddenCardRect.left + hiddenCardRect.right) / 2)
  const endY = Math.round(Math.max(10, hiddenCardRect.bottom - 10))

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(endX, endY, { steps: 6 })

  await expect(topCard).not.toHaveClass(/doc-card-selected/)
  await page.mouse.up()
})
