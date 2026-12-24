import test from 'node:test'
import assert from 'node:assert/strict'

import { buildCodeChatRequestPayload, createPaper2CodeAdapter, formatQuoteChipLabel } from '../src/aiPanel/paper2codeAdapter.js'
import { createDocumentAdapter } from '../src/aiPanel/documentAdapter.js'
import { createGraphAdapter } from '../src/aiPanel/graphAdapter.js'
import { PAGE_KINDS, createPageAdapter } from '../src/aiPanel/pageAdapter.js'
import { createCompareAdapter } from '../src/aiPanel/compareAdapter.js'
import { createWhiteboardAdapter } from '../src/aiPanel/whiteboardAdapter.js'
import { createEmptyBoardState, addPaperToState } from '../src/whiteboard/whiteboardModel.js'

test('buildCodeChatRequestPayload includes live target, quoted lines, and model/effort', () => {
  const payload = buildCodeChatRequestPayload({
    question: 'Why scale here?',
    targetType: 'concept',
    conceptId: 'c1',
    quote: { code: 'scores = q @ k.T', lineStart: 3, lineEnd: 5 },
    modelSelection: { provider: 'openai', model: 'gpt-6.2-astra', effort: 'high' },
  })
  assert.deepEqual(payload, {
    question: 'Why scale here?',
    target_type: 'concept',
    concept_id: 'c1',
    quoted_code: 'scores = q @ k.T',
    quoted_line_start: 3,
    quoted_line_end: 5,
    provider: 'openai',
    model: 'gpt-6.2-astra',
    effort: 'high',
  })
})

test('buildCodeChatRequestPayload normalizes full_example target and empty quote cleanly', () => {
  const payload = buildCodeChatRequestPayload({
    question: '  Explain entry point  ',
    targetType: 'full_example',
    conceptId: 'c_ignored',
    quote: null,
    modelSelection: { provider: 'antigravity', model: 'gemini-4-hydrogen-medium', effort: null },
  })
  assert.deepEqual(payload, {
    question: 'Explain entry point',
    target_type: 'full_example',
    concept_id: null,
    quoted_code: null,
    quoted_line_start: null,
    quoted_line_end: null,
    provider: 'antigravity',
    model: 'gemini-4-hydrogen-medium',
    effort: null,
  })
})

test('formatQuoteChipLabel formats single-line and multi-line selections cleanly', () => {
  assert.equal(formatQuoteChipLabel('Attention', 3, 3), 'Attention · L3')
  assert.equal(formatQuoteChipLabel('Attention', 3, 7), 'Attention · L3–L7')
  assert.equal(formatQuoteChipLabel('', 4, 6), 'L4–L6')
  assert.equal(formatQuoteChipLabel('Attention', null, null), 'Attention')
})

test('code quote goes out as quoted_code', async () => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init })
    return new Response('event: done\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  }
  try {
    const adapter = createPaper2CodeAdapter({
      page: () => ({ docId: 'doc-A', title: 'Paper A', targetType: 'concept', conceptId: 'c1', currentPage: null }),
      modelSelection: () => ({ provider: 'openai', model: 'gpt-6.2-astra', effort: null }),
    })
    const target = { kind: 'paper2code', id: 'doc-A', label: 'Paper A' }
    const context = adapter.getContext(target)
    const content = adapter.applyQuote(target, { code: 'x = 1', label: 'model.py', lineStart: 3, lineEnd: 3 }, 'why?', context)
    assert.equal(content, 'why?')
    await new Promise((resolve, reject) => adapter.stream({
      target, messages: [{ role: 'user', content }], context, newConversation: true, onToken() {}, onDone: resolve, onError: reject,
    }))
    assert.equal(calls[0].url, '/api/paper2code/doc-A/chat/stream')
    const body = JSON.parse(calls[0].init.body)
    assert.deepEqual(
      [body.question, body.quoted_code, body.quoted_line_start, body.concept_id, body.provider, body.new_conversation],
      ['why?', 'x = 1', 3, 'c1', 'openai', true],
    )
    assert.equal(adapter.quoteLabel({ label: 'model.py', lineStart: 3, lineEnd: 3 }), 'model.py · L3')
  } finally {
    globalThis.fetch = original
  }
})

test('paper2code target follows the selected paper', () => {
  let page = null
  const adapter = createPaper2CodeAdapter({ page: () => page })
  const tab = { kind: 'page', target: 'paper2code' }
  assert.equal(adapter.targetOf(tab), null)
  page = { docId: 'doc-A', title: 'Paper A', targetType: 'concept', conceptId: null }
  assert.deepEqual(adapter.targetOf(tab), { kind: 'paper2code', id: 'doc-A', label: 'Paper A' })
  assert.equal(adapter.targetOf({ kind: 'page', target: 'graph' }), null)
})

