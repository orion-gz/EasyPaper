import { test, expect } from '@playwright/test'
import { controlChatStream, mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_B } from './helpers.js'

const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A', primer_shown: true }, translated_pages: [] }
const docB = { id: 'doc-B', filename: 'DocB.pdf', total_pages: 1, metadata: { title: 'Document B', primer_shown: true }, translated_pages: [] }
const convA = { id: 'conv-a', kind: 'document', target: 'doc-A', target_label: 'Document A', title: 'Question about A', legacy: 0, created_at: '2026-12-01T00:00:00Z', last_message_at: '2026-12-01T00:00:00Z' }
const convB = { id: 'conv-b', kind: 'document', target: 'doc-B', target_label: 'Document B', title: 'Question about B', legacy: 0, created_at: '2026-12-02T00:00:00Z', last_message_at: '2026-12-02T00:00:00Z' }

const reader = (page, id) => page.frameLocator(`iframe[data-document-id="${id}"]`)
const panel = page => page.locator('#ai-panel')

async function setupPanel(page, { conversations = [], documents = [docA, docB] } = {}) {
  await mockBaseRoutes(page, { documents })
  await page.route('**/api/library/doc-A/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/doc-B/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_B }))
  const state = { conversations: [...conversations], deleted: [], listed: [] }
  await page.route('**/api/conversations**', route => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    const one = url.pathname.match(/^\/api\/conversations\/([^/]+)(\/messages)?$/)
    if (one && method === 'DELETE') {
      state.deleted.push(one[1])
      state.conversations = state.conversations.filter(c => c.id !== one[1])
      return route.fulfill({ json: { status: 'deleted' } })
    }
    if (one) {
      const conversation = state.conversations.find(c => c.id === one[1])
      if (!conversation) return route.fulfill({ status: 404, json: { detail: { code: 'conversation_not_found' } } })
      return route.fulfill({ json: { conversation: { ...conversation, readonly: Boolean(state.readonly) }, messages: conversation.messages || [] } })
    }
    const target = url.searchParams.get('target')
    state.listed.push(url.search)
    return route.fulfill({ json: { conversations: state.conversations.filter(c => !target || c.target === target) } })
  })
  await gotoApp(page)
  return state
}

async function openDoc(page, id) {
  await page.evaluate(docId => { location.hash = `#viewer?id=${docId}` }, id)
  await expect(reader(page, id).locator('#document-find')).toBeVisible({ timeout: 20000 })
}

async function dragTabToSplitSide(page, tabId, side) {
  const from = await page.locator(`.workspace-tab[data-tab-id="${tabId}"]`).boundingBox()
  const to = await page.locator('#workspace-tab-panel').boundingBox()
  const targetX = side === 'left' ? to.x + to.width * 0.25 : to.x + to.width * 0.75
  const targetY = to.y + to.height * 0.45
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetX, targetY, { steps: 12 })
  await page.mouse.move(targetX + 2, targetY)
  await expect(page.locator(`.workspace-split-drop-zone[data-drop-side="${side}"]`)).toHaveClass(/active/)
  await page.mouse.up()
}

test('topbar button and Cmd+J toggle the panel, also from inside a document', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  const toggle = page.locator('.workspace-topnav-actions > #ai-panel-toggle')
  await expect(toggle).toBeVisible()
  // The back/forward buttons sit at the left end of the top bar, not beside it.
  await expect(page.locator('.workspace-topnav > :first-child')).toHaveId('workspace-history-nav')
  await expect(page.locator('.workspace-topnav-actions #workspace-history-nav')).toHaveCount(0)
  await expect(panel(page)).toBeHidden()
  await toggle.click()
  await expect(panel(page)).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.ai-panel-target')).toHaveText('Document A')

  // Wide screens push the document instead of covering it.
  const panelBox = await panel(page).boundingBox()
  const frameBox = await page.locator('iframe[data-document-id="doc-A"]').boundingBox()
  expect(frameBox.x + frameBox.width).toBeLessThanOrEqual(panelBox.x + 1)

  await reader(page, 'doc-A').locator('#document-find').click()
  await page.keyboard.press('ControlOrMeta+j')
  await expect(panel(page)).toBeHidden()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await page.locator('#workspace-page-title, .workspace-tab-groups').first().click()
  await page.keyboard.press('ControlOrMeta+j')
  await expect(panel(page)).toBeVisible()
})

