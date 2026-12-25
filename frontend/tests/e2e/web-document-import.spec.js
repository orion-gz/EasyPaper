import { test, expect } from '@playwright/test'
import { openReaderTools, activeReader, mockBaseRoutes, gotoApp } from './helpers.js'

const doc = { id: 'web-1', filename: 'Article.html', total_pages: 2, total_units: 2, content_kind: 'html_article', source_origin: 'web', source_url: 'https://example.test/article', metadata: { title: 'Saved article' }, translated_pages: [1], document_mode: 'general', document_type: 'article' }
const manifest = { schema_version: 1, title: 'Saved article', source_url: 'https://example.test/article', embed_allowed: false, toc: [{ unit_id: 'section-1', index: 1, title: 'Introduction' }, { unit_id: 'section-2', index: 2, title: 'Details' }], blocks: [{ id: 'block-1', type: 'p', text: 'Unique searchable source text', html: '<p data-block-id="block-1">Unique searchable source text</p>' }, { id: 'block-2', type: 'p', text: 'Second section body', html: '<p data-block-id="block-2">Second section body</p>' }], units: [{ index: 1, id: 'section-1', title: 'Introduction', block_ids: ['block-1'], text: 'Unique searchable source text' }, { index: 2, id: 'section-2', title: 'Details', block_ids: ['block-2'], text: 'Second section body' }] }

async function openArticle(page, article = manifest) {
  await mockBaseRoutes(page, { documents: [doc], workspaceSettings: { preferred_workspace_mode: 'general' } })
  await page.route('**/api/library/web-1/article', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(article) }))
  await page.route('**/api/jobs/web-1/page/1**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translation: 'Translated introduction' }) }))
  await page.route('**/api/jobs/web-1/page/2**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translation: 'Translated details' }) }))
  await gotoApp(page)
  await page.evaluate(() => { localStorage.setItem('easypaper_hydrated_web-1', '1'); location.hash = '#viewer?id=web-1' })
  await activeReader(page).locator('.article-viewer').waitFor({ state: 'visible' })
}

test('문서 추가 소스 모달은 키보드 포커스를 가두고 Escape로 닫힌다', async ({ page }) => {
  await mockBaseRoutes(page); await gotoApp(page); await page.locator('#lib-upload-btn').click(); await page.locator('#lib-add-paper-btn').click()
  await expect(page.locator('#document-source-modal')).toBeVisible(); await expect(page.locator('#document-source-modal')).toHaveClass(/is-visible/); await expect(page.locator('#document-source-local')).toBeFocused()
  await page.locator('#document-source-close').focus(); await page.keyboard.press('Tab'); await expect(page.locator('#document-source-local')).toBeFocused()
  await page.keyboard.press('Escape'); await expect(page.locator('#document-source-modal')).toBeHidden()
})

test('저장된 HTML 원문과 번역, 목차, 검색, 원본 폴백을 표시한다', async ({ page }) => {
  await openArticle(page)
  await expect(activeReader(page).locator('.article-original').first()).toContainText('Unique searchable source text')
  await expect(activeReader(page).locator('.article-translation').first()).toContainText('Translated introduction')
  await activeReader(page).locator('.article-search input').fill('searchable'); await expect(activeReader(page).locator('[data-block-id="block-1"]')).toHaveClass(/article-search-hit/)
  await activeReader(page).locator('#outline-toggle-btn').click(); await expect(activeReader(page).locator('#outline-content')).toContainText('Introduction')
  await activeReader(page).locator('#outline-toggle-btn').click()
  await activeReader(page).locator('[data-tab="original"]').click(); await expect(activeReader(page).locator('.article-original-site')).toContainText('브라우저에서 원본을 열어주세요')
})

test('저장된 HTML은 핀치한 만큼 바로 확대되고 배율 표시가 따라온다', async ({ page }) => {
  await openArticle(page)
  const reader = activeReader(page)
  const zoomed = await reader.locator('.article-viewer').evaluate(root => {
    // 배율 1.5인 핀치는 합이 -100 * ln(1.5)인 Ctrl+wheel 이벤트로 온다.
    for (let i = 0; i < 10; i++) root.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -10 * Math.log(1.5), bubbles: true, cancelable: true }))
    return Number(root.style.getPropertyValue('--article-zoom'))
  })
  expect(zoomed).toBeCloseTo(1.5, 2)
  await expect(reader.locator('#zoom-level')).toHaveText('150%')
  await reader.locator('#zoom-out-btn').click()
  await expect(reader.locator('#zoom-level')).toHaveText('130%')
})


