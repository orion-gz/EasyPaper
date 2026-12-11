import { test, expect } from '@playwright/test'
import { evaluateReader, gotoApp, mockBaseRoutes, SAMPLE_PDF_A } from './helpers.js'

// Whiteboard and Paper2Code open on a home of cards; the top bar back/forward step between it and an item.
const emptyState = { schemaVersion: 1, gridStyle: 'dots', groups: {}, items: {}, frames: {}, connectors: {}, strokes: [], savedViews: [] }

test.beforeEach(async ({ page }) => {
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [] } }))
})

async function setupBoards(page) {
  await mockBaseRoutes(page, { documents: [] })
  const boards = [
    { id: 'wb_1', title: 'Board One', version: 1, paper_count: 2, item_count: 5, updated_at: '2026-12-07T00:00:00Z',
      preview: [['frame', 0, 0, 800, 500], ['page', 40, 60, 200, 260], ['sticky', 300, 80, 160, 120]] },
    { id: 'wb_2', title: 'Board Two', version: 1, paper_count: 0, item_count: 1, updated_at: '2026-12-08T00:00:00Z', preview: [] },
  ]
  const calls = []
  await page.route('**/api/whiteboards', route => route.fulfill({ json: { whiteboards: boards } }))
  await page.route(/\/api\/whiteboards\/wb_[^/]+$/, route => {
    const id = new URL(route.request().url()).pathname.split('/').pop()
    const board = boards.find(b => b.id === id)
    const method = route.request().method()
    calls.push({ method, id, body: route.request().postDataJSON?.() })
    if (method === 'DELETE') {
      boards.splice(boards.indexOf(board), 1)
      return route.fulfill({ json: { status: 'deleted' } })
    }
    if (method === 'PATCH') Object.assign(board, { title: route.request().postDataJSON().title, version: board.version + 1 })
    return route.fulfill({ json: { ...board, viewport: { x: 0, y: 0, zoom: 1 }, state: emptyState } })
  })
  await gotoApp(page)
  return calls
}

