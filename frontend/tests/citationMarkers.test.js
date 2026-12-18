import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { findCitationMarkers, findReferenceEntryMarkers } from '../src/citationMarkers.js'

// The server's tests read the same file, so both implementations keep one set of rules.
const cases = JSON.parse(fs.readFileSync(new URL('../../backend/tests/fixtures/citation_cases.json', import.meta.url), 'utf8'))

for (const { name, style, refs, text, keys } of cases) {
  test(`shared citation case: ${name}`, () => {
    const refMap = Object.fromEntries(refs.map(key => [key, 'entry']))
    assert.deepEqual(findCitationMarkers(text, { refMap, style }).flatMap(marker => marker.keys), keys)
  })
}

const at = (text, marker) => text.slice(marker.start, marker.end)

test('a range printed as two brackets is one marker', () => {
  const text = 'wheelchairs [3]–[6].'
  const markers = findCitationMarkers(text, { refMap: { 3: 'a', 4: 'b', 5: 'c', 6: 'd' }, style: 'bracket' })
  assert.equal(markers.length, 1)
  assert.deepEqual(markers[0].keys, ['3', '4', '5', '6'])
  assert.equal(at(text, markers[0]), '3]–[6')
})

test('each citation in a list gets its own marker', () => {
  const numbers = 'as in [1, 3-5]'
  assert.deepEqual(findCitationMarkers(numbers, { refMap: { 1: 'a', 3: 'b', 4: 'c' }, style: 'bracket' })
    .map(marker => [at(numbers, marker), marker.keys]), [['1', ['1']], ['3-5', ['3', '4']]])
  const authors = 'work (Liu et al. 2024; Bai et al. 2023) shows'
  assert.deepEqual(findCitationMarkers(authors, { refMap: { liu2024: 'a', bai2023: 'b' }, style: 'author-year' })
    .map(marker => at(authors, marker)), ['Liu et al. 2024', 'Bai et al. 2023'])
})

test('superscripts need smaller glyphs than the character before them', () => {
  const text = 'responses in humans19 and conv20 layers'
  const isSuperscript = start => text.slice(start).startsWith('19')
  const options = { refMap: { 19: 'a', 20: 'b' }, style: 'superscript' }
  assert.deepEqual(findCitationMarkers(text, { ...options, isSuperscript }).flatMap(marker => marker.keys), ['19'])
  assert.deepEqual(findCitationMarkers(text, { ...options, isSuperscript: () => false }), [])
})

test('bracket and author-year forms are both read while the style is unknown', () => {
  const text = 'We follow [1] and (Smith, 2020).'
  assert.deepEqual(findCitationMarkers(text, { refMap: { 1: 'a', smith2020: 'b' } }).flatMap(marker => marker.keys), ['1', 'smith2020'])
})

test('reference entries are found by their own text', () => {
  const text = 'REFERENCES\n\nJosh Achiam, Steven Adler, et al. Gpt-4 techni-\ncal report. 2023. Ekin Akyürek and Denny Zhou. What learning. 2023.'
  const refMap = {
    achiam2023: 'Josh Achiam, Steven Adler, et al. Gpt-4 technical report. 2023.',
    akyurek2023: 'Ekin Aky¨urek and Denny Zhou. What learning. 2023.',
    smith2020: 'Smith, A. Not on this page. 2020.',
  }
  const markers = findReferenceEntryMarkers(text, { refMap, style: 'author-year' })
  assert.deepEqual(markers.map(marker => [marker.keys[0], at(text, marker)]), [
    ['achiam2023', 'Josh Achiam'], ['akyurek2023', 'Ekin Akyürek and Denny Zhou']])
})

test('a numbered entry is marked only where its own text follows', () => {
  const text = 'Fig. 2. The setup. 2. Lu, Z. L. & Dosher, B. A. External noise.'
  const markers = findReferenceEntryMarkers(text, { refMap: { 2: 'Lu, Z. L. & Dosher, B. A. External noise. (1998).' }, style: 'superscript' })
  assert.deepEqual(markers.map(marker => [marker.start, marker.keys]), [[text.indexOf('2. Lu'), ['2']]])
})
