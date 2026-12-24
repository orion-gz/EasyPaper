import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_SKILLS,
  availableSkillsForTarget,
  buildSandboxBridgeContext,
  extractInlineSlashSkillTrigger,
  listSlashCommands,
  resolveSubmissionSkills,
  surfaceForTargetKind,
} from '../src/aiPanel/skillComposer.js'
import { sanitizeSandboxBridgeAction } from '../src/a2ui/sandboxVisualHost.js'

test('surfaceForTargetKind and availableSkillsForTarget gate surfaces and enableUi setting', () => {
  assert.equal(surfaceForTargetKind('document'), 'single')
  assert.equal(surfaceForTargetKind('compare'), 'compare')
  assert.equal(surfaceForTargetKind('graph'), 'graph')
  assert.equal(surfaceForTargetKind('whiteboard'), null)
  assert.equal(surfaceForTargetKind('library'), null)

  assert.deepEqual(
    availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: true }).map(s => s.name),
    ['a2ui'],
  )
  assert.deepEqual(availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: false }), [])
  assert.deepEqual(availableSkillsForTarget(DEFAULT_SKILLS, 'whiteboard', { enableUi: true }), [])
})

test('availableSkillsForTarget respects user_invocable, compare/graph surfaces, and optional setting_flag', () => {
  const mixed = [
    ...DEFAULT_SKILLS,
    {
      name: 'internal_only',
      description: 'Hidden helper',
      surfaces: ['single', 'compare', 'graph'],
      user_invocable: false,
      setting_flag: null,
    },
    {
      name: 'critique',
      description: 'Critique method',
      surfaces: ['compare'],
      user_invocable: true,
      setting_flag: null,
    },
  ]
  assert.deepEqual(
    availableSkillsForTarget(mixed, 'compare', { enableUi: true }).map(s => s.name),
    ['a2ui', 'critique'],
  )
  assert.deepEqual(
    availableSkillsForTarget(mixed, 'compare', { enableUi: false }).map(s => s.name),
    ['critique'],
  )
  assert.deepEqual(
    availableSkillsForTarget(mixed, 'graph', { enableUi: true }).map(s => s.name),
    ['a2ui'],
  )
  assert.deepEqual(availableSkillsForTarget(null, 'document', { enableUi: true }), [])
})

test('extractInlineSlashSkillTrigger activates chip on trailing whitespace only', () => {
  const avail = availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: true })
  assert.equal(extractInlineSlashSkillTrigger('/a2ui', avail), null)
  assert.deepEqual(extractInlineSlashSkillTrigger('/a2ui ', avail), { skillName: 'a2ui', visualFormat: 'a2ui', remainder: '' })
  assert.deepEqual(extractInlineSlashSkillTrigger('/A2UI draw net', avail), { skillName: 'a2ui', visualFormat: 'a2ui', remainder: 'draw net' })
  assert.equal(extractInlineSlashSkillTrigger('/other ', avail), null)
  assert.equal(extractInlineSlashSkillTrigger('hello /a2ui ', avail), null)
})

test('resolveSubmissionSkills merges active chip and slash prefix and handles bare /a2ui', () => {
  const avail = availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: true })
  assert.deepEqual(
    resolveSubmissionSkills('/a2ui 모델 구조 그려줘', new Set(), avail),
    { requestedSkills: ['a2ui'], visualFormat: 'a2ui', text: '모델 구조 그려줘', activateOnly: false },
  )
  assert.deepEqual(
    resolveSubmissionSkills('/a2ui', new Set(), avail),
    { requestedSkills: ['a2ui'], visualFormat: 'a2ui', text: '', activateOnly: true },
  )
  assert.deepEqual(
    resolveSubmissionSkills('/A2UI   ', new Set(), avail),
    { requestedSkills: ['a2ui'], visualFormat: 'a2ui', text: '', activateOnly: true },
  )
  assert.deepEqual(
    resolveSubmissionSkills('Draw it', new Set(['a2ui']), avail),
    { requestedSkills: ['a2ui'], visualFormat: null, text: 'Draw it', activateOnly: false },
  )
  assert.deepEqual(
    resolveSubmissionSkills('/a2ui Draw it', new Set(['a2ui']), avail),
    { requestedSkills: ['a2ui'], visualFormat: 'a2ui', text: 'Draw it', activateOnly: false },
  )
  assert.deepEqual(
    resolveSubmissionSkills('Draw it', new Set(['a2ui']), []),
    { requestedSkills: [], visualFormat: null, text: 'Draw it', activateOnly: false },
  )
})

test('/sandbox runs the a2ui skill in the sandbox format, also over a chip that left the format open', () => {
  const avail = availableSkillsForTarget(DEFAULT_SKILLS, 'document', { enableUi: true })
  assert.deepEqual(extractInlineSlashSkillTrigger('/SANDBOX draw net', avail), { skillName: 'a2ui', visualFormat: 'sandbox', remainder: 'draw net' })
  assert.equal(extractInlineSlashSkillTrigger('/sandbox ', []), null)
  assert.deepEqual(
    resolveSubmissionSkills('/sandbox', new Set(), avail),
    { requestedSkills: ['a2ui'], visualFormat: 'sandbox', text: '', activateOnly: true },
  )
  assert.deepEqual(
    resolveSubmissionSkills('/sandbox Draw it', new Set(['a2ui']), avail),
    { requestedSkills: ['a2ui'], visualFormat: 'sandbox', text: 'Draw it', activateOnly: false },
  )
})