test('narrow screens overlay the panel', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  const before = await page.locator('iframe[data-document-id="doc-A"]').boundingBox()
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page)).toBeVisible()
  const after = await page.locator('iframe[data-document-id="doc-A"]').boundingBox()
  expect(after.width).toBe(before.width)
})

test('the send button stays inside the composer at the narrowest panel width', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => localStorage.setItem('easypaper_ai_panel_width', '320'))
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel-skill-a2ui')).toBeVisible()
  await expect(page.locator('#ai-panel-provider .picker-label')).not.toBeEmpty()
  const composer = await page.locator('#ai-panel .chat-input-box').boundingBox()
  const send = await page.locator('#ai-panel-send').boundingBox()
  expect(send.x + send.width).toBeLessThanOrEqual(composer.x + composer.width)
})

test('panel follows the focused split pane', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1600, height: 900 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  await openDoc(page, 'doc-B')
  await page.locator('.workspace-tab[data-tab-id="document:doc-A"] [role="tab"]').click()
  await dragTabToSplitSide(page, 'document:doc-B', 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await page.locator('#ai-panel-toggle').click()
  await reader(page, 'doc-B').locator('#document-find').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document B')
  await reader(page, 'doc-A').locator('#document-find').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document A')
})

test('list shows this target by default and deletes a conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await setupPanel(page, { conversations: [convA, convB] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-list-toggle').click()
  const rows = page.locator('#ai-panel-list .ai-panel-list-row')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Question about A')
  await page.locator('#ai-panel-list [data-list-scope="all"]').click()
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'Question about B' })).toContainText('Document B')
  await rows.filter({ hasText: 'Question about A' }).locator('.ai-panel-list-delete').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(rows).toHaveCount(1)
  expect(state.deleted).toEqual(['conv-a'])
})

test('a conversation title with HTML stays inert in the delete confirm', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const evil = { ...convA, title: '<img src=x onerror="window.__xss=1"> title' }
  await setupPanel(page, { conversations: [evil] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-list-toggle').click()
  await page.locator('#ai-panel-list .ai-panel-list-delete').first().click()
  const modal = page.locator('.custom-confirm-modal')
  await expect(modal).toContainText('<img src=x')
  await expect(modal.locator('img')).toHaveCount(0)
  expect(await page.evaluate(() => window.__xss)).toBeUndefined()
})

test('logging out closes the panel and forgets the account\'s conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => localStorage.setItem('easypaper_ai_panel_last', JSON.stringify({ 'document:doc-A': 'conv-a' })))
  const secret = { ...convA, messages: [{ id: 1, role: 'user', content: 'private question of user A' }] }
  await setupPanel(page, { conversations: [secret] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel-messages')).toContainText('private question of user A')
  await page.locator('#sidebar-logout-btn').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(page.locator('#login-screen')).toHaveClass(/active/)
  await expect(panel(page)).toBeHidden()
  await expect(page.locator('#ai-panel-messages')).not.toContainText('private question of user A')
})

const sse = frames => frames.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
const answerFrames = (text, extra = []) => [
  ['context', { mode: 'viewer', page_num: 1 }],
  ['answer', { delta: text }],
  ...extra,
  ['done', { suggested_questions: [] }],
]
const assistant = page => page.locator('#ai-panel-messages .chat-message.assistant:not(.temp-typing)')

async function ask(page, text) {
  await page.locator('#ai-panel-input').fill(text)
  await page.locator('#ai-panel-input').press('Enter')
}

async function mockPageStream(page, { answer = 'Page answer', extra = [] } = {}) {
  const bodies = []
  await page.route('**/api/chat/page/stream', route => {
    const body = JSON.parse(route.request().postData())
    bodies.push(body)
    const question = body.messages[body.messages.length - 1].content
    return route.fulfill({ contentType: 'text/event-stream', body: sse([
      ['conversation', { id: 'page-1', kind: body.kind, target: body.mode, title: question }],
      ...extra,
      ['answer', { delta: answer }],
      ['done', {}],
    ]) })
  })
  return bodies
}

test('the dashboard is a page target and [+] starts a conversation there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page, { conversations: [convA, convB] })
  const bodies = await mockPageStream(page)
  await page.evaluate(() => { location.hash = '#dashboard' })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('연구 홈')
  await expect(page.locator('#ai-panel-new')).toBeVisible()
  await page.locator('#ai-panel-new').click()
  await ask(page, '무엇을 이어 읽을까?')
  await expect(assistant(page)).toHaveText(/Page answer/)
  await expect(page.locator('.ai-panel-conv-title')).toHaveText('무엇을 이어 읽을까?')
  expect(bodies[0]).toMatchObject({ kind: 'dashboard', mode: 'research', new_conversation: true })
  await page.locator('#ai-panel-list-toggle').click()
  await page.locator('[data-list-scope="all"]').click()
  await page.locator('#ai-panel-list .ai-panel-list-row', { hasText: 'Question about B' }).locator('.ai-panel-list-open').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document B')
})

test('page answers: links open outside the app and local-only exclusions are announced', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await mockPageStream(page, { answer: 'See [the paper](https://doi.org/10.1/x).', extra: [['excluded', { count: 2 }]] })
  await page.route('https://doi.org/**', route => route.fulfill({ body: 'ok' }))
  await page.evaluate(() => { location.hash = '#library' })
  await page.locator('#ai-panel-toggle').click()
  await ask(page, 'Which first?')
  await expect(page.locator('#toast')).toContainText('로컬 전용 항목 2개')
  const link = assistant(page).locator('a[href^="https://doi.org"]')
  await expect(link).toBeVisible()
  const url = page.url()
  const popup = page.waitForEvent('popup')
  await link.click()
  expect((await popup).url()).toContain('doi.org')
  expect(page.url()).toBe(url)
})

