import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, aiPanelAnswer, askAiPanel, controlChatStream, gotoApp, mockBaseRoutes, openAiPanel, reloadToLibrary } from './helpers.js'

const paper = (id, title) => ({ id, filename: `${id}.pdf`, total_pages: 1, metadata: { title, primer_shown: true }, translated_pages: [] })
const COUNTS = { counts: { question: 212, brief: 24, summary: 6, code: 5, whiteboard: 0, memo: 31 } }
const answerMessage = page => page.locator('#ai-panel-messages .chat-message.assistant:not(.temp-typing)').last()
const sse = frames => frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')

/** The app with two papers. `answers` are the SSE frames of one answer each, `saved` the messages of a conversation
 * about the first paper; resolves to the requests that were sent. */
async function setup(page, { answers = [], saved = null } = {}) {
  const requests = []
  const conversation = { id: 'c1', kind: 'document', target: 'doc-A', title: 'Saved', last_message_at: '2026-12-01T00:00:00Z' }
  await mockBaseRoutes(page, { documents: [paper('doc-A', 'Document A'), paper('doc-B', 'LoRA <b>')] })
  await page.route('**/api/library/*/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/conversations**', route => route.fulfill({ json: route.request().url().includes('/c1')
    ? { conversation, messages: saved } : { conversations: saved ? [conversation] : [] } }))
  await page.route('**/api/memory', route => route.fulfill({ json: { ...COUNTS, notes: [], used: 0, limit: 2000 } }))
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

test('what the AI looks up is shown while it searches and stays with the answer', async ({ page }) => {
  await setup(page)
  await openAiPanel(page, 'doc-A')
  await controlChatStream(page)
  await askAiPanel(page, 'How does its loss differ from the code we made?')
  const push = (event, data) => page.evaluate(text => window.__pushChat(text), sse([[event, data]]))
  const typing = page.locator('#ai-panel-messages .temp-typing')

  await push('reading', { pages: [2] })
  await push('recalling', { words: '' })
  await expect(typing).toHaveText('기억에서 찾는 중…')
  await push('recalling', { words: 'a <b> & c' })
  await expect(typing).toHaveText('기억에서 찾는 중: a <b> & c')
  await push('recalling', { words: '손실 함수, loss function' })
  await push('reading', { pages: [4] })
  await expect(typing).toHaveText('기억에서 찾는 중: 손실 함수, loss function · p.4 읽는 중…')

  await push('answer', { delta: 'They differ' })
  await push('verification', { risks: [], memory: [{ id: 'doc-B', kind: 'paper', title: 'LoRA <b>', found: ['code', 'question'] }] })
  await push('done', {})
  await page.evaluate(() => window.__endChat())
  await expect(answerMessage(page)).toContainText('They differ')
  await expect(answerMessage(page)).toContainText('기억에서 찾아본 것: LoRA <b> (코드, 대화)')
})

test('a saved answer still shows what was looked up, and a title opens it', async ({ page }) => {
  const found = [
    { id: 'doc-B', kind: 'paper', title: 'LoRA <b>', found: ['brief', 'summary', 'code', 'memo', 'question'] },
    { id: 'board 1', kind: 'board', title: '손실 비교', found: ['whiteboard'] },
    { id: '', kind: 'other', title: 'Other chats', found: ['question'] },
  ]
  await setup(page, { saved: [
    { id: 1, role: 'user', content: 'What did we find?' },
    { id: 2, role: 'assistant', content: 'A lot.', verification: { risks: [], memory: found } },
    { id: 3, role: 'user', content: 'And in this paper?' },
    { id: 4, role: 'assistant', content: 'Nothing new.', verification: { risks: [] } },
  ] })
  await openAiPanel(page, 'doc-A')
  const [first, second] = [0, 1].map(index => page.locator('#ai-panel-messages .chat-message.assistant').nth(index))
  await expect(first).toContainText(
    '기억에서 찾아본 것: LoRA <b> (브리핑, 요약, 코드, 논문 메모, 대화), 손실 비교 (화이트보드), 그 밖의 대화')
  await expect(second).toContainText('Nothing new.')
  await expect(second).not.toContainText('기억에서')
  await expect(first.getByRole('link', { name: '손실 비교' })).toHaveAttribute('href', '#whiteboard?board=board%201')
  await expect(first.getByRole('link')).toHaveCount(2)
  await first.getByRole('link', { name: 'LoRA <b>' }).click()
  await expect(page.locator('.workspace-tab[data-tab-id="document:doc-B"]')).toBeVisible()
  await expect(page).toHaveURL(/#viewer\?id=doc-B$/)
})

test('a note can be undone right after the answer', async ({ page }) => {
  const answer = (text, noted) => [['answer', { delta: text }], ['verification', { risks: [] }], ['noted', noted], ['done', {}]]
  await setup(page, { answers: [
    answer('One.', { action: 'added', id: 4, text: 'Prefers <b>intuition</b> first' }),
    answer('Two.', { action: 'changed', id: 4, text: 'Prefers code', before: 'Prefers <b>intuition</b> first' }),
    answer('Three.', { action: 'dropped', id: 5, text: 'Studies RL', before: 'Studies RL', source: 'ai' }),
    answer('Four.', { action: 'full', text: 'Reads at night' }),
    [['answer', { delta: 'Five.' }], ['done', {}]],
  ] })
  const undone = []
  await page.route('**/api/memory/notes/4', route => {
    undone.push(route.request().method())
    return undone.length === 1 ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: { action: 'dropped' } })
  })
  await openAiPanel(page, 'doc-A')
  const line = page.locator('#ai-panel-messages').getByRole('status')
  const undo = line.getByRole('button', { name: '취소' })
  const ask = async answer => { await askAiPanel(page, 'Next?'); await expect(answerMessage(page)).toContainText(answer) }

  await ask('One.')
  await expect(line).toHaveText(/^기억함: Prefers <b>intuition<\/b> first\s*취소$/)
  await undo.click()
  await expect(page.locator('.toast', { hasText: /./ }).last()).toBeVisible()  // the server failed
  await undo.press('Enter')
  await expect(line).toHaveText('취소했습니다')
  await expect(line).toBeFocused()
  expect(undone).toEqual(['DELETE', 'DELETE'])

  await ask('Two.')
  await expect(line).toHaveText(/^기억을 고침: Prefers code\s*취소$/)
  await ask('Three.')
  await expect(line).toHaveText(/^기억에서 지움: Studies RL\s*취소$/)
  await ask('Four.')
  await expect(line).toHaveText('기억이 가득 차서 적지 못했습니다. 설정에서 정리해 주세요.')
  await ask('Five.')
  await expect(line).toHaveCount(0)
})

