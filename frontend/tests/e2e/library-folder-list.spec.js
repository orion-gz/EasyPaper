import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

const folders = [
  { id: 'folder-root', username: 'admin', parent_id: null, name: 'Research Inbox', color: '#8b5cf6', sort_order: 0, created_at: '2026-08-14T00:00:00Z', updated_at: '2026-08-14T00:00:00Z' },
  { id: 'folder-child', username: 'admin', parent_id: 'folder-root', name: 'Transformers', color: '#4f8ef7', sort_order: 0, created_at: '2026-08-14T00:00:00Z', updated_at: '2026-08-14T00:00:00Z' },
]

const docs = [
  { id: 'doc-root', folder_id: null, filename: 'paper.pdf', created_at: '2026-08-14T00:00:00Z', total_pages: 12, metadata: { title: 'Reference Paper', categories: [] }, translated_pages: [] },
]

test('폴더 리스트를 논문 행처럼 표시하고 메뉴가 스크롤 높이를 늘리지 않는다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: docs })
  await page.route('**/api/library/folders', route => {
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ folders }) })
  })

  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await page.getByRole('button', { name: '리스트 보기' }).click()

  const grid = page.locator('#library-grid')
  const folder = grid.locator('.library-folder-card[data-folder-id="folder-root"]')
  await expect(folder).toBeVisible()
  await expect(folder.locator('.folder-card-icon')).toBeVisible()
  await expect(folder.locator('.folder-card-meta')).toContainText('문서 0개')

  const paper = grid.locator('.doc-list-row[data-id="doc-root"]')
  const [folderBox, paperBox] = await Promise.all([folder.boundingBox(), paper.boundingBox()])
  // Sub-pixel layout can report 63.99997.
  expect(folderBox.height).toBeCloseTo(64, 1)
  expect(folderBox.height).toBeCloseTo(paperBox.height, 1)

  await grid.evaluate(el => { el.style.height = '100px'; el.style.maxHeight = '100px'; el.style.flex = '0 0 100px' })
  const [constrainedFolderBox, constrainedPaperBox] = await Promise.all([folder.boundingBox(), paper.boundingBox()])
  expect(constrainedFolderBox.height).toBeCloseTo(64, 1)
  expect(constrainedPaperBox.height).toBeCloseTo(64, 1)
  const constrainedGrid = await grid.evaluate(el => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }))
  expect(constrainedGrid.scrollHeight).toBeGreaterThan(constrainedGrid.clientHeight)
  await grid.evaluate(el => { el.style.removeProperty('height'); el.style.removeProperty('max-height'); el.style.removeProperty('flex') })


  await expect(folder.locator('.folder-card-meta')).toContainText('하위 폴더 1개')
  await expect(folder.getByTitle('이름 변경')).toBeVisible()
  await expect(folder.getByTitle('폴더 열기')).toBeVisible()

  const before = await grid.evaluate(el => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }))
  expect(before.scrollHeight).toBeLessThanOrEqual(before.clientHeight)

  await folder.getByTitle('폴더 관리').click()
  const menu = page.locator('.folder-card-actions[data-folder-id="folder-root"]')
  await expect(menu).toBeVisible()
  expect(await menu.evaluate(el => el.parentElement === document.body)).toBe(true)
  expect(await grid.evaluate(el => el.scrollHeight)).toBe(before.scrollHeight)

  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  expect(await menu.evaluate(el => el.parentElement?.classList.contains('folder-card-cta'))).toBe(true)
})

for (const view of ['grid', 'list']) {
  test(`only the open folder menu closes on scroll (${view})`, async ({ page }) => {
    await mockBaseRoutes(page, { folders: folders.filter(folder => !folder.parent_id), documents: docs })
    await gotoApp(page)
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await page.getByRole('button', { name: view === 'list' ? '리스트 보기' : '큰 카드 보기' }).click()
    const card = page.locator('.library-folder-card[data-folder-id="folder-root"]')
    const menu = page.locator('.folder-card-actions[data-folder-id="folder-root"]')
    await card.getByTitle('폴더 관리').click()
    await expect(menu).toBeVisible()
    await page.locator('#page-outlet').dispatchEvent('scroll')
    await expect(menu).toBeHidden()
    // Returning the menu to its card can leave the trigger partially clipped.
    // Finish Playwright's reveal scroll before opening a scroll-dismissed menu.
    await card.getByTitle('폴더 관리').scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await card.getByTitle('폴더 관리').click()
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    if (view === 'list') expect(await menu.evaluate(node => node.parentElement.classList.contains('folder-card-cta'))).toBe(true)
  })
}