test('library selection goes out with a library question', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  const bodies = await mockPageStream(page)
  await page.evaluate(() => { location.hash = '#library' })
  await page.locator('.doc-card-check-btn[data-id="doc-A"]').click()
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('.ai-panel-scope')).toHaveText('선택한 1편')
  await ask(page, 'Which first?')
  await expect(assistant(page)).toHaveText(/Page answer/)
  expect(bodies[0].selected_doc_ids).toEqual(['doc-A'])
  expect(bodies[0].visible_doc_ids).toContain('doc-B')
})

test('library search narrows the on-screen scope chip', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await page.route('**/api/library/search**', route => route.fulfill({ json: { documents: [docB] } }))
  await page.evaluate(() => { location.hash = '#library' })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('.ai-panel-scope')).toHaveText('화면의 2편')
  await page.locator('#library-search-input').fill('Document B')
  await expect(page.locator('.ai-panel-scope')).toHaveText('화면의 1편')
})

test('notes and history send their screen state', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  const bodies = await mockPageStream(page)
  await page.evaluate(() => { location.hash = '#notes' })
  await page.locator('#ai-panel-toggle').click()
  await page.locator('.notes-paper-row[data-doc-id="doc-A"]').click()
  await expect(page.locator('.ai-panel-scope')).toHaveText('선택한 1편')
  await ask(page, 'What did I note?')
  await expect(assistant(page)).toHaveText(/Page answer/)
  expect(bodies[0]).toMatchObject({ kind: 'notes', selected_doc_ids: ['doc-A'] })
  await page.evaluate(() => { location.hash = '#history' })
  await page.locator('[data-period="7"]').click()
  await expect(page.locator('.ai-panel-scope')).toHaveText('최근 7일')
  await page.locator('#ai-panel-new').click()
  await ask(page, 'What did I read?')
  await expect.poll(() => bodies.length).toBe(2)
  expect(bodies[1]).toMatchObject({ kind: 'history', period_days: 7 })
})

test('no target hides [+]', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await page.route('**/api/whiteboards', route => route.fulfill({ json: { whiteboards: [] } }))
  await page.evaluate(() => { location.hash = '#whiteboard' })
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-no-target')).toBeVisible()
  await expect(page.locator('#ai-panel-new')).toBeHidden()
})

