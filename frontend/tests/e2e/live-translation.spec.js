import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

async function openPaper(page, mode) {
  await mockBaseRoutes(page, { documents: [{
    id: 'doc-live', filename: 'Live.pdf', total_pages: 1, metadata: { title: 'Live translation' }, translated_pages: [],
  }] })
  await page.route('**/api/library/doc-live/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  // A page translation that the test writes piece by piece.
  await page.addInitScript(() => {
    const realFetch = window.fetch
    window.fetch = (url, options) => {
      if (!String(url).includes('/api/translate/doc-live/1')) return realFetch(url, options)
      const body = new ReadableStream({
        start(controller) {
          window.top.sendTranslation = event => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
        },
      })
      return Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await gotoApp(page)
  await page.evaluate(mode => {
    localStorage.setItem('easypaper_translation_mode', mode)
    location.hash = '#viewer?id=doc-live'
  }, mode)
  return activeReader(page).locator('#trans-content-1')
}

test('a page translation is shown while it is written', async ({ page }) => {
  const content = await openPaper(page, 'pane')
  const send = event => page.evaluate(event => window.sendTranslation(event), event)
  await content.locator('.translate-page-btn').click()
  await expect(content).toContainText('번역 중')

  await send({ content: '[S0] 강은 산에서 [S', done: false })
  await expect(content.locator('.trans-text')).toHaveText('강은 산에서')   // no half-written sentence tag
  await expect(content.locator('.trans-text')).toHaveAttribute('aria-busy', 'true')
  await expect(content).toContainText('번역 중')
  await send({ content: '1] 바다로 흐른다.', done: false })
  await expect(content.locator('.trans-text')).toHaveText('강은 산에서 바다로 흐른다.')

  // The model writes its answer anew: the text so far is void.
  await send({ content: '[S0] 물은 [S1] 아래로 흐른다.', done: false, restart: true })
  await expect(content.locator('.trans-text')).toHaveText('물은 아래로 흐른다.')

  await send({ content: '', done: true, sentences: [{ src: 'Rivers', tgt: '물은' }, { src: 'flow', tgt: '아래로 흐른다.' }] })
  await expect(content).not.toContainText('번역 중')
  await expect(content.locator('.trans-text')).toHaveCount(1)
  await expect(content.locator('.trans-text')).toHaveText('물은 아래로 흐른다.')
  await expect(content.locator('.trans-text')).not.toHaveAttribute('aria-busy')
  await expect(content.locator('.trans-text')).toHaveAttribute('data-segmented', 'true')   // linked to the source again
})

test('selected text stays selected while more of the translation arrives', async ({ page }) => {
  const content = await openPaper(page, 'pane')
  const send = event => page.evaluate(event => window.sendTranslation(event), event)
  await content.locator('.translate-page-btn').click()
  await expect(content).toContainText('번역 중')
  await send({ content: '[S0] 강은 산에서 ', done: false })
  const text = content.locator('.trans-text')
  await expect(text).toHaveText('강은 산에서')
  const selected = await text.evaluate(node => { getSelection().selectAllChildren(node); return getSelection().toString().trim() })
  expect(selected).toBe('강은 산에서')
  await send({ content: '바다로 흐른다.', done: false })
  await page.waitForTimeout(400)
  expect(await text.evaluate(() => getSelection().toString().trim())).toBe('강은 산에서')
  await text.evaluate(() => getSelection().removeAllRanges())
  await send({ content: ' 끝.', done: false })
  await expect(text).toHaveText('강은 산에서 바다로 흐른다. 끝.')
})

test('text of a failed page translation does not stay', async ({ page }) => {
  const content = await openPaper(page, 'pane')
  await content.locator('.translate-page-btn').click()
  await expect(content).toContainText('번역 중')
  await page.evaluate(() => window.sendTranslation({ content: '[S0] 불완전한 번역', done: false }))
  await expect(content).toContainText('불완전한 번역')
  await page.evaluate(() => window.sendTranslation({ error: { code: 'generation_failed' }, done: true }))
  await expect(content.getByRole('alert')).toBeVisible()
  await expect(content).not.toContainText('불완전한 번역')
})

test('the page a whole-document job is writing is shown, and put back when the job stops', async ({ page }) => {
  let job = null
  const options = { target_lang: 'ko', source_lang: 'en', style: 'academic', ignore_math: false, ignore_table: true, ignore_refs: false }
  const running = { status: 'running', task_status: 'running', total_pages: 1, target_pages: [1], completed_pages: [], failed_pages: [], options }
  await page.addInitScript(() => localStorage.setItem('easypaper_target_language', 'ko'))
  const content = await openPaper(page, 'auto')
  await page.route('**/api/jobs/doc-live/status', route => job
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(job) }) : route.fulfill({ status: 404, body: '{}' }))
  await page.route('**/api/jobs/doc-live/page/1**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ page_num: 1, translation: '완성된 번역.', sentences: [] }) }))

  // Without a page being written the status is asked for every 5 s, as long as an assertion waits by default.
  job = { ...running, live_page: { page_num: 1, text: '[S0] 쓰는 ' } }
  await expect(content.locator('.trans-text')).toHaveText('쓰는', { timeout: 10_000 })
  job = { ...running, live_page: { page_num: 1, text: '[S0] 쓰는 중인 번역 [S1' } }
  await expect(content.locator('.trans-text')).toHaveText('쓰는 중인 번역', { timeout: 4000 })   // sooner than the usual 5 s
  job = { ...running, task_status: 'retry_wait' }
  await expect(content.locator('.trans-page-placeholder')).toBeVisible()
  await expect(content).not.toContainText('쓰는 중인')

  // Text in another language or style than the reader chose since is not shown.
  job = { ...running, options: { ...options, target_lang: 'ja' }, live_page: { page_num: 1, text: '[S0] 川は' } }
  await page.waitForResponse(response => response.url().includes('/jobs/doc-live/status'))
  await page.waitForResponse(response => response.url().includes('/jobs/doc-live/status'))
  await expect(content).not.toContainText('川は')

  job = { ...running, status: 'completed', task_status: 'succeeded', completed_pages: [1] }
  await expect(content.locator('.trans-text')).toHaveText('완성된 번역.', { timeout: 10_000 })
  await expect(content).not.toContainText('번역 중')
})
