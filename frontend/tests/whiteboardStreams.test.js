import test from 'node:test'
import assert from 'node:assert/strict'

import { streamAutoBuildWhiteboardAPI, streamSynthesizeNoteAPI } from '../src/whiteboard/whiteboardApi.js'

const answer = events => async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))

test('a note or board whose stream is cut off is an error, not a finished result', async context => {
  const real = globalThis.fetch
  context.after(() => { globalThis.fetch = real })

  globalThis.fetch = answer([{ token: 'Half ' }, { token: 'a note' }])
  await assert.rejects(streamSynthesizeNoteAPI({}), error => error.code === 'network' && error.partial === 'Half a note')
  globalThis.fetch = answer([{ token: 'A note' }, { done: true }])
  assert.equal(await streamSynthesizeNoteAPI({}), 'A note')

  globalThis.fetch = answer([{ type: 'command', command: { op: 'add' } }])
  await assert.rejects(streamAutoBuildWhiteboardAPI({}), { code: 'network' })
  globalThis.fetch = answer([{ type: 'done', summary: { notes: 1 } }])
  assert.deepEqual(await streamAutoBuildWhiteboardAPI({}), { notes: 1 })
})

test('a note that the model starts again keeps only the new text', async context => {
  const real = globalThis.fetch
  context.after(() => { globalThis.fetch = real })
  globalThis.fetch = answer([
    { token: 'Let me read ' }, { token: 'the file.' }, { token: '', restart: true }, { token: '# Note' }, { done: true },
  ])
  const seen = []
  const text = await streamSynthesizeNoteAPI({}, { onToken: (_token, full) => seen.push(full) })
  assert.equal(text, '# Note')
  assert.deepEqual(seen, ['Let me read ', 'Let me read the file.', '', '# Note'])
})
