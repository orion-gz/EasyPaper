import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LANGUAGE_OPTIONS,
  remapCommentAnchors,
  isConceptDirty,
  isProjectStale,
  hasUserWork,
  filterPapers,
  commentsForTarget,
} from '../src/paper2code/paper2codeModel.js'
import {
  fetchPaper2CodePapersAPI,
  fetchPaper2CodeEligibilityAPI,
  fetchPaper2CodeProjectAPI,
  streamPaper2CodeGenerateAPI,
  streamPaper2CodeFullExampleAPI,
  subscribePaper2CodeEventsAPI,
  cancelPaper2CodeTaskAPI,
  saveConceptCodeAPI,
  saveFullExampleCodeAPI,
  createCommentAPI,
  updateCommentAPI,
  deleteCommentAPI,
  fetchCodeChatHistoryAPI,
  clearCodeChatHistoryAPI,
  streamCodeChatAPI,
} from '../src/paper2code/paper2codeApi.js'

test('LANGUAGE_OPTIONS exposes domain languages with non-empty id, label, and ext', () => {
  assert.ok(Array.isArray(LANGUAGE_OPTIONS))
  const byId = new Map(LANGUAGE_OPTIONS.map((item) => [item.id, item]))
  for (const id of ['python', 'cpp', 'c', 'cuda', 'rust', 'julia', 'typescript', 'javascript', 'java', 'go', 'r', 'matlab']) {
    const entry = byId.get(id)
    assert.ok(entry, `expected language ${id}`)
    assert.ok(entry.label && typeof entry.label === 'string')
    assert.ok(entry.ext && typeof entry.ext === 'string')
  }
})

test('remapCommentAnchors shifts lines down on insert and clamps on deletion (Review Focus #4)', () => {
  const comments = [
    { id: 'm1', line_start: 2, line_end: 2, content: 'keep' },
    { id: 'm2', line_start: 5, line_end: 7, content: 'shift' },
  ]
  const snapshot = JSON.stringify(comments)

  // Insert 3 lines at line 3 -> m1 unchanged, m2 shifts to 8..10
  const afterInsert = remapCommentAnchors(comments, [{ fromLine: 3, removedLines: 0, insertedLines: 3 }], 12)
  assert.deepEqual(afterInsert, [
    { id: 'm1', line_start: 2, line_end: 2, content: 'keep' },
    { id: 'm2', line_start: 8, line_end: 10, content: 'shift' },
  ])
  // Input array and items must remain unmutated
  assert.equal(JSON.stringify(comments), snapshot)

  // Delete lines 6..12 leaving only 5 lines -> m2 clamps safely to 5..5
  const afterDelete = remapCommentAnchors(afterInsert, [{ fromLine: 6, removedLines: 7, insertedLines: 0 }], 5)
  assert.deepEqual(afterDelete, [
    { id: 'm1', line_start: 2, line_end: 2, content: 'keep' },
    { id: 'm2', line_start: 5, line_end: 5, content: 'shift' },
  ])
})

test('remapCommentAnchors handles multi-change sequences, replacements, partial deletions, and clamping', () => {
  const comments = [
    { id: 'before', line_start: 1, line_end: 2 },
    { id: 'overlap', line_start: 4, line_end: 8 },
    { id: 'inside', line_start: 6, line_end: 7 },
    { id: 'after', line_start: 10, line_end: 12 },
  ]

  // Delete lines 6..8 in middle of a 15-line file -> 12 lines left
  const afterMiddleDelete = remapCommentAnchors(
    comments,
    [{ fromLine: 6, removedLines: 3, insertedLines: 0 }],
    12,
  )
  assert.deepEqual(afterMiddleDelete, [
    { id: 'before', line_start: 1, line_end: 2 },
    { id: 'overlap', line_start: 4, line_end: 5 },
    { id: 'inside', line_start: 6, line_end: 6 },
    { id: 'after', line_start: 7, line_end: 9 },
  ])

  // Sequential changes: replace line 2 with 3 lines, then delete line 1
  const sequential = remapCommentAnchors(
    [
      { id: 'on2', line_start: 2, line_end: 2 },
      { id: 'on5', line_start: 5, line_end: 6 },
    ],
    [
      { fromLine: 2, removedLines: 1, insertedLines: 3 },
      { fromLine: 1, removedLines: 1, insertedLines: 0 },
    ],
    10,
  )
  assert.deepEqual(sequential, [
    { id: 'on2', line_start: 1, line_end: 1 },
    { id: 'on5', line_start: 6, line_end: 7 },
  ])

  // Out-of-bounds clamping even when changes list is empty and nextLineCount is 1
  const clamped = remapCommentAnchors([{ id: 'oob', line_start: 9, line_end: 4 }], [], 0)
  assert.deepEqual(clamped, [{ id: 'oob', line_start: 1, line_end: 1 }])
})

