import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

// The AI panel on page targets: Research Graph, whiteboard, compare and Paper2Code.
const panel = page => page.locator('#ai-panel')
const sse = frames => frames.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')

/** A stateful /api/conversations mock; streams push the conversations they create. */
async function mockConversations(page, conversations = []) {
  const state = { conversations: [...conversations], listed: [] }
  await page.route('**/api/conversations**', route => {
    const url = new URL(route.request().url())
    const one = url.pathname.match(/^\/api\/conversations\/([^/]+)(\/messages)?$/)
    if (one && route.request().method() === 'DELETE') {
      state.conversations = state.conversations.filter(c => c.id !== one[1])
      return route.fulfill({ json: { status: 'deleted' } })
    }
    if (one) {
      const conversation = state.conversations.find(c => c.id === one[1])
      if (!conversation) return route.fulfill({ status: 404, json: { detail: { code: 'conversation_not_found' } } })
      return route.fulfill({ json: { conversation, messages: conversation.messages || [] } })
    }
    state.listed.push(url.search)
    const kind = url.searchParams.get('kind')
    const target = url.searchParams.get('target')
    return route.fulfill({ json: { conversations: state.conversations.filter(c => (!kind || c.kind === kind) && (!target || c.target === target)) } })
  })
  return state
}

/** Answers every stream request; the first request without a conversation id creates one. */
function answerStreams(state, kind, target, text, { persist = false } = {}) {
  const bodies = []
  let created = 0
  const handler = route => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    const kept = persist && state.conversations.find(c => c.id === body.conversation_id)
    if (kept) kept.messages = [...(kept.messages || []), { role: 'user', content: body.messages.at(-1).content }, { role: 'assistant', content: text }]
    const frames = [['answer', { delta: text }], ['done', { answer_message_id: bodies.length }]]
    if (!body.conversation_id) {
      created += 1
      const conversation = { id: `${kind}-c${created}`, kind, target, title: `${kind} question ${created}`, legacy: 0, created_at: '2026-12-10T00:00:00Z' }
      state.conversations.unshift(conversation)
      frames.unshift(['conversation', conversation])
    }
    return route.fulfill({ contentType: 'text/event-stream', body: sse(frames) })
  }
  return { bodies, handler }
}

async function ask(page, text) {
  await panel(page).locator('#ai-panel-input').fill(text)
  await panel(page).locator('#ai-panel-input').press('Enter')
}

// ── Research Graph ──
const GRAPH = {
  folders: [{ id: 'f1', name: 'Transformers', color: '#3b82f6' }],
  nodes: [
    { id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'Paper One', read: true, folder_id: 'f1', folder_name: 'Transformers', folder_color: '#3b82f6', importance: 9 },
    { id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'Paper Two', read: true, folder_id: 'f1', folder_name: 'Transformers', folder_color: '#3b82f6', importance: 8 },
  ],
  edges: [{ source: 'paper:p1', target: 'paper:p2', type: 'citation', ref_num: 3 }],
  pending_docs: [],
  pending_tag_docs: [],
}

async function setupGraph(page, conversations = []) {
  await mockBaseRoutes(page, {
    documents: [
      { id: 'p1', filename: 'one.pdf', total_pages: 4, metadata: { title: 'Paper One' }, translated_pages: [] },
      { id: 'p2', filename: 'two.pdf', total_pages: 4, metadata: { title: 'Paper Two' }, translated_pages: [] },
    ],
  })
  await page.route('**/api/library/graph**', route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/graph/search')) {
      const id = /two/i.test(url.searchParams.get('q') || '') ? 'paper:p2' : 'paper:p1'
      return route.fulfill({ json: { paper: [id], concept: [], tag: [], note: [], figure: [] } })
    }
    return route.fulfill({ json: GRAPH })
  })
  await page.route('**/api/library/recommendations/cached', route => route.fulfill({ json: { recommendations: [] } }))
  const state = await mockConversations(page, conversations)
  const streams = answerStreams(state, 'graph', 'graph', 'Graph answer')
  await page.route('**/api/chat/graph/stream', streams.handler)
  await gotoApp(page)
  await page.locator('[data-page="graph"]').click()
  await expect(page.locator('.rg-physics-canvas')).toBeVisible()
  return { state, bodies: streams.bodies }
}

async function selectPaper(page, query, nodeId) {
  await page.fill('#library-graph-search-input', query)
  await page.locator(`[data-rg-search-pick="${nodeId}"]`).click()
}

test('graph page chats about the selected node in the global panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupGraph(page)
  await selectPaper(page, 'One', 'paper:p1')
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('#ai-panel-input')).toBeVisible()
  await expect(panel(page).locator('.ai-panel-target')).toHaveText('Research Graph')
  await expect(panel(page).locator('.ai-panel-scope')).toContainText('Paper One')
  await ask(page, 'How is it related?')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Graph answer')
  expect(bodies[0]).toMatchObject({ kind: 'graph', new_conversation: true, primary_doc_id: 'p1', node_label: 'Paper One' })
  expect(bodies[0].related_doc_ids).toEqual(['p2'])
  await expect(page.locator('#rg-ask-ai-btn, #rg-inspector-tab-chat, #rg-chat-input')).toHaveCount(0)
})

