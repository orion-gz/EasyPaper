// The Notes page must not lose what is being written, delete without asking, or wait for every document.
import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

const makeDoc = (id, title, notes = []) => ({
  id, filename: `${id}.pdf`, total_pages: 1, created_at: '2026-01-01T00:00:00Z', translated_pages: [],
  metadata: { title, primer_shown: true, external_notes: notes },
})
const note = { id: 'n1', source: 'manual', title: 'Saved note', content_md: 'Keep me', zotero_key: null, updated_at: '2026-01-02T00:00:00Z' }

async function openNotes(page, documents) {
  await mockBaseRoutes(page, { documents })
  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="notes"]')
  await expect(page.locator('.notes-paper-row')).toHaveCount(documents.length)
}
const row = (page, id) => page.locator(`.notes-paper-row[data-doc-id="${id}"]`)
const content = page => page.locator('#notes-doc-note-content-input')

test('a note being written survives a favorite, another tab, another paper and leaving the page', async ({ page }) => {
  await openNotes(page, [makeDoc('a', 'Paper A'), makeDoc('b', 'Paper B')])
  await row(page, 'a').click()
  await page.click('.notes-tab-btn[data-subtab="document-notes"]')
  await page.click('.notes-doc-note-add-btn')
  await page.fill('#notes-doc-note-title-input', 'Idea')
  await content(page).fill('Half a thought')

  await row(page, 'b').locator('.notes-fav-btn').click()
  await expect(content(page)).toHaveValue('Half a thought')
  await page.locator('.notes-paper-header .notes-fav-btn').click()
  await expect(content(page)).toHaveValue('Half a thought')

  await page.click('.notes-tab-btn[data-subtab="memo"]')
  await page.click('.notes-tab-btn[data-subtab="document-notes"]')
  await expect(content(page)).toHaveValue('Half a thought')

  await row(page, 'b').click()
  await expect(content(page)).toHaveCount(0)
  await row(page, 'a').click()
  await expect(content(page)).toHaveValue('Half a thought')
  await expect(page.locator('#notes-doc-note-title-input')).toHaveValue('Idea')

  await page.click('.sidebar-nav-item[data-page="library"]')
  await page.click('.sidebar-nav-item[data-page="notes"]')
  await expect(content(page)).toHaveValue('Half a thought')

  await page.click('.notes-doc-note-cancel-btn')
  await expect(content(page)).toHaveCount(0)
  await row(page, 'b').click()
  await row(page, 'a').click()
  await expect(content(page)).toHaveCount(0)  // cancelled: not kept
})

test('a note that failed to save after moving to another paper is still there', async ({ page }) => {
  await openNotes(page, [makeDoc('a', 'Paper A'), makeDoc('b', 'Paper B')])
  let fail
  await page.route('**/api/library/a/external-notes', route => { fail = () => route.fulfill({ status: 500, json: { detail: 'disk full' } }) })
  await row(page, 'a').click()
  await page.click('.notes-tab-btn[data-subtab="document-notes"]')
  await page.click('.notes-doc-note-add-btn')
  await content(page).fill('Important')
  await page.click('.notes-doc-note-save-btn')
  await expect.poll(() => Boolean(fail)).toBe(true)
  await row(page, 'b').click()
  await fail()
  await page.waitForTimeout(200)
  await row(page, 'a').click()
  await expect(content(page)).toHaveValue('Important')
  await expect(page.locator('.notes-doc-note-error')).toBeVisible()
})

test('deleting a document note asks first', async ({ page }) => {
  await openNotes(page, [makeDoc('a', 'Paper A', [note])])
  const saved = []
  await page.route('**/api/library/a/external-notes', route => {
    saved.push(route.request().postDataJSON())
    return route.fulfill({ json: { external_notes: [], metadata: { title: 'Paper A', external_notes: [] } } })
  })
  await page.click('.notes-tab-btn[data-subtab="document-notes"]')
  await page.click('.notes-doc-note-delete-btn')
  await expect(page.locator('.custom-confirm-modal')).toContainText('Saved note')
  await page.click('.custom-confirm-modal .cancel-btn')
  await expect(page.locator('.custom-confirm-modal')).toHaveCount(0)
  await expect(page.locator('.notes-doc-note-card')).toHaveCount(1)
  expect(saved).toHaveLength(0)

  await page.click('.notes-doc-note-delete-btn')
  await page.click('.custom-confirm-modal .confirm-btn')
  await expect(page.locator('.notes-doc-note-card')).toHaveCount(0)
  expect(saved).toEqual([{ notes: [], known: { n1: note.updated_at } }])  // the server merges with what this page had loaded
})

test('the list shows at once and one slow document does not hold back the others', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [makeDoc('slow', 'Slow Paper'), makeDoc('b', 'Paper B')] })
  const highlights = { page_1: [{ id: 'h1', type: 'highlight', text: 'From the server', startOffset: 0, endOffset: 4, color: '#eab308' }] }
  const snapshot = data => ({ json: { data, updated_at: null, revision: 1, item_versions: {}, tombstones: {} } })
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/library/*/memos', route => route.fulfill(snapshot({})))
  await page.route('**/api/library/b/annotations', route => route.fulfill(snapshot(highlights)))
  await page.route('**/api/library/slow/annotations', async route => { await gate; await route.fulfill(snapshot(highlights)).catch(() => {}) })
  try {
    await gotoApp(page)
    await page.click('.sidebar-nav-item[data-page="notes"]')
    await expect(page.locator('.notes-paper-row')).toHaveCount(2)
    await expect(row(page, 'b').locator('.notes-count-chip').first()).toHaveText('1')
    await expect(row(page, 'slow').locator('.notes-count-chip').first()).toHaveText('0')
    await row(page, 'slow').click()
    await page.click('.notes-tab-btn[data-subtab="highlight"]')
    release()
    await expect(page.locator('.notes-annotation-card')).toContainText('From the server')
    await expect(row(page, 'slow').locator('.notes-count-chip').first()).toHaveText('1')
  } finally { release() }
})

test('deleting a note keeps the one being written, and a second editor cannot replace it', async ({ page }) => {
  await openNotes(page, [makeDoc('a', 'Paper A', [note])])
  await page.route('**/api/library/a/external-notes', route => route.fulfill({ json: { external_notes: [], metadata: { title: 'Paper A', external_notes: [] } } }))
  await page.click('.notes-tab-btn[data-subtab="document-notes"]')
  await page.click('.notes-doc-note-add-btn')
  await content(page).fill('Half a thought')
  await expect(page.locator('.notes-doc-note-edit-btn')).toBeDisabled()

  await page.click('.notes-doc-note-delete-btn')
  await page.click('.custom-confirm-modal .confirm-btn')
  await expect(page.locator('.notes-doc-note-card')).toHaveCount(0)
  await expect(content(page)).toHaveValue('Half a thought')
})
