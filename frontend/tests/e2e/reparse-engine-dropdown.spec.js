import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

test('대체 파서 dropdown의 모든 항목이 다이얼로그에 잘리지 않고 선택된다', async ({ page }, testInfo) => {
  const doc = { id: 'reparse-doc', filename: 'paper.pdf', parser_engine: 'marker', metadata: { title: 'Paper' }, created_at: '2026-01-01T00:00:00Z', total_pages: 3, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/settings/pdf-parsers', route => route.fulfill({ json: {
    parsers: ['pymupdf', 'pdfplumber', 'marker', 'mineru'].map(id => ({ id, name: id, installed: true })),
  } }))
  await gotoApp(page)
  await page.locator('.doc-card[data-id="reparse-doc"] .doc-info-btn').click()
  await page.click('#lib-detail-more-btn')
  await page.click('#lib-detail-reparse-btn')

  const dialog = page.getByRole('dialog', { name: /./ }).filter({ has: page.locator('.reparse-engine-select') })
  await dialog.locator('.provider-picker-btn').click()
  const options = dialog.getByRole('option')
  await expect(options).toHaveCount(3)
  // 스크롤 없이 각 항목의 중앙이 실제로 화면에 드러나 있어야 한다.
  await expect.poll(() => options.evaluateAll(items => items.every(item => {
    const rect = item.getBoundingClientRect()
    return item.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }))).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('reparse-dropdown.png') })
  await options.last().click()
  await expect(dialog.locator('.reparse-engine-select')).toHaveValue('mineru')
})