test('graph reference papers show as chips and one can be taken out of the question', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupGraph(page)
  await selectPaper(page, 'One', 'paper:p1')
  await page.locator('#ai-panel-toggle').click()
  const docs = panel(page).locator('.ai-panel-doc')
  await expect(docs).toHaveText(['Paper One', 'Paper Two'])
  const removeTwo = docs.nth(1).locator('.ai-panel-chip-remove')
  await expect(removeTwo).toHaveCSS('opacity', '0')
  await docs.nth(1).hover()
  await expect(removeTwo).toHaveCSS('opacity', '1')
  await removeTwo.click()
  await expect(docs).toHaveText(['Paper One'])
  // The last paper stays: a node sent with none would read all of its papers.
  await expect(docs.locator('.ai-panel-chip-remove')).toHaveCount(0)
  await expect(panel(page).locator('.ai-panel-scope')).toContainText('1')
  await ask(page, 'Only the first one?')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Graph answer')
  expect(bodies[0]).toMatchObject({ primary_doc_id: 'p1', related_doc_ids: [], excluded_doc_ids: ['p2'] })
  expect(bodies[0].graph_context).not.toContain('Paper Two')
})

test('taking out the selected graph paper leaves a question about the remaining ones', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupGraph(page)
  await selectPaper(page, 'One', 'paper:p1')
  await page.locator('#ai-panel-toggle').click()
  const docs = panel(page).locator('.ai-panel-doc')
  await docs.first().hover()
  await docs.first().locator('.ai-panel-chip-remove').click()
  await expect(docs).toHaveText(['Paper Two'])
  await expect(panel(page).locator('.ai-panel-scope')).toHaveText('선택한 1편')
  await ask(page, 'And this one?')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Graph answer')
  expect(bodies[0]).toMatchObject({ primary_doc_id: null, node_id: null, node_label: null, graph_context: null, related_doc_ids: ['p2'] })
})

test('graph node selection updates the context chip without switching conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupGraph(page)
  await selectPaper(page, 'One', 'paper:p1')
  await page.locator('#ai-panel-toggle').click()
  await ask(page, 'First')
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('graph question 1')
  await selectPaper(page, 'Two', 'paper:p2')
  await expect(panel(page).locator('.ai-panel-scope')).toContainText('Paper Two')
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('graph question 1')
  await ask(page, 'Second')
  await expect(panel(page).locator('.chat-message.assistant')).toHaveCount(2)
  expect(bodies[1]).toMatchObject({ conversation_id: 'graph-c1', primary_doc_id: 'p2', node_label: 'Paper Two' })
  expect(bodies[1].messages.map(m => m.content)).toEqual(['First', 'Graph answer', 'Second'])
})

test('[+] on the graph page starts a new graph conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupGraph(page)
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-scope')).toContainText('Research Graph')
  await ask(page, 'Overview?')
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('graph question 1')
  await panel(page).locator('#ai-panel-new').click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('새 대화')
  await ask(page, 'Again')
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('graph question 2')
  expect(bodies[0]).toMatchObject({ new_conversation: true, primary_doc_id: null, related_doc_ids: [] })
  expect(bodies[1]).toMatchObject({ new_conversation: true })
  expect(bodies[1].messages.map(m => m.content)).toEqual(['Again'])
})

test('opening the panel on the graph enters its most recent conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = {
    id: 'graph-old', kind: 'graph', target: 'graph', title: 'Earlier graph question', legacy: 0, created_at: '2026-12-01T00:00:00Z',
    messages: [{ id: 1, role: 'user', content: 'Earlier graph question' }, { id: 2, role: 'assistant', content: 'Earlier graph answer' }],
  }
  await setupGraph(page, [saved])
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Earlier graph question')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Earlier graph answer')
})

// ── Whiteboard ──
const emptyState = items => ({ schemaVersion: 1, gridStyle: 'dots', groups: {}, items, frames: {}, connectors: {}, strokes: [], savedViews: [] })
const sticky = (id, text) => ({ id, type: 'sticky', text, x: 100, y: 100, w: 160, h: 120, z: 1, color: 'amber' })

