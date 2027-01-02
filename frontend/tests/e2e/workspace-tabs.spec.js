import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import { openReaderTools, mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_B } from './helpers.js'

const documents = [
  { id: 'tab-a', filename: 'Attention.pdf', total_pages: 1, metadata: { primer_shown: true }, translated_pages: [] },
  { id: 'tab-b', filename: 'BERT.pdf', total_pages: 1, metadata: { primer_shown: true }, translated_pages: [] },
]
async function setup(page, beforeNavigation = async () => {}) {
  await mockBaseRoutes(page, { documents })
  // WebKit reports browser-level CORS errors for cross-origin API mocks unless
  // the mocked response opts into the local test origin.
  await page.route('**/api/settings/update-check-config', route => route.fulfill({
    status: 200,
    headers: { 'access-control-allow-origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify({ interval: 'never', last_checked_at: null }),
  }))
  await page.route('**/api/settings/post-update-notice', route => route.fulfill({
    status: 200,
    headers: { 'access-control-allow-origin': '*' },
    contentType: 'application/json',
    body: JSON.stringify({ show: false, version: 'test0000', version_date: '2026-01-01', changelog: [] }),
  }))
  await page.route('**/api/library/tab-a/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/tab-b/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_B }))
  await beforeNavigation()
  await gotoApp(page)
}
const tab = (page, id) => page.locator(`.workspace-tab[data-tab-id="${id}"] [role="tab"]`)
const reader = (page, id) => page.frameLocator(`iframe[data-document-id="${id}"]`)
async function open(page, id) {
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, id)
  await reader(page, id).locator('#document-find').waitFor()
}
test('PDF reading remains available while analysis runs and after analysis fails', async ({ page }) => {
  let status = 'running'
  const analysisRequests = []
  await setup(page, async () => {
    await page.route('**/api/library/tab-a', route => route.fulfill({ json: {
      ...documents[0], preparation: { status: 'running' },
    } }))
    await page.route('**/api/library/tab-a/preparation', route => route.fulfill({ json: { status } }))
    await page.route('**/api/pdf-text/tab-a/*', route => route.fulfill({ json: {
      recovery: null, spans: [], preparation: { status },
    } }))
    for (const resource of ['images', 'references', 'chapters']) {
      await page.route(`**/api/library/tab-a/${resource}${resource === "images" ? "?**" : ""}`, route => {
        analysisRequests.push(resource)
        return route.fulfill({ json: { start: 1, end: 1, images: [], references: {}, chapters: [] } })
      })
    }
  })
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await expect(frame.locator('canvas[data-rendered="true"]').first()).toBeVisible()
  await expect(frame.locator('.textLayer').first()).toContainText('Sample PDF A')
  await expect(frame.locator('#viewer-preparation-status')).toContainText('분석 준비 중')
  expect(analysisRequests.filter(resource => resource !== "images")).toEqual([])
  status = 'failed'
  await expect(frame.locator('#viewer-preparation-status')).toContainText('분석 준비 실패')
  await expect(frame.locator('canvas[data-rendered="true"]').first()).toBeVisible()
  expect(analysisRequests.filter(resource => resource !== "images")).toEqual([])
})

test('analysis completion loads overlays and chapters without reopening the PDF', async ({ page }) => {
  let status = 'running'
  const requests = new Set()
  await setup(page, async () => {
    await page.route('**/api/library/tab-a', route => route.fulfill({ json: {
      ...documents[0], preparation: { status: 'running' },
    } }))
    await page.route('**/api/library/tab-a/preparation', route => route.fulfill({ json: {
      status, detected_source_language: 'en',
    } }))
    for (const resource of ['images', 'references', 'chapters']) {
      await page.route(`**/api/library/tab-a/${resource}${resource === "images" ? "?**" : ""}`, route => {
        requests.add(resource)
        return route.fulfill({ json: { start: 1, end: 1, images: [], references: {}, chapters: [] } })
      })
    }
  })
  await open(page, 'tab-a')
  await expect(reader(page, 'tab-a').locator('#viewer-preparation-status')).toBeVisible()
  expect([...requests].filter(resource => resource !== "images")).toEqual([])
  status = 'ready'
  await expect.poll(() => [...requests].sort()).toEqual(['chapters', 'images', 'references'])
  await expect(reader(page, 'tab-a').locator('#viewer-preparation-status')).toHaveCount(0)
  await expect(reader(page, 'tab-a').locator('.textLayer').first()).toContainText('Sample PDF A')
})

test('OCR completion preserves memo editing and relocates highlights and underlines', async ({ page, browserName }) => {
  if (browserName === 'webkit') test.slow()
  let ready = false
  const ocrText = 'OCR prefix Sample PDF A - page 1'
  await setup(page, async () => {
    await page.route('**/api/library/tab-a', route => route.fulfill({ json: {
      ...documents[0], preparation: { status: 'running' },
    } }))
    await page.route('**/api/library/tab-a/preparation', route => route.fulfill({ json: {
      status: ready ? 'ready' : 'running', detected_source_language: 'en',
    } }))
    await page.route('**/api/pdf-text/tab-a/*', route => route.fulfill({ json: ready ? {
      recovery: 'ocr', spans: [{ text: ocrText, bbox: [72, 72, 430, 90] }],
    } : { recovery: null, spans: [] } }))
  })
  await page.evaluate(() => {
    localStorage.setItem('easypaper_hydrated_tab-a', '1')
    localStorage.setItem('easypaper_memos_tab-a', JSON.stringify({ page_1: [{
      id: 'editing-memo', pageNum: 1, sentenceIdx: 0, sentenceText: 'Sample PDF A - page 1',
      content: 'Before editing', x: 10, y: 10,
    }] }))
    localStorage.setItem('easypaper_annotations_tab-a', JSON.stringify({ page_1: [
      { id: 'highlight', type: 'highlight', text: 'Sample', startOffset: 0, endOffset: 6, color: '#eab308' },
      { id: 'underline', type: 'underline', text: 'PDF', startOffset: 7, endOffset: 10, color: '#ef4444' },
    ] }))
  })
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  const memo = frame.locator('.floating-memo[data-id="editing-memo"]')
  await expect(frame.locator('.pdf-annotation-highlight')).toHaveAttribute('data-start-offset', '0')
  await memo.locator('.floating-memo-body').click()
  const editor = memo.locator('textarea')
  await editor.fill('편집 중인 메모 📚')
  await editor.evaluate(el => { el.dataset.originalEditor = 'yes'; el.setSelectionRange(2, 4) })
  ready = true
  await expect(frame.locator('#viewer-preparation-status')).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expect(editor).toHaveAttribute('data-original-editor', 'yes')
  await expect(editor).toHaveValue('편집 중인 메모 📚')
  expect(await editor.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([2, 4])
  // Finish editing before upgrading the text, so an IME session cannot be interrupted.
  await editor.press('Control+Enter')
  await frame.locator('#viewer-scroll-container').focus()
  await expect(frame.locator('.textLayer[data-recovery="ocr"]').first()).toContainText(ocrText)
  await expect(frame.locator('.pdf-annotation-highlight')).toHaveAttribute('data-start-offset', '11')
  await expect(frame.locator('.pdf-annotation-underline')).toHaveAttribute('data-start-offset', '18')
  await expect(memo.locator('.floating-memo-render')).toHaveText('편집 중인 메모 📚')
  const annotations = await page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_annotations_tab-a')).page_1)
  expect(annotations.map(ann => ocrText.slice(ann.startOffset, ann.endOffset))).toEqual(['Sample', 'PDF'])
  // Reloading starts from native text again, then returns to OCR without shifting annotations.
  await page.reload()
  await reader(page, 'tab-a').locator('#document-find').waitFor()
  await expect(reader(page, 'tab-a').locator('.pdf-annotation-highlight')).toHaveAttribute('data-start-offset', '11')
  await expect(reader(page, 'tab-a').locator('.floating-memo .floating-memo-render')).toHaveText('편집 중인 메모 📚')
})

test('unmatched OCR annotations stay stored without marking unrelated text', async ({ page }) => {
  let ready = false
  await setup(page, async () => {
    await page.route('**/api/library/tab-a', route => route.fulfill({ json: {
      ...documents[0], preparation: { status: 'running' },
    } }))
    await page.route('**/api/library/tab-a/preparation', route => route.fulfill({ json: {
      status: ready ? 'ready' : 'running',
    } }))
    await page.route('**/api/pdf-text/tab-a/*', route => route.fulfill({ json: ready ? {
      recovery: 'ocr', spans: [{ text: 'Completely corrected OCR text', bbox: [72, 72, 430, 90] }],
    } : { recovery: null } }))
  })
  await page.evaluate(() => {
    localStorage.setItem('easypaper_hydrated_tab-a', '1')
    localStorage.setItem('easypaper_annotations_tab-a', JSON.stringify({ page_1: [
      { id: 'unmatched', type: 'highlight', text: 'Sample', startOffset: 0, endOffset: 6 },
    ] }))
  })
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await expect(frame.locator('.pdf-annotation-highlight')).toHaveCount(1)
  ready = true
  await expect(frame.locator('.textLayer[data-recovery="ocr"]')).toContainText('Completely corrected OCR text')
  await expect(frame.locator('.pdf-annotation-highlight')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_annotations_tab-a')).page_1[0].text)).toBe('Sample')
})

test('common shell, document isolation, menu singleton, close and restore', async ({ page, browserName }) => {
  // Several PDF runtimes plus a reload can exceed the shared 30s budget
  // on macOS CI. Keep individual readiness assertions bounded as before.
  if (browserName === 'webkit') test.slow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await setup(page)
  await open(page, 'tab-a')
  await openReaderTools(reader(page, 'tab-a'))
  // A marker on the frame window shows whether a document kept its live state.
  await reader(page, 'tab-a').locator('body').evaluate(() => { window.__liveMarker = 'A' })
  await openReaderTools(reader(page, 'tab-a'))
  await reader(page, 'tab-a').locator('#document-tool-notes').click()
  await open(page, 'tab-b')
  expect(await reader(page, 'tab-b').locator('body').evaluate(() => window.__liveMarker)).toBeUndefined()
  await tab(page, 'document:tab-a').click()
  expect(await reader(page, 'tab-a').locator('body').evaluate(() => window.__liveMarker)).toBe('A')
  await expect(reader(page, 'tab-a').locator('#document-tool-notes')).toHaveAttribute('aria-selected', 'true')
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await expect(page.locator('.workspace-tab[data-tab-id="page:library"]')).toHaveCount(1)
  await tab(page, 'document:tab-b').click()
  await page.reload()
  await reader(page, 'tab-b').locator('#document-find').waitFor()
  await expect(page.locator('.workspace-tab[data-tab-id^="document:"]')).toHaveCount(2)
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(0)
  await tab(page, 'document:tab-a').click()
  await reader(page, 'tab-a').locator('#document-tool-notes[aria-selected="true"]').waitFor()
  expect(await reader(page, 'tab-a').locator('body').evaluate(() => window.__liveMarker)).toBeUndefined()
  await page.locator('.workspace-tab[data-tab-id="document:tab-a"] .workspace-tab-close').click()
  await expect(page.locator('.workspace-tab[data-tab-id="document:tab-a"]')).toHaveCount(0)
  expect(errors).toEqual([])
})
test('keyboard tabs and all menu entries share the tab bar', async ({ page }) => {
  await setup(page)
  for (const name of ['chats', 'notes', 'history', 'graph', 'dashboard']) {
    await page.locator(`.sidebar-nav-item[data-page="${name}"]`).click()
    await expect(tab(page, `page:${name}`)).toHaveAttribute('aria-selected', 'true')
  }
  await tab(page, 'page:dashboard').focus()
  await page.keyboard.press('End')
  await expect(page.locator('.workspace-tab:last-child [role="tab"]')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Home')
  await expect(page.locator('.workspace-tab:first-child [role="tab"]')).toHaveAttribute('aria-selected', 'true')
})
test('compact tabs and the AI panel composer keep working with toolbar auto hide', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('easypaper_toolbar_autohide', 'true'))
  await setup(page)
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await expect(page.locator('.workspace-tab-add, .workspace-tab-overflow')).toHaveCount(0)
  expect(await page.locator('#tab-workspace .workspace-topnav').evaluate(element => element.getBoundingClientRect().height)).toBe(44)
  await expect(frame.locator('.document-panel-tabs')).toContainText('메모')
  await expect(frame.locator('.document-panel-tabs')).toContainText('주석')
  await expect(page.locator('#ai-panel .chat-input-footer #ai-panel-provider')).toBeAttached()

  const scroll = frame.locator('#viewer-scroll-container')
  await scroll.evaluate(element => {
    const spacer = document.createElement('div')
    spacer.style.cssText = 'height: 2000px; flex-shrink: 0;'
    element.append(spacer)
  })
  await expect(frame.locator('.textLayer').first()).toHaveAttribute('data-segmented', 'true')
  await openReaderTools(frame)
  for (const top of [80, 84, 88, 92]) await scroll.evaluate((element, value) => { element.scrollTo({ top: value, behavior: 'instant' }); element.dispatchEvent(new Event('scroll')) }, top)
  await expect(frame.locator('#viewer-topbar')).toHaveClass(/toolbar-hidden/)
  await expect.poll(() => frame.locator('#viewer-topbar').evaluate(element => getComputedStyle(element).transform)).not.toBe('none')
  for (const top of [88, 84, 80, 76]) await scroll.evaluate((element, value) => { element.scrollTo({ top: value, behavior: 'instant' }); element.dispatchEvent(new Event('scroll')) }, top)
  await expect(frame.locator('#viewer-topbar')).not.toHaveClass(/toolbar-hidden/)
})
test('document tools and responsive reading layout', async ({ page }) => {
  await page.setViewportSize({ width: 1591, height: 988 })
  await setup(page)
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await openReaderTools(frame)
  await frame.getByRole('tab', { name: '메모', exact: true }).click()
  await expect(frame.locator('#document-resource-list')).toBeVisible()
  await frame.getByRole('tab', { name: '주석', exact: true }).click()
  await expect(frame.locator('#document-resource-list')).toContainText('하이라이트')
  await expect(frame.locator('#back-btn, #workspace-forward-btn, #workspace-reading-mode')).toHaveCount(0)
  await expect(frame.locator('#outline-sidebar')).toBeHidden()
  await frame.locator('#outline-toggle-btn').click()
  await expect(frame.locator('#outline-sidebar')).toBeVisible()
  await frame.locator('#outline-close-btn').click()
  await expect(frame.locator('#outline-sidebar')).toBeHidden()
  await expect(frame.locator('#chat-sidebar')).toBeVisible()
  await page.screenshot({ path: 'test-results/workspace-desktop.png' })
  await page.setViewportSize({ width: 800, height: 700 })
  await expect(page.locator('.workspace-tab-list')).toBeVisible()
  await page.screenshot({ path: 'test-results/workspace-narrow.png' })
})

test('legacy reading settings do not hide translations or reopen the outline', async ({ page }) => {
  await page.setViewportSize({ width: 1591, height: 988 })
  await setup(page)
  await page.evaluate(() => localStorage.setItem('easypaper_translation_mode', 'pane'))
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await expect(frame.locator('.pdf-page-wrapper')).toBeVisible()
  await expect(frame.locator('.trans-page-block')).toBeVisible()
  await frame.locator('#viewer-screen').evaluate(async () => {
    const runtime = window.__easypaperDocument
    await runtime.restore({ ...runtime.snapshot(), readingMode: 'original', outlineOpen: true })
  })
  await expect(frame.locator('#outline-sidebar')).toBeHidden()
  await expect(frame.locator('.pdf-page-wrapper')).toBeVisible()
  await expect(frame.locator('.trans-page-block')).toBeVisible()
  await frame.locator('#outline-toggle-btn').click()
  await expect(frame.locator('#outline-sidebar')).toBeVisible()
  await page.reload()
  await reader(page, 'tab-a').locator('#document-find').waitFor()
  await expect(reader(page, 'tab-a').locator('#outline-sidebar')).toBeHidden()
})

test('AI response stays in its document after switching and closing the tab', async ({ page }) => {
  await setup(page)
  let release
  let request
  const pending = new Promise(resolve => { release = resolve })
  await page.route('**/api/chat/stream', async route => {
    request = route.request().postDataJSON()
    await pending
    await route.fulfill({ contentType: 'text/event-stream', body: 'event: answer\ndata: {"delta":"Answer for document A"}\n\nevent: done\ndata: {}\n\n' })
  })
  await open(page, 'tab-a')
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-input').fill('Question A')
  await page.locator('#ai-panel-input').press('Enter')
  await expect.poll(() => request?.session_id).toBe('tab-a')
  await open(page, 'tab-b')
  await page.locator('.workspace-tab[data-tab-id="document:tab-a"] .workspace-tab-close').click()
  // The answer streams in the shell panel, so closing the reader does not wait for it.
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(0)
  release()
  await expect(page.locator('#ai-panel-messages')).not.toContainText('Question A')
  await expect(page.locator('#ai-panel-messages')).not.toContainText('Answer for document A')
})

test('inactive PDF canvases are released and resume on activation', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  await expect(reader(page, 'tab-a').locator('.pdf-page-wrapper canvas')).toBeAttached()
  await open(page, 'tab-b')
  await expect(reader(page, 'tab-a').locator('.pdf-page-wrapper canvas')).toHaveCount(0)
  await expect(reader(page, 'tab-a').locator('body')).toHaveAttribute('data-workspace-inactive', 'true')
  await tab(page, 'document:tab-a').click()
  await expect(reader(page, 'tab-a').locator('.pdf-page-wrapper canvas')).toBeAttached()
  await expect(reader(page, 'tab-b').locator('body')).toHaveAttribute('data-workspace-inactive', 'true')
})

test('failed document can retry; deleted document is removed', async ({ page }) => {
  await setup(page)
  let fail = true
  await page.route('**/api/library/tab-a', route => route.fulfill({ status: fail ? 503 : 200, json: fail ? { detail: 'unavailable' } : documents[0] }))
  await page.evaluate(() => { location.hash = '#viewer?id=tab-a' })
  await expect(reader(page, 'tab-a').locator('.workspace-load-error')).toBeVisible()
  fail = false
  await reader(page, 'tab-a').locator('.workspace-load-error button').click()
  await reader(page, 'tab-a').locator('#document-find').waitFor()
  await page.evaluate(() => { location.hash = '#viewer?id=deleted' })
  await expect(page.locator('.workspace-tab[data-tab-id="document:deleted"]')).toHaveCount(0)
  await expect(tab(page, 'document:tab-a')).toHaveAttribute('aria-selected', 'true')
})

test('theme, accent and UI scale synchronize with open documents', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await page.locator('#sidebar-theme-toggle-btn').click()
  await expect(frame.locator('body')).toHaveClass(/light-theme/)
  const accent = await page.locator('body').evaluate(element => element.style.getPropertyValue('--control-accent-text'))
  await expect.poll(() => frame.locator('body').evaluate(element => element.style.getPropertyValue('--control-accent-text'))).toBe(accent)
  await page.locator('#setting-ui-scale').evaluate(select => {
    select.value = '0.8'
    select.dispatchEvent(new Event('change'))
  })
  await expect(frame.locator('html')).toHaveCSS('zoom', '0.8')
  const outlet = await page.locator('#workspace-tab-panel').boundingBox()
  const documentFrame = await page.locator('iframe[data-document-id="tab-a"]').boundingBox()
  expect(Math.abs(documentFrame.width - outlet.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(documentFrame.height - outlet.height)).toBeLessThanOrEqual(1)
  await page.locator('#sidebar-theme-toggle-btn').click()
  await expect(frame.locator('body')).not.toHaveClass(/light-theme/)
})

test('fit width follows panels and resize; manual zoom and fit preference survive reload', async ({ page }) => {
  await page.setViewportSize({ width: 1591, height: 988 })
  await setup(page)
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  const fits = () => frame.locator('#viewer-scroll-container').evaluate(el => {
    const paper = el.querySelector('.pdf-page-wrapper')?.getBoundingClientRect()
    const viewport = el.getBoundingClientRect()
    return paper && paper.width <= viewport.width && paper.left >= viewport.left - 2 && paper.right <= viewport.right + 2 && el.scrollWidth <= el.clientWidth + 2
  })
  await expect.poll(fits).toBe(true)
  await openReaderTools(frame)
  await frame.locator('#chat-close-btn').click()
  await expect.poll(fits).toBe(true)
  await page.setViewportSize({ width: 1100, height: 800 })
  await expect.poll(fits).toBe(true)
  await frame.locator('#zoom-in-btn').click()
  await expect(frame.locator('#document-fit-width')).toHaveAttribute('aria-pressed', 'false')
  await frame.locator('#document-fit-width').click()
  await expect(frame.locator('#document-fit-width')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(fits).toBe(true)
  await open(page, 'tab-b')
  await tab(page, 'document:tab-a').click()
  await page.reload()
  await frame.locator('#document-fit-width[aria-pressed="true"]').waitFor()
  await expect.poll(fits).toBe(true)
})

test('document find searches PDF text, shows a highlighted result, and keeps queries isolated', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await expect(frame.locator('.textLayer')).not.toBeEmpty()
  const word = await frame.locator('.textLayer').first().evaluate(el => el.textContent.match(/[a-zA-Z]{4,}/)[0])
  await frame.locator('#document-find').click()
  await frame.locator('#document-search input').fill(word)
  await expect(frame.locator('#document-search output')).toContainText('1 /')
  await expect(frame.locator('.document-search-snippet mark')).toContainText(word)
  await expect.poll(() => frame.locator('body').evaluate(() => CSS.highlights?.has('document-find'))).toBe(true)
  await open(page, 'tab-b')
  await reader(page, 'tab-b').locator('#document-find').click()
  await expect(reader(page, 'tab-b').locator('#document-search input')).toHaveValue('')
  await tab(page, 'document:tab-a').click()
  await expect(frame.locator('#document-search input')).toHaveValue(word)
  await frame.locator('#document-search input').fill('no_such_phrase_82731')
  await expect(frame.locator('#document-search output')).toHaveText('검색 결과 없음')
  await frame.locator('#document-search input').press('Escape')
  await expect(frame.locator('#document-search')).toBeHidden()
})

test('bottom tools annotate the hovered sentence and follow theme and scroll visibility', async ({ page }) => {
  await setup(page)
  await page.route('**/api/library/tab-a/pdf', route => route.fulfill({ contentType: 'application/pdf', body: fs.readFileSync(new URL('./fixtures/text-geometry.pdf', import.meta.url)) }))
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  const toolbar = frame.locator('#floating-scroll-nav')
  await expect(frame.locator('#document-pan-tool')).toHaveCount(0)
  const dark = await toolbar.evaluate(el => getComputedStyle(el).backgroundColor)
  await page.locator('#sidebar-theme-toggle-btn').click()
  await expect(frame.locator('body')).toHaveClass(/light-theme/)
  expect(await toolbar.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(dark)

  await expect(frame.locator('.pdf-page-wrapper .textLayer[data-segmented="true"]')).toBeVisible()
  const text = frame.locator('.pdf-page-wrapper .textLayer span').filter({ visible: true }).first()
  await expect(text).toBeVisible()
  await text.hover()
  await expect(frame.locator('.sentence-hover-box')).toHaveCount(1)
  await frame.locator('#document-highlight-tool').click()
  await expect.poll(() => frame.locator('body').evaluate(() => JSON.parse(localStorage.getItem('easypaper_annotations_tab-a') || '{}').page_1?.filter(item => item.type === 'highlight').length || 0)).toBe(1)
  await frame.locator('#document-underline-tool').click()
  await expect.poll(() => frame.locator('body').evaluate(() => JSON.parse(localStorage.getItem('easypaper_annotations_tab-a') || '{}').page_1?.filter(item => item.type === 'underline').length || 0)).toBe(1)
  await frame.locator('#document-memo-tool').click()
  await expect.poll(() => frame.locator('body').evaluate(() => JSON.parse(localStorage.getItem('easypaper_memos_tab-a') || '{}').page_1?.length || 0)).toBe(1)

  await frame.locator('#setting-toolbar-autohide').evaluate(input => { input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })) })
  // Make the PDF scrollable without waiting for an asynchronous zoom to settle.
  await page.setViewportSize({ width: 1280, height: 400 })
  const scroll = frame.locator('#viewer-scroll-container')
  await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThanOrEqual(300)
  await scroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }))
  await expect(toolbar).toBeVisible()
  await scroll.evaluate(el => el.scrollTo({ top: 300, behavior: 'instant' }))
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(64)
  await expect(toolbar).toBeHidden()
  await scroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }))
  await expect(toolbar).toBeVisible()
})