test('first question creates a conversation, second reuses it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await setupPanel(page)
  const bodies = []
  await page.route('**/api/chat/stream', route => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    if (body.new_conversation) {
      const created = { id: 'c1', kind: 'document', target: 'doc-A', target_label: 'Document A', title: 'Q1', legacy: 0, created_at: '2026-12-09T00:00:00Z' }
      state.conversations.push(created)
      return route.fulfill({ contentType: 'text/event-stream', body: sse([['conversation', created], ...answerFrames('A1')]) })
    }
    return route.fulfill({ contentType: 'text/event-stream', body: sse(answerFrames('A2')) })
  })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await ask(page, 'Q1')
  await expect(assistant(page)).toHaveText(/A1/)
  await expect(page.locator('.ai-panel-conv-title')).toHaveText('Q1')
  await ask(page, 'Q2')
  await expect(assistant(page).last()).toHaveText(/A2/)
  expect(bodies[0]).toMatchObject({ session_id: 'doc-A', new_conversation: true, current_page: 1, screen_context: { mode: 'viewer', page_num: 1 } })
  expect(bodies[0].conversation_id).toBeUndefined()
  expect(bodies[1]).toMatchObject({ session_id: 'doc-A', conversation_id: 'c1' })
  expect(bodies[1].new_conversation).toBeUndefined()
  expect(bodies[1].messages.map(m => m.content)).toEqual(['Q1', 'A1', 'Q2'])
})

test('conversation history loads with evidence, stale marks and the memo action', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = {
    ...convA, messages: [
      { id: 1, role: 'user', content: '[인용된 본문 내용 (Page 1, chars 0-12)]:\n"Attention is"\n\n[질문]:\nWhy?' },
      { id: 2, role: 'assistant', content: 'Because [p.1].', stale: true, evidence: [{ evidence_id: 'ev_1', page_num: 1, quote: 'Attention is', occurrence: 1 }], verification: { status: 'verified_structure', risks: [] } },
    ],
  }
  await setupPanel(page, { conversations: [saved] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-list-toggle').click()
  await page.locator('#ai-panel-list .ai-panel-list-open').first().click()
  await expect(page.locator('#ai-panel-messages .message-quote')).toContainText('Attention is')
  await expect(page.locator('#ai-panel-messages .chat-stale-revision-badge')).toBeVisible()
  await expect(page.locator('#ai-panel-messages .chat-verification-badge')).toBeVisible()
  await page.locator('#ai-panel-messages .create-answer-memo-btn').click()
  await expect(reader(page, 'doc-A').locator('.floating-memo')).toHaveCount(1)
  await expect(reader(page, 'doc-A').locator('.floating-memo')).toContainText('Why?')
})

test('citation click scrolls the document iframe', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await page.route('**/api/chat/stream', route => route.fulfill({
    contentType: 'text/event-stream',
    body: sse(answerFrames('See [p.1].', [['evidence', { items: [{ evidence_id: 'ev_1', page_num: 1, quote: 'Sample PDF A', occurrence: 1 }] }], ['verification', { status: 'verified_structure', risks: [] }]])),
  }))
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await ask(page, 'Where?')
  await page.locator('#ai-panel-messages .chat-page-citation').click()
  await expect(reader(page, 'doc-A').locator('.sentence-located-box').first()).toBeAttached()
})

test('PDF selection Ask AI quotes into the panel even when it shows another document', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1600, height: 900 })
  await setupPanel(page)
  const bodies = []
  await page.route('**/api/chat/stream', route => {
    bodies.push(route.request().postDataJSON())
    return route.fulfill({ contentType: 'text/event-stream', body: sse(answerFrames('Quoted answer')) })
  })
  await openDoc(page, 'doc-A')
  await openDoc(page, 'doc-B')
  await page.locator('.workspace-tab[data-tab-id="document:doc-A"] [role="tab"]').click()
  await dragTabToSplitSide(page, 'document:doc-B', 'right')
  await reader(page, 'doc-B').locator('#document-find').click()
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document B')

  const frame = await (await page.locator('iframe[data-document-id="doc-A"]').elementHandle()).contentFrame()
  // The split resizes the page, which rebuilds the text layer: select in the same step that finds the text.
  const selection = await frame.waitForFunction(() => {
    const span = [...document.querySelectorAll('.textLayer[data-segmented="true"] span')].find(node => node.textContent.includes('Sample'))
    if (!span) return null
    const text = span.firstChild
    const range = document.createRange()
    range.setStart(text, text.textContent.indexOf('Sample'))
    range.setEnd(text, text.textContent.indexOf('Sample') + 'Sample'.length)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const box = range.getBoundingClientRect()
    return { x: box.left + 3, y: box.top + 3 }
  })
  const rect = await selection.jsonValue()
  const frameBox = await page.locator('iframe[data-document-id="doc-A"]').boundingBox()
  const width = await frame.evaluate(() => window.innerWidth)
  const scale = frameBox.width / width
  await page.mouse.move(frameBox.x + rect.x * scale, frameBox.y + rect.y * scale)
  await page.mouse.up()
  await reader(page, 'doc-A').locator('.selection-menu .ask-ai-btn').click()

  await expect(page.locator('.ai-panel-target')).toHaveText('Document A')
  await expect(page.locator('#ai-panel-chips .ai-panel-quote')).toContainText('Sample')
  await ask(page, 'Explain')
  await expect(assistant(page)).toHaveText(/Quoted answer/)
  expect(bodies[0].session_id).toBe('doc-A')
  expect(bodies[0].selected_text).toBe('Sample')
  expect(bodies[0].messages.at(-1).content).toMatch(/^\[인용된 본문 내용 \(Page 1, chars \d+-\d+\)\]:\n"Sample"\n\n\[질문\]:\nExplain$/)
})