async function setupWhiteboard(page, conversations = [], { board = emptyState({ n1: sticky('n1', 'Sparse attention idea') }), documents = [] } = {}) {
  await mockBaseRoutes(page, { documents })
  const boards = new Map([
    ['wb_1', { id: 'wb_1', title: 'Board One', version: 1, viewport: { x: 0, y: 0, zoom: 1 }, state: board }],
    ['wb_2', { id: 'wb_2', title: 'Board Two', version: 1, viewport: { x: 0, y: 0, zoom: 1 }, state: emptyState({ n2: sticky('n2', 'Other idea') }) }],
  ])
  await page.route('**/api/whiteboards', route => route.fulfill({
    json: { whiteboards: [...boards.values()].map(({ id, title, version }) => ({ id, title, version, paper_count: 0, item_count: 1 })) },
  }))
  await page.route(/\/api\/whiteboards\/wb_[^/]+$/, route => {
    const board = boards.get(new URL(route.request().url()).pathname.split('/').pop())
    if (route.request().method() === 'PATCH') return route.fulfill({ json: { ...board, version: board.version + 1 } })
    return route.fulfill({ json: board })
  })
  const state = await mockConversations(page, conversations)
  const streams = answerStreams(state, 'whiteboard', 'wb_1', 'Board answer')
  await page.route('**/api/chat/graph/stream', streams.handler)
  await gotoApp(page)
  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('#page-whiteboard .wb-home-card[data-board-id="wb_1"]').click()
  await expect(page.locator('#page-whiteboard .wb-item[data-item-id="n1"]')).toBeVisible()
  return { state, bodies: streams.bodies }
}

test('whiteboard page chats about the board and switches target with the board', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupWhiteboard(page)
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-target')).toHaveText('Board One')
  await ask(page, 'What is on this board?')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Board answer')
  expect(bodies[0]).toMatchObject({ kind: 'whiteboard', board_id: 'wb_1', new_conversation: true, related_doc_ids: [] })
  expect(bodies[0].graph_context).toContain('Sticky: Sparse attention idea')

  await page.locator('#wb-board-select-btn').click()
  await page.locator('.wb-board-option[data-board-id="wb_2"]').click()
  await expect(panel(page).locator('.ai-panel-target')).toHaveText('Board Two')
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('새 대화')
  await expect(panel(page).locator('.chat-message')).toHaveCount(0)
})

test('opening the panel on a whiteboard enters its most recent conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = {
    id: 'wb-old', kind: 'whiteboard', target: 'wb_1', title: 'Earlier board question', legacy: 0, created_at: '2026-12-01T00:00:00Z',
    messages: [{ id: 1, role: 'user', content: 'Earlier board question' }, { id: 2, role: 'assistant', content: 'Earlier board answer' }],
  }
  await setupWhiteboard(page, [saved])
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Earlier board question')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Earlier board answer')
})

test('whiteboard papers show as chips; a removed one leaves the question with its items', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const board = emptyState({
    n1: sticky('n1', 'Sparse attention idea'),
    f1: { id: 'f1', type: 'figure', docId: 'p1', label: 'Figure 1', caption: 'Kept figure', pageNum: 1, x: 300, y: 100, w: 160, h: 120, z: 2 },
    f2: { id: 'f2', type: 'figure', docId: 'p2', label: 'Figure 2', caption: 'Removed figure', pageNum: 1, x: 500, y: 100, w: 160, h: 120, z: 3 },
  })
  const { bodies } = await setupWhiteboard(page, [], { board, documents: [
    { id: 'p1', filename: 'one.pdf', total_pages: 1, metadata: { title: 'Paper One' }, translated_pages: [] },
    { id: 'p2', filename: 'two.pdf', total_pages: 1, metadata: { title: 'Paper Two' }, translated_pages: [] },
  ] })
  await page.locator('#ai-panel-toggle').click()
  const docs = panel(page).locator('.ai-panel-doc')
  await expect(docs).toHaveText(['Paper One', 'Paper Two'])
  await docs.nth(1).hover()
  await docs.nth(1).locator('.ai-panel-chip-remove').click()
  await expect(docs).toHaveText(['Paper One'])
  await ask(page, 'What is left?')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Board answer')
  expect(bodies[0]).toMatchObject({ related_doc_ids: ['p1'], excluded_doc_ids: ['p2'] })
  expect(bodies[0].graph_context).toContain('Kept figure')
  expect(bodies[0].graph_context).not.toContain('Removed figure')
})

// ── Compare ──
const COMPARE_DOCS = [
  { id: 'doc-B', filename: 'b.pdf', total_pages: 2, metadata: { title: 'Document B' }, translated_pages: [] },
  { id: 'doc-A', filename: 'a.pdf', total_pages: 2, metadata: { title: 'Document A' }, translated_pages: [] },
]

async function setupCompare(page, conversations = []) {
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  const state = await mockConversations(page, conversations)
  const streams = answerStreams(state, 'compare', 'doc-A,doc-B', 'Compare answer')
  await page.route('**/api/chat/compare/stream', streams.handler)
  await gotoApp(page)
  return { state, bodies: streams.bodies }
}

test('library compare opens the AI panel on a compare conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupCompare(page)
  await page.locator('.doc-card-check-btn').nth(0).click()
  await page.locator('.doc-card-check-btn').nth(1).click()
  await page.locator('#lib-select-compare-btn').click()
  await expect(panel(page)).toBeVisible()
  await expect(panel(page).locator('.ai-panel-target')).toHaveText('Document A · Document B')
  await ask(page, 'How do they differ?')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Compare answer')
  expect(bodies[0]).toMatchObject({ doc_ids: ['doc-A', 'doc-B'], new_conversation: true })
  await expect(page.locator('#compare-screen')).toHaveCount(0)
})