test('resource list updates across runtimes and pending sync does not block switching or closing', async ({ page }) => {
  await setup(page)
  await page.route('**/api/library/tab-a/memos', route => route.fulfill({ status: 503, json: { detail: 'offline' } }))
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await openReaderTools(frame)
  await frame.locator('#document-tool-notes').click()
  await page.evaluate(() => {
    const memo = { id: 'pending-note', content: 'Durable pending note', sentenceText: 'test' }
    localStorage.setItem('easypaper_memos_tab-a', JSON.stringify({ page_1: [memo] }))
    localStorage.setItem('easypaper_annotation_sync_queue_memos_tab-a', JSON.stringify([{ mutation_id: 'test-pending', operation: 'upsert', item_id: memo.id, page_key: 'page_1', base_version: 0, item: memo }]))
  })
  await expect(frame.locator('#document-resource-list')).toContainText('Durable pending note')
  await open(page, 'tab-b')
  await page.locator('.workspace-tab[data-tab-id="document:tab-a"] .workspace-tab-close').click()
  await expect(tab(page, 'document:tab-a')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_annotation_sync_queue_memos_tab-a')).length)).toBe(1)
})

test('tab reorder persists and browser history activates existing document tabs', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  await open(page, 'tab-b')
  await tab(page, 'document:tab-b').focus()
  await page.keyboard.press('Alt+ArrowLeft')
  const order = await page.locator('.workspace-tab').evaluateAll(items => items.map(el => el.dataset.tabId))
  expect(order.indexOf('document:tab-b')).toBeLessThan(order.indexOf('document:tab-a'))
  await page.reload()
  await expect(tab(page, 'document:tab-b')).toBeVisible()
  expect(await page.locator('.workspace-tab').evaluateAll(items => items.map(el => el.dataset.tabId))).toEqual(order)
  await tab(page, 'document:tab-a').click()
  await tab(page, 'document:tab-b').click()
  await page.goBack()
  await expect(tab(page, 'document:tab-a')).toHaveAttribute('aria-selected', 'true')
  await page.goForward()
  await expect(tab(page, 'document:tab-b')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.workspace-tab[data-tab-id^="document:"]')).toHaveCount(2)
})

test('manual translation survives switching and closing its document', async ({ page }) => {
  await setup(page)
  let release
  let started = false
  const pending = new Promise(resolve => { release = resolve })
  await page.route('**/api/translate/tab-a/1**', async route => {
    started = true
    await pending
    await route.fulfill({ contentType: 'text/event-stream', body: 'data: {"content":"Background translation A"}\n\ndata: {"done":true,"sentences":[]}\n\n' })
  })
  await page.evaluate(() => localStorage.setItem('easypaper_translation_mode', 'pane'))
  await open(page, 'tab-a')
  await reader(page, 'tab-a').locator('.translate-page-btn').click()
  await expect.poll(() => started).toBe(true)
  await open(page, 'tab-b')
  await page.locator('.workspace-tab[data-tab-id="document:tab-a"] .workspace-tab-close').click()
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(1)
  release()
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(0)
  await expect(reader(page, 'tab-b').locator('#viewer-screen')).not.toContainText('Background translation A')
})

test('manual translation failures appear on the tab and clear after retry', async ({ page }) => {
  await setup(page)
  let fail = true
  await page.route('**/api/translate/tab-a/1**', route => route.fulfill({ contentType: 'text/event-stream', body: fail
    ? 'data: {"error":"Translation unavailable"}\n\n'
    : 'data: {"content":"Recovered translation"}\n\ndata: {"done":true,"sentences":[]}\n\n' }))
  await page.evaluate(() => localStorage.setItem('easypaper_translation_mode', 'pane'))
  await open(page, 'tab-a')
  const frame = reader(page, 'tab-a')
  await frame.locator('.translate-page-btn').click()
  await expect(page.locator('.workspace-tab[data-tab-id="document:tab-a"] .error')).toBeVisible()
  fail = false
  await frame.locator('.translate-page-btn').click()
  await expect(frame.locator('.trans-text')).toContainText('Recovered translation')
  await expect(page.locator('.workspace-tab[data-tab-id="document:tab-a"] .error')).toHaveCount(0)
})

test('research and general workspaces restore their own tabs', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  await page.locator('#app-sidebar button[data-workspace-mode="general"]').click()
  await expect(tab(page, 'document:tab-a')).toHaveCount(0)
  await page.locator('.sidebar-nav-item[data-page="notes"]').click()
  await page.locator('#app-sidebar button[data-workspace-mode="research"]').click()
  await expect(tab(page, 'document:tab-a')).toHaveAttribute('aria-selected', 'true')
  await expect(tab(page, 'page:notes')).toHaveCount(0)
  await page.locator('#app-sidebar button[data-workspace-mode="general"]').click()
  await expect(tab(page, 'page:notes')).toHaveAttribute('aria-selected', 'true')
})