test('answer streams into its own conversation after tab switch', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  let pending = null
  await page.route('**/api/chat/stream', route => { pending = route })
  await openDoc(page, 'doc-A')
  await openDoc(page, 'doc-B')
  await page.locator('.workspace-tab[data-tab-id="document:doc-A"] [role="tab"]').click()
  await page.locator('#ai-panel-toggle').click()
  await ask(page, 'Slow question')
  await expect.poll(() => Boolean(pending)).toBe(true)
  await page.locator('.workspace-tab[data-tab-id="document:doc-B"] [role="tab"]').click()
  await expect(page.locator('.ai-panel-target')).toHaveText('Document B')
  await pending.fulfill({ contentType: 'text/event-stream', body: sse([
    ['conversation', { id: 'slow', kind: 'document', target: 'doc-A', title: 'Slow question' }],
    ...answerFrames('Late answer for A'),
  ]) })
  await page.waitForTimeout(300)
  await expect(page.locator('#ai-panel-messages')).not.toContainText('Late answer for A')
  await expect(page.locator('#ai-panel-messages .chat-message')).toHaveCount(0)
  await page.locator('.workspace-tab[data-tab-id="document:doc-A"] [role="tab"]').click()
  await expect(assistant(page)).toHaveText(/Late answer for A/)
})

test('sending into a conversation whose paper was deleted shows the error and keeps the text', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await setupPanel(page, { conversations: [{ ...convA, messages: [] }] })
  await page.route('**/api/chat/stream', route => {
    state.conversations = []  // the paper is gone, and its conversations with it
    return route.fulfill({ status: 404, json: { detail: { code: 'conversation_not_found' } } })
  })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-list-toggle').click()
  await page.locator('#ai-panel-list .ai-panel-list-open').first().click()
  await ask(page, 'Still there?')
  await expect(page.locator('#ai-panel-messages .chat-error-text')).toBeVisible()
  await expect(page.locator('#ai-panel-input')).toHaveValue('Still there?')
  await expect(page.locator('.ai-panel-conv-title')).toHaveText('새 대화')
})

test('a failed answer explains the cause, links to the model settings and can be retried', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  const failures = [
    { code: 'quota_exceeded', params: { provider: 'Claude Code', reset_text: '3pm (UTC)' }, message: "Claude Code CLI 실행 실패 (code=1): You've hit your limit" },
    { code: 'generation_failed', params: {}, message: 'something odd' },
  ]
  let sent = 0
  await page.route('**/api/chat/stream', route => {
    const failure = failures[sent++]
    return route.fulfill({ contentType: 'text/event-stream', body: failure
      ? sse([['error', failure], ['done', { failed: true }]]) : sse(answerFrames('Recovered')) })
  })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await ask(page, 'Why?')
  const card = page.locator('#ai-panel-messages .chat-error-card')
  await expect(card.locator('.chat-error-title')).toHaveText('사용 한도에 도달했습니다')
  await expect(card.locator('.chat-error-provider')).toHaveText('Claude Code')
  await expect(card.locator('.chat-error-reset')).toContainText('3pm (UTC)')
  await expect(card.locator('.chat-error-detail')).toBeHidden()  // known cause: raw text on demand
  await card.locator('.chat-error-detail-toggle').click()
  await expect(card.locator('.chat-error-detail')).toContainText("You've hit your limit")
  await card.locator('.chat-error-settings').click()
  await expect(page.locator('#tab-model')).toBeVisible()
  await page.locator('#close-settings-btn').click()

  await card.locator('.chat-retry-message-btn').click()
  await expect(card.locator('.chat-error-title')).toHaveText('알 수 없는 오류')
  await expect(card.locator('.chat-error-detail')).toHaveText('something odd')
  await expect(card.locator('.chat-error-detail')).toBeVisible()
  await expect(card.locator('.chat-error-settings')).toHaveCount(0)
  await card.locator('.chat-retry-message-btn').click()
  await expect(assistant(page)).toHaveText(/Recovered/)
  await expect(card).toHaveCount(0)
})