test('dirty, stale, user-work, paper filter, and target comment filtering', () => {
  assert.equal(isConceptDirty(null), false)
  assert.equal(isConceptDirty({ original_code: 'a', user_code: null }), false)
  assert.equal(isConceptDirty({ original_code: 'a', user_code: 'a' }), false)
  assert.equal(isConceptDirty({ original_code: 'a', user_code: 'b' }), true)
  assert.equal(isConceptDirty({ original_code: 'a', user_code: '' }), true)

  assert.equal(isProjectStale(null, { content_revision: 1 }), false)
  assert.equal(isProjectStale({ content_revision: 2 }, { content_revision: 2 }), false)
  assert.equal(isProjectStale({ content_revision: 1 }, { content_revision: 2 }), true)

  assert.equal(
    hasUserWork({ full_example_user_code: null }, [{ original_code: 'a', user_code: null }], []),
    false,
  )
  assert.equal(
    hasUserWork({ full_example_code: 'x', full_example_user_code: 'x' }, [{ original_code: 'a', user_code: 'a' }], []),
    false,
  )
  assert.equal(
    hasUserWork({ full_example_code: 'x', full_example_user_code: 'y' }, [], []),
    true,
  )
  assert.equal(
    hasUserWork({ full_example_user_code: null }, [{ original_code: 'a', user_code: 'b' }], []),
    true,
  )
  assert.equal(
    hasUserWork({ full_example_user_code: null }, [{ original_code: 'a', user_code: null }], [{ id: '1' }]),
    true,
  )

  const comments = [
    { id: '1', target_type: 'concept', p2c_concept_id: 'c1' },
    { id: '2', target_type: 'concept', p2c_concept_id: 'c2' },
    { id: '3', target_type: 'full_example', p2c_concept_id: null },
  ]
  assert.deepEqual(commentsForTarget(comments, 'concept', 'c1').map((c) => c.id), ['1'])
  assert.deepEqual(commentsForTarget(comments, 'full_example', null).map((c) => c.id), ['3'])

  const papers = [
    { id: 'd1', title: 'Attention Is All You Need', filename: 'attn.pdf', language: 'python', framework: 'PyTorch' },
    { id: 'd2', title: 'Fast Hash Grid', filename: 'ngp.pdf', suggested_language: 'cuda', repo_url: 'https://github.com/org/instant-ngp' },
  ]
  assert.equal(filterPapers(papers, '').length, 2)
  assert.deepEqual(filterPapers(papers, 'pytorch').map((p) => p.id), ['d1'])
  assert.deepEqual(filterPapers(papers, 'instant-ngp').map((p) => p.id), ['d2'])
  assert.deepEqual(filterPapers(papers, 'ngp.pdf').map((p) => p.id), ['d2'])
})