test('a compared paper can be taken out without leaving the conversation, and comes back on a new compare', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupCompare(page)
  const compare = () => page.evaluate(() => { location.hash = '#compare?ids=doc-A,doc-B' })
  await compare()
  const docs = panel(page).locator('.ai-panel-doc')
  await expect(docs).toHaveText(['Document A', 'Document B'])
  await ask(page, 'How do they differ?')
  await expect(panel(page).locator('.chat-message.assistant')).toHaveCount(1)
  await docs.first().hover()
  await docs.first().locator('.ai-panel-chip-remove').click()
  await expect(docs).toHaveText(['Document B'])
  await ask(page, 'Only B?')
  await expect(panel(page).locator('.chat-message.assistant')).toHaveCount(2)
  expect(bodies[0]).toMatchObject({ doc_ids: ['doc-A', 'doc-B'], excluded_doc_ids: [] })
  expect(bodies[1]).toMatchObject({ doc_ids: ['doc-A', 'doc-B'], excluded_doc_ids: ['doc-A'], conversation_id: 'compare-c1' })
  await compare()
  await expect(docs).toHaveText(['Document A', 'Document B'])
})

test('#compare?ids= deep link opens the most recent compare conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = {
    id: 'cmp-old', kind: 'compare', target: 'doc-A,doc-B', title: 'Earlier compare', legacy: 0, created_at: '2026-12-01T00:00:00Z',
    messages: [{ id: 1, role: 'user', content: 'Earlier compare' }, { id: 2, role: 'assistant', content: 'Earlier compare answer' }],
  }
  await setupCompare(page, [saved])
  await page.evaluate(() => { location.hash = '#compare?ids=doc-B,doc-A' })
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Earlier compare')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Earlier compare answer')
  await expect(page).toHaveURL(/#library$/)
})

test('a compare conversation with a deleted paper is read-only', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = {
    id: 'cmp-gone', kind: 'compare', target: 'doc-A,doc-gone', title: 'Compare with a deleted paper', legacy: 0, readonly: true, created_at: '2026-12-01T00:00:00Z',
    messages: [{ id: 1, role: 'user', content: 'Old question' }, { id: 2, role: 'assistant', content: 'Old answer' }],
  }
  await setupCompare(page, [saved])
  await page.evaluate(() => { location.hash = '#compare?ids=doc-A,doc-gone' })
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Compare with a deleted paper')
  await expect(panel(page).locator('.ai-panel-target')).toContainText('Document A')
  await expect(panel(page).locator('.ai-panel-readonly')).toBeVisible()
  await expect(panel(page).locator('#ai-panel-input')).toBeDisabled()
})

// ── Paper2Code ──
const P2C_PROJECT = {
  doc_id: 'doc-A',
  document: { id: 'doc-A', title: 'Document A', content_revision: 1, total_pages: 9 },
  eligibility: { doc_id: 'doc-A', content_revision: 1, status: 'ready', eligible: true, detected_repos: [] },
  project: { doc_id: 'doc-A', status: 'ready', source_type: 'ai_generated', language: 'python', verification_summary: { total: 1, verified: 1, warning: 0, discrepancy: 0 } },
  concepts: [{ id: 'c1', title: 'Core', original_code: 'x = 1', user_code: null, verification_status: 'verified', verification_notes: [], key_lines: [] }],
  comments: [],
}

async function setupPaper2Code(page, conversations = []) {
  await mockBaseRoutes(page, { documents: [{ id: 'doc-A', filename: 'a.pdf', total_pages: 9, metadata: { title: 'Document A' }, translated_pages: [] }] })
  await page.addInitScript(() => sessionStorage.setItem('easypaper_paper2code_doc', 'doc-A'))
  await page.route(/\/api\/paper2code\/papers$/, route => route.fulfill({ json: { papers: [{ doc_id: 'doc-A', title: 'Document A', eligible: true, has_project: true }] } }))
  await page.route(/\/api\/paper2code\/doc-A$/, route => route.fulfill({ json: P2C_PROJECT }))
  const state = await mockConversations(page, conversations)
  const streams = answerStreams(state, 'paper2code', 'doc-A', 'Code answer')
  await page.route('**/api/paper2code/doc-A/chat/stream', streams.handler)
  await gotoApp(page)
  await page.locator('[data-page="paper2code"]').click()
  await expect(page.locator('#p2c-ask-code-btn')).toBeVisible()
  return { state, bodies: streams.bodies }
}

