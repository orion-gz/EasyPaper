import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_B } from './helpers.js'

const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A', primer_shown: true }, translated_pages: [] }
const docB = { id: 'doc-B', filename: 'DocB.pdf', total_pages: 1, metadata: { title: 'Document B', primer_shown: true }, translated_pages: [] }
const convA = { id: 'conv-a', kind: 'document', target: 'doc-A', target_label: 'Document A', title: 'Question about A', legacy: 0, created_at: '2026-12-01T00:00:00Z', last_message_at: '2026-12-01T00:00:00Z' }
const convB = { id: 'conv-b', kind: 'document', target: 'doc-B', target_label: 'Document B', title: 'Question about B', legacy: 0, created_at: '2026-12-02T00:00:00Z', last_message_at: '2026-12-02T00:00:00Z' }

const reader = (page, id) => page.frameLocator(`iframe[data-document-id="${id}"]`)
const panel = page => page.locator('#ai-panel')

async function setupPanel(page, { conversations = [], documents = [docA, docB] } = {}) {
  await mockBaseRoutes(page, { documents })
  await page.route('**/api/library/doc-A/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/doc-B/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_B }))
  const state = { conversations: [...conversations], deleted: [], listed: [] }
  await page.route('**/api/conversations**', route => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    const one = url.pathname.match(/^\/api\/conversations\/([^/]+)(\/messages)?$/)
    if (one && method === 'DELETE') {
      state.deleted.push(one[1])
      state.conversations = state.conversations.filter(c => c.id !== one[1])
      return route.fulfill({ json: { status: 'deleted' } })
    }
    if (one) {
      const conversation = state.conversations.find(c => c.id === one[1])
      if (!conversation) return route.fulfill({ status: 404, json: { detail: { code: 'conversation_not_found' } } })
      return route.fulfill({ json: { conversation, messages: conversation.messages || [] } })
    }
    const target = url.searchParams.get('target')
    state.listed.push(url.search)
    return route.fulfill({ json: { conversations: state.conversations.filter(c => !target || c.target === target) } })
  })
  await gotoApp(page)
  return state
}

async function openDoc(page, id) {
  await page.evaluate(docId => { location.hash = `#viewer?id=${docId}` }, id)
  await expect(reader(page, id).locator('#document-find')).toBeVisible({ timeout: 20000 })
}

async function dragTabToSplitSide(page, tabId, side) {
  const from = await page.locator(`.workspace-tab[data-tab-id="${tabId}"]`).boundingBox()
  const to = await page.locator('#workspace-tab-panel').boundingBox()
  const targetX = side === 'left' ? to.x + to.width * 0.25 : to.x + to.width * 0.75
  const targetY = to.y + to.height * 0.45
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetX, targetY, { steps: 12 })
  await page.mouse.move(targetX + 2, targetY)
  await expect(page.locator(`.workspace-split-drop-zone[data-drop-side="${side}"]`)).toHaveClass(/active/)
  await page.mouse.up()
}

test('topbar button and Cmd+J toggle the panel, also from inside a document', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  const toggle = page.locator('.workspace-topnav-actions > #ai-panel-toggle')
  await expect(toggle).toBeVisible()
  await expect(page.locator('.workspace-topnav-actions > :last-child')).toHaveId('ai-panel-toggle')
  await expect(panel(page)).toBeHidden()
  await toggle.click()
  await expect(panel(page)).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.ai-panel-target')).toHaveText('Document A')

  // Wide screens push the document instead of covering it.
  const panelBox = await panel(page).boundingBox()
  const frameBox = await page.locator('iframe[data-document-id="doc-A"]').boundingBox()
  expect(frameBox.x + frameBox.width).toBeLessThanOrEqual(panelBox.x + 1)

  await reader(page, 'doc-A').locator('#document-find').click()
  await page.keyboard.press('ControlOrMeta+j')
  await expect(panel(page)).toBeHidden()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await page.locator('#workspace-page-title, .workspace-tab-groups').first().click()
  await page.keyboard.press('ControlOrMeta+j')
  await expect(panel(page)).toBeVisible()
})

test('narrow screens overlay the panel', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  const before = await page.locator('iframe[data-document-id="doc-A"]').boundingBox()
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page)).toBeVisible()
  const after = await page.locator('iframe[data-document-id="doc-A"]').boundingBox()
  expect(after.width).toBe(before.width)
})

test('panel follows the focused split pane', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1600, height: 900 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  await openDoc(page, 'doc-B')
  await page.locator('.workspace-tab[data-tab-id="document:doc-A"] [role="tab"]').click()
  await dragTabToSplitSide(page, 'document:doc-B', 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await page.locator('#ai-panel-toggle').click()
  await reader(page, 'doc-B').locator('#document-find').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document B')
  await reader(page, 'doc-A').locator('#document-find').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document A')
})

test('list shows this target by default and deletes a conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await setupPanel(page, { conversations: [convA, convB] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-list-toggle').click()
  const rows = page.locator('#ai-panel-list .ai-panel-list-row')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Question about A')
  await page.locator('#ai-panel-list [data-list-scope="all"]').click()
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'Question about B' })).toContainText('Document B')
  await rows.filter({ hasText: 'Question about A' }).locator('.ai-panel-list-delete').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(rows).toHaveCount(1)
  expect(state.deleted).toEqual(['conv-a'])
})

test('page tabs show all conversations and the no-target hint', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page, { conversations: [convA, convB] })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel .ai-panel-no-target')).toBeVisible()
  await expect(page.locator('#ai-panel-list .ai-panel-list-row')).toHaveCount(2)
  await page.locator('#ai-panel-list .ai-panel-list-row', { hasText: 'Question about B' }).locator('.ai-panel-list-open').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document B')
})