test('twelve document runtimes keep only the active PDF rendered and release on close', async ({ page, browserName }, testInfo) => {
  test.slow()
  const many = Array.from({ length: 12 }, (_, index) => ({ ...documents[0], id: `many-${index}`, filename: `Document ${index}.pdf` }))
  await mockBaseRoutes(page, { documents: many })
  await page.route('**/api/library/many-*/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await gotoApp(page)
  const client = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
  await client?.send('Performance.enable')
  const metrics = { before: await client?.send('Performance.getMetrics') }
  for (const doc of many) await open(page, doc.id)
  await expect(page.locator('.workspace-document-frame')).toHaveCount(12)
  const canvasCounts = () => page.evaluate(() => [...document.querySelectorAll('.workspace-document-frame')].map(frame => frame.contentDocument.querySelectorAll('.pdf-page-wrapper canvas').length))
  await expect.poll(async () => (await canvasCounts()).filter(Boolean).length).toBe(1)
  metrics.twelve = await client?.send('Performance.getMetrics')
  for (const doc of many.slice(0, -1)) await page.locator(`.workspace-tab[data-tab-id="document:${doc.id}"] .workspace-tab-close`).click()
  await expect(page.locator('.workspace-document-frame')).toHaveCount(1)
  metrics.closed = await client?.send('Performance.getMetrics')
  await testInfo.attach('runtime-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' })
})