test('queued event shows the waiting label until the answer starts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  let pending = null
  await page.route('**/api/chat/stream', route => { pending = route })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await controlChatStream(page)
  await ask(page, 'Busy?')
  await page.evaluate(() => window.__pushChat('event: context\ndata: {"mode":"viewer"}\n\nevent: queued\ndata: {"reason":"provider_busy"}\n\n'))
  await expect(page.locator('#ai-panel-messages .temp-typing')).toContainText('대기')
  await page.evaluate(() => { window.__pushChat('event: answer\ndata: {"delta":"Done now"}\n\nevent: done\ndata: {}\n\n'); window.__endChat() })
  await expect(assistant(page)).toHaveText(/Done now/)
  expect(pending).toBeNull()
})

test('the pages the AI reads before it answers are shown', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await controlChatStream(page)
  await ask(page, 'How do 2.2 and 3.1 differ?')
  const typing = page.locator('#ai-panel-messages .temp-typing')
  await page.evaluate(() => window.__pushChat('event: reading\ndata: {"pages":[6,8,9]}\n\n'))
  await expect(typing).toHaveText('p.6, 8–9 읽는 중…')
  await page.evaluate(() => window.__pushChat('event: reading\ndata: {"pages":[11]}\n\n'))
  await expect(typing).toHaveText('p.11 읽는 중…')
  await page.evaluate(() => { window.__pushChat('event: answer\ndata: {"delta":"They differ"}\n\nevent: done\ndata: {}\n\n'); window.__endChat() })
  await expect(assistant(page)).toHaveText(/They differ/)
  await expect(typing).toHaveCount(0)
})

test('live reasoning streams during preparation, auto-collapses on answer, and stays toggleable without polluting copy', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    window.__copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async text => { window.__copied = text } },
    })
  })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await controlChatStream(page)
  await ask(page, 'Explain equation 3')

  const push = frames => page.evaluate(text => window.__pushChat(text), sse(frames))
  const pending = page.locator('#ai-panel-messages [data-pending]')
  const reasoning = pending.locator('.chat-reasoning')
  const toggle = reasoning.locator('.chat-reasoning-toggle')
  const content = reasoning.locator('.chat-reasoning-content')

  // Starts with default preparing indicator before reasoning arrives.
  await expect(pending.locator('.typing-container')).toBeVisible()

  // Reasoning event replaces default preparing spinner with expanded live trace.
  await push([['reasoning', { delta: '**Step 1**\nCheck `<eq3>` & <img src=x onerror="window.__xss=1">.' }]])
  await expect(pending.locator('.typing-container')).toHaveCount(0)
  await expect(reasoning).toHaveClass(/is-active/)
  await expect(reasoning).toHaveClass(/is-open/)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle).toContainText('추론 중…')
  await expect(content).toContainText('Step 1')
  await expect(content.locator('strong')).toHaveText('Step 1')
  await expect(content.locator('code')).toHaveText('<eq3>')
  await expect(content.locator('img')).toHaveCount(0)
  expect(await page.evaluate(() => window.__xss)).toBeUndefined()

  // Reading step combines cleanly with active reasoning header.
  await push([['reading', { pages: [6] }]])
  await expect(toggle).toContainText('추론 중… · p.6 읽는 중…')

  // Manual collapse is respected as more reasoning deltas stream in.
  await toggle.click()
  await expect(reasoning).not.toHaveClass(/is-open/)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await push([['reasoning', { delta: '\n\nComparing table 2.' }]])
  await expect(reasoning).not.toHaveClass(/is-open/)
  await expect(content).toContainText('Comparing table 2.')

  // Answer starts: reasoning finishes cleanly and answer renders below.
  await push([['answer', { delta: 'Equation 3 defines the attention weights.' }]])
  await expect(reasoning).not.toHaveClass(/is-active/)
  await expect(toggle).toContainText('추론 과정')
  await expect(assistant(page)).toContainText('Equation 3 defines the attention weights.')

  // Completion preserves collapsed toggleable reasoning and Copy excludes reasoning text.
  await push([['done', { answer_message_id: 42 }]])
  await page.evaluate(() => window.__endChat())
  const savedReasoning = assistant(page).locator('.chat-reasoning')
  await expect(savedReasoning).toBeVisible()
  await expect(savedReasoning).not.toHaveClass(/is-open/)
  await savedReasoning.locator('.chat-reasoning-toggle').click()
  await expect(savedReasoning).toHaveClass(/is-open/)
  await expect(savedReasoning.locator('.chat-reasoning-content')).toContainText('Comparing table 2.')

  await assistant(page).locator('.message-actions .msg-action-btn').first().click()
  await expect.poll(() => page.evaluate(() => window.__copied.trim())).toBe('Equation 3 defines the attention weights.')
})