test('Paper2Code page chats about the open paper; the editor Ask AI quotes code into the panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { bodies } = await setupPaper2Code(page)
  await expect(page.locator('#p2c-assistant-toggle-btn, #p2c-right-pane')).toHaveCount(0)
  await page.locator('#p2c-ask-code-btn').click()
  await expect(panel(page)).toBeVisible()
  await expect(panel(page).locator('.ai-panel-target')).toHaveText('Document A')
  await expect(panel(page).locator('.ai-panel-quote')).toHaveText('Core · L1')
  await ask(page, 'Why is x one?')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Code answer')
  expect(bodies[0]).toMatchObject({ question: 'Why is x one?', quoted_code: 'x = 1', quoted_line_start: 1, concept_id: 'c1', new_conversation: true })
  await expect(panel(page).locator('.chat-message.user')).toContainText('Why is x one?')
  await expect(panel(page).locator('.chat-message.user')).not.toContainText('x = 1')
  await expect(panel(page).locator('.ai-panel-scope')).toHaveText('Core')
  // One reference document: shown, but it cannot be taken out.
  await expect(panel(page).locator('.ai-panel-doc')).toHaveText('Document A')
  await expect(panel(page).locator('.ai-panel-doc .ai-panel-chip-remove')).toHaveCount(0)
})

test('"This document" lists the paper\'s viewer and Paper2Code conversations together', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const row = (id, kind, target, title) => ({ id, kind, target, title, target_label: 'Paper', legacy: 0, created_at: '2026-12-10T00:00:00Z' })
  await setupPaper2Code(page, [
    row('doc-a', 'document', 'doc-A', 'Viewer question'),
    row('p2c-a', 'paper2code', 'doc-A', 'Code question'),
    row('doc-b', 'document', 'doc-B', 'Other paper question'),
  ])
  await page.locator('#ai-panel-toggle').click()
  // The page still opens on its own kind, not on the newer viewer conversation.
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Code question')
  await panel(page).locator('#ai-panel-list-toggle').click()
  await expect(panel(page).locator('[data-list-scope="target"]')).toHaveAttribute('aria-selected', 'true')
  await expect(panel(page).locator('.ai-panel-list-title')).toHaveText(['Viewer question', 'Code question'])
  await expect(panel(page).locator('.ai-panel-list-meta').nth(0)).not.toContainText('Paper2Code')
  await expect(panel(page).locator('.ai-panel-list-meta').nth(1)).toContainText('Paper2Code')
  await panel(page).locator('.ai-panel-list-open').first().click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Viewer question')
  await panel(page).locator('#ai-panel-list-toggle').click()
  await expect(panel(page).locator('.ai-panel-list-title')).toHaveText(['Viewer question', 'Code question'])
})

test('opening the panel on Paper2Code enters the paper\'s most recent code conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = {
    id: 'p2c-old', kind: 'paper2code', target: 'doc-A', title: 'Earlier code question', legacy: 0, created_at: '2026-12-01T00:00:00Z',
    messages: [{ id: 1, role: 'user', content: 'Earlier code question' }, { id: 2, role: 'assistant', content: 'Earlier code answer' }],
  }
  await setupPaper2Code(page, [saved])
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Earlier code question')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Earlier code answer')
})

// ── AI Chats page ──
const at = '2026-12-09T00:00:00Z'
const ALL_KINDS = [
  { id: 'doc-c', kind: 'document', target: 'doc-A', target_label: 'Document A', title: 'Document question', legacy: 0, created_at: at, last_message_at: at },
  { id: 'cmp-c', kind: 'compare', target: 'doc-A,doc-B', target_label: 'Document A · Document B', title: 'Compare question', legacy: 0, created_at: at, last_message_at: at },
  {
    id: 'graph-c', kind: 'graph', target: 'graph', target_label: '', title: 'Graph question', legacy: 0, created_at: at, last_message_at: at,
    messages: [{ id: 1, role: 'user', content: 'Graph question' }, { id: 2, role: 'assistant', content: 'Graph answer before' }],
  },
  { id: 'wb-c', kind: 'whiteboard', target: 'wb_1', target_label: 'Board One', title: 'Board question', legacy: 0, created_at: at, last_message_at: at },
  { id: 'p2c-c', kind: 'paper2code', target: 'doc-A', target_label: 'Document A', title: 'Code question', legacy: 0, created_at: at, last_message_at: at },
]

test('AI Chats lists every kind and opens a conversation inside the page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  const state = await mockConversations(page, ALL_KINDS)
  const streams = answerStreams(state, 'graph', 'graph', 'Graph follow-up answer')
  await page.route('**/api/chat/graph/stream', streams.handler)
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  const rows = page.locator('#page-chats .aic-row')
  await expect(rows).toHaveCount(5)
  await expect(rows.filter({ hasText: 'Board question' })).toContainText('Board One')
  await page.locator('#page-chats .aic-view-select').selectOption('graph')
  await expect(rows).toHaveCount(1)
  await rows.click()
  const inline = page.locator('#page-chats #ai-panel-inline')
  await expect(inline.locator('.chat-message')).toHaveCount(2)
  await expect(inline.locator('.ai-panel-conv-title')).toHaveText('Graph question')
  await expect(page.locator('#ai-panel')).toBeHidden()
  await inline.locator('#ai-panel-inline-input').fill('follow up')
  await inline.locator('#ai-panel-inline-input').press('Enter')
  await expect(inline.locator('.chat-message.assistant')).toHaveCount(2)
  expect(streams.bodies[0]).toMatchObject({ kind: 'graph', conversation_id: 'graph-c' })
  await expect(page.locator('#ai-panel')).toBeHidden()
})