test('active tab stays visible after tablet resize and global find shortcut enters the reader', async ({ page }) => {
  await page.setViewportSize({ width: 1591, height: 988 })
  await setup(page)
  await open(page, 'tab-a')
  await open(page, 'tab-b')
  await page.setViewportSize({ width: 800, height: 700 })
  await expect.poll(async () => {
    const strip = await page.locator('.workspace-tab-list').boundingBox()
    const current = await tab(page, 'document:tab-b').boundingBox()
    return current.x >= strip.x - 1 && current.x + current.width <= strip.x + strip.width + 1
  }).toBe(true)
  await tab(page, 'document:tab-b').focus()
  await page.keyboard.press('Control+f')
  await expect(reader(page, 'tab-b').locator('#document-search input')).toBeFocused()
})

test('find includes pages outside the rendered viewport', async ({ page }) => {
  const doc = { ...documents[0], id: 'search-long', total_pages: 3 }
  const lines = ['First page introduction', 'Second page discussion', 'Needle phrase on the final page']
  const streams = lines.map(line => `BT /F1 20 Tf 50 700 Td (${line}) Tj ET`)
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] >>',
    ...lines.map((_, index) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 6 0 R >> >> /Contents ${index + 7} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...streams.map(stream => `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`),
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n` })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/search-long/pdf', route => route.fulfill({ contentType: 'application/pdf', body: Buffer.from(pdf) }))
  await gotoApp(page)
  await open(page, doc.id)
  const frame = reader(page, doc.id)
  await frame.locator('#document-find').click()
  await frame.locator('#document-search input').fill('Needle phrase')
  await expect(frame.locator('#document-search output')).toHaveText('1 / 1')
  await expect(frame.locator('#page-input')).toHaveValue('3')
  await expect(frame.locator('.document-search-snippet')).toContainText('3:')
  await expect.poll(() => frame.locator('body').evaluate(() => CSS.highlights?.has('document-find'))).toBe(true)
})


test('pending reader save does not block opening or switching tabs; close waits for it', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  await reader(page, 'tab-a').locator('body').evaluate(() => {
    const runtime = window.__easypaperDocument
    const flush = runtime.flush.bind(runtime)
    const pending = new Promise(resolve => { window.releaseTabSave = resolve })
    runtime.flush = async () => { await flush(); await pending }
  })
  await open(page, 'tab-b')
  await tab(page, 'document:tab-a').click()
  await expect(tab(page, 'document:tab-a')).toHaveAttribute('aria-selected', 'true')
  await tab(page, 'document:tab-b').click()
  await expect(tab(page, 'document:tab-b')).toHaveAttribute('aria-selected', 'true')
  await page.locator('.workspace-tab[data-tab-id="document:tab-a"] .workspace-tab-close').click()
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(1)
  await expect(tab(page, 'document:tab-a')).toHaveCount(0)
  await tab(page, 'page:dashboard').click()
  await expect(tab(page, 'page:dashboard')).toHaveAttribute('aria-selected', 'true')
  await page.evaluate(() => document.querySelector('iframe[data-document-id="tab-a"]').contentWindow.releaseTabSave())
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(0)
})

test('pending PDF activation does not block subsequent tab navigation', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  await open(page, 'tab-b')
  await reader(page, 'tab-a').locator('body').evaluate(() => {
    const runtime = window.__easypaperDocument
    const setActive = runtime.setActive.bind(runtime)
    const pending = new Promise(resolve => { window.releaseTabResume = resolve })
    runtime.setActive = async next => {
      await setActive(next)
      if (next) await pending
    }
  })
  await tab(page, 'document:tab-a').click()
  await expect(tab(page, 'document:tab-a')).toHaveAttribute('aria-selected', 'true')
  await tab(page, 'document:tab-b').click()
  await expect(reader(page, 'tab-b').locator('body')).toHaveAttribute('data-workspace-inactive', 'false')
  await tab(page, 'document:tab-a').click()
  await reader(page, 'tab-a').locator('body').evaluate(() => window.releaseTabResume())
  await expect(reader(page, 'tab-a').locator('body')).toHaveAttribute('data-workspace-inactive', 'false')
  await expect(reader(page, 'tab-a').locator('.pdf-page-wrapper canvas')).toBeAttached()
  await expect(reader(page, 'tab-b').locator('body')).toHaveAttribute('data-workspace-inactive', 'true')
})

for (const pageName of ['dashboard', 'history']) {
  test(`pending ${pageName} load allows switching and closing`, async ({ page }) => {
    let release
    let started = false
    let finished = false
    const pending = new Promise(resolve => { release = resolve })
    await setup(page, async () => {
      await page.route('**/api/library/dashboard', async route => {
        started = true
        await pending
        await route.fulfill({ json: { stats: {}, recent_papers: [] } }).catch(() => {})
        finished = true
      })
    })
    await page.locator(`.sidebar-nav-item[data-page="${pageName}"]`).click()
    await expect(page.locator(`#page-${pageName}`)).toContainText('불러오는 중')
    await expect.poll(() => started).toBe(true)
    await expect(tab(page, `page:${pageName}`)).toHaveAttribute('aria-selected', 'true')
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await expect(tab(page, 'page:library')).toHaveAttribute('aria-selected', 'true')
    await tab(page, `page:${pageName}`).click()
    await page.locator(`.workspace-tab[data-tab-id="page:${pageName}"] .workspace-tab-close`).click()
    await expect(tab(page, `page:${pageName}`)).toHaveCount(0)
    await expect(tab(page, 'page:library')).toHaveAttribute('aria-selected', 'true')
    release()
    await expect.poll(() => finished).toBe(true)
    await expect(page.locator('#page-library')).toHaveClass(/active/)
    await expect(page).toHaveURL(/#library$/)
    await expect(tab(page, `page:${pageName}`)).toHaveCount(0)
  })
}