test('reasoning auto-collapses when the answer begins if the user did not manually toggle it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await controlChatStream(page)
  await ask(page, 'Summarize results')

  const push = frames => page.evaluate(text => window.__pushChat(text), sse(frames))
  const reasoning = page.locator('#ai-panel-messages [data-pending] .chat-reasoning')

  await push([['reasoning', { delta: 'Checking experimental metrics in Section 4.' }]])
  await expect(reasoning).toHaveClass(/is-open/)
  await push([['answer', { delta: 'Top-1 accuracy reached 91%.' }]])
  await expect(reasoning).not.toHaveClass(/is-open/)
  await expect(reasoning).not.toHaveClass(/is-active/)
  await push([['done', { answer_message_id: 43 }]])
  await page.evaluate(() => window.__endChat())
  await expect(assistant(page).locator('.chat-reasoning')).not.toHaveClass(/is-open/)
})

test('an answer that fails midway can be asked again and leaves no half answer behind', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  const asked = []
  await page.route('**/api/chat/stream', route => {
    asked.push(route.request().postDataJSON())
    return route.fulfill({ contentType: 'text/event-stream', body: asked.length === 1
      ? sse([['question', { message_id: 5 }], ['answer', { delta: 'Half of the ans' }], ['error', { message: 'something odd' }], ['done', { failed: true }]])
      : sse([['question', { message_id: 5 }], ['answer', { delta: 'The whole answer' }], ['done', { answer_message_id: 6 }]]) })
  })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await ask(page, 'Why?')
  const card = page.locator('#ai-panel-messages .chat-error-card')
  await expect(card).toBeVisible()
  await expect(assistant(page).first()).toContainText('Half of the ans')
  await card.locator('.chat-retry-message-btn').click()
  await expect(assistant(page)).toHaveCount(1)
  await expect(assistant(page)).toContainText('The whole answer')
  await expect(card).toHaveCount(0)
  expect(asked[1].regenerate_message_id).toBe(5)
  expect(asked[1].messages.map(message => message.role)).toEqual(['user'])
})

test('a live answer is replaced when the final checks change it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await controlChatStream(page)
  await ask(page, 'Why?')
  const push = frames => page.evaluate(text => window.__pushChat(text), sse(frames))
  const thread = page.locator('#ai-panel-messages')
  await push([['answer', { delta: 'Old claim [p.1]' }]])
  await expect(thread).toContainText('Old claim')
  await push([['answer', { delta: ' and more.' }]])
  await expect(thread).toContainText('and more.')
  await push([['answer_replace', { text: 'Old claim [unverified citation removed] and more.' }]])
  await expect(thread).toContainText('Old claim [unverified citation removed] and more.')
  await push([['done', { answer_message_id: 7 }]])
  await page.evaluate(() => window.__endChat())
  await expect(assistant(page)).toContainText('Old claim [unverified citation removed] and more.')
  await expect(assistant(page)).toHaveCount(1)
})

