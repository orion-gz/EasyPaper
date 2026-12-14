import test from 'node:test'
import assert from 'node:assert/strict'

import { createPanelState } from '../src/aiPanel/panelState.js'

const memory = () => {
  const data = new Map()
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) }
}
const A = { kind: 'document', id: 'doc-a', label: 'A' }
const B = { kind: 'document', id: 'doc-b', label: 'B' }
const conv = (target, id) => ({ id, kind: target.kind, target: target.id, title: id })

test('focus shows the last conversation of the target', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  assert.equal(s.get().conversationId, null)
  s.pick(conv(A, 'c1'))
  s.focus(B)
  assert.equal(s.get().target.id, 'doc-b')
  assert.equal(s.get().conversationId, null)
  s.focus(A)
  assert.equal(s.get().conversationId, 'c1')
})

test('last conversation survives a reload through storage', () => {
  const storage = memory()
  createPanelState({ storage }).focus(A)
  const first = createPanelState({ storage })
  first.focus(A)
  first.created(conv(A, 'c7'))
  const second = createPanelState({ storage })
  second.focus(A)
  assert.equal(second.get().conversationId, 'c7')
})

test('broken storage is ignored', () => {
  const s = createPanelState({ storage: { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } } })
  s.focus(A)
  s.created(conv(A, 'c1'))
  assert.equal(s.get().conversationId, 'c1')
})

test('list pick stays until the next focus change', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  s.pick(conv(B, 'b1'))
  assert.equal(s.get().pinned, true)
  assert.equal(s.get().target.id, 'doc-b')
  assert.equal(s.get().conversationId, 'b1')
  s.focus(A)
  assert.equal(s.get().pinned, false)
  assert.equal(s.get().target.id, 'doc-a')
})

test('test_stream_finishes_into_origin_conversation', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  s.created(conv(A, 'c1'))
  const token = s.beginStream()
  s.focus(B)
  assert.equal(s.isShowing(token), false)
  assert.equal(token.conversationId, 'c1')
  s.focus(A)
  assert.equal(s.isShowing(token), true)
  assert.equal(s.activeStream(), token)
  s.endStream(token)
  assert.equal(s.activeStream(), null)
})

test('test_quote_retargets_to_quoting_document', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(B)
  s.pick(conv(B, 'b1'))
  s.quote(A, { text: 'q', page: 2 })
  assert.equal(s.get().target.id, 'doc-a')
  assert.equal(s.get().pinned, false)
  assert.deepEqual(s.get().quote, { text: 'q', page: 2 })
  s.focus(B)
  assert.equal(s.get().quote, null)
})

test('draft bound to new conversation id when created arrives', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  const t = s.beginStream()
  s.created(conv(A, 'c9'), t)
  assert.equal(t.conversationId, 'c9')
  assert.equal(s.get().conversationId, 'c9')
})

test('created after switching away binds the stream draft, not the shown view', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  const t = s.beginStream()
  s.focus(B)
  s.created(conv(A, 'c9'), t)
  assert.equal(s.get().conversationId, null)
  assert.equal(t.conversationId, 'c9')
  s.focus(A)
  assert.equal(s.get().conversationId, 'c9')
  assert.equal(s.isShowing(t), true)
})

test('startNew shows an empty conversation on the same target', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  s.created(conv(A, 'c1'))
  s.startNew()
  assert.equal(s.get().conversationId, null)
  assert.equal(s.get().target.id, 'doc-a')
})

test('forget drops a deleted conversation everywhere', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  s.created(conv(A, 'c1'))
  s.forget('c1')
  assert.equal(s.get().conversationId, null)
  s.focus(B)
  s.focus(A)
  assert.equal(s.get().conversationId, null)
})

test('focus(null) shows no target', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(null)
  assert.equal(s.get().target, null)
  assert.equal(s.get().conversationId, null)
})

test('test_quote_on_shown_target_keeps_the_shown_conversation', () => {
  const s = createPanelState({ storage: memory() })
  s.focus(A)
  s.pick(conv(A, 'a1'))
  s.startNew()
  s.quote(A, { text: 'q' })
  assert.equal(s.get().conversationId, null)
  assert.deepEqual(s.get().quote, { text: 'q' })
})

test('enter shows a conversation on the same target and keeps the quote', () => {
  const s = createPanelState({ storage: null })
  s.quote(A, { text: 'q' })
  const before = s.current()
  s.enter('conv-1')
  assert.notEqual(s.current(), before)
  assert.deepEqual([s.get().conversationId, s.get().quote?.text, s.get().pinned], ['conv-1', 'q', false])
  s.focus(B)
  s.focus(A)
  assert.equal(s.get().conversationId, 'conv-1')
})