test('pending document load allows switching and closing', async ({ page }) => {
  await setup(page)
  let release
  let started = false
  const pending = new Promise(resolve => { release = resolve })
  await page.route('**/api/library/tab-a', async route => {
    started = true
    await pending
    await route.fulfill({ json: documents[0] }).catch(() => {})
  })
  await page.evaluate(() => { location.hash = '#viewer?id=tab-a' })
  await expect.poll(() => started).toBe(true)
  await tab(page, 'page:dashboard').click()
  await expect(tab(page, 'page:dashboard')).toHaveAttribute('aria-selected', 'true')
  await tab(page, 'document:tab-a').click()
  await page.locator('.workspace-tab[data-tab-id="document:tab-a"] .workspace-tab-close').click()
  await expect(tab(page, 'document:tab-a')).toHaveCount(0)
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(0)
  release()
  await expect(tab(page, 'page:library')).toHaveAttribute('aria-selected', 'true')
})


test('the Classic tab strip does not move up and down', async ({ page }) => {
  await setup(page)
  const strip = page.locator('.workspace-tab-strip').first()
  for (const scale of ['0.8', '1', '1.25']) {
    await page.evaluate(zoom => { document.documentElement.style.zoom = zoom }, scale)
    // Bringing a tab into view would move such a strip, and a scroll closes the menu that was just opened on the tab
    expect(await strip.evaluate(el => { el.scrollTop = 5; return el.scrollTop }), `UI scale ${scale}`).toBe(0)
  }
})


