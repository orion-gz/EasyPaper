// Reading records follow the reader's own calendar day, and a failed load never looks like "nothing read".
import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

test.use({ timezoneId: 'Asia/Seoul' })

const doc = { id: 'd1', filename: 'Paper.pdf', total_pages: 3, created_at: '2026-12-01T00:00:00Z', metadata: { title: 'Paper', primer_shown: true }, translated_pages: [] }
const nav = (page, name) => page.click(`.sidebar-nav-item[data-page="${name}"]`)

test('an early-morning record belongs to the local day, not the UTC one', async ({ page }) => {
  await page.clock.setFixedTime('2026-12-22T03:00:00Z')  // noon on Dec 22 in Seoul
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/timeline**', route => route.fulfill({ json: { events: [
    { type: 'uploaded', doc_id: 'd1', doc_title: 'Paper', timestamp: '2026-12-21T20:00:00+00:00' },  // 5 a.m. on Dec 22 in Seoul
  ] } }))
  await gotoApp(page)
  await nav(page, 'history')
  await expect(page.locator('#page-history .rh-timeline-day-date')).toHaveText(['오늘'])
})

test('reading history says when part of it could not be loaded, and retries', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [doc] })
  let broken = true
  await page.route('**/api/library/reading-stats**', route => broken ? route.fulfill({ status: 500, json: {} })
    : route.fulfill({ json: { total_seconds: 60, total_seconds_by_day: {}, total_seconds_by_category: {}, total_seconds_by_doc: {} } }))
  await gotoApp(page)
  await nav(page, 'history')
  const notice = page.locator('#page-history [role="alert"]')
  await expect(notice).toContainText('일부 기록을 불러오지 못했습니다')
  broken = false
  await notice.getByRole('button', { name: '다시 시도' }).click()
  await expect(page.locator('#page-history .rh-page')).toBeVisible()
  await expect(notice).toHaveCount(0)
})

for (const [name, text] of [['history', '읽기 기록을 불러오지 못했습니다'], ['dashboard', '대시보드를 불러오지 못했습니다']]) {
  test(`${name}: a library that cannot be loaded is an error, not an empty library`, async ({ page }) => {
    await mockBaseRoutes(page, { documents: [doc] })
    let broken = true
    // Broken from the start: a list loaded in the last few seconds would be reused.
    await page.route(/\/api\/library(\?.*)?$/, route => broken ? route.fulfill({ status: 500, json: {} }) : route.fallback())
    await gotoApp(page)
    await nav(page, name)
    const alert = page.locator(`#page-${name} [role="alert"]`)
    await expect(alert).toContainText(text)
    broken = false
    await alert.getByRole('button', { name: '다시 시도' }).click()
    await expect(alert).toHaveCount(0)
  })
}

test('the dashboard says when part of it could not be loaded', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/reading-stats**', route => route.fulfill({ status: 500, json: {} }))
  await gotoApp(page)
  await nav(page, 'notes')
  await nav(page, 'dashboard')
  await expect(page.locator('#page-dashboard [role="alert"]')).toContainText('일부 기록을 불러오지 못했습니다')
})
