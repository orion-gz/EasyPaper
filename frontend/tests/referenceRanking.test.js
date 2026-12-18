import test from 'node:test'
import assert from 'node:assert/strict'
import { citationSource, createReferenceRankingController } from '../src/referenceRanking.js'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const pending = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const paper = { docId: 'one', targetLang: 'ko' }
const ranked = (score = 90) => ({ status: 'complete', top: ['1'], items: {
  1: { score, rank: 1, reason: 'Reason' }, 2: { score: 10, rank: null, reason: '' },
} })

function setup({ automatic = false, ...overrides } = {}) {
  const runs = []
  const controller = createReferenceRankingController({
    fetchRanking: async () => ({ status: 'not_analyzed' }),
    runRanking: async (context, force) => { runs.push([context, force]); return ranked() },
    analyzeItem: async (context, key) => ({ status: 'complete', key, score: 10, rank: null, reason: 'Detail' }),
    isAutomatic: () => automatic, onChange: () => {}, ...overrides,
  })
  return { controller, runs, allowAutomatic: value => { automatic = value } }
}

test('an open paper is ranked once when automatic and never when manual', async () => {
  const automatic = setup({ automatic: true })
  automatic.controller.open(paper, { hasReferences: true })
  assert.equal(automatic.controller.getState().status, 'checking')
  await flush()
  assert.deepEqual(automatic.runs, [[paper, false]])
  assert.deepEqual(automatic.controller.getState().top, ['1'])
  automatic.controller.schedule()
  assert.equal(automatic.runs.length, 1)

  const manual = setup()
  manual.controller.open(paper, { hasReferences: true })
  await flush()
  assert.equal(manual.controller.getState().status, 'not_analyzed')
  assert.equal(manual.runs.length, 0)
  await manual.controller.run()
  assert.equal(manual.controller.getState().status, 'complete')
})

test('turning the switch on ranks the paper that is already open', async () => {
  const { controller, runs, allowAutomatic } = setup()
  controller.open(paper, { hasReferences: true })
  await flush()
  allowAutomatic(true)
  controller.schedule()
  await flush()
  assert.equal(runs.length, 1)
})

test('a stored ranking is reused even when automatic', async () => {
  const { controller, runs } = setup({ automatic: true, fetchRanking: async () => ranked(77) })
  controller.open(paper, { hasReferences: true })
  await flush()
  assert.equal(runs.length, 0)
  assert.equal(controller.getState().items[1].score, 77)
})

test('a failed automatic run is not repeated on its own', async () => {
  let calls = 0
  const { controller } = setup({ automatic: true, runRanking: async () => {
    calls++
    throw Object.assign(new Error('no'), { code: 'external_processing_blocked' })
  } })
  controller.open(paper, { hasReferences: true })
  await flush()
  controller.schedule()
  await flush()
  assert.equal(calls, 1)
  assert.equal(controller.getState().status, 'error')
  assert.equal(controller.getState().error, 'external_processing_blocked')
})

test('a late answer for the previous paper is dropped', async () => {
  const slow = pending()
  const { controller } = setup({ runRanking: async context => { if (context.docId === 'one') await slow.promise; return ranked() } })
  controller.open(paper, { hasReferences: true })
  await flush()
  void controller.run()
  controller.open({ docId: 'two', targetLang: 'ko' }, { hasReferences: true })
  await flush()
  slow.resolve()
  await flush()
  assert.equal(controller.getState().status, 'not_analyzed')
  assert.deepEqual(controller.getState().items, {})
  controller.close()
  assert.equal(controller.getState().status, 'idle')
})

test('another language starts empty and is looked up again', async () => {
  const asked = []
  const { controller } = setup({ fetchRanking: async ({ targetLang }) => {
    asked.push(targetLang)
    return targetLang === 'ko' ? ranked() : { status: 'not_analyzed' }
  } })
  controller.open(paper, { hasReferences: true })
  await flush()
  controller.open({ docId: 'one', targetLang: 'en' }, { hasReferences: true })
  assert.deepEqual(controller.getState().items, {})
  await flush()
  assert.deepEqual(asked, ['ko', 'en'])
  assert.equal(controller.getState().status, 'not_analyzed')
})

test('a paper without references asks nothing', async () => {
  const { controller, runs } = setup({ automatic: true, fetchRanking: () => assert.fail('no request expected') })
  controller.open(paper, { hasReferences: false })
  await flush()
  await controller.run()
  assert.equal(controller.getState().status, 'no_references')
  assert.equal(runs.length, 0)
})

test('ranking again keeps the previous result on screen, also after a failure', async () => {
  const gate = pending()
  const forced = []
  const { controller } = setup({ fetchRanking: async () => ranked(77), runRanking: async (_, force) => {
    forced.push(force)
    await gate.promise
    throw new Error('provider failed')
  } })
  controller.open(paper, { hasReferences: true })
  await flush()
  void controller.run(true)
  assert.equal(controller.getState().status, 'loading')
  assert.equal(controller.getState().items[1].score, 77)
  gate.resolve()
  await flush()
  assert.deepEqual(forced, [true])
  assert.equal(controller.getState().status, 'error')
  assert.deepEqual(controller.getState().top, ['1'])
})

test('explaining one reference only changes that reference', async () => {
  const gate = pending()
  let fail = true
  const { controller } = setup({ fetchRanking: async () => ranked(), analyzeItem: async (_, key) => {
    await gate.promise
    if (fail) throw new Error('provider failed')
    return { status: 'complete', key, score: 10, rank: null, reason: 'Detail' }
  } })
  controller.open(paper, { hasReferences: true })
  await flush()
  const first = controller.analyze('2')
  void controller.analyze('2')
  assert.deepEqual([...controller.getState().pendingKeys], ['2'])
  gate.resolve()
  await first
  assert.deepEqual([...controller.getState().failedKeys], ['2'])
  fail = false
  await controller.analyze('2')
  const state = controller.getState()
  assert.equal(state.items[2].reason, 'Detail')
  assert.equal(state.items[1].score, 90)
  assert.equal(state.pendingKeys.size + state.failedKeys.size, 0)
})

test('explaining a reference of an unranked paper ranks the paper', async () => {
  const { controller, runs } = setup()
  controller.open(paper, { hasReferences: true })
  await flush()
  await controller.analyze('2')
  assert.equal(runs.length, 1)
  assert.equal(controller.getState().status, 'complete')
})

test('authors and year are read around the title', () => {
  assert.deepEqual(citationSource('A. Vaswani, N. Shazeer, et al. “Attention is all you need,” in NeurIPS, 2017, pp. 1–11.', 'Attention is all you need'),
    { authors: 'A. Vaswani, N. Shazeer, et al', year: '2017' })
  assert.deepEqual(citationSource('[3] **Lawhern, V. J. (2018).** EEGNet: a compact network. J. Neural Eng.', 'EEGNet: a compact network'),
    { authors: 'Lawhern, V. J.', year: '2018' })
  assert.deepEqual(citationSource('1234 Deep nets 99999', 'Deep nets'), { authors: '', year: '' })
})
