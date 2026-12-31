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

function makeFolders(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `folder-${index + 1}`,
    parent_id: null,
    name: `Folder ${index + 1}`,
    color: '#4f8ef7',
    sort_order: index,
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-02T00:00:00Z',
  }))
}

test('drag selection selects folders alone, mixed with papers, and toggles folders with Ctrl', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockBaseRoutes(page, { folders: makeFolders(2), documents: makeDocs(2) })
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()

  const folder1 = page.locator('.library-folder-card[data-folder-id="folder-1"]')
  const folder2 = page.locator('.library-folder-card[data-folder-id="folder-2"]')
  const doc1 = page.locator('#library-grid .doc-card[data-id="doc-1"]')
  await expect(folder1).toBeVisible()
  await expect(folder2).toBeVisible()
  await expect(doc1).toBeVisible()

  const outletBox = await page.locator('#page-outlet').boundingBox()
  const filterBox = await page.locator('#library-filter-row').boundingBox()
  const f1Box = await folder1.boundingBox()
  const f2Box = await folder2.boundingBox()
  const d1Box = await doc1.boundingBox()

  // Drag from empty left margin into folder-1 only.
  const startX = Math.round(outletBox.x + 6)
  const startY = Math.round(Math.max(f1Box.y + 8, filterBox.y + filterBox.height + 6))
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(Math.round(f1Box.x + f1Box.width * 0.5), Math.round(f1Box.y + f1Box.height * 0.5), { steps: 6 })
  await page.mouse.up()

  await expect(folder1).toHaveClass(/folder-card-selected/)
  await expect(folder2).not.toHaveClass(/folder-card-selected/)
  await expect(doc1).not.toHaveClass(/doc-card-selected/)
  await expect(page.locator('#lib-select-toolbar')).not.toHaveClass(/hidden/)
  await expect(page.locator('#lib-select-count')).toHaveText('1개 선택됨')
  await expect(page.locator('#lib-select-read-btn')).toHaveClass(/hidden/)
  await expect(page.locator('#lib-select-delete-btn')).toBeVisible()

  // Ctrl+drag from empty area right of folder-2 into folder-2 to add it to selection.
  await page.keyboard.down('Control')
  await page.mouse.move(Math.round(f2Box.x + f2Box.width + 24), Math.round(f2Box.y + f2Box.height * 0.5))
  await page.mouse.down()
  await page.mouse.move(Math.round(f2Box.x + f2Box.width * 0.5), Math.round(f2Box.y + f2Box.height * 0.5), { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Control')

  await expect(folder1).toHaveClass(/folder-card-selected/)
  await expect(folder2).toHaveClass(/folder-card-selected/)
  await expect(page.locator('#lib-select-count')).toHaveText('2개 선택됨')

  // Plain drag across folder-1 and doc-1 selects both together.
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(Math.round(d1Box.x + d1Box.width * 0.5), Math.round(d1Box.y + d1Box.height * 0.4), { steps: 8 })
  await page.mouse.up()

  await expect(folder1).toHaveClass(/folder-card-selected/)
  await expect(doc1).toHaveClass(/doc-card-selected/)
  await expect(page.locator('#lib-select-count')).toHaveText('2개 선택됨')
  await expect(page.locator('#lib-select-read-btn')).not.toHaveClass(/hidden/)

  await page.keyboard.press('Escape')
  await expect(folder1).not.toHaveClass(/folder-card-selected/)
  await expect(doc1).not.toHaveClass(/doc-card-selected/)
  await expect(page.locator('#lib-select-toolbar')).toHaveClass(/hidden/)
})

test('drag selection selects folders in list view and bulk deletes selected folders', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const folders = makeFolders(2)
  const deletedIds = []
  await mockBaseRoutes(page, { folders, documents: makeDocs(1) })
  await page.route('**/api/library/folders{,/**}', route => {
    const req = route.request()
    const method = req.method()
    if (method === 'GET') return route.fulfill({ json: { folders } })
    const id = new URL(req.url()).pathname.split('/')[4]
    if (method === 'DELETE') {
      deletedIds.push(id)
      const idx = folders.findIndex(f => f.id === id)
      if (idx >= 0) folders.splice(idx, 1)
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ json: { ok: true } })
  })

  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await page.getByRole('button', { name: '리스트 보기' }).click()

  const folder1 = page.locator('.library-folder-card[data-folder-id="folder-1"]')
  const folder2 = page.locator('.library-folder-card[data-folder-id="folder-2"]')
  await expect(folder1).toBeVisible()
  await expect(folder2).toBeVisible()

  const outletBox = await page.locator('#page-outlet').boundingBox()
  const f1Box = await folder1.boundingBox()
  const f2Box = await folder2.boundingBox()

  await page.mouse.move(Math.round(outletBox.x + 6), Math.round(f1Box.y + 8))
  await page.mouse.down()
  await page.mouse.move(Math.round(f2Box.x + 80), Math.round(f2Box.y + f2Box.height * 0.5), { steps: 6 })
  await page.mouse.up()

  await expect(folder1).toHaveClass(/folder-card-selected/)
  await expect(folder2).toHaveClass(/folder-card-selected/)
  await expect(page.locator('#lib-select-count')).toHaveText('2개 선택됨')

  await page.locator('#lib-select-delete-btn').click()
  await page.locator('.custom-confirm-btn.confirm-btn').click()

  await expect(page.locator('.library-folder-card')).toHaveCount(0)
  expect(deletedIds.sort()).toEqual(['folder-1', 'folder-2'])
  await expect(page.locator('#lib-select-toolbar')).toHaveClass(/hidden/)
})