test('열어 둔 HTML의 보이는 번역만 재검증하고 바뀐 결과를 표시한다', async ({ page }) => {
  // Keep section two outside the viewport throughout the refresh.
  const tallBlock = { ...manifest.blocks[0], html: '<p data-block-id="block-1" style="min-height:250vh">Source</p>' }
  await openArticle(page, { ...manifest, blocks: [tallBlock, manifest.blocks[1]] })
  const content = activeReader(page).locator('#trans-content-1')
  await expect(content).toHaveText('Translated introduction')
  await content.evaluate(node => {
    window.translationWrites = 0
    new MutationObserver(records => { window.translationWrites += records.length }).observe(node, { childList: true })
  })
  let reads = 0
  let offscreenReads = 0
  await page.route('**/api/jobs/web-1/page/2**', route => { offscreenReads++; return route.fulfill({ json: {} }) })
  await page.route('**/api/jobs/web-1/page/1**', route => {
    reads++
    return route.fulfill({ json: { translation: reads === 1 ? 'Translated introduction' : 'Revised introduction' } })
  })
  await expect(content).toHaveText('Revised introduction', { timeout: 15000 })
  expect(await content.evaluate(() => window.translationWrites)).toBe(1)
  expect(offscreenReads).toBe(0)
})

test('번역 요청이 끝나기 전에 저장한 HTML 원문을 읽을 수 있다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [doc], workspaceSettings: { preferred_workspace_mode: 'general' } })
  await page.route('**/api/library/web-1/article', route => route.fulfill({ json: manifest }))
  let releaseTranslation
  const gate = new Promise(resolve => { releaseTranslation = resolve })
  await page.route('**/api/jobs/web-1/page/**', async route => {
    await gate
    await route.fulfill({ json: { translation: 'Ready to read' } }).catch(() => {})
  })
  try {
    await gotoApp(page)
    await page.evaluate(() => { location.hash = '#viewer?id=web-1' })
    const reader = activeReader(page)
    await expect(reader.locator('.article-original').first()).toBeVisible()
    await expect(reader.locator('.article-original').first()).toContainText('Unique searchable source text')
    releaseTranslation()
    await expect(reader.locator('.article-translation').first()).toContainText('Ready to read')
  } finally { releaseTranslation() }
})

test('HTML 선택 하이라이트를 section anchor로 저장하고 다시 열 때 복원한다', async ({ page }) => {
  await openArticle(page)
  const paragraph = activeReader(page).locator('[data-block-id="block-1"]')
  await paragraph.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 100, clientY: 100 })) })
  await activeReader(page).locator('.article-selection-tools [data-action="highlight"]').click()
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_annotations_web-1')))
  expect(stored.section_1[0].anchor).toMatchObject({ unit_id: 'section-1', block_id: 'block-1', exact: 'Unique searchable source text' })
  await page.reload(); await page.evaluate(() => { location.hash = '#viewer?id=web-1' }); await expect(activeReader(page).locator('.article-highlight')).toContainText('Unique searchable source text')
})

test('봇 확인으로 차단된 URL 오류를 가져오기 모달에 표시한다', async ({ page }) => {
  await mockBaseRoutes(page)
  await page.route('**/api/import-url', route => route.fulfill({
    status: 422, contentType: 'application/json',
    body: JSON.stringify({ detail: { code: 'challenge_page' } }),
  }))
  await gotoApp(page)
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-paper-btn').click()
  await page.locator('#document-source-web').click()
  await page.locator('#url-import-input').fill('https://computer.howstuffworks.com/computer-memory.htm#pt1')
  await page.locator('#url-import-form').press('Enter')
  await expect(page.locator('#document-type-modal')).toBeVisible()
  await expect(page.locator('#document-type-ai-btn')).toBeVisible()
  await page.locator('#document-type-options button').first().click()
  await page.locator('#document-type-confirm-btn').click()
  const error = page.locator('#url-import-error')
  await expect(page.locator('#url-import-modal')).toBeVisible()
  await expect(error).toContainText('브라우저 확인을 요구합니다')
  await expect(page.locator('#url-import-input')).toHaveAttribute('aria-invalid', 'true')
  await expect(error).toBeFocused()
})

