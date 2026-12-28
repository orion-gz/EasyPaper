import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, aiPanelAnswer, askAiPanel, gotoApp, mockBaseRoutes, openAiPanel, reloadToLibrary } from './helpers.js'

const paper = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A', primer_shown: true }, translated_pages: [] }
const sse = frames => frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')

/** The app with one paper. `answers` are the SSE frames of one answer each; resolves to the requests that were sent. */
async function setup(page, { answers = [] } = {}) {
  const requests = []
  await mockBaseRoutes(page, { documents: [paper] })
  await page.route('**/api/library/doc-A/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [] } }))
  await page.route('**/api/memory', route => route.fulfill({ json: {
    counts: { question: 212, brief: 24, summary: 6, code: 5, whiteboard: 0, memo: 31 } } }))
  await page.route('**/api/chat/stream', route => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ contentType: 'text/event-stream', body: sse(answers[requests.length - 1]) })
  })
  await gotoApp(page)
  return requests
}

async function openMemorySettings(page) {
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-general' } })))
  await page.locator('#settings-nav-memory').click()
}

test('turning memory off in the settings', async ({ page }) => {
  const requests = await setup(page, { answers: [[['answer', { delta: 'Without memory.' }], ['done', { answer_message_id: 2 }]]] })
  await openMemorySettings(page)
  const toggle = page.locator('#setting-chat-memory')
  await expect(toggle).toBeChecked()
  await expect(page.locator('#memory-counts')).toHaveText(
    '질문과 답변 212개, 브리핑 24개, 요약 6개, 코드 5개, 화이트보드 0개, 논문 메모 31개')
  await page.locator('#tab-memory .toggle-switch').click()
  await expect(toggle).not.toBeChecked()

  await reloadToLibrary(page)
  await openMemorySettings(page)
  await expect(toggle).not.toBeChecked()
  await page.locator('#close-settings-btn').click()
  await openAiPanel(page, 'doc-A')
  await askAiPanel(page, 'What did we find?')
  await expect(aiPanelAnswer(page)).toContainText('Without memory.')
  expect(requests.map(request => request.use_memory)).toEqual([false])
})