test('paper2codeApi serializes REST payloads and surfaces structured API errors', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    if (url.includes('/cancel')) {
      return new Response(JSON.stringify({ status: 'cancelled', cancelled: true }), { status: 200 })
    }
    if (url.includes('/generate')) {
      return new Response(
        JSON.stringify({
          detail: {
            code: 'paper2code_generation_in_progress',
            params: {},
            fallback: 'Paper2Code generation is already in progress for this document.',
          },
        }),
        { status: 409 },
      )
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }

  await fetchPaper2CodePapersAPI()
  await fetchPaper2CodeEligibilityAPI('doc 1', 'en')
  await fetchPaper2CodeProjectAPI('doc 1')
  await cancelPaper2CodeTaskAPI('doc 1')

  await saveConceptCodeAPI('doc 1', 'c/1', {
    userCode: 'x = 2',
    reset: false,
    commentAnchors: [{ id: 'm1', lineStart: 3, lineEnd: 4 }],
  })
  await saveFullExampleCodeAPI('doc 1', { reset: true, commentAnchors: [{ id: 'm2', line_start: 1, line_end: 2 }] })

  await createCommentAPI('doc 1', { target_type: 'concept', p2c_concept_id: 'c1', line_start: 1, line_end: 1, content: 'hi' })
  await updateCommentAPI('doc 1', 'm1', { content: 'edited' })
  await deleteCommentAPI('doc 1', 'm1')
  await fetchCodeChatHistoryAPI('doc 1')
  await clearCodeChatHistoryAPI('doc 1')

  assert.equal(calls[0].url, '/api/paper2code/papers')
  assert.equal(calls[1].url, '/api/paper2code/doc%201/eligibility?locale=en')
  assert.equal(calls[2].url, '/api/paper2code/doc%201')
  assert.equal(calls[3].url, '/api/paper2code/doc%201/cancel')
  assert.equal(calls[3].options.method, 'POST')

  assert.equal(calls[4].url, '/api/paper2code/doc%201/concepts/c%2F1')
  assert.equal(calls[4].options.method, 'PATCH')
  assert.deepEqual(JSON.parse(calls[4].options.body), {
    reset: false,
    user_code: 'x = 2',
    comment_anchors: [{ id: 'm1', line_start: 3, line_end: 4 }],
  })

  assert.equal(calls[5].url, '/api/paper2code/doc%201/full-example')
  assert.equal(calls[5].options.method, 'PATCH')
  assert.deepEqual(JSON.parse(calls[5].options.body), {
    reset: true,
    user_code: null,
    comment_anchors: [{ id: 'm2', line_start: 1, line_end: 2 }],
  })

  assert.equal(calls[6].url, '/api/paper2code/doc%201/comments')
  assert.equal(calls[6].options.method, 'POST')
  assert.equal(calls[7].url, '/api/paper2code/doc%201/comments/m1')
  assert.equal(calls[7].options.method, 'PATCH')
  assert.equal(calls[8].url, '/api/paper2code/doc%201/comments/m1')
  assert.equal(calls[8].options.method, 'DELETE')
  assert.equal(calls[9].url, '/api/paper2code/doc%201/chat/history')
  assert.equal(calls[10].url, '/api/paper2code/doc%201/chat/history')
  assert.equal(calls[10].options.method, 'DELETE')

  await assert.rejects(
    () => streamPaper2CodeGenerateAPI('doc 1', { language: 'python' }),
    (err) => err.status === 409 && err.code === 'paper2code_generation_in_progress' && /already in progress/i.test(err.message),
  )
})

test('paper2codeApi SSE helpers parse split frames and ignore heartbeats', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  const makeStream = (chunks) =>
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(new TextEncoder().encode(chunk))
        }
        controller.close()
      },
    })

  globalThis.fetch = async (url) => {
    if (url.endsWith('/generate')) {
      return new Response(
        makeStream([
          'event: stage\ndata: {"type":"stage","stage":"extract_concepts","stage_in',
          'dex":1}\n\nevent: heartbeat\ndata: {"type":"heartbeat"}\n\nevent: complete\ndata: {"type":"complete","status":"ready"}\n\n',
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    if (url.endsWith('/full-example')) {
      return new Response(
        makeStream(['event: complete\ndata: {"type":"complete","status":"ready"}\n\n']),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    if (url.endsWith('/events')) {
      return new Response(
        makeStream(['event: snapshot\ndata: {"type":"snapshot","status":"running"}\n\nevent: heartbeat\ndata: {"type":"heartbeat"}\n\n']),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    return new Response(
      makeStream([
        'event: context\ndata: {"mode":"paper2code"}\n\nevent: ans',
        'wer\ndata: {"delta":"Hello"}\n\nevent: done\ndata: {"answer_message_id":42}\n\n',
      ]),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    )
  }

  const genEvents = []
  await streamPaper2CodeGenerateAPI('d1', { language: 'python' }, { onEvent: (ev) => genEvents.push(ev) })
  assert.deepEqual(genEvents.map((e) => e.type), ['stage', 'complete'])

  const feEvents = []
  await streamPaper2CodeFullExampleAPI('d1', { include_user_edits: true }, { onEvent: (ev) => feEvents.push(ev) })
  assert.deepEqual(feEvents.map((e) => e.type), ['complete'])

  const subEvents = []
  await subscribePaper2CodeEventsAPI('d1', { onEvent: (ev) => subEvents.push(ev) })
  assert.deepEqual(subEvents.map((e) => e.type), ['snapshot'])

  const chatEvents = []
  await streamCodeChatAPI('d1', { question: 'Why?' }, { onEvent: (ev) => chatEvents.push(ev) })
  assert.deepEqual(
    chatEvents.map((e) => e.type),
    ['context', 'answer', 'done'],
  )
  assert.equal(chatEvents[1].delta, 'Hello')
})