test('웹 문서 새로고침은 일반 문서 번역 설정과 질문 초안을 반영한다', async ({ page }) => {
  await openArticle(page)
  const frame = activeReader(page)
  await expect(frame.locator('#viewer-refresh-btn')).toBeVisible()
  await openReaderTools(frame)
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-input').fill('Article draft')
  await page.evaluate(() => localStorage.setItem('easypaper_style_general', 'formal'))
  let refreshedStyle
  await page.route('**/api/jobs/web-1/page/1**', route => {
    refreshedStyle = new URL(route.request().url()).searchParams.get('style')
    return route.fulfill({ json: { translation: 'Refreshed article translation' } })
  })
  const navigated = page.waitForEvent('framenavigated', frame => Boolean(frame.parentFrame()))
  await frame.locator('#viewer-refresh-btn').click()
  await navigated
  await expect(frame.locator('#viewer-refresh-btn')).toBeVisible({ timeout: 20000 })
  await expect(frame.locator('.article-translation').first()).toContainText('Refreshed article translation')
  expect(refreshedStyle).toBe('formal')
  await expect(page.locator('#ai-panel-input')).toHaveValue('Article draft')
  await expect(frame.locator('#outline-sidebar')).toBeHidden()
})

test('본문 링크는 문서 탭을 떠나지 않는다: 같은 문서의 앵커는 이동하고 외부 링크는 새 창으로 연다', async ({ page }) => {
  const blocks = [
    { ...manifest.blocks[0], html: '<p data-block-id="block-1" style="min-height:200vh">See <a href="https://other.test/page#frag">elsewhere</a> and <a href="https://example.test#details">details</a></p>' },
    { ...manifest.blocks[1], html: '<p data-block-id="block-2" id="details">Second section body</p>' },
  ]
  await openArticle(page, { ...manifest, blocks, source_url: 'https://example.test' })
  const reader = activeReader(page)
  await page.context().route('https://other.test/**', route => route.fulfill({ contentType: 'text/html', body: 'other site' }))
  const popup = page.waitForEvent('popup', { timeout: 5000 })
  await reader.getByRole('link', { name: 'elsewhere' }).click()
  expect((await popup).url()).toBe('https://other.test/page#frag')
  await expect(reader.locator('.article-viewer')).toBeVisible()

  await reader.getByRole('link', { name: 'details' }).click()
  await expect(reader.locator('#details')).toBeInViewport()
  await expect(reader.locator('.article-viewer')).toBeVisible()
})

test('웹 문서의 하이라이트를 눌러 삭제한다', async ({ page }) => {
  await openArticle(page)
  const reader = activeReader(page)
  await reader.locator('[data-block-id="block-1"]').evaluate(node => { const range = document.createRange(); range.setStart(node.firstChild, 0); range.setEnd(node.firstChild, 6); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 100, clientY: 100 })) })
  await reader.locator('.article-selection-tools [data-action="highlight"]').click()
  await expect(reader.locator('.article-highlight')).toHaveText('Unique')

  await reader.locator('.article-highlight').click()
  await expect(reader.locator('.article-selection-tools [data-action="highlight"]')).toBeHidden()
  await reader.locator('.article-selection-tools [data-action="remove"]').click()
  await expect(reader.locator('.article-highlight')).toHaveCount(0)
  await expect(reader.locator('[data-block-id="block-1"]')).toHaveText('Unique searchable source text')
  await expect(reader.locator('.article-selection-tools')).toBeHidden()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_annotations_web-1')).section_1)).toEqual([])
})

test('웹 문서에 남긴 메모와 하이라이트가 노트 페이지에 나오고 그 절로 이동한다', async ({ page }) => {
  const blocks = [{ ...manifest.blocks[0], html: '<p data-block-id="block-1" style="min-height:200vh">Unique searchable source text</p>' }, manifest.blocks[1]]
  await openArticle(page, { ...manifest, blocks })
  await page.evaluate(() => {
    const anchor = { unit_id: 'section-2', block_id: 'block-2', start: 0, end: 6, exact: 'Second' }
    localStorage.setItem('easypaper_memos_web-1', JSON.stringify({ section_2: [{ id: 'm1', content: 'Web memo', sentenceText: 'Second', anchor, createdAt: '2026-01-02T00:00:00Z' }] }))
    localStorage.setItem('easypaper_annotations_web-1', JSON.stringify({ section_2: [{ id: 'h1', type: 'highlight', text: 'Second', color: '#eab308', anchor, createdAt: '2026-01-02T00:00:00Z' }] }))
  })
  await page.reload()
  await page.evaluate(() => { location.hash = '#notes' })
  await page.locator('.notes-tab-btn[data-subtab="all"]').click()
  const cards = page.locator('.notes-annotation-card')
  await expect(cards).toHaveCount(2)
  await expect(cards.first()).toContainText('2')
  await cards.filter({ hasText: 'Web memo' }).click()
  await expect(activeReader(page).locator('.article-memo', { hasText: 'Web memo' })).toBeInViewport({ timeout: 15000 })
})
