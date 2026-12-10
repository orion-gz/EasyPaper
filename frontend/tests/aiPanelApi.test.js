import test from 'node:test'
import assert from 'node:assert/strict'

import { deleteConversationAPI, getConversationMessagesAPI, listConversationsAPI, streamChatAPI } from '../src/api.js'

function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => { calls.push({ url, init }); return handler(url, init) }
  return run(calls).finally(() => { globalThis.fetch = original })
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('list encodes kind and target', () => withFetch(() => json({ conversations: [{ id: 'c1' }] }), async calls => {
  assert.deepEqual(await listConversationsAPI({ kind: 'document', target: 'a b' }), [{ id: 'c1' }])
  assert.equal(calls[0].url, '/api/conversations?kind=document&target=a+b')
  await listConversationsAPI()
  assert.equal(calls[1].url, '/api/conversations')
}))

test('missing conversation rejects with its error code', () => withFetch(
  () => json({ detail: { code: 'conversation_not_found', fallback: 'Conversation not found.' } }, 404),
  async calls => {
    await assert.rejects(getConversationMessagesAPI('gone'), err => err.code === 'conversation_not_found' && err.status === 404)
    assert.equal(calls[0].url, '/api/conversations/gone/messages')
  },
))

test('delete uses DELETE', () => withFetch(() => json({ status: 'deleted' }), async calls => {
  await deleteConversationAPI('c/1')
  assert.equal(calls[0].url, '/api/conversations/c%2F1')
  assert.equal(calls[0].init.method, 'DELETE')
}))

function sse(frames) {
  return new Response(frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
    status: 200, headers: { 'Content-Type': 'text/event-stream' },
  })
}

test('stream sends conversation fields and surfaces the conversation event', () => withFetch(
  () => sse([['conversation', { id: 'c1', title: 'Q' }], ['answer', { delta: 'hi' }], ['done', {}]]),
  async calls => {
    const events = []
    await new Promise((resolve, reject) => streamChatAPI('doc', [{ role: 'user', content: 'Q' }], () => {}, resolve, reject,
      null, { newConversation: true }, (name, payload) => events.push([name, payload])))
    const body = JSON.parse(calls[0].init.body)
    assert.equal(body.new_conversation, true)
    assert.equal(body.conversation_id, undefined)
    assert.deepEqual(events[0], ['conversation', { id: 'c1', title: 'Q' }])
    await new Promise((resolve, reject) => streamChatAPI('doc', [], () => {}, resolve, reject, null, { conversationId: 'c1' }))
    const second = JSON.parse(calls[1].init.body)
    assert.equal(second.conversation_id, 'c1')
    assert.equal(second.new_conversation, undefined)
  },
))

test('stream http error carries the code', () => withFetch(
  () => json({ detail: { code: 'conversation_not_found' } }, 404),
  async () => {
    const err = await new Promise(resolve => streamChatAPI('doc', [], () => {}, () => {}, resolve, null, { conversationId: 'x' }))
    assert.equal(err.code, 'conversation_not_found')
  },
))