test('#chat?id= opens that paper\'s latest conversation inside the AI Chats page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  const saved = { ...ALL_KINDS[0], messages: [{ id: 1, role: 'user', content: 'Document question' }, { id: 2, role: 'assistant', content: 'Document answer' }] }
  await mockConversations(page, [saved, ALL_KINDS[2]])
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#chat?id=doc-A' })
  await expect(page.locator('#page-chats')).toHaveClass(/active/)
  await expect(page.locator('#ai-panel-inline .ai-panel-conv-title')).toHaveText('Document question')
  await expect(page.locator('#ai-panel-inline .chat-message.assistant')).toContainText('Document answer')
  await expect(page.locator('#ai-panel')).toBeHidden()
})

test('the side panel takes its composer tools back from the AI Chats page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  await mockConversations(page, [{ ...ALL_KINDS[0], messages: [{ id: 1, role: 'user', content: 'Document question' }, { id: 2, role: 'assistant', content: 'Document answer' }] }])
  await gotoApp(page)
  const openSide = () => page.evaluate(() => window.__easypaperAiPanel.open({ target: { kind: 'document', id: 'doc-A', label: 'Document A' } }))
  await openSide()
  await expect(page.locator('#ai-panel #ai-panel-provider')).toBeVisible()
  await page.evaluate(() => window.__easypaperAiPanel.close())
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  await page.locator('#page-chats .aic-row').click()
  await expect(page.locator('#ai-panel-inline #ai-panel-provider')).toBeVisible()
  await openSide()
  await expect(page.locator('#ai-panel #ai-panel-provider')).toBeVisible()
})

// ── Review fixes ──
test('AI Chats lists only the conversations of the current workspace mode', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  await mockConversations(page, [
    { ...ALL_KINDS[0], document_mode: 'research' },
    { id: 'gen-c', kind: 'document', target: 'manual-1', target_label: 'Setup Manual', title: 'Manual question', legacy: 0, created_at: at, last_message_at: at, document_mode: 'general' },
  ])
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  await expect(page.locator('#page-chats .aic-row')).toHaveCount(1)
  await expect(page.locator('#page-chats .aic-row')).toContainText('Document question')
})

test('a question sent on open lands in the target\'s latest conversation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  const state = await mockConversations(page, [{ ...ALL_KINDS[0], messages: [{ id: 1, role: 'user', content: 'Document question' }, { id: 2, role: 'assistant', content: 'Document answer' }] }])
  const streams = answerStreams(state, 'document', 'doc-A', 'Quick answer')
  await page.route('**/api/chat/stream', streams.handler)
  await gotoApp(page)
  await page.evaluate(() => window.__easypaperAiPanel.open({ target: { kind: 'document', id: 'doc-A', label: 'Document A' }, question: 'Quick', send: true }))
  await expect(panel(page).locator('.chat-message.assistant').last()).toContainText('Quick answer')
  expect(streams.bodies[0]).toMatchObject({ conversation_id: 'doc-c' })
  expect(streams.bodies[0].messages.map(m => m.content)).toEqual(['Document question', 'Document answer', 'Quick'])
})

test('turns added on the AI Chats page show up in the side panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const saved = { ...ALL_KINDS[2], messages: [...ALL_KINDS[2].messages] }
  await mockBaseRoutes(page, {
    documents: [{ id: 'p1', filename: 'one.pdf', total_pages: 4, metadata: { title: 'Paper One' }, translated_pages: [] }],
  })
  await page.route('**/api/library/graph**', route => route.fulfill({ json: GRAPH }))
  await page.route('**/api/library/recommendations/cached', route => route.fulfill({ json: { recommendations: [] } }))
  const state = await mockConversations(page, [saved])
  const streams = answerStreams(state, 'graph', 'graph', 'Answer from AI Chats', { persist: true })
  await page.route('**/api/chat/graph/stream', streams.handler)
  await gotoApp(page)
  await page.locator('[data-page="graph"]').click()
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.chat-message')).toHaveCount(2)
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  await page.locator('#page-chats .aic-row').click()
  const inline = page.locator('#ai-panel-inline')
  await inline.locator('#ai-panel-inline-input').fill('follow up')
  await inline.locator('#ai-panel-inline-input').press('Enter')
  await expect(inline.locator('.chat-message.assistant').last()).toContainText('Answer from AI Chats')
  await page.locator('[data-page="graph"]').click()
  if (await panel(page).isHidden()) await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.chat-message')).toHaveCount(4)
  await expect(panel(page).locator('.chat-message.assistant').last()).toContainText('Answer from AI Chats')
})

