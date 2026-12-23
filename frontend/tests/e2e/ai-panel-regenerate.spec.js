// Answering a question again, stopping, and answers that never finish.
import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

const doc = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A', primer_shown: true }, translated_pages: [] }
const conversation = { id: 'conv-a', kind: 'library', target: 'research', title: 'Q1', legacy: 0, created_at: '2026-12-01T00:00:00Z', last_message_at: '2026-12-01T00:00:00Z' }
const history = [
  { id: 11, role: 'user', content: 'Q1' }, { id: 12, role: 'assistant', content: 'A1' },
  { id: 13, role: 'user', content: 'Q2' }, { id: 14, role: 'assistant', content: 'A2' },
]
const sse = frames => frames.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
const answer = text => sse([['answer', { delta: text }], ['done', {}]])
const messages = page => page.locator('#ai-panel-messages .chat-message')
const input = page => page.locator('#ai-panel-input')

/** The panel on the library page, or on the open paper with `inPaper`. */
async function openPanel(page, { saved = null, replies = [], inPaper = false } = {}) {
  const shown = inPaper ? { ...conversation, kind: 'document', target: 'doc-A' } : conversation
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-A/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/conversations**', route => route.fulfill({
    json: route.request().url().includes('/messages') ? { conversation: shown, messages: saved } : { conversations: saved ? [shown] : [] },
  }))
  const bodies = []
  await page.route(/\/api\/chat\/(page\/)?stream$/, route => {
    bodies.push(route.request().postDataJSON())
    const reply = replies.shift()
    if (reply) return route.fulfill({ contentType: 'text/event-stream', body: reply })
  })
  await gotoApp(page)
  await page.evaluate(hash => { location.hash = hash }, inPaper ? '#viewer?id=doc-A' : '#library')
  if (inPaper) await expect(page.frameLocator('iframe[data-document-id="doc-A"]').locator('#document-find')).toBeVisible({ timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('.ai-panel-target')).toHaveText(inPaper ? 'Document A' : '논문 라이브러리', { timeout: 20000 })
  await expect(messages(page)).toHaveCount(saved?.length || 0)
  return bodies
}

async function ask(page, text) {
  await input(page).fill(text)
  await input(page).press('Enter')
}
const regenerate = (page, index) => messages(page).nth(index).getByRole('button', { name: '다시 생성' }).click()

test('regenerating names the saved question, so the server replaces its answer', async ({ page }) => {
  const bodies = await openPanel(page, { saved: history, replies: [answer('Better')] })
  await regenerate(page, 3)
  await expect(messages(page).last()).toContainText('Better')
  expect(bodies[0]).toMatchObject({ conversation_id: 'conv-a', regenerate_message_id: 13 })
  expect(bodies[0].messages.map(message => message.content)).toEqual(['Q1', 'A1', 'Q2'])
})

test('regenerating a quoted question sends its passage and page again', async ({ page }) => {
  const saved = [
    { id: 1, role: 'user', content: '[인용된 본문 내용 (Page 1, chars 0-12)]:\n"Attention is"\n\n[질문]:\nWhy?' },
    { id: 2, role: 'assistant', content: 'Because.' },
  ]
  const bodies = await openPanel(page, { saved, replies: [answer('Better')], inPaper: true })
  await regenerate(page, 1)
  await expect(messages(page).last()).toContainText('Better')
  expect(bodies[0]).toMatchObject({ regenerate_message_id: 1, selected_text: 'Attention is', current_page: 1 })
})

test('regenerating an earlier answer asks before dropping the later messages', async ({ page }) => {
  const bodies = await openPanel(page, { saved: history, replies: [answer('Better')] })
  await regenerate(page, 1)
  await page.locator('.custom-confirm-modal .cancel-btn').click()
  await expect(page.locator('.custom-confirm-modal')).toHaveCount(0)
  await expect(messages(page)).toHaveCount(4)
  expect(bodies).toHaveLength(0)

  await regenerate(page, 1)
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(messages(page)).toHaveCount(2)
  await expect(messages(page).last()).toContainText('Better')
  expect(bodies[0].regenerate_message_id).toBe(11)
})

