import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

const documents = [
  {
    id: 'doc-beta', filename: 'beta.pdf', total_pages: 2, created_at: '2026-01-01T00:00:00Z',
    metadata: { title: 'Beta Paper', last_read_at: '2026-04-01T00:00:00Z' }, translated_pages: [],
  },
  {
    id: 'doc-alpha', filename: 'alpha.pdf', total_pages: 2, created_at: '2026-03-01T00:00:00Z',
    metadata: { title: 'Alpha Paper' }, translated_pages: [],
  },
  {
    id: 'doc-gamma', filename: 'gamma.pdf', total_pages: 2, created_at: '2026-02-01T00:00:00Z',
    metadata: { title: 'Gamma Paper' }, translated_pages: [],
  },
]

async function paperTitles(locator) {
  return locator.allTextContents()
}

test('Notes 논문 목록을 최근 읽은순, 제목순, 업로드순으로 정렬한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents })
  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="notes"]')

  const titles = page.locator('.notes-paper-row-title')
  await expect(titles).toHaveCount(3)
  await expect(page.locator('.notes-paper-row-footer > .document-type-chip')).toHaveCount(3)
  await expect(page.locator('.notes-paper-row-title + .document-type-chip')).toHaveCount(0)
  expect(await paperTitles(titles)).toEqual(['Beta Paper', 'Alpha Paper', 'Gamma Paper'])

  await page.selectOption('.notes-sort-select', 'title')
  expect(await paperTitles(titles)).toEqual(['Alpha Paper', 'Beta Paper', 'Gamma Paper'])

  await page.selectOption('.notes-sort-select', 'uploaded')
  expect(await paperTitles(titles)).toEqual(['Alpha Paper', 'Gamma Paper', 'Beta Paper'])
})