test('an answer that is stopped while its widget is made still shows its note', async ({ page }) => {
  await setup(page)
  await openAiPanel(page, 'doc-A')
  await controlChatStream(page)
  await askAiPanel(page, 'Draw it, and always draw first.')
  await page.evaluate(text => window.__pushChat(text), sse([
    ['answer', { delta: 'Here it is.' }], ['noted', { action: 'added', id: 4, text: 'Wants drawings first' }], ['a2ui_status', { state: 'building' }]]))
  await expect(aiPanelAnswer(page)).toContainText('Here it is.')
  await page.locator('#ai-panel-send').click()
  await expect(answerMessage(page)).toContainText('기억함: Wants drawings first')
})

test('notes in the settings', async ({ page }) => {
  await setup(page)
  const paperTitle = 'LoRA <b>: Low-Rank Adaptation of Large Language Models'
  let notes = [
    { id: 4, text: 'Prefers <b>intuition</b> first', source: 'ai', about: paperTitle, updated_at: '2026-12-28T12:00:00+00:00' },
    { id: 3, text: 'Has no time', source: 'ai', about: '', updated_at: '2026-12-27T12:00:00+00:00' },
    { id: 1, text: 'Studies RL', source: 'user', about: '', updated_at: '2026-12-20T12:00:00+00:00' },
  ]
  const sent = []
  await page.route('**/api/memory', route => route.fulfill({ json: {
    ...COUNTS, notes, used: 1200 + notes.length, limit: 2000 } }))
  await page.route('**/api/memory/notes**', route => {
    const request = route.request()
    const id = Number(request.url().split('/').at(-1))
    const body = request.postDataJSON()
    sent.push([request.method(), id || null, body])
    if (body?.text === 'Too much') return route.fulfill({ status: 409, json: { detail: { code: 'memory_full', fallback: 'Full.' } } })
    if (request.method() === 'DELETE') notes = notes.filter(note => note.id !== id)
    else if (request.method() === 'PATCH') notes = notes.map(note => note.id === id ? { ...note, text: body.text } : note)
    else notes = [{ id: 9, text: body.text, source: 'user', about: '', updated_at: '2026-12-29T12:00:00+00:00' }, ...notes]
    return route.fulfill({ json: {} })
  })
  await openMemorySettings(page)
  const rows = page.locator('#memory-notes > li')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('Prefers <b>intuition</b> first')
  await expect(rows.nth(0)).toContainText(`AI · ${paperTitle} · 2026. 12. 28.`)
  await expect(rows.nth(1)).toContainText('AI · 2026. 12. 27.')
  await expect(rows.nth(2)).toContainText('직접 적음 · 2026. 12. 20.')
  await expect(page.locator('#memory-used')).toHaveText('1,203 / 2,000자')

  // Editing: Escape leaves the note as it is, Enter saves, and the focus stays with the note.
  const edit = row => row.getByRole('button', { name: '수정' })
  await edit(rows.nth(0)).click()
  const editor = rows.nth(0).getByRole('textbox')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue('Prefers <b>intuition</b> first')
  await expect(editor).toHaveAttribute('maxlength', '200')
  await editor.fill('Nothing')
  await editor.press('Escape')
  await expect(rows.nth(0)).toContainText('Prefers <b>intuition</b> first')
  await expect(edit(rows.nth(0))).toBeFocused()
  await edit(rows.nth(0)).click()
  await editor.fill('Too much')
  await editor.press('Enter')
  await expect(page.locator('#memory-note-error')).toHaveText('기억이 가득 찼습니다. 하나를 줄이거나 지워 주세요.')
  await expect(editor).toHaveValue('Too much')
  await editor.fill('  Prefers code ')
  await rows.nth(0).getByRole('button', { name: '저장' }).click()
  await expect(rows.nth(0)).toContainText('Prefers code')
  await expect(page.locator('#memory-note-error')).toHaveText('')
  await expect(edit(rows.nth(0))).toBeFocused()

  // Deleting asks first.
  const remove = row => row.getByRole('button', { name: '삭제' })
  const question = page.locator('.custom-confirm-modal')
  await remove(rows.nth(1)).click()
  await expect(question).toContainText('Has no time')
  await question.getByRole('button', { name: '취소' }).click()
  await expect(question).toHaveCount(0)
  await expect(rows).toHaveCount(3)
  await remove(rows.nth(1)).click()
  await question.getByRole('button', { name: '삭제' }).click()
  await expect(rows).toHaveCount(2)
  await expect(page.locator('#memory-used')).toHaveText('1,202 / 2,000자')

  // Writing one: an empty line is not sent.
  const added = page.getByPlaceholder('새로 적기')
  await expect(added).toBeFocused()
  await expect(added).toHaveAttribute('maxlength', '200')
  await added.fill('   ')
  await added.press('Enter')
  await added.fill('Reads at night')
  await page.locator('#tab-memory').getByRole('button', { name: '추가' }).click()
  await expect(rows.nth(0)).toContainText('Reads at night')
  await expect(added).toHaveValue('')
  await added.fill('Too much')
  await added.press('Enter')
  await expect(page.locator('#memory-note-error')).toHaveText('기억이 가득 찼습니다. 하나를 줄이거나 지워 주세요.')
  await expect(added).toHaveValue('Too much')
  expect(sent).toEqual([
    ['PATCH', 4, { text: 'Too much' }], ['PATCH', 4, { text: 'Prefers code' }], ['DELETE', 3, null],
    ['POST', null, { text: 'Reads at night', source: 'user' }], ['POST', null, { text: 'Too much', source: 'user' }],
  ])
})
