import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8')
const enSettings = JSON.parse(readFileSync(new URL('../src/locales/en/settings.json', import.meta.url), 'utf8'))
const t = (key, params = {}) => {
  const bare = key.includes(':') ? key.split(':').slice(1).join(':') : key
  return String(enSettings[bare] ?? key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(params[k] ?? ''))
}
const escapeHtml = value => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const modalCode = source.slice(source.indexOf('function openPdfParserInstallModal('), source.indexOf('const parserInstallCancelBtn'))
const cardCode = source.slice(source.indexOf('function updateParserCardInfo('), source.indexOf('function openPdfParserInstallModal('))

function element() {
  const classes = new Set(['hidden'])
  return {
    textContent: '', innerHTML: '',
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
  }
}

test('parser install failure retains logs and notifies after the modal is closed', () => {
  const elements = new Map()
  const $ = id => {
    if (!elements.has(id)) elements.set(id, element())
    return elements.get(id)
  }
  let fail, progress
  const notices = []
  const context = vm.createContext({
    $, openOverlayModal() {},
    escapeHtml, t,
    installPdfParserAPI(_id, onProgress, _onSuccess, onError) { progress = onProgress; fail = onError },
    refreshSystemSettings() { assert.fail('failure must not reset settings and logs') },
    showToast: (...args) => notices.push(args),
  })
  vm.runInContext(modalCode, context)
  context.openPdfParserInstallModal({ id: 'mineru', name: 'MinerU' })
  progress('ERROR: dependency build failed')
  $('pdf-parser-install-modal').classList.add('hidden')
  fail(new Error('missing <wheel>'))
  assert.match($('pdf-parser-inline-log').textContent, /dependency build failed/)
  assert.match($('pdf-parser-inline-status').innerHTML, /missing &lt;wheel&gt;/)
  assert.equal($('pdf-parser-inline-progress').classList.contains('hidden'), false)
  assert.equal($('pdf-parser-install-done-btn').classList.contains('hidden'), false)
  assert.deepEqual(notices, [['[MinerU] Installation failed: missing <wheel>', 'error']])
})

test('refreshing the parser card preserves existing installation diagnostics', () => {
  const context = vm.createContext({
    $: () => null,
    pdfParsersData: [{ id: 'mineru', name: 'MinerU', installed: false }],
    PARSER_FALLBACK_META: {},
    clearParserInlineProgress() { assert.fail('refresh must preserve logs') },
  })
  vm.runInContext(cardCode, context)
  context.updateParserCardInfo('mineru')
})


test('failed engine validation restores the saved selection without a success notification', async () => {
  const updates = []
  let onChange
  const context = vm.createContext({
    $: () => null,
    PdfParserPicker: class {
      constructor(_element, options) { onChange = options.onChange }
      setParsersData(_parsers, selected) { updates.push(selected) }
    },
    clearParserInlineProgress() {},
    updateParserCardInfo(selected) { updates.push(selected) },
    pdfParsersData: [{ id: 'marker', name: 'Marker', installed: true }],
    PARSER_FALLBACK_META: {}, currentSavedPdfEngine: 'pymupdf', isTauriDesktop: false,
    autoSaveSystemSettings: async () => null,
    maybeHandlePdfEngineRestart() { assert.fail('failed settings must not restart') },
    showToast() { assert.fail('failed settings must not report success') },
  })
  const start = source.indexOf('const settingPdfParserPicker =')
  vm.runInContext(source.slice(start, source.indexOf('const modelSettingChildren =', start)), context)
  await onChange('marker')
  assert.equal(context.currentSavedPdfEngine, 'pymupdf')
  assert.deepEqual(updates, ['marker', 'pymupdf', 'pymupdf'])
})


test('installation does not activate an engine when saving its settings fails', async () => {
  const elements = new Map()
  let complete
  let refreshed = false
  const context = vm.createContext({
    $: id => {
      if (!elements.has(id)) elements.set(id, element())
      return elements.get(id)
    },
    openOverlayModal() {},
    escapeHtml, t,
    installPdfParserAPI(_id, _onProgress, onSuccess) { complete = onSuccess },
    autoSaveSystemSettings: async () => null,
    refreshSystemSettings: async () => { refreshed = true },
    currentSavedPdfEngine: 'pymupdf',
    maybeHandlePdfEngineRestart() { assert.fail('failed settings must not restart') },
  })
  vm.runInContext(modalCode, context)
  context.openPdfParserInstallModal({ id: 'marker', name: 'Marker' })
  await complete('installed')
  assert.equal(context.currentSavedPdfEngine, 'pymupdf')
  assert.equal(refreshed, true)
})