test('a paper2code text quote goes out inside the question', () => {
  const adapter = createPaper2CodeAdapter({ page: () => null })
  const target = { kind: 'paper2code', id: 'doc-A', label: 'Paper A' }
  const context = adapter.getContext(target)
  const content = adapter.applyQuote(target, { text: 'the answer said 42' }, 'why 42?', context)
  assert.ok(content.includes('the answer said 42') && content.includes('why 42?'))
  assert.equal(context.quote, undefined)
})

test('off-screen document and graph targets send whole-target context', () => {
  const live = { docId: 'doc-A', currentPage: 5, totalPages: 9, selectedText: 'x' }
  const doc = createDocumentAdapter({ tabs: { documentRuntime: () => ({ getAiContext: () => live }) } })
  const target = { kind: 'document', id: 'doc-A' }
  assert.equal(doc.getContext(target).currentPage, 5)
  assert.deepEqual(doc.getContext(target, { onScreen: false }), { docId: 'doc-A', totalPages: 9 })
  assert.equal(doc.scopeLabel(target, { onScreen: false }), '')
  const graph = createGraphAdapter({ graph: () => ({ isMounted: () => true, getAiContext: () => ({ nodeLabel: 'Paper One', primaryDocId: 'p1' }) }) })
  assert.equal(graph.getContext({ kind: 'graph', id: 'graph' }).primaryDocId, 'p1')
  assert.deepEqual(graph.getContext({ kind: 'graph', id: 'graph' }, { onScreen: false }), {})
})

test('page adapter: one target per page kind and workspace mode', () => {
  let mode = 'research'
  const adapter = createPageAdapter({ kind: 'library', mode: () => mode, label: () => '논문 라이브러리', context: () => null })
  assert.deepEqual(PAGE_KINDS, ['library', 'dashboard', 'history', 'notes'])
  assert.deepEqual(adapter.targetOf({ kind: 'page', target: 'library' }), { kind: 'library', id: 'research', label: '논문 라이브러리' })
  assert.equal(adapter.targetOf({ kind: 'page', target: 'notes' }), null)
  mode = 'general'
  assert.equal(adapter.targetOf({ kind: 'page', target: 'library' }).id, 'general')
})

test('page adapter: a citation opens its own document at the quote', () => {
  const opened = []
  const adapter = createPageAdapter({ kind: 'library', mode: () => 'research', label: () => '', context: () => null, navigate: hash => opened.push(hash) })
  adapter.onCitation({}, { dataset: { pageCitation: '7' } })
  adapter.onCitation({}, { dataset: { docId: 'doc/1', pageCitation: '7', evidenceQuote: 'q'.repeat(900) } })
  assert.equal(opened.length, 1)
  const params = new URLSearchParams(opened[0].split('?')[1])
  assert.deepEqual([params.get('id'), params.get('page'), params.get('quote').length, params.get('occurrence')], ['doc/1', '7', 300, '1'])
})

test('page adapter: live state only for the mode on screen', () => {
  const live = { selectedDocIds: ['a'], visibleDocIds: ['a', 'b'] }
  const adapter = createPageAdapter({ kind: 'library', mode: () => 'research', label: () => '', context: () => live })
  assert.deepEqual(adapter.getContext({ kind: 'library', id: 'research' }), live)
  assert.deepEqual(adapter.getContext({ kind: 'library', id: 'general' }), {})
  assert.deepEqual(adapter.getContext({ kind: 'library', id: 'research' }, { onScreen: false }), {})
})

test('page adapter keeps selected/visible ids within the server caps', async () => {
  let body
  const realFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => { body = JSON.parse(init.body); return { ok: false, status: 500, json: async () => ({}), text: async () => '' } }
  try {
    const adapter = createPageAdapter({ kind: 'library', mode: () => 'research', label: k => k, context: () => null, composerTools: {} })
    const ids = n => Array.from({ length: n }, (_, i) => `d${i}`)
    await adapter.stream({ target: { id: 'research' }, messages: [], context: { selectedDocIds: ids(600), visibleDocIds: ids(6000) }, onError() {} })
    assert.equal(body.selected_doc_ids.length, 500)
    assert.equal(body.visible_doc_ids.length, 5000)
  } finally { globalThis.fetch = realFetch }
})

test('compare docs drop removed papers but the request keeps the full set', async () => {
  const adapter = createCompareAdapter({ docTitle: id => `Title ${id}` })
  const target = { kind: 'compare', id: 'a,b,c' }
  assert.deepEqual(adapter.docs(target, { excluded: new Set(['b']) }), [{ id: 'a', title: 'Title a' }, { id: 'c', title: 'Title c' }])
  let body
  const realFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => { body = JSON.parse(init.body); return { ok: false, status: 500, json: async () => ({}), text: async () => '' } }
  try {
    await adapter.stream({ target, messages: [], context: { excludedDocIds: ['b'] }, onError() {} })
    assert.deepEqual([body.doc_ids, body.excluded_doc_ids], [['a', 'b', 'c'], ['b']])
  } finally { globalThis.fetch = realFetch }
})

