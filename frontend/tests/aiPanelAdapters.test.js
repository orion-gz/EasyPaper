import test from 'node:test'
import assert from 'node:assert/strict'

import { buildCodeChatRequestPayload, createPaper2CodeAdapter, formatQuoteChipLabel } from '../src/aiPanel/paper2codeAdapter.js'
import { createDocumentAdapter } from '../src/aiPanel/documentAdapter.js'
import { createGraphAdapter } from '../src/aiPanel/graphAdapter.js'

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
