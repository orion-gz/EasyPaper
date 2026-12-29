import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isValidSurfacePayload,
  createSurfaceStore,
  buildAgentActionPayload,
} from '../src/a2ui/a2uiSurfaceStore.js'

const SAMPLE_SURFACE = {
  version: '1.0',
  surfaceId: 'msg_10',
  catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
  rootId: 'root',
  components: [
    { id: 'root', type: 'Column', children: ['slider', 'summary', 'q1'] },
    { id: 'slider', type: 'Slider', label: 'Temperature', min: 0.1, max: 2.0, step: 0.1, bindPath: '/temp', defaultValue: 0.7 },
    { id: 'summary', type: 'Text', text: '현재 온도: {{ /temp }}', visibleWhen: { path: '/show', equals: true } },
    {
      id: 'q1',
      type: 'ChoiceGroup',
      label: '핵심 기법',
      kind: 'radio',
      bindPath: '/quiz/q1',
      options: [
        { id: 'a', label: 'Sparse Attention' },
        { id: 'b', label: 'Dropout' },
      ],
      defaultValue: 'a',
    },
  ],
  dataModel: { show: false },
}

test('isValidSurfacePayload checks required A2UI v1.0 fields', () => {
  assert.equal(isValidSurfacePayload(SAMPLE_SURFACE), true)
  assert.equal(isValidSurfacePayload(null), false)
  assert.equal(isValidSurfacePayload({ version: '1.0', rootId: 'missing', components: [] }), false)
  assert.equal(isValidSurfacePayload({ version: '1.0', rootId: 'x', components: [{ id: 'y', type: 'Text' }] }), false)
})

test('createSurfaceStore initializes defaults, supports JSON Pointer reads/writes, templates, visibility, and subscriptions', () => {
  const store = createSurfaceStore(SAMPLE_SURFACE)
  assert.equal(store.getAtPath('/temp'), 0.7)
  assert.equal(store.getAtPath('/show'), false)
  assert.equal(store.getAtPath('/quiz/q1'), 'a')
  assert.equal(store.interpolateTemplate('온도={{ /temp }}, 없음={{ /missing }}'), '온도=0.7, 없음=')
  assert.equal(store.evaluateVisibility({ path: '/show', equals: true }), false)

  let notifications = 0
  const unsub = store.subscribe(() => { notifications += 1 })
  store.toggleAtPath('/show')
  assert.equal(store.getAtPath('/show'), true)
  assert.equal(store.evaluateVisibility({ path: '/show', equals: true }), true)
  store.setAtPath('/temp', 1.2)
  assert.equal(store.getAtPath('/temp'), 1.2)
  assert.equal(notifications, 2)
  unsub()
  store.setAtPath('/temp', 1.5)
  assert.equal(notifications, 2)
})

test('applyPatch merges incoming streaming components while preserving user-modified dataModel values', () => {
  const store = createSurfaceStore(SAMPLE_SURFACE)
  store.setAtPath('/temp', 1.4)
  const patched = {
    ...SAMPLE_SURFACE,
    components: [
      ...SAMPLE_SURFACE.components,
      { id: 'extra', type: 'Badge', label: 'Added' },
    ],
    dataModel: { show: false, temp: 0.7, newFlag: true },
  }
  store.applyPatch(patched)
  assert.equal(store.getComponent('extra')?.label, 'Added')
  assert.equal(store.getAtPath('/temp'), 1.4)
  assert.equal(store.getAtPath('/newFlag'), true)
})

test('buildAgentActionPayload serializes includePaths into uiAction and readable promptText', () => {
  const store = createSurfaceStore(SAMPLE_SURFACE)
  store.setAtPath('/temp', 1.1)
  const result = buildAgentActionPayload(
    {
      scope: 'agent',
      name: 'submit_form',
      prompt: '선택한 옵션으로 다시 설명해줘',
      includePaths: ['/temp', '/quiz/q1'],
    },
    store,
  )
  assert.equal(result.uiAction.surface_id, 'msg_10')
  assert.equal(result.uiAction.action_name, 'submit_form')
  assert.deepEqual(result.uiAction.context, {
    '/temp': 1.1,
    '/quiz/q1': 'a',
  })
  assert.match(result.promptText, /선택한 옵션으로 다시 설명해줘/)
  assert.match(result.promptText, /Sparse Attention/)
})

test('store blocks prototype pollution on setAtPath, getAtPath, mergeIncomingDataModel, and buildAgentActionPayload', () => {
  const pollutedInput = JSON.parse(
    '{"version":"1.0","surfaceId":"s_sec","rootId":"root","components":[{"id":"root","type":"Text","text":"{{ /toString }} {{ /constructor }}"}],"dataModel":{"__proto__":{"pwned":true},"safe":"ok"}}',
  )
  const store = createSurfaceStore(pollutedInput)
  assert.equal(({}).pwned, undefined)
  assert.equal(store.getAtPath('/toString'), undefined)
  assert.equal(store.getAtPath('/constructor'), undefined)
  assert.equal(store.getAtPath('/__proto__/pwned'), undefined)
  assert.equal(store.getAtPath('/safe'), 'ok')
  assert.equal(store.interpolateTemplate('{{ /toString }}|{{ /safe }}'), '|ok')

  store.setAtPath('/__proto__/polluted', 'yes')
  store.setAtPath('/constructor/prototype/polluted', 'yes')
  store.toggleAtPath('/prototype/flag')
  assert.equal(({}).polluted, undefined)
  assert.equal(({}).flag, undefined)

  // Patching with a new canonical surfaceId updates surfaceId while keeping dirty user state
  store.setAtPath('/safe', 'edited')
  store.applyPatch({
    version: '1.0',
    surfaceId: 'cmp_42',
    rootId: 'root',
    components: [{ id: 'root', type: 'Text', text: '{{ /safe }}' }],
    dataModel: { safe: 'reset_attempt', extra: 1 },
  })
  assert.equal(store.getSurfaceId(), 'cmp_42')
  assert.equal(store.getAtPath('/safe'), 'edited')
  assert.equal(store.getAtPath('/extra'), 1)
})

test('ChoiceGroup kind=select without defaultValue seeds first option id so it submits and grades immediately', () => {
  const store = createSurfaceStore({
    version: '1.0',
    surfaceId: 's_sel',
    rootId: 'sel',
    components: [{
      id: 'sel',
      type: 'ChoiceGroup',
      kind: 'select',
      label: 'Depth',
      bindPath: '/depth',
      options: [
        { id: 'brief', label: 'Brief' },
        { id: 'deep', label: 'Deep' },
      ],
    }],
    dataModel: {},
  })
  assert.equal(store.getAtPath('/depth'), 'brief')
})