test('an answer grows in place: nothing on screen is drawn anew or fades in again', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page, { conversations: [{ ...convA, messages: [{ id: 1, role: 'user', content: 'Old question' }, { id: 2, role: 'assistant', content: 'Old answer' }] }] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  const thread = page.locator('#ai-panel-messages')
  await expect(thread).toContainText('Old answer')
  await controlChatStream(page)
  // Every element that leaves the thread, and every entrance that runs on something other than the new turn.
  await thread.evaluate(list => {
    window.__removed = []
    new MutationObserver(records => records.forEach(record => window.__removed.push(...[...record.removedNodes].map(node => node.textContent.trim()))))
      .observe(list, { childList: true, subtree: true })
  })
  const removed = () => page.evaluate(() => window.__removed.splice(0).filter(Boolean))
  const fading = () => thread.evaluate(list => [...list.children].filter(node => node.getAnimations().length).map(node => node.textContent.trim()))
  const push = frames => page.evaluate(text => window.__pushChat(text), sse(frames))

  await ask(page, 'New question')
  await expect(thread.locator('[data-pending]')).toBeVisible()
  expect((await fading()).filter(text => text.includes('Old'))).toEqual([])
  expect(await removed()).toEqual([])
  await push([['answer', { delta: 'First **part** with $x^2$.\n\nSecond' }]])
  await expect(thread).toContainText('Second')
  await expect.poll(fading).toEqual([])
  await removed()

  for (const word of ['paragraph', 'keeps', 'growing']) {
    await push([['answer', { delta: ` ${word}` }]])
    await expect(thread).toContainText(word)
    expect(await fading()).toEqual([])
  }
  // Only the paragraph being written is replaced.
  expect(await removed()).toEqual(['Second', 'Second paragraph', 'Second paragraph keeps'])

  await push([['done', { answer_message_id: 7 }]])
  await expect(thread.locator('[data-pending]')).toHaveCount(0)
  expect(await fading()).toEqual([])
  expect((await removed()).filter(text => text.includes('Old'))).toEqual([])
  await expect(assistant(page)).toHaveCount(2)
})

test('opening a paper enters its most recent conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const older = { ...convA, id: 'conv-a-old', title: 'Older', last_message_at: '2026-11-01T00:00:00Z', messages: [] }
  const newer = { ...convA, messages: [{ id: 1, role: 'user', content: 'Question about A' }, { id: 2, role: 'assistant', content: 'Answer A' }] }
  await setupPanel(page, { conversations: [newer, older] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Question about A')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Answer A')
  await expect(panel(page).locator('#ai-panel-list')).toBeHidden()
})

test('[+] keeps an empty new conversation even though the paper has older ones', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = { ...convA, messages: [{ id: 1, role: 'user', content: 'Old question' }] }
  const state = await setupPanel(page, { conversations: [saved] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('#ai-panel-messages')).toContainText('Old question')
  const listed = state.listed.length
  await page.locator('#ai-panel-new').click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('새 대화')
  await page.waitForTimeout(300)
  await expect(panel(page).locator('#ai-panel-messages')).not.toContainText('Old question')
  expect(state.listed.length).toBe(listed)
})

test('a closed panel does not fetch conversations on tab focus', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await setupPanel(page, { conversations: [convA, convB] })
  await openDoc(page, 'doc-A')
  await openDoc(page, 'doc-B')
  await page.locator('.workspace-tab[data-tab-id="document:doc-A"] [role="tab"]').click()
  await page.waitForTimeout(300)
  expect(state.listed).toEqual([])
})

test('composer tools belong to the shown kind', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPanel(page)
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.chat-input-footer #ai-panel-provider')).toHaveCount(1)
  await openDoc(page, 'doc-A')
  await expect(panel(page).locator('.chat-input-footer #ai-panel-provider')).toHaveCount(1)
})

test('a read-only conversation disables the composer', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => localStorage.setItem('easypaper_ai_panel_last', JSON.stringify({ 'document:doc-A': 'conv-a' })))
  const state = await setupPanel(page, { conversations: [{ ...convA, messages: [{ id: 1, role: 'user', content: 'Old' }] }] })
  state.readonly = true
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-readonly')).toBeVisible()
  await expect(page.locator('#ai-panel-input')).toBeDisabled()
  await expect(page.locator('#ai-panel-send')).toBeDisabled()
  await page.locator('#ai-panel-new').click()
  await expect(panel(page).locator('.ai-panel-readonly')).toBeHidden()
  await expect(page.locator('#ai-panel-input')).toBeEnabled()
})
