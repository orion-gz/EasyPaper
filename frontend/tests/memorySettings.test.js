import test from 'node:test'
import assert from 'node:assert/strict'

import { createPaper2CodeAdapter } from '../src/aiPanel/paper2codeAdapter.js'
import { streamChatAPI, streamCompareChatAPI, streamEvents, streamGraphChatAPI, streamPageChatAPI, undoMemoryNote } from '../src/api.js'
import { createMemorySettings, memoryEnabled, setMemoryEnabled } from '../src/memorySettings.js'

function withStorage(storage, run) {
  const before = globalThis.localStorage
  globalThis.localStorage = storage
  return Promise.resolve(run()).finally(() => { globalThis.localStorage = before })
}

function memoryStorage() {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) }
}

const blocked = () => { throw new Error('storage is blocked') }

/** The body of every request the callback starts. */
async function requests(run) {
  const original = globalThis.fetch
  const bodies = {}
  globalThis.fetch = async (url, init) => {
    bodies[url] = JSON.parse(init.body)
    return new Response('event: done\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  }
  try {
    await Promise.all(run().map(start => new Promise((resolve, reject) => start({ onToken() {}, onDone: resolve, onError: reject }))))
  } finally { globalThis.fetch = original }
  return bodies
}

const everyChat = () => [
  handlers => streamChatAPI('doc', [], handlers.onToken, handlers.onDone, handlers.onError),
  handlers => streamCompareChatAPI({ doc_ids: ['a', 'b'] }, handlers),
  handlers => streamGraphChatAPI({ kind: 'graph' }, handlers),
  handlers => streamPageChatAPI({ kind: 'library' }, handlers),
  handlers => createPaper2CodeAdapter({ modelSelection: () => ({}) }).stream({ target: { id: 'doc' }, messages: [], context: {}, ...handlers }),
  handlers => streamEvents('/writing/related', {}, handlers),
]

test('memory is on until it is turned off, and every chat request says so', () => withStorage(memoryStorage(), async () => {
  const useMemory = async () => Object.fromEntries(Object.entries(await requests(everyChat)).map(([url, body]) => [url, body.use_memory]))
  const all = value => ({
    '/api/chat/stream': value, '/api/chat/compare/stream': value, '/api/chat/graph/stream': value, '/api/chat/page/stream': value,
    '/api/paper2code/doc/chat/stream': value, '/api/writing/related': undefined,
  })
  assert.equal(memoryEnabled(), true)
  assert.deepEqual(await useMemory(), all(true))
  setMemoryEnabled(false)
  assert.deepEqual(await useMemory(), all(false))
  setMemoryEnabled(true)
  assert.equal(memoryEnabled(), true)
}))

test('undoing a note reverses what was done with it', async () => {
  const original = globalThis.fetch
  const sent = []
  globalThis.fetch = async (url, { method, body }) => { sent.push([method, url, body && JSON.parse(body)]); return Response.json(null) }
  try {
    await undoMemoryNote({ action: 'added', id: 4, text: 'New' })
    await undoMemoryNote({ action: 'changed', id: 5, text: 'New', before: 'Old' })
    await undoMemoryNote({ action: 'dropped', id: 6, text: 'Old', before: 'Old', source: 'ai' })
  } finally { globalThis.fetch = original }
  assert.deepEqual(sent, [
    ['DELETE', '/api/memory/notes/4', undefined],
    ['PATCH', '/api/memory/notes/5', { text: 'Old' }],
    ['POST', '/api/memory/notes', { text: 'Old', source: 'ai' }],
  ])
})

function fakeRoot() {
  const toggle = { checked: false, addEventListener(name, run) { this[name] = run } }
  const counts = { textContent: '' }
  const other = { addEventListener() {}, replaceChildren() {} }
  return { toggle, counts, querySelector: name => ({ '#setting-chat-memory': toggle, '#memory-counts': counts })[name] || other }
}

test('the switch shows what the chats will do', () => withStorage(memoryStorage(), async () => {
  const root = fakeRoot()
  const settings = createMemorySettings(root, { load: async () => { throw new Error('No connection') } })
  await settings.refresh()
  assert.equal(root.toggle.checked, true)
  assert.equal(root.counts.textContent, 'No connection')
  root.toggle.checked = false
  root.toggle.change()
  assert.equal(memoryEnabled(), false)
}))

test('blocked storage leaves memory on, and the switch does not claim otherwise', () => withStorage({ getItem: blocked, setItem: blocked }, async () => {
  const root = fakeRoot()
  await createMemorySettings(root, { load: async () => ({ counts: {}, notes: [], used: 0, limit: 2000 }) }).refresh()
  root.toggle.checked = false
  root.toggle.change()
  assert.equal(root.toggle.checked, true)
}))
