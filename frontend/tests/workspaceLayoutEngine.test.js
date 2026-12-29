import test from 'node:test'
import assert from 'node:assert/strict'
import {
  UI_LAYOUT_STORAGE_KEY,
  UI_LAYOUTS,
  DEFAULT_UI_LAYOUT,
  normalizeUiLayout,
  loadUiLayout,
  saveUiLayout,
  applyUiLayout,
} from '../src/themes/workspaceLayoutEngine.js'

test('workspaceLayoutEngine normalizes valid and invalid layout identifiers', () => {
  assert.deepEqual(UI_LAYOUTS, ['classic', 'dock', 'arc'])
  assert.equal(DEFAULT_UI_LAYOUT, 'dock')
  assert.equal(normalizeUiLayout('classic'), 'classic')
  assert.equal(normalizeUiLayout('dock'), 'dock')
  assert.equal(normalizeUiLayout('arc'), 'arc')
  assert.equal(normalizeUiLayout('unknown'), 'dock')
  assert.equal(normalizeUiLayout(null), 'dock')
})

test('workspaceLayoutEngine persists layout selection and applies data-ui-layout to body and root', () => {
  const store = new Map()
  const storage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, val) => store.set(key, String(val)),
  }
  assert.equal(loadUiLayout(storage), 'dock')
  assert.equal(saveUiLayout('classic', storage), 'classic')
  assert.equal(store.get(UI_LAYOUT_STORAGE_KEY), 'classic')
  assert.equal(loadUiLayout(storage), 'classic')
  assert.equal(saveUiLayout('arc', storage), 'arc')
  assert.equal(loadUiLayout(storage), 'arc')

  const root = { dataset: {} }
  const body = { dataset: {}, ownerDocument: null }
  body.ownerDocument = { body, documentElement: root }
  applyUiLayout(body, 'dock')
  assert.equal(body.dataset.uiLayout, 'dock')
  assert.equal(root.dataset.uiLayout, 'dock')
})
