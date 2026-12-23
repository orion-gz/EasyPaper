import assert from 'node:assert/strict'
import test from 'node:test'

import { deleteLibraryDoc, fetchLibrary, invalidateLibraryGetCache, loadView } from '../src/library.js'

test('성공한 mutation 뒤 공유 GET 캐시를 무효화한다', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return {
      ok: true,
      async json() {
        return { documents: [{ id: `call-${calls}` }] }
      },
    }
  }

  try {
    invalidateLibraryGetCache()
    const first = await fetchLibrary()
    const second = await fetchLibrary()
    assert.equal(calls, 1)
    assert.deepEqual(second, first)

    await deleteLibraryDoc('doc-1')
    const refreshed = await fetchLibrary()
    assert.equal(calls, 3)
    assert.equal(refreshed.documents[0].id, 'call-3')
  } finally {
    globalThis.fetch = originalFetch
    invalidateLibraryGetCache()
  }
})

/** Opens the view "page" once and records what appeared on screen, in order. */
async function openView(load, options = {}) {
  const screen = []
  await loadView('page', {
    load,
    show: (data, { refreshed }) => { screen.push(refreshed ? ['redrawn', data] : ['drawn', data]) },
    showPlaceholder: () => screen.push('placeholder'),
    showStale: () => screen.push('stale notice'),
    ...options,
  })
  return screen
}

test('a page opened again shows its last data first and redraws only when it changed', async () => {
  invalidateLibraryGetCache()
  assert.deepEqual(await openView(async () => ({ data: [1] })), ['placeholder', ['drawn', [1]]])
  assert.deepEqual(await openView(async () => ({ data: [1] })), [['drawn', [1]]])
  assert.deepEqual(await openView(async () => ({ data: [2] })), [['drawn', [1]], ['redrawn', [2]]])
  assert.deepEqual(await openView(async () => ({ data: [2] })), [['drawn', [2]]])
  // After an edit the page waits for the server.
  assert.deepEqual(await openView(async () => ({ data: [2] }), { useSnapshot: false }), ['placeholder', ['drawn', [2]]])
})

test('an edit or a logout drops the last data, also while a page is loading', async () => {
  invalidateLibraryGetCache()
  await openView(async () => ({ data: ['old account'] }))
  invalidateLibraryGetCache({ keepSnapshots: true })
  assert.deepEqual((await openView(async () => ({ data: ['old account'] })))[0], ['drawn', ['old account']])
  invalidateLibraryGetCache()
  assert.equal((await openView(async () => {
    invalidateLibraryGetCache()
    return { data: ['old account'] }
  }))[0], 'placeholder')
  assert.equal((await openView(async () => ({ data: [] })))[0], 'placeholder')
})

test('an edit during the refresh is not undone by the older answer', async () => {
  invalidateLibraryGetCache()
  await openView(async () => ({ data: ['unread'] }))
  assert.deepEqual(await openView(async () => {
    invalidateLibraryGetCache()
    return { data: ['older answer'] }
  }), [['drawn', ['unread']]])
  assert.deepEqual(await openView(async () => ({ data: ['read'] })), ['placeholder', ['drawn', ['read']]])
  invalidateLibraryGetCache()
})

test('a failed or partial refresh keeps the last data and says so', async () => {
  invalidateLibraryGetCache()
  const fail = async () => { throw new Error('offline') }
  await assert.rejects(openView(fail), /offline/)
  // Incomplete data is shown once but never kept.
  assert.deepEqual(await openView(async () => ({ data: [null], partial: true })), ['placeholder', ['drawn', [null]]])
  assert.deepEqual(await openView(async () => ({ data: [1] })), ['placeholder', ['drawn', [1]]])
  assert.deepEqual(await openView(fail), [['drawn', [1]], 'stale notice'])
  assert.deepEqual(await openView(async () => ({ data: [null], partial: true })), [['drawn', [1]], 'stale notice'])
  invalidateLibraryGetCache()
})