// Older WebKit has no Navigation API; the buttons then count entries themselves.
for (const navigationApi of [true, false]) {
  test(`whiteboard home: back and forward step between the home and a board (Navigation API ${navigationApi ? 'on' : 'off'})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    if (!navigationApi) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined, configurable: true }))
    await setupBoards(page)
    expect(await page.evaluate(() => Boolean(window.navigation))).toBe(navigationApi)

    // The history buttons sit at the left end of the top bar.
    await expect(page.locator('.workspace-topnav > #workspace-history-nav:first-child [data-history-nav="back"]')).toBeVisible()
    const back = page.locator('[data-history-nav="back"]')
    const forward = page.locator('[data-history-nav="forward"]')

    await page.locator('[data-page="whiteboard"]').click()
    const home = page.locator('#page-whiteboard .wb-home')
    await expect(home.locator('.wb-home-card[data-board-id]')).toHaveCount(2)
    await expect(home.locator('[data-home-new]')).toBeVisible()
    await expect(page.locator('#page-whiteboard .wb-topbar')).toBeHidden()

    await home.locator('[data-board-id="wb_2"]').click()
    await expect(page.locator('#wb-board-select-label')).toHaveText('Board Two')
    await expect(home).toBeHidden()
    await expect(page).toHaveURL(/#whiteboard\?board=wb_2$/)
    await expect(forward).toBeDisabled()

    await back.click()
    await expect(home).toBeVisible()
    await expect(page).toHaveURL(/#whiteboard$/)
    await expect(forward).toBeEnabled()

    await forward.click()
    await expect(page.locator('#wb-board-select-label')).toHaveText('Board Two')
    await expect(home).toBeHidden()
    await expect(forward).toBeDisabled()
    await expect(back).toBeEnabled()
  })
}

test('whiteboard home cards show an outline thumbnail and rename or delete a board in place', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const calls = await setupBoards(page)
  await page.locator('[data-page="whiteboard"]').click()
  const home = page.locator('#page-whiteboard .wb-home')
  const one = home.locator('.wb-home-card[data-board-id="wb_1"]')
  await expect(one).toContainText('Board One')
  await expect(one).toContainText('논문 2 · 항목 5')
  await expect(one.locator('svg.wb-home-thumb rect')).toHaveCount(3)
  await expect(home.locator('[data-board-id="wb_2"] svg.wb-home-thumb')).toHaveCount(0)
  await expect(home.locator('#wb-home-ai-build-btn')).toBeVisible()

  await one.hover()
  await one.locator('[data-act="rename"]').click()
  const input = one.locator('.wb-home-card-input')
  await expect(input).toBeFocused()
  await input.fill('Renamed Board')
  await input.press('Enter')
  await expect(one.locator('.wb-home-card-open')).toHaveText('Renamed Board')
  expect(calls.find(c => c.method === 'PATCH')).toMatchObject({ id: 'wb_1', body: { title: 'Renamed Board', expected_version: 1 } })
  await expect(page).toHaveURL(/#whiteboard$/)

  await one.hover()
  await one.locator('[data-act="delete"]').click()
  await page.locator('.custom-confirm-modal-footer button:not(.cancel-btn)').click()
  await expect(home.locator('.wb-home-card[data-board-id]')).toHaveCount(1)
  expect(calls.some(c => c.method === 'DELETE' && c.id === 'wb_1')).toBe(true)
  await expect(page).toHaveURL(/#whiteboard$/)
})

test('Paper2Code home lists the analyses made so far apart from papers still to start', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [
    { id: 'doc-A', filename: 'a.pdf', total_pages: 9, metadata: { title: 'Document A' }, translated_pages: [] },
    { id: 'doc-B', filename: 'b.pdf', total_pages: 4, metadata: { title: 'Document B' }, translated_pages: [] },
  ] })
  await page.route(/\/api\/paper2code\/papers$/, route => route.fulfill({ json: { papers: [
    { doc_id: 'doc-A', title: 'Document A', eligible: true, has_project: true, language: 'python', concept_count: 3 },
    { doc_id: 'doc-B', title: 'Document B', eligible: true, has_project: false },
  ] } }))
  await page.route(/\/api\/paper2code\/doc-A$/, route => route.fulfill({ json: {
    eligibility: { doc_id: 'doc-A', content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
    project: { doc_id: 'doc-A', status: 'ready', source_type: 'ai_generated', language: 'python', verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 } },
    concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
    comments: [],
  } }))
  await gotoApp(page)

  await page.locator('[data-page="paper2code"]').click()
  const grids = page.locator('#page-paper2code .p2c-empty-paper-grid')
  await expect(grids).toHaveCount(2)
  await expect(grids.first().locator('.p2c-empty-paper-card')).toHaveText([/Document A/])
  await expect(grids.first()).toContainText('Python')
  await expect(grids.last().locator('.p2c-empty-paper-card')).toHaveText([/Document B/])

  await grids.first().locator('.p2c-empty-paper-card').click()
  await expect(page.locator('#p2c-ask-code-btn')).toBeVisible()
  await expect(page).toHaveURL(/#paper2code\?doc=doc-A$/)

  await page.locator('[data-history-nav="back"]').click()
  await expect(grids).toHaveCount(2)
  await expect(page).toHaveURL(/#paper2code$/)
})

test('a document tab adds no history entries of its own, so back leaves the document', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [{ id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A', primer_shown: true }, translated_pages: [] }] })
  await page.route('**/api/library/doc-A/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-A' })
  await expect(page.frameLocator('iframe[data-document-id="doc-A"]').locator('#document-find')).toBeVisible({ timeout: 20000 })

  const before = await page.evaluate(() => history.length)
  await evaluateReader(page, () => history.pushState({ screen: 'viewer' }, '', '#viewer?id=doc-A&page=1'))
  expect(await page.evaluate(() => history.length)).toBe(before)

  await page.locator('[data-history-nav="back"]').click()
  await expect(page).toHaveURL(/#library$/)
})