test('logging out after the AI Chats page fetches no conversations', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  const state = await mockConversations(page, [{ ...ALL_KINDS[2] }])
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  await page.locator('#page-chats .aic-row').click()
  await expect(page.locator('#ai-panel-inline .chat-message')).toHaveCount(2)
  const before = state.listed.length
  await page.locator('#sidebar-logout-btn').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(page.locator('#login-screen')).toHaveClass(/active/)
  await page.waitForTimeout(300)
  expect(state.listed.length).toBe(before)
})

test('a whiteboard chatted about from AI Chats sends the whole board, not its selection', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [] })
  const board = { id: 'wb_1', title: 'Board One', version: 1, viewport: { x: 0, y: 0, zoom: 1 },
    state: emptyState({ n1: sticky('n1', 'Selected idea'), n3: { ...sticky('n3', 'Other idea'), x: 400 } }) }
  await page.route('**/api/whiteboards', route => route.fulfill({ json: { whiteboards: [{ id: 'wb_1', title: 'Board One', version: 1, paper_count: 0, item_count: 2 }] } }))
  await page.route(/\/api\/whiteboards\/wb_1$/, route => route.fulfill({ json: board }))
  const state = await mockConversations(page, [{ ...ALL_KINDS[3] }])
  const streams = answerStreams(state, 'whiteboard', 'wb_1', 'Board answer')
  await page.route('**/api/chat/graph/stream', streams.handler)
  await gotoApp(page)
  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('#page-whiteboard .wb-home-card[data-board-id="wb_1"]').click()
  await page.locator('#page-whiteboard .wb-item[data-item-id="n1"]').click()
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-scope')).toContainText('1')
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  await page.locator('#page-chats .aic-row').click()
  await page.locator('#ai-panel-inline-input').fill('What is on it?')
  await page.locator('#ai-panel-inline-input').press('Enter')
  await expect(page.locator('#ai-panel-inline .chat-message.assistant')).toContainText('Board answer')
  expect(streams.bodies[0].graph_context).toContain('Other idea')
})

for (const { page: pageId, pane, layout } of [
  { page: 'chats', pane: '.aic-list-col', layout: '.aic-layout' },
  { page: 'notes', pane: '.notes-sidebar', layout: '.notes-layout' },
]) test(`${pageId}: dragging the handle between the list and the right pane resizes the list and keeps the width`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  await mockConversations(page, ALL_KINDS)
  await gotoApp(page)
  await page.locator(`.sidebar-nav-item[data-page="${pageId}"]`).click()
  const list = page.locator(`#page-${pageId} ${pane}`)
  const handle = page.locator(`#page-${pageId} ${layout} > .pane-resizer`)
  await expect(handle).toBeVisible()
  const before = (await list.boundingBox()).width
  const box = await handle.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => Math.round((await list.boundingBox()).width)).toBe(Math.round(before + 120))
  const widened = (await list.boundingBox()).width
  await page.reload()
  await page.locator(`.sidebar-nav-item[data-page="${pageId}"]`).click()
  await expect.poll(async () => Math.round((await list.boundingBox()).width)).toBe(Math.round(widened))
  await handle.dblclick()
  await expect.poll(async () => Math.round((await list.boundingBox()).width)).toBe(Math.round(before))
})

test('Paper2Code conversations use their own provider picker, not the document chat picker', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setupPaper2Code(page)
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('#ai-panel-paper2code-provider')).toBeVisible()
  await expect(panel(page).locator('#ai-panel-provider')).toHaveCount(0)
})

