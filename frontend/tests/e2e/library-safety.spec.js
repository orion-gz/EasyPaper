import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'
import { evaluateReader, gotoApp, mockBaseRoutes, waitForReaderReady } from './helpers.js'

test.setTimeout(60_000)

const PDF = fs.readFileSync(fileURLToPath(new URL('./fixtures/viewer-edit.pdf', import.meta.url)))
const folder = (id, extra = {}) => ({ id, parent_id: null, name: `Folder ${id}`, color: '#8b5cf6', sort_order: 0, ...extra })
const paper = (id, { metadata, ...extra } = {}) => ({
  id, filename: `${id}.pdf`, total_pages: 3, created_at: '2026-08-11T00:00:00Z', translated_pages: [1],
  metadata: { title: `Title ${id}`, primer_shown: true, ...metadata }, ...extra,
})

async function openLibrary(page, documents, options = {}) {
  await mockBaseRoutes(page, { documents, ...options })
  await page.route('**/api/library/*/pdf', route => route.fulfill({ contentType: 'application/pdf', body: PDF }))
  await page.route('**/api/library/*/{annotations,memos}**', route => route.fulfill({ status: 503, body: '{}' }))
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await expect(page.locator('.doc-card').first()).toBeVisible()
}

const card = (page, id) => page.locator(`.doc-card[data-id="${id}"]`)
const panelIsOpen = page => page.locator('#lib-detail-panel').evaluate(panel => panel.classList.contains('open'))
const readerPage = page => evaluateReader(page, () => document.querySelector('#page-input').value)

async function chooseFromMenu(page, id, action) {
  await card(page, id).click({ button: 'right' })
  await page.locator(`.library-context-menu [data-action="${action}"]`).click()
}

test('a memo in the detail panel opens its page', async ({ page }) => {
  await openLibrary(page, [paper('d1')])
  await page.evaluate(() => localStorage.setItem('easypaper_memos_d1', JSON.stringify({
    page_3: [{ id: 'm1', pageNum: 3, sentenceIdx: 0, content: 'memo three', x: 5, y: 5 }],
  })))
  await card(page, 'd1').locator('.doc-card-title').click()
  await page.locator('.lib-detail-tab[data-tab="notes"]').click()
  await page.locator('#lib-detail-panel-notes .lib-detail-list-item').click()
  await waitForReaderReady(page)
  await expect.poll(() => readerPage(page)).toBe('3')
})

test('clicking inside the title box neither opens the paper nor its panel', async ({ page }) => {
  await openLibrary(page, [paper('d1')])
  await card(page, 'd1').locator('.doc-card-kebab-btn').click()
  await page.locator('.library-row-action-menu:visible .doc-edit-btn').click()
  const input = card(page, 'd1').locator('.doc-card-title input')
  await input.fill('New title')
  await input.click({ position: { x: 20, y: 8 } })
  await page.waitForTimeout(300)
  await expect(input).toBeFocused()
  expect(await panelIsOpen(page)).toBe(false)
  await input.press('Escape')

  await page.getByRole('button', { name: '리스트 보기' }).click()
  const row = page.locator('.doc-list-row[data-id="d1"]')
  await row.locator('.doc-card-kebab-btn').click()
  await page.locator('.library-row-action-menu:visible .doc-edit-btn').click()
  await row.locator('.doc-list-title input').click({ position: { x: 20, y: 8 } })
  await page.waitForTimeout(300)
  await expect(row.locator('.doc-list-title input')).toBeFocused()
  await expect(page.locator('.workspace-tab', { hasText: 'Title d1' })).toHaveCount(0)
})

test('saving a title keeps the detail panel open', async ({ page }) => {
  const documents = [paper('d1')]
  await openLibrary(page, documents)
  const refreshes = []
  await page.route('**/api/library/d1/title', route => {
    documents[0].metadata.title = route.request().postDataJSON().title
    return route.fulfill({ json: { status: 'success', title: documents[0].metadata.title, metadata: {} } })
  })
  await page.route('**/api/library/d1/bibliography**', route => {
    refreshes.push(new URL(route.request().url()).searchParams.get('refresh'))
    return route.fulfill({ json: { venue: 'Mine' } })
  })
  await card(page, 'd1').locator('.doc-card-title').click()
  await page.locator('#lib-detail-edit-btn').click()
  refreshes.length = 0
  await page.locator('.lib-detail-title-input').fill('Renamed')
  await page.keyboard.press('Enter')
  await expect(card(page, 'd1').locator('.doc-card-title')).toHaveText('Renamed')
  await expect(page.locator('#lib-detail-title')).toHaveText('Renamed')
  expect(await panelIsOpen(page)).toBe(true)
  // The server decides what is stale; a forced lookup would overwrite edited fields.
  await expect.poll(() => refreshes.length).toBeGreaterThan(0)
  expect(refreshes).not.toContain('true')
})

