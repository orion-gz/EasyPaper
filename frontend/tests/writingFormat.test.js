import test from 'node:test'
import assert from 'node:assert/strict'
import { draftParagraphs, escapeLatex, formatDraft } from '../src/writingFormat.js'

const sentences = [
  { paragraph: 1, text: 'Attention gains 5% on R&D_set.', evidence: [{ doc_id: 'a' }, { doc_id: 'b' }, { doc_id: 'a' }] },
  { paragraph: 1, text: 'The question is open.', evidence: [] },
  { paragraph: 2, text: '번역에서도 같다。', evidence: [{ doc_id: 'b' }] },
]
const citekeys = { a: 'vaswani2017attention', b: 'doe2019recurrence' }

test('LaTeX special characters are escaped once', () => {
  assert.equal(escapeLatex('5% {x} \\ ~'), '5\\% \\{x\\} \\textbackslash{} \\textasciitilde{}')
})

test('citations sit before the closing punctuation, without duplicates', () => {
  assert.equal(formatDraft(sentences, citekeys, 'latex'),
    'Attention gains 5\\% on R\\&D\\_set~\\cite{vaswani2017attention,doe2019recurrence}. The question is open.\n\n번역에서도 같다~\\cite{doe2019recurrence}。')
  assert.equal(formatDraft(sentences, citekeys, 'markdown'),
    'Attention gains 5% on R&D\\_set [@vaswani2017attention; @doe2019recurrence]. The question is open.\n\n번역에서도 같다 [@doe2019recurrence]。')
})

test('sentences stay grouped by paragraph', () => {
  assert.deepEqual(draftParagraphs(sentences).map(p => p.length), [2, 1])
})
