import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { streamChatAPI } from '../src/api.js'
import { CAUSES, describeChatError } from '../src/aiPanel/errorCard.js'

const failWith = async respond => {
  const original = globalThis.fetch
  globalThis.fetch = respond
  try {
    return await new Promise((resolve, reject) => streamChatAPI('doc', [], () => {}, () => reject(new Error('no error')), resolve))
  } finally { globalThis.fetch = original }
}
const sse = payload => new Response(`event: error\ndata: ${JSON.stringify(payload)}\n\nevent: done\ndata: {"failed":true}\n\n`,
  { headers: { 'Content-Type': 'text/event-stream' } })

test('a stream error carries its cause to the card', async () => {
  const error = await failWith(async () => sse({ code: 'quota_exceeded', params: { provider: 'Codex', reset_text: '3:45 PM' }, message: 'raw' }))
  const info = describeChatError(error)
  assert.equal(info.known, true)
  assert.equal(info.settings, true)
  assert.equal(info.provider, 'Codex')
  assert.equal(info.reset, '3:45 PM')
  assert.equal(info.detail, 'raw')
})

test('an outdated CLI names its update command, except in Lab Mode', () => {
  const error = params => Object.assign(new Error('x'), { code: 'client_outdated', params })
  assert.equal(describeChatError(error({ provider: 'Codex' })).command, 'codex update')
  assert.equal(describeChatError(error({ provider: 'Codex', lab: true })).command, '')
})

test('raw ids and CLI labels do not reach the card', () => {
  const provider = (code, value) => describeChatError(Object.assign(new Error('x'), { code, params: { provider: value } })).provider
  assert.equal(provider('cli_response_timeout', 'Codex CLI'), 'Codex')
  assert.equal(provider('external_processing_blocked', 'claude_code'), '')
})

test('failures without a provider cause are told apart', async () => {
  const offline = await failWith(async () => { throw new TypeError('Failed to fetch') })
  assert.equal(offline.code, 'network')
  assert.equal(describeChatError(offline).known, true)
  const limited = await failWith(async () => new Response('{"detail":"too many"}', { status: 429 }))
  assert.equal(describeChatError(limited).known, true)
  assert.equal(describeChatError(limited).settings, false)
  const unknown = describeChatError(await failWith(async () => sse({ code: 'generation_failed', message: 'boom' })))
  assert.equal(unknown.known, false)
  assert.equal(unknown.detail, 'boom')
})

test('every cause has a title and advice in the base locale', () => {
  const messages = JSON.parse(readFileSync(new URL('../src/locales/en/errors.json', import.meta.url)))
  for (const [code, { title }] of Object.entries(CAUSES)) {
    assert.ok(messages[code], `errors:${code}`)
    assert.ok(messages[`title.${title || code}`], `errors:title.${title || code}`)
  }
})
