import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, openAiPanel, SAMPLE_PDF_A } from './helpers.js'

test('AI 어시스턴트 입력창을 확장하고 다시 축소할 수 있다', async ({ page }) => {
  const doc = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))

  await gotoApp(page)
  await openAiPanel(page, 'doc-A')
  await expect(page.locator('#ai-panel-input')).toBeVisible()

  const input = page.locator('#ai-panel-input')
  const inputBox = input.locator('..')
  const expandButton = page.locator('#ai-panel-expand')
  const collapsedHeight = await input.evaluate(element => element.getBoundingClientRect().height)

  await expect(expandButton).toHaveAttribute('aria-expanded', 'false')
  await expandButton.click()

  await expect(inputBox).toHaveClass(/expanded/)
  await expect(expandButton).toHaveAttribute('aria-expanded', 'true')
  await expect(expandButton).toHaveAttribute('aria-label', '입력창 축소')
  await expect.poll(() => input.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThan(collapsedHeight)
  await expect(input).toBeFocused()

  await expandButton.click()

  await expect(inputBox).not.toHaveClass(/expanded/)
  await expect(expandButton).toHaveAttribute('aria-expanded', 'false')
  await expect(expandButton).toHaveAttribute('aria-label', '입력창 확장')
})

// The textarea itself draws no outline; the composer box shows focus instead.
test('AI 패널 입력창에 포커스 테두리를 표시하지 않는다', async ({ page }) => {
  const doc = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))

  await gotoApp(page)
  await openAiPanel(page, 'doc-A')
  await expect(page.locator('#ai-panel-input')).toBeVisible()

  const input = page.locator('#ai-panel-input')
  await input.click()

  await expect(input).toBeFocused()
  await expect.poll(() => input.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('none')
})

// Shift+Enter grows the composer line by line instead of scrolling inside a one-row box.
test('AI 패널 입력창은 줄바꿈할수록 높이가 늘어난다', async ({ page }) => {
  const doc = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))

  await gotoApp(page)
  await openAiPanel(page, 'doc-A')
  const input = page.locator('#ai-panel-input')
  await input.click()
  const height = () => input.evaluate(element => element.getBoundingClientRect().height)
  const oneLine = await height()

  for (const line of ['첫 줄', '둘째 줄', '셋째 줄']) {
    if (line !== '첫 줄') await page.keyboard.press('Shift+Enter')
    await page.keyboard.type(line)
  }

  await expect.poll(height).toBeGreaterThan(oneLine * 2)
  expect(await input.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0)

  await input.fill('')
  await expect.poll(height).toBe(oneLine)
})