test('a failed regeneration brings the previous conversation back', async ({ page }) => {
  await openPanel(page, { saved: history, replies: [sse([['error', { code: 'generation_failed', message: 'odd' }], ['done', { failed: true }]])] })
  await regenerate(page, 3)
  await expect(page.locator('#ai-panel-messages .chat-error-card')).toBeVisible()
  await expect(messages(page).nth(3)).toContainText('A2')
})

test('retrying a failed question does not save it twice', async ({ page }) => {
  const created = { id: 'c1', kind: 'library', target: 'research', title: 'Why?' }
  const bodies = await openPanel(page, { replies: [
    sse([['conversation', created], ['question', { message_id: 21 }], ['error', { code: 'timeout' }], ['done', { failed: true }]]), answer('Fine'),
  ] })
  await ask(page, 'Why?')
  await page.locator('#ai-panel-messages .chat-retry-message-btn').first().click()
  await expect(messages(page).last()).toContainText('Fine')
  expect(bodies[1]).toMatchObject({ conversation_id: 'c1', regenerate_message_id: 21 })
})

test('stopping before the answer starts gives the question back', async ({ page }) => {
  const bodies = await openPanel(page)
  await ask(page, 'A long and careful question')
  await expect.poll(() => bodies.length).toBe(1)
  await page.locator('#ai-panel-send').click()
  await expect(input(page)).toHaveValue('A long and careful question')
  await expect(messages(page)).toHaveCount(0)
})

test('stopping a regeneration keeps the previous conversation', async ({ page }) => {
  const bodies = await openPanel(page, { saved: history })
  await regenerate(page, 3)
  await expect.poll(() => bodies.length).toBe(1)
  await page.locator('#ai-panel-send').click()
  await expect(messages(page)).toHaveCount(4)
  await expect(messages(page).last()).toContainText('A2')
  await expect(input(page)).toHaveValue('')
})

test('an answer cut off by a lost connection says so', async ({ page }) => {
  await openPanel(page, { replies: [sse([['answer', { delta: 'Half an ans' }]])] })
  await ask(page, 'Why?')
  await expect(page.locator('#ai-panel-messages .chat-error-card')).toHaveAttribute('data-error-code', 'network')
  await expect(messages(page).nth(1)).toContainText('Half an ans')
})

test('an empty answer is an error that can be retried', async ({ page }) => {
  await openPanel(page, { replies: [sse([['done', {}]]), answer('Fine')] })
  await ask(page, 'Why?')
  await expect(page.locator('#ai-panel-messages .chat-error-card')).toBeVisible()
  await page.locator('#ai-panel-messages .chat-retry-message-btn').first().click()
  await expect(messages(page).last()).toContainText('Fine')
})

test('scrolling up while an answer streams is respected', async ({ page }) => {
  const long = Array.from({ length: 30 }, (_, index) => ({ id: index + 1, role: index % 2 ? 'assistant' : 'user', content: `Message ${index}\n\n`.repeat(6) }))
  await openPanel(page, { saved: long })
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = async (url, init) => {
      if (!String(url).includes('/api/chat/page/stream')) return original(url, init)
      const body = new ReadableStream({ start(controller) { window.__stream = controller } })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
  })
  const push = text => page.evaluate(chunk => window.__stream.enqueue(new TextEncoder().encode(chunk)), text)
  const list = page.locator('#ai-panel-messages')
  const gap = () => list.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)
  await ask(page, 'Next?')
  await push(sse([['answer', { delta: 'First line\n\n' }]]))
  await expect(list).toContainText('First line')
  // At the bottom the answer is followed, also when a growing composer takes room from the list.
  await input(page).fill('My next question\n\n\n\n')
  await expect.poll(gap).toBeLessThan(5)

  await list.evaluate(node => node.scrollTo({ top: 100, behavior: 'instant' }))
  await push(sse([['answer', { delta: 'Second line\n\n' }]]))
  await expect(list).toContainText('Second line')
  expect(await list.evaluate(node => node.scrollTop)).toBe(100)
  await push(sse([['done', {}]]))
  await expect(page.locator('#ai-panel-messages [data-pending]')).toHaveCount(0)
  expect(await list.evaluate(node => node.scrollTop)).toBe(100)
})
