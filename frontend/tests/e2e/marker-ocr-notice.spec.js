import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

const parsers = missingTool => ['pymupdf', 'marker', 'mineru'].map(id => ({
  id, name: id, description: id, pros: id, cons: id, size_info: '', installed: true,
  ...(id === 'marker' && { ocr_missing_tool: missingTool }),
}))

async function openReparseDialog(page, missingTool) {
  const doc = { id: 'ocr-doc', filename: 'paper.pdf', parser_engine: 'pymupdf', metadata: { title: 'Paper' }, created_at: '2026-01-01T00:00:00Z', total_pages: 3, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/settings/pdf-parsers', route => route.fulfill({ json: { current_engine: 'pymupdf', parsers: parsers(missingTool) } }))
  await gotoApp(page)
  await page.locator('.doc-card[data-id="ocr-doc"] .doc-info-btn').click()
  await page.click('#lib-detail-more-btn')
  await page.click('#lib-detail-reparse-btn')
  return page.getByRole('dialog').filter({ has: page.locator('.reparse-engine-select') })
}

test('재분석 창은 Marker를 고른 동안에만 OCR이 꺼졌다고 알린다', async ({ page }, testInfo) => {
  const dialog = await openReparseDialog(page, 'llama-server')
  const notice = dialog.locator('.parser-ocr-notice')
  await expect(notice).toContainText('llama-server')
  await page.screenshot({ path: testInfo.outputPath('reparse-notice.png') })
  await dialog.locator('.provider-picker-btn').click()
  await dialog.getByRole('option', { name: 'mineru' }).click()
  await expect(notice).toBeHidden()
})

test('재분석 창은 Marker OCR을 쓸 수 있으면 알리지 않는다', async ({ page }) => {
  const dialog = await openReparseDialog(page, null)
  await expect(dialog.locator('.reparse-engine-select')).toHaveValue('marker')
  await expect(dialog.locator('.parser-ocr-notice')).toBeHidden()
})

test('설정의 파서 카드는 Marker를 고른 동안에만 OCR이 꺼졌다고 알린다', async ({ page }, testInfo) => {
  await mockBaseRoutes(page, { documents: [] })
  await page.route('**/api/settings/pdf-parsers', route => route.fulfill({ json: { current_engine: 'marker', parsers: parsers('Docker') } }))
  await page.route('**/api/settings/system', async route => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: { message: 'ok', restarting: false } })
    return route.fallback()
  })
  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-model').click()
  const picker = page.locator('#setting-pdf-parser-picker')
  const notice = page.locator('#pdf-parser-info-card .parser-ocr-notice')
  await picker.locator('.provider-picker-btn').click()
  await picker.locator('.picker-model-item', { hasText: 'pymupdf' }).click()
  await expect(page.locator('#pdf-parser-card-name')).toContainText('pymupdf')
  await expect(notice).toBeHidden()
  await picker.locator('.provider-picker-btn').click()
  await picker.locator('.picker-model-item', { hasText: 'marker' }).click()
  await expect(notice).toContainText('Docker')
  await notice.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('settings-notice.png') })
})