test('the Paper2Code page model picker and the Paper2Code settings group are one setting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let settings = {
    ollama_host: '', available_models: [], api_keys: {},
    default_ai_provider: 'claude_code', default_ai_model: 'claude-fable-5-2|medium',
    trans_provider: 'claude_code', trans_model: 'claude-fable-5-2|medium',
    chat_provider: 'claude_code', chat_model: 'sonnet|medium',
    analysis_provider: 'claude_code', analysis_model: 'sonnet|medium',
    paper2code_provider: 'claude_code', paper2code_model: 'opus|high',
  }
  const saved = []
  await mockBaseRoutes(page, { documents: [{ id: 'doc-A', filename: 'a.pdf', total_pages: 9, metadata: { title: 'Document A' }, translated_pages: [] }] })
  await page.route('**/api/availability', route => route.fulfill({ json: { antigravity: false, claude_code: true, codex: true } }))
  await page.route('**/api/settings/system', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: settings })
    saved.push(route.request().postDataJSON())
    settings = { ...settings, ...saved.at(-1) }
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.addInitScript(() => sessionStorage.setItem('easypaper_paper2code_doc', 'doc-A'))
  await page.route(/\/api\/paper2code\/papers$/, route => route.fulfill({ json: { papers: [{ doc_id: 'doc-A', title: 'Document A', eligible: true, has_project: true }] } }))
  await page.route(/\/api\/paper2code\/doc-A$/, route => route.fulfill({ json: P2C_PROJECT }))
  await gotoApp(page)
  await page.locator('[data-page="paper2code"]').click()

  const pagePicker = page.locator('#p2c-topbar-model-picker')
  await expect(pagePicker.locator('.picker-label')).toContainText('Opus 5.6')
  await page.locator('#p2c-kebab-btn').click()
  await pagePicker.locator('.provider-picker-btn').click()
  await pagePicker.locator('.picker-model-item', { hasText: 'Sonnet 5.6' }).click()
  await expect.poll(() => saved.at(-1)?.paper2code_model).toMatch(/^sonnet\|/)
  expect(Object.keys(saved.at(-1)).sort()).toEqual(['paper2code_model', 'paper2code_provider'])

  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-model').click()
  await page.locator('#tab-model details', { has: page.locator('#setting-paper2code-provider') }).evaluate(el => { el.open = true })
  const settingPicker = page.locator('#setting-paper2code-provider')
  await expect(settingPicker.locator('.picker-label')).toContainText('Sonnet 5.6')
  await expect(page.locator('#setting-graph-provider')).toHaveCount(0)
  await settingPicker.locator('.provider-picker-btn').click()
  await settingPicker.locator('.picker-model-item', { hasText: 'Opus 5.6' }).first().click()
  await expect.poll(() => saved.at(-1)?.paper2code_model).toMatch(/^opus\|/)
  await expect(pagePicker.locator('.picker-label')).toContainText('Opus 5.6')
})

test('AI Chats: a view picker in the list header, a readable column, no panel list, and the side panel steps aside', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  await mockConversations(page, ALL_KINDS)
  await gotoApp(page)
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page)).toBeVisible()
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  await expect(panel(page)).toBeHidden()
  await expect(page.locator('#ai-panel-toggle')).toBeHidden()
  await page.keyboard.press('Control+j')
  await expect(panel(page)).toBeHidden()

  await expect(page.locator('#page-chats .aic-list-header .aic-view-select option')).toHaveCount(7)

  const inline = page.locator('#ai-panel-inline')
  await expect(inline.locator('#ai-panel-inline-list-toggle')).toHaveCount(0)
  await page.locator('#page-chats .aic-view-select').selectOption('graph')
  await page.locator('#page-chats .aic-row').click()
  await expect(inline.locator('.chat-message.assistant')).toBeVisible()
  await expect(inline.locator('#ai-panel-inline-list')).toBeHidden()
  const width = await inline.locator('.chat-message.assistant').evaluate(el => el.getBoundingClientRect().width)
  expect(width).toBeLessThanOrEqual(820)
  const composerWidth = await inline.locator('.chat-input-box').evaluate(el => el.getBoundingClientRect().width)
  expect(composerWidth).toBeLessThanOrEqual(820)

  await page.locator('.sidebar-nav-item[data-page="dashboard"]').click()
  await expect(page.locator('#ai-panel-toggle')).toBeVisible()
  await expect(panel(page)).toBeVisible()
})

test('AI Chats deletes only the conversation, never its paper', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: COMPARE_DOCS })
  const saved = { ...ALL_KINDS[0], messages: [{ id: 1, role: 'user', content: 'Document question' }, { id: 2, role: 'assistant', content: 'Document answer' }] }
  const state = await mockConversations(page, [saved, ALL_KINDS[2]])
  const deletes = []
  page.on('request', request => { if (request.method() === 'DELETE') deletes.push(new URL(request.url()).pathname) })
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  const rows = page.locator('#page-chats .aic-row')
  const docRow = rows.filter({ hasText: 'Document question' })
  await docRow.locator('.aic-row-open').click()
  await expect(page.locator('#ai-panel-inline .chat-message.assistant')).toContainText('Document answer')

  await docRow.locator('[data-action="menu"]').click({ force: true })
  await page.locator('.chat-item-menu').getByRole('menuitem', { name: '삭제' }).click()
  await page.locator('.custom-confirm-modal .cancel-btn').click()
  // The cancelled dialog fades out before it leaves the DOM.
  await expect(page.locator('.custom-confirm-modal')).toHaveCount(0)
  await expect(rows).toHaveCount(2)
  expect(deletes).toEqual([])

  await docRow.locator('[data-action="menu"]').click({ force: true })
  await page.locator('.chat-item-menu').getByRole('menuitem', { name: '삭제' }).click()
  await expect(page.locator('.custom-confirm-modal')).toContainText('논문은 그대로')
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Graph question')
  await expect(page.locator('#ai-panel-inline .chat-message')).toHaveCount(0)
  expect(deletes).toEqual(['/api/conversations/doc-c'])
  expect(state.conversations.map(c => c.id)).toEqual(['graph-c'])
})