test('drag-selected folders can be cut and pasted into another folder', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const folders = makeFolders(3)
  const moves = []
  await mockBaseRoutes(page, { folders, documents: [] })
  await page.route('**/api/library/folders{,/**}', route => {
    const req = route.request()
    const method = req.method()
    if (method === 'GET') return route.fulfill({ json: { folders } })
    const id = new URL(req.url()).pathname.split('/')[4]
    if (method === 'PATCH') {
      const body = req.postDataJSON()
      moves.push({ id, body })
      const target = folders.find(f => f.id === id)
      if (target) Object.assign(target, body)
      return route.fulfill({ json: target || { ok: true } })
    }
    return route.fulfill({ json: { ok: true } })
  })

  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()

  const folder1 = page.locator('.library-folder-card[data-folder-id="folder-1"]')
  const folder2 = page.locator('.library-folder-card[data-folder-id="folder-2"]')
  const folder3 = page.locator('.library-folder-card[data-folder-id="folder-3"]')
  await expect(folder1).toBeVisible()
  await expect(folder2).toBeVisible()
  await expect(folder3).toBeVisible()

  const outletBox = await page.locator('#page-outlet').boundingBox()
  const filterBox = await page.locator('#library-filter-row').boundingBox()
  const f1Box = await folder1.boundingBox()
  const f2Box = await folder2.boundingBox()

  await page.mouse.move(Math.round(outletBox.x + 6), Math.round(Math.max(f1Box.y + 8, filterBox.y + filterBox.height + 6)))
  await page.mouse.down()
  await page.mouse.move(Math.round(f2Box.x + f2Box.width * 0.5), Math.round(f2Box.y + f2Box.height * 0.5), { steps: 6 })
  await page.mouse.up()

  await expect(folder1).toHaveClass(/folder-card-selected/)
  await expect(folder2).toHaveClass(/folder-card-selected/)
  await expect(folder3).not.toHaveClass(/folder-card-selected/)

  await page.keyboard.press('Control+x')
  await folder3.click({ position: { x: 60, y: 20 } })
  await expect(page.locator('.library-breadcrumb [aria-current]')).toHaveText('Folder 3')

  await page.keyboard.press('Control+v')
  await expect.poll(() => moves.length).toBe(2)
  expect(moves.map(m => m.id).sort()).toEqual(['folder-1', 'folder-2'])
  expect(moves.every(m => m.body.parent_id === 'folder-3' && m.body.move === true)).toBe(true)
  await expect(page.locator('.library-folder-card[data-folder-id="folder-1"]')).toBeVisible()
  await expect(page.locator('.library-folder-card[data-folder-id="folder-2"]')).toBeVisible()
})
