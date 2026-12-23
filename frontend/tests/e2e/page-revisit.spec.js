// A page opened again shows its last data at once and refreshes behind it.
import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

const doc = (id, title, extra = {}) => ({
  id, filename: `${id}.pdf`, total_pages: 4, created_at: '2026-12-01T00:00:00Z', document_mode: 'research',
  document_type: 'research_paper', translated_pages: [], metadata: { title, primer_shown: true, ...extra },
})
const nav = (page, name) => page.locator(`.sidebar-nav-item[data-page="${name}"]`).click()
const card = (page, id) => page.locator(`#library-grid .doc-card[data-id="${id}"]`)

/** The library list, held back while `server.gate` is set. */
async function setup(page, documents) {
  const server = { documents, gate: null, broken: false, requests: 0 }
  await mockBaseRoutes(page, { documents })
  await page.route(/\/api\/library(\?.*)?$/, async route => {
    server.requests += 1
    if (server.gate) await server.gate
    if (server.broken) return route.fulfill({ status: 500, json: {} })
    return route.fulfill({ json: { documents: server.documents, total: server.documents.length } })
  })
  server.hold = () => {
    let release
    server.gate = new Promise(resolve => { release = resolve })
    return () => { server.gate = null; release() }
  }
  await gotoApp(page)
  return server
}

// The list is shared between pages for five seconds; a refresh is only visible after that.
const expireSharedRequests = page => page.waitForTimeout(5100)

test('the library shows its last list while the new one loads, then only what changed', async ({ page }) => {
  const server = await setup(page, [doc('a', 'Alpha'), doc('b', 'Beta')])
  await nav(page, 'library')
  await expect(card(page, 'b')).toBeVisible()
  await nav(page, 'notes')
  await expireSharedRequests(page)

  server.documents = [doc('a', 'Alpha'), doc('b', 'Beta'), doc('c', 'Gamma')]
  const release = server.hold()
  const before = server.requests
  await nav(page, 'library')
  await expect(card(page, 'a')).toBeVisible()
  await expect(page.locator('#library-grid .skel')).toHaveCount(0)
  await expect.poll(() => server.requests).toBeGreaterThan(before)
  await expect(card(page, 'c')).toHaveCount(0)

  release()
  await expect(card(page, 'c')).toBeVisible()
  await expect(page.locator('#library-grid .doc-card')).toHaveCount(3)
})

test('a search started during the refresh keeps its results', async ({ page }) => {
  const server = await setup(page, [doc('a', 'Alpha'), doc('b', 'Beta')])
  await page.route('**/api/library/search**', route => route.fulfill({ json: { documents: [doc('b', 'Beta')], total: 1 } }))
  await nav(page, 'library')
  await expect(card(page, 'b')).toBeVisible()
  await nav(page, 'notes')
  await expireSharedRequests(page)

  server.documents = [doc('a', 'Alpha'), doc('b', 'Beta'), doc('c', 'Gamma')]
  const release = server.hold()
  await nav(page, 'library')
  await expect(card(page, 'a')).toBeVisible()
  await page.locator('#library-search-input').fill('beta')
  await expect(card(page, 'a')).toHaveCount(0)
  const refreshed = page.waitForResponse(/\/api\/library(\?.*)?$/)
  release()
  await refreshed
  await page.waitForTimeout(300)
  await expect(page.locator('#library-grid .doc-card')).toHaveCount(1)
  // The new list is there once the search ends.
  await page.locator('#library-search-input').press('Escape')
  await expect(card(page, 'c')).toBeVisible()
})

test('the dashboard comes back at once and says when it could not be refreshed', async ({ page }) => {
  const server = await setup(page, [doc('a', 'Alpha')])
  await nav(page, 'dashboard')
  await expect(page.locator('#page-dashboard .dash-stat-value').first()).toBeVisible()
  await nav(page, 'notes')
  await expireSharedRequests(page)

  const release = server.hold()
  server.broken = true
  await nav(page, 'dashboard')
  await expect(page.locator('#page-dashboard .dash-stat-value').first()).toBeVisible()
  await expect(page.locator('#page-dashboard .dash-stat-grid .skel')).toHaveCount(0)
  release()
  const notice = page.locator('#page-dashboard [role="alert"]')
  await expect(notice).toContainText('이전 내용을 표시합니다')
  await expect(page.locator('#page-dashboard .dash-stat-value').first()).toBeVisible()

  server.broken = false
  await notice.getByRole('button', { name: '다시 시도' }).click()
  await expect(notice).toHaveCount(0)
})

test('reading history keeps the period picked during the refresh', async ({ page }) => {
  const server = await setup(page, [doc('a', 'Alpha')])
  await nav(page, 'history')
  const chip = page.locator('#page-history .rh-chip[data-period="all"]')
  await expect(chip).toBeVisible()
  await nav(page, 'notes')
  await expireSharedRequests(page)

  server.documents = [doc('a', 'Alpha'), doc('b', 'Beta')]
  const release = server.hold()
  await nav(page, 'history')
  await chip.click()
  const total = page.locator('#page-history .rh-stat-value').first()
  await expect(total).toHaveText('1')
  release()
  await expect(total).toHaveText('2')
  await expect(chip).toHaveClass(/active/)
})

test('another account never sees the last list', async ({ page }) => {
  const server = await setup(page, [doc('a', 'Alpha')])
  await nav(page, 'library')
  await expect(card(page, 'a')).toBeVisible()
  await page.route('**/api/auth/logout', route => route.fulfill({ json: { status: 'success' } }))
  await page.route('**/api/auth/login', route => route.fulfill({ json: { username: 'second' } }))
  await page.locator('#sidebar-logout-btn').click()
  await page.locator('.custom-confirm-modal-footer .custom-confirm-btn:not(.cancel-btn)').click()
  await expect(page.locator('#login-screen')).toHaveClass(/active/)

  server.documents = [doc('z', 'Zeta')]
  const release = server.hold()
  await page.locator('#login-username').fill('second')
  await page.locator('#login-password').fill('pw')
  await page.locator('#login-form button[type="submit"]').click()
  await nav(page, 'library')
  await expect(page.locator('#library-grid .skel').first()).toBeVisible()
  await expect(card(page, 'a')).toHaveCount(0)
  release()
  await expect(card(page, 'z')).toBeVisible()
})