test('whiteboard docs take titles from the board, and the last paper always stays', () => {
  const state = createEmptyBoardState()
  addPaperToState(state, { id: 'p1', metadata: { title: 'Paper One' }, total_pages: 1 })
  state.items.f1 = { id: 'f1', type: 'figure', docId: 'p2', caption: 'Loose figure', x: 0, y: 0, w: 10, h: 10 }
  const adapter = createWhiteboardAdapter({ board: () => ({ boardId: 'wb', state, itemIds: null, scope: 'board', count: 2 }), docTitle: id => `Loaded ${id}` })
  const target = { kind: 'whiteboard', id: 'wb' }
  assert.deepEqual(adapter.docs(target), [{ id: 'p1', title: 'Paper One' }, { id: 'p2', title: 'Loaded p2' }])
  const context = adapter.getContext(target, { excluded: new Set(['p2']) })
  assert.deepEqual([context.docIds, context.text], [['p1'], 'Paper: Paper One'])
  assert.deepEqual(adapter.docs(target, { excluded: new Set(['p1', 'p2']) }).map(doc => doc.id), ['p1', 'p2'])
})

test('a graph node without its own paper sends neither its label nor its text', () => {
  const live = {
    nodeId: 'note:p1:n1', nodeType: 'note', nodeLabel: 'Secret note', graphContext: 'Focused Note: secret', primaryDocId: 'p1', relatedDocIds: ['p2'],
    papers: [{ id: 'p1', title: 'Paper One' }, { id: 'p2', title: 'Paper Two' }], paperCount: 2,
  }
  const adapter = createGraphAdapter({ graph: () => ({ isMounted: () => true, getAiContext: () => live }) })
  const context = adapter.getContext({ kind: 'graph', id: 'graph' }, { excluded: new Set(['p1']) })
  assert.doesNotMatch(JSON.stringify(context), /secret|p1/i)
  assert.deepEqual(context.relatedDocIds, ['p2'])
})

test('documentAdapter, compareAdapter, and graphAdapter forward requested_skills and visual_format when set and omit them otherwise', async () => {
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, body: JSON.parse(init.body) })
    return new Response('event: done\ndata: {}\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  }
  try {
    const docAdapter = createDocumentAdapter({ tabs: { documentRuntime: () => null }, loadDocument: async () => ({}) })
    const cmpAdapter = createCompareAdapter({ docTitle: id => id })
    const graphAdapter = createGraphAdapter({ graph: () => ({ isMounted: () => false }) })

    const run = (adapter, target, context) => new Promise((resolve, reject) => adapter.stream({
      target,
      messages: [{ role: 'user', content: 'draw' }],
      context,
      onToken() {},
      onDone: resolve,
      onError: reject,
    }))

    await run(docAdapter, { kind: 'document', id: 'd1' }, { requestedSkills: ['a2ui'], visualFormat: 'sandbox' })
    await run(cmpAdapter, { kind: 'compare', id: 'd1,d2' }, { requestedSkills: ['a2ui'], visualFormat: 'sandbox' })
    await run(graphAdapter, { kind: 'graph', id: 'graph' }, { requestedSkills: ['a2ui'], visualFormat: 'sandbox' })

    assert.equal(calls[0].url, '/api/chat/stream')
    assert.deepEqual(calls[0].body.requested_skills, ['a2ui'])
    assert.equal(calls[1].url, '/api/chat/compare/stream')
    assert.deepEqual(calls[1].body.requested_skills, ['a2ui'])
    assert.equal(calls[2].url, '/api/chat/graph/stream')
    assert.deepEqual(calls[2].body.requested_skills, ['a2ui'])
    assert.deepEqual(calls.map(call => call.body.visual_format), ['sandbox', 'sandbox', 'sandbox'])

    await run(docAdapter, { kind: 'document', id: 'd1' }, { requestedSkills: [] })
    await run(cmpAdapter, { kind: 'compare', id: 'd1,d2' }, { requestedSkills: [] })
    await run(graphAdapter, { kind: 'graph', id: 'graph' }, { requestedSkills: [] })

    assert.equal(Object.hasOwn(calls[3].body, 'requested_skills'), false)
    assert.equal(Object.hasOwn(calls[4].body, 'requested_skills'), false)
    assert.equal(Object.hasOwn(calls[5].body, 'requested_skills'), false)
    assert.ok(calls.slice(3).every(call => !Object.hasOwn(call.body, 'visual_format')))
  } finally {
    globalThis.fetch = realFetch
  }
})