test('new tabs append and dragging supports both sides of a tab', async ({ page }) => {
  await setup(page)
  for (const name of ['chats', 'notes']) {
    await page.locator(`.sidebar-nav-item[data-page="${name}"]`).click()
    await expect(tab(page, `page:${name}`)).toHaveAttribute('aria-selected', 'true')
  }
  await tab(page, 'page:chats').click()
  await page.locator('.sidebar-nav-item[data-page="history"]').click()
  await expect(page.locator('.workspace-tab:last-child')).toHaveAttribute('data-tab-id', 'page:history')
  const source = page.locator('.workspace-tab[data-tab-id="page:chats"]')
  const target = page.locator('.workspace-tab[data-tab-id="page:history"]')
  const box = await target.boundingBox()
  await source.dragTo(target, { targetPosition: { x: box.width - 5, y: box.height / 2 } })
  await expect(page.locator('.workspace-tab:last-child')).toHaveAttribute('data-tab-id', 'page:chats')
  // The tabs slide to their new places; a drag that starts before they rest is dropped at the wrong spot
  await page.locator('.workspace-tab-list').evaluate(list => Promise.allSettled([...list.children].flatMap(item => item.getAnimations()).map(animation => animation.finished)))
  await source.dragTo(target, { targetPosition: { x: 5, y: box.height / 2 } })
  await expect(page.locator('.workspace-tab[data-tab-id="page:chats"] + .workspace-tab')).toHaveAttribute('data-tab-id', 'page:history')
  const order = await page.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))
  await expect(tab(page, 'page:history')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.dragging, .drop-before, .drop-after')).toHaveCount(0)
  await page.reload()
  await expect(tab(page, 'page:history')).toBeVisible()
  expect(await page.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))).toEqual(order)
})


