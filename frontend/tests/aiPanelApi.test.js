import test from 'node:test'
import assert from 'node:assert/strict'

import {
  deleteConversationAPI, fetchSkillsAPI, getConversationMessagesAPI, listConversationsAPI, streamChatAPI, streamCompareChatAPI, streamGraphChatAPI,
} from '../src/api.js'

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

test('a stream that ends without done is a lost connection, not an answer', () => withFetch(
  () => sse([['answer', { delta: 'Half' }]]),
  async () => {
    const error = await new Promise((resolve, reject) => streamChatAPI('doc', [], () => {}, () => reject(new Error('done')), resolve))
    assert.equal(error.code, 'network')
  },
))

test('streamGraphChatAPI parses conversation, answer and done events', () => withFetch(
  () => sse([['conversation', { id: 'c1' }], ['answer', { delta: 'Hi ' }], ['answer', { delta: 'there' }], ['done', { answer_message_id: 7 }]]),
  async calls => {
    const events = []
    let text = ''
    const done = await new Promise((resolve, reject) => streamGraphChatAPI({ kind: 'graph', new_conversation: true, messages: [] }, {
      onToken: delta => { text += delta }, onEvent: name => events.push(name), onDone: resolve, onError: reject,
    }))
    assert.equal(calls[0].url, '/api/chat/graph/stream')
    assert.equal(JSON.parse(calls[0].init.body).kind, 'graph')
    assert.deepEqual(events, ['conversation', 'answer', 'answer', 'done'])
    assert.equal(text, 'Hi there')
    assert.equal(done.answer_message_id, 7)
  },
))

test('streamCompareChatAPI posts the body to the compare stream', () => withFetch(
  () => sse([['answer', { delta: 'ok' }], ['done', {}]]),
  async calls => {
    await new Promise((resolve, reject) => streamCompareChatAPI({ doc_ids: ['a', 'b'], messages: [] }, {
      onToken: () => {}, onDone: resolve, onError: reject,
    }))
    assert.equal(calls[0].url, '/api/chat/compare/stream')
    assert.deepEqual(JSON.parse(calls[0].init.body).doc_ids, ['a', 'b'])
  },
))

test('fetchSkillsAPI calls /api/skills with no-store and returns skills array', () => withFetch(
  () => json({
    skills: [{
      name: 'a2ui',
      description: 'Render widgets',
      surfaces: ['single', 'compare', 'graph'],
      user_invocable: true,
      setting_flag: 'enable_ui',
    }],
  }),
  async calls => {
    const skills = await fetchSkillsAPI()
    assert.equal(calls[0].url, '/api/skills')
    assert.equal(calls[0].init.cache, 'no-store')
    assert.deepEqual(skills.map(s => s.name), ['a2ui'])
  },
))

test('fetchSkillsAPI returns empty array when skills field is missing and rejects on HTTP error', async () => {
  await withFetch(() => json({}), async () => {
    assert.deepEqual(await fetchSkillsAPI(), [])
  })
  await withFetch(() => json({ detail: { code: 'unauthorized' } }, 401), async () => {
    await assert.rejects(fetchSkillsAPI(), err => err.status === 401 && err.code === 'unauthorized')
  })
})

test('streamChatAPI forwards requested_skills when non-empty and omits when empty', () => withFetch(
  () => sse([['answer', { delta: 'ok' }], ['done', {}]]),
  async calls => {
    await new Promise((resolve, reject) => streamChatAPI(
      'doc',
      [{ role: 'user', content: 'draw' }],
      () => {},
      resolve,
      reject,
      null,
      { requestedSkills: ['a2ui'] },
    ))
    const withSkills = JSON.parse(calls[0].init.body)
    assert.deepEqual(withSkills.requested_skills, ['a2ui'])

    await new Promise((resolve, reject) => streamChatAPI(
      'doc',
      [{ role: 'user', content: 'plain' }],
      () => {},
      resolve,
      reject,
      null,
      { requestedSkills: [] },
    ))
    const withoutSkills = JSON.parse(calls[1].init.body)
    assert.equal(Object.hasOwn(withoutSkills, 'requested_skills'), false)
  },
))