test('reading progress in the list does not turn into translation progress', async ({ page }) => {
  const document = paper('d1', { total_pages: 10, metadata: { last_page: 2 } })
  await openLibrary(page, [document])
  await page.getByRole('button', { name: '리스트 보기' }).click()
  const slot = page.locator('.doc-list-row[data-id="d1"] .doc-list-progress-slot')
  const before = (await slot.innerText()).trim()
  expect(before).toContain('2/10p')
  const polled = page.waitForResponse(response => new URL(response.url()).pathname === '/api/library')
  document.translated_pages = [1, 2, 3, 4, 5, 6, 7, 8]
  await polled
  await page.waitForTimeout(300)
  expect((await slot.innerText()).trim()).toBe(before)
})

test('a status tab lists as many papers as its number says', async ({ page }) => {
  await openLibrary(page, [paper('d1'), paper('d2', { folder_id: 'f1' }), paper('d3', { folder_id: 'f1' })], { folders: [folder('f1')] })
  const tab = page.locator('.lib-status-tab[data-status="unread"]')
  await tab.click()
  await expect(tab.locator('.lib-status-tab-count')).toHaveText('3')
  await expect(page.locator('.doc-card')).toHaveCount(3)
  await page.locator('.lib-status-tab[data-status="all"]').click()
  await expect(page.locator('.doc-card')).toHaveCount(1)
  await expect(page.locator('.library-folder-card')).toHaveCount(1)
})

test('undo after deleting a paper restores that paper', async ({ page }) => {
  const documents = [paper('d1'), paper('d2')]
  await openLibrary(page, documents, { folders: [folder('f1')] })
  const moves = []
  const restored = []
  await page.route('**/api/library/documents/move', route => { moves.push(route.request().postDataJSON()); return route.fulfill({ json: { moved: 1 } }) })
  await page.route('**/api/library/d2', route => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    documents.splice(1, 1)
    return route.fulfill({ json: {} })
  })
  await page.route('**/api/library/d2/restore', route => {
    restored.push('d2')
    documents.push(paper('d2'))
    return route.fulfill({ json: {} })
  })
  await card(page, 'd1').locator('.doc-card-check-btn').click({ force: true })
  await page.locator('body').press('Control+x')
  await page.locator('.library-folder-card[data-folder-id="f1"]').click({ position: { x: 60, y: 20 } })
  await page.locator('body').press('Control+v')
  await expect.poll(() => moves.length).toBe(1)
  await page.locator('.library-breadcrumb-root').click()
  await chooseFromMenu(page, 'd2', 'delete')
  await page.locator('.custom-confirm-btn.confirm-btn').click()
  await expect(card(page, 'd2')).toHaveCount(0)
  await page.locator('body').press('Control+z')
  await expect(card(page, 'd2')).toHaveCount(1)
  expect(restored).toEqual(['d2'])
  expect(moves).toHaveLength(1)
})

test('an action on a search result keeps the search', async ({ page }) => {
  await openLibrary(page, [paper('d1'), paper('d2')])
  await page.route('**/api/library/search**', route => route.fulfill({ json: { documents: [paper('d1')], total: 1 } }))
  await page.locator('#library-search-input').fill('Title d1')
  await expect(page.locator('.doc-card')).toHaveCount(1)
  const searched = page.waitForResponse('**/api/library/search**')
  await chooseFromMenu(page, 'd1', 'read')
  await searched
  await expect(page.locator('.doc-card')).toHaveCount(1)
  await expect(page.locator('#library-search-input')).toHaveValue('Title d1')
  await expect(page.locator('#library-search-status')).toBeVisible()
  await page.locator('#library-search-clear-btn').click()
  await expect(page.locator('.doc-card')).toHaveCount(2)
})

test('reopening the app returns to the last position, not to an old page link', async ({ page }) => {
  await openLibrary(page, [paper('d1')])
  await page.evaluate(() => { location.hash = '#viewer?id=d1&page=2' })
  await waitForReaderReady(page)
  await expect.poll(() => readerPage(page)).toBe('2')
  await evaluateReader(page, () => { const view = document.querySelector('#viewer-scroll-container'); view.scrollTop = view.scrollHeight })
  await expect.poll(() => readerPage(page)).toBe('3')
  await page.waitForTimeout(1000)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await expect(page.locator('.doc-card').first()).toBeVisible()
  await page.reload()
  await page.locator('.workspace-tab', { hasText: 'Title d1' }).locator('[role=tab]').click()
  await waitForReaderReady(page)
  await page.waitForTimeout(800)
  expect(await readerPage(page)).toBe('3')
})

test('Enter opens the focused folder and F2 renames it', async ({ page }) => {
  await openLibrary(page, [paper('d1')], { folders: [folder('f1')] })
  const card = page.locator('.library-folder-card[data-folder-id="f1"]')
  await card.focus()
  await page.keyboard.press('F2')
  const name = page.locator('.custom-confirm-modal input')
  await expect(name).toHaveValue('Folder f1')
  await page.keyboard.press('Escape')
  await expect(name).toHaveCount(0)
  await card.focus()
  await page.keyboard.press('Enter')
  await expect(card).toHaveCount(0)
  await expect(name).toHaveCount(0)
})
