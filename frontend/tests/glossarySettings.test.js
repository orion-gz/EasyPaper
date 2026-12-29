import test from 'node:test'
import assert from 'node:assert/strict'

import { createGlossarySettings, formatGlossary, parseGlossary } from '../src/glossarySettings.js'

test('glossary lines accept the usual separators and name the lines that do not fit', () => {
  const { terms, badLines } = parseGlossary('attention = 어텐션\r\n\n self-attention → 셀프 어텐션 \nloss -> 손실\nbias\t편향\nno separator\n= 뜻\nterm =\n' + 'x'.repeat(121) + ' = y')
  assert.deepEqual(terms.map(({ source, target }) => [source, target]),
    [['attention', '어텐션'], ['self-attention', '셀프 어텐션'], ['loss', '손실'], ['bias', '편향']])
  assert.deepEqual(badLines, [6, 7, 8, 9])
  assert.deepEqual(parseGlossary(formatGlossary(terms)).terms, terms)
  assert.deepEqual(parseGlossary('  \n'), { terms: [], badLines: [] })
})

function fakeRoot() {
  const node = () => {
    const listeners = {}
    return { value: '', textContent: '', readOnly: false, focus() {}, setSelectionRange(...range) { this.range = range },
      addEventListener(name, run) { listeners[name] = run }, fire: name => listeners[name]() }
  }
  const parts = { textarea: node(), output: node(), button: node() }
  return { ...parts, disabled: true, querySelector: name => parts[name] }
}

test('glossary settings keep unsaved text per language and save only valid lines', async () => {
  const root = fakeRoot()
  const saved = { ko: [{ source: 'token', target: '토큰' }], ja: [] }
  const bases = []
  const loaded = saved.ko
  let lang = 'ko'
  const settings = createGlossarySettings(root, {
    language: () => lang,
    load: async code => ({ terms: saved[code] }),
    save: async (code, terms, base) => { bases.push(base); return { terms: saved[code] = terms } },
  })
  await settings.refresh()
  assert.equal(root.textarea.value, 'token = 토큰')
  assert.equal(root.disabled, false)

  root.textarea.value = 'token = 토큰\nloss'
  root.textarea.fire('input')
  await root.button.fire('click')
  assert.equal(saved.ko.length, 1)
  assert.deepEqual(root.textarea.range, [11, 15])

  lang = 'ja'
  await settings.refresh()
  assert.equal(root.textarea.value, '')
  lang = 'ko'
  saved.ko = [...loaded, { source: 'head', target: '헤드' }] // a sync ran meanwhile
  await settings.refresh()
  assert.equal(root.textarea.value, 'token = 토큰\nloss')

  root.textarea.value += ' = 손실'
  root.textarea.fire('input')
  await root.button.fire('click')
  assert.deepEqual(saved.ko[1], { source: 'loss', target: '손실' })
  assert.equal(root.textarea.readOnly, false)
  // The first save names the list the draft started from, not the newer one; the next save names the saved one.
  const stored = saved.ko
  await root.button.fire('click')
  assert.deepEqual(bases, [loaded, stored])
})

test('a slow answer for another language does not replace the shown one', async () => {
  const root = fakeRoot()
  let lang = 'ko'
  const answers = {}
  const settings = createGlossarySettings(root, { language: () => lang, load: code => new Promise(resolve => { answers[code] = resolve }), save: async () => ({}) })
  const slow = settings.refresh()
  lang = 'ja'
  const fast = settings.refresh()
  answers.ja({ terms: [{ source: 'a', target: 'ja' }] })
  await fast
  answers.ko({ terms: [{ source: 'a', target: 'ko' }] })
  await slow
  assert.equal(root.textarea.value, 'a = ja')
})