test('tab dragging scrolls at the edge and cancellation preserves order', async ({ page }) => {
  await setup(page)
  for (const name of ['chats', 'notes', 'history', 'graph']) {
    await page.locator(`.sidebar-nav-item[data-page="${name}"]`).click()
    await expect(tab(page, `page:${name}`)).toHaveAttribute('aria-selected', 'true')
  }
  const list = page.locator('.workspace-tab-list')
  await list.evaluate(async element => {
    element.style.maxWidth = '280px'
    // Let the resize observer reveal the active tab before resetting the scroll.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    element.scrollLeft = 0
  })
  expect(await list.evaluate(element => element.scrollLeft)).toBe(0)
  const order = await list.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))
  const source = list.locator('.workspace-tab').first()
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  await source.dispatchEvent('dragstart', { dataTransfer })
  const box = await list.boundingBox()
  await list.dispatchEvent('dragover', { dataTransfer, clientX: box.x + box.width - 2 })
  await expect.poll(() => list.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
  await source.dispatchEvent('dragend', { dataTransfer })
  await expect(page.locator('.dragging, .drop-before, .drop-after')).toHaveCount(0)
  expect(await list.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))).toEqual(order)
  await dataTransfer.dispose()
})

for (const scale of [0.8, 1.25]) test(`tab drop animation preserves the starting position at UI scale ${scale}`, async ({ page }) => {
  await page.addInitScript(scale => localStorage.setItem('easypaper_ui_scale', String(scale)), scale)
  await setup(page)
  for (const name of ['chats', 'notes']) {
    await page.locator(`.sidebar-nav-item[data-page="${name}"]`).click()
    await expect(tab(page, `page:${name}`)).toHaveAttribute('aria-selected', 'true')
  }
  const offsets = await page.locator('.workspace-tab-list').evaluate(list => {
    const source = list.querySelector('[data-tab-id="page:chats"]')
    const target = list.querySelector('[data-tab-id="page:notes"]')
    const positions = new Map([...list.children].map(item => [item.dataset.tabId, item.getBoundingClientRect().left]))
    const dataTransfer = new DataTransfer()
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX: target.getBoundingClientRect().right - 3 }))
    for (const animation of list.getAnimations({ subtree: true })) { animation.pause(); animation.currentTime = 0 }
    return [...list.children].map(item => Math.abs(item.getBoundingClientRect().left - positions.get(item.dataset.tabId)))
  })
  expect(Math.max(...offsets)).toBeLessThan(1)
})