test('listSlashCommands lists every skill for `/` and narrows the list while a name is typed', () => {
  const outline = { name: 'outline', description: 'Write an outline.', surfaces: ['single'], user_invocable: true }
  const avail = availableSkillsForTarget([...DEFAULT_SKILLS, outline], 'document', { enableUi: true })
  const names = (text, prefs = { enableSandboxVisual: true }) => listSlashCommands(text, avail, prefs).map(command => command.name)
  assert.deepEqual(names('/'), ['a2ui', 'sandbox', 'outline'])
  assert.deepEqual(names('/S'), ['sandbox'])
  assert.deepEqual(names('/a2ui'), ['a2ui'])
  for (const text of ['', 'hello', 'hello /', '/ ', '/sandbox draw', '/nope', '/a2ui/file.py']) assert.deepEqual(names(text), [], text)
  assert.deepEqual(names('/', { enableSandboxVisual: false }), ['a2ui', 'outline'])
  assert.deepEqual(listSlashCommands('/', [], { enableSandboxVisual: true }), [])
  assert.equal(listSlashCommands('/out', avail, {})[0].description, 'Write an outline.')
})

test('buildSandboxBridgeContext always returns a Set enforcing compare/graph exclusions and off-screen strict deny', () => {
  const docCtx = buildSandboxBridgeContext({
    target: { kind: 'document', id: 'd1' },
    adapter: { getContext: () => ({ docId: 'd1' }) },
    contextOptions: { onScreen: true, excluded: new Set() },
    totalPages: 12,
  })
  assert.ok(docCtx.allowedDocIds instanceof Set)
  assert.deepEqual([...docCtx.allowedDocIds], ['d1'])
  assert.equal(docCtx.defaultDocId, 'd1')
  assert.deepEqual(docCtx.totalPagesByDoc, { d1: 12 })

  const cmpCtx = buildSandboxBridgeContext({
    target: { kind: 'compare', id: 'd1,d2' },
    adapter: { docs: () => [{ id: 'd1', title: 'One' }], getContext: () => ({}) },
    contextOptions: { onScreen: true, excluded: new Set(['d2']) },
    totalPages: 0,
  })
  assert.ok(cmpCtx.allowedDocIds instanceof Set)
  assert.deepEqual([...cmpCtx.allowedDocIds], ['d1'])
  assert.equal(cmpCtx.defaultDocId, null)
  assert.equal(sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', doc_id: 'd2', page_num: 1 }, cmpCtx), null)

  const cmpFallbackCtx = buildSandboxBridgeContext({
    target: { kind: 'compare', id: 'd1,d2' },
    adapter: {},
    contextOptions: { onScreen: true, excluded: new Set() },
    totalPages: 0,
  })
  assert.ok(cmpFallbackCtx.allowedDocIds instanceof Set)
  assert.deepEqual([...cmpFallbackCtx.allowedDocIds], ['d1', 'd2'])
  assert.equal(cmpFallbackCtx.defaultDocId, null)

  const graphCtx = buildSandboxBridgeContext({
    target: { kind: 'graph', id: 'graph' },
    adapter: {
      docs: () => [{ id: 'g1', title: 'G1' }, { id: 'g2', title: 'G2' }],
      getContext: () => ({ primaryDocId: 'g1' }),
    },
    contextOptions: { onScreen: true, excluded: new Set() },
    totalPages: 0,
  })
  assert.ok(graphCtx.allowedDocIds instanceof Set)
  assert.deepEqual([...graphCtx.allowedDocIds], ['g1', 'g2'])
  assert.equal(graphCtx.defaultDocId, 'g1')
  assert.deepEqual(
    sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', page_num: 3 }, graphCtx),
    { scope: 'local', name: 'jump_page', doc_id: 'g1', page_num: 3 },
  )

  const offscreenGraphCtx = buildSandboxBridgeContext({
    target: { kind: 'graph', id: 'graph' },
    adapter: { docs: () => [], getContext: () => ({}) },
    contextOptions: { onScreen: false, excluded: new Set() },
    totalPages: 0,
  })
  assert.ok(offscreenGraphCtx.allowedDocIds instanceof Set)
  assert.equal(offscreenGraphCtx.allowedDocIds.size, 0)
  assert.equal(offscreenGraphCtx.defaultDocId, null)
  assert.equal(
    sanitizeSandboxBridgeAction({ scope: 'local', name: 'jump_page', doc_id: 'any', page_num: 1 }, offscreenGraphCtx),
    null,
  )

  const otherCtx = buildSandboxBridgeContext({
    target: { kind: 'whiteboard', id: 'wb1' },
    adapter: { docs: () => [{ id: 'w1' }], getContext: () => ({}) },
    contextOptions: { onScreen: true },
    totalPages: 0,
  })
  assert.ok(otherCtx.allowedDocIds instanceof Set)
  assert.equal(otherCtx.allowedDocIds.size, 0)
  assert.equal(otherCtx.defaultDocId, null)
})
