import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

// 라이브러리 비교 선택 모드. 비교 대화 자체는 AI 패널에서 열린다 (ai-panel-targets.spec.js).
test('선택하지 않은 상태에서는 비교 채팅 시작 버튼이 비활성화된다', async ({ page }) => {
  const docs = [
    { id: 'doc-1', filename: 'a.pdf', total_pages: 1, metadata: { title: 'Paper A' }, translated_pages: [] },
    { id: 'doc-2', filename: 'b.pdf', total_pages: 1, metadata: { title: 'Paper B' }, translated_pages: [] },
  ]
  await mockBaseRoutes(page, { documents: docs })

  await gotoApp(page)
  await expect(page.locator('#lib-select-toolbar')).toHaveClass(/hidden/)

  const firstCheckbox = page.locator('.doc-card-check-btn').first()
  await firstCheckbox.click()
  await expect(page.locator('#lib-select-count')).toHaveText('1개 선택됨')
  await expect(page.locator('#lib-select-compare-btn')).toBeDisabled()

  await page.click('#lib-select-close-btn')
  await expect(page.locator('#lib-select-toolbar')).toHaveClass(/hidden/)
  await expect(firstCheckbox).not.toHaveClass(/checked/)
})

// 비교 선택 모드에서는 카드를 클릭하면 선택 상태만 토글되어야 한다. "정보" 버튼도
// 클릭 시 상세 패널을 열지 않고 선택만 토글되어야 한다.
test('비교 선택 모드에서 정보 버튼을 눌러도 상세 패널이 열리지 않고 선택만 토글된다', async ({ page }) => {
  const docs = [
    { id: 'doc-1', filename: 'a.pdf', total_pages: 1, metadata: { title: 'Paper A' }, translated_pages: [] },
    { id: 'doc-2', filename: 'b.pdf', total_pages: 1, metadata: { title: 'Paper B' }, translated_pages: [] },
  ]
  await mockBaseRoutes(page, { documents: docs })

  await gotoApp(page)
  await page.locator('.doc-card-check-btn').first().click()
  await expect(page.locator('#lib-select-count')).toHaveText('1개 선택됨')

  const secondCard = page.locator('.doc-card').nth(1)
  await secondCard.locator('.doc-info-btn').click({ force: true })

  await expect(page.locator('#lib-select-count')).toHaveText('2개 선택됨')
  await expect(page.locator('#lib-select-compare-btn')).toBeEnabled()
  await expect(page.locator('#library-screen')).toHaveClass(/active/)
  await expect(page.locator('#viewer-screen')).not.toHaveClass(/active/)
  await expect(page.locator('#lib-detail-panel')).not.toHaveClass(/open/)
})