test('keyboard reorder keeps the focused tab visible in an overflowing tab bar', async ({ page }) => {
  await setup(page)
  for (const name of ['chats', 'notes', 'history', 'graph']) {
    await page.locator(`.sidebar-nav-item[data-page="${name}"]`).click()
    await expect(tab(page, `page:${name}`)).toHaveAttribute('aria-selected', 'true')
  }
  const list = page.locator('.workspace-tab-list')
  await list.evaluate(element => { element.style.maxWidth = '280px' })
  await tab(page, 'page:dashboard').click()
  await tab(page, 'page:dashboard').focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press('Alt+ArrowRight')
  const visible = await tab(page, 'page:dashboard').evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const list = element.closest('.workspace-tab-list').getBoundingClientRect()
    return bounds.left >= list.left && bounds.right <= list.right + 1
  })
  expect(visible).toBe(true)
})

test('a document removed during a drag is not left as a stale tab after drop', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  const source = page.locator('.workspace-tab[data-tab-id="document:tab-a"]')
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  await source.dispatchEvent('dragstart', { dataTransfer })
  await reader(page, 'tab-a').locator('body').evaluate(() => {
    window.parent.postMessage({ channel: 'easypaper-document', type: 'unavailable' }, location.origin)
  })
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveCount(0)
  const list = page.locator('.workspace-tab-list')
  const box = await list.boundingBox()
  await list.dispatchEvent('drop', { dataTransfer, clientX: box.x + 2 })
  await expect(source).toHaveCount(0)
  await expect(page.locator('.workspace-tab [aria-selected="true"]')).toHaveCount(1)
  await dataTransfer.dispose()
})


test('native drag survives background title updates and Escape cancels it', async ({ page }) => {
  await setup(page)
  await open(page, 'tab-a')
  const source = page.locator('.workspace-tab[data-tab-id="document:tab-a"]')
  const target = page.locator('.workspace-tab[data-tab-id="page:dashboard"]')
  const order = await page.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))
  await source.evaluate(element => { window.dragSourceForTest = element })
  const from = await source.boundingBox()
  const to = await target.boundingBox()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 10, to.y + to.height / 2, { steps: 10 })
  await page.mouse.move(to.x + 12, to.y + to.height / 2)
  await expect(source).toHaveClass(/dragging/)
  await reader(page, 'tab-a').locator('body').evaluate(() => {
    window.parent.postMessage({ channel: 'easypaper-document', type: 'title', payload: 'Updated during drag' }, location.origin)
  })
  await expect(page.locator('iframe[data-document-id="tab-a"]')).toHaveAttribute('title', 'Updated during drag')
  expect(await source.evaluate(element => element === window.dragSourceForTest)).toBe(true)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.dragging, .drop-before, .drop-after')).toHaveCount(0)
  expect(await page.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))).toEqual(order)
  await expect(source).toContainText('Updated during drag')
})

test('native drag reaches the right edge without snapping back to the active tab', async ({ page }) => {
  await setup(page)
  for (const name of ['chats', 'notes', 'history', 'graph']) {
    await page.locator(`.sidebar-nav-item[data-page="${name}"]`).click()
    await expect(tab(page, `page:${name}`)).toHaveAttribute('aria-selected', 'true')
  }
  const list = page.locator('.workspace-tab-list')
  await list.evaluate(element => { element.style.maxWidth = '280px' })
  await tab(page, 'page:dashboard').click()
  const source = page.locator('.workspace-tab[data-tab-id="page:library"]')
  const from = await source.boundingBox()
  const to = await list.boundingBox()
  await page.mouse.move(from.x + 15, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width - 3, to.y + to.height / 2, { steps: 10 })
  await page.mouse.move(to.x + to.width - 2, to.y + to.height / 2)
  await expect(source).toHaveClass(/dragging/)
  await expect.poll(() => list.evaluate(element => element.scrollWidth - element.clientWidth - element.scrollLeft)).toBeLessThan(2)
  // Scrolling changes the native hit target; WebKit needs another move to emit dragover.
  await page.mouse.move(to.x + to.width - 4, to.y + to.height / 2)
  await page.mouse.move(to.x + to.width - 3, to.y + to.height / 2)
  await expect(list.locator('.workspace-tab').last()).toHaveClass(/drop-after/)
  await page.mouse.up()
  await expect(list.locator('.workspace-tab').last()).toHaveAttribute('data-tab-id', 'page:library')
  expect(await list.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
  await expect(tab(page, 'page:dashboard')).toHaveAttribute('aria-selected', 'true')
  // Explicitly opening the current tab must reveal it again.
  await page.locator('.sidebar-nav-item[data-page="dashboard"]').click()
  await expect.poll(() => tab(page, 'page:dashboard').evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const list = element.closest('.workspace-tab-list').getBoundingClientRect()
    return bounds.left >= list.left && bounds.right <= list.right + 1
  })).toBe(true)
})

test('reduced motion disables drop animation and external drags do not reorder tabs', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await setup(page)
  await page.locator('.sidebar-nav-item[data-page="notes"]').click()
  await expect(tab(page, 'page:notes')).toHaveAttribute('aria-selected', 'true')
  const list = page.locator('.workspace-tab-list')
  const result = await list.evaluate(list => {
    const source = list.querySelector('[data-tab-id="page:dashboard"]')
    const dataTransfer = new DataTransfer()
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX: list.lastElementChild.getBoundingClientRect().right - 2 }))
    return { last: list.lastElementChild.dataset.tabId, animations: list.getAnimations({ subtree: true }).length }
  })
  expect(result).toEqual({ last: 'page:dashboard', animations: 0 })
  const order = await list.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))
  await list.evaluate(list => {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/x-easypaper-tab', 'page:dashboard')
    list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX: list.getBoundingClientRect().left + 2 }))
  })
  expect(await list.locator('.workspace-tab').evaluateAll(items => items.map(item => item.dataset.tabId))).toEqual(order)
})
