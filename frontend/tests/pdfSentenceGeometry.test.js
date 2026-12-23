import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { normalizePdfText, mergePdfHighlightRects, mergePdfSentenceLineRects, mappedSentenceRange, fillUnmappedRanges, equationFormulaRect, equationDisplayRect, textContentPieces, isFormulaText } from '../src/pdfSentenceGeometry.js'

import { alignSentencesToText as align } from '../src/sentenceAlignment.js'

// Exercise the actual production alignment function without booting the UI.
const source = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8')
const equations = source.slice(source.indexOf('function findDisplayEquationsFromVTM('), source.indexOf('// 문장 범위로부터 오버레이'))
const detectEquations = vm.runInNewContext(`${equations}; findDisplayEquationsFromVTM`)

test('multilingual prose is not split into equations because it lacks English words', () => {
  for (const fullText of ['Linux / UNIX を説明します。', 'Ελληνικό κείμενο / περιγραφή', 'النص العربي / نص آخر', '한국어 / 설명입니다.']) {
    assert.equal(detectEquations({ fullText, spans: [{ charStart: 0, charEnd: fullText.length, lineIndex: 0 }] }).length, 0)
  }
  const fullText = 'α + β = 2'
  assert.equal(detectEquations({ fullText, spans: [{ charStart: 0, charEnd: fullText.length, lineIndex: 0 }] }).length, 1)
})

for (const text of ['日本語の文章です。', 'ひらがなだけです。', 'カタカナです。', '한국어입니다.', '这是中文。',
  'Ελληνικό κείμενο.', 'النص العربي.', 'עברית מלאה.', 'हिन्दी भाषा।', 'Café français.', '𠮷野家です。']) {
  test(`maps the entire source including its final characters: ${text}`, () => {
    const full = `前置き。 ${text} 次です。`
    const ranges = align(full, ['前置き。', text, '次です。'])
    assert.equal(full.slice(ranges[1].start, ranges[1].end), text)
    assert.ok(ranges[0].end <= ranges[1].start && ranges[1].end <= ranges[2].start)
  })
}

test('normalization preserves raw offsets for compatibility and decomposed letters', () => {
  const full = 'oﬃce ＡＢＣ Café 𠮷。'
  const [range] = align(full, ['office ABC Café 𠮷。'])
  assert.equal(full.slice(range.start, range.end), full)
})

test('glyph-spaced kana and punctuation map without clipping', () => {
  const full = 'ひ ら が な で す 。 次 の 文 。'
  const [first, second] = align(full, ['ひらがなです。', '次の文。'])
  assert.equal(full.slice(first.start, first.end), 'ひ ら が な で す 。')
  assert.equal(full.slice(second.start, second.end), '次 の 文 。')
})

test('OCR baseline variation and RTL gaps retain only evidenced pixels', () => {
  const rects = [{ left: 40, top: 12, width: 10, height: 12 },
    { left: 10, top: 10, width: 10, height: 16 }, { left: 25, top: 13, width: 10, height: 11 }]
  assert.deepEqual(mergePdfHighlightRects(rects), [rects[1], rects[0], rects[2]])
  assert.deepEqual(mergePdfSentenceLineRects(rects), [{ left: 10, top: 10, width: 40, height: 16 }])
})

test('separate lines and column gutters stay separate', () => {
  const rects = [{ left: 10, top: 10, width: 30, height: 12 },
    { left: 100, top: 10, width: 30, height: 12 }, { left: 10, top: 28, width: 30, height: 12 }]
  assert.equal(mergePdfHighlightRects(rects).length, 3)
  assert.equal(mergePdfSentenceLineRects(rects).length, 3)
})

test('translation maps all fragments around a displayed equation', () => {
  const result = mappedSentenceRange([
    { sentenceIdx: 0, charStart: 0, charEnd: 10 },
    { sentenceIdx: 10010, originalSentenceIdx: 0, charStart: 10, charEnd: 20, isEquation: true },
    { sentenceIdx: 0, charStart: 20, charEnd: 40 },
    { sentenceIdx: 1, charStart: 41, charEnd: 50 },
  ], 0)
  assert.equal(result.charStart, 0)
  assert.equal(result.charEnd, 40)
  assert.equal(result.sentenceIdx, 0)
})

import { projectSourceRects, sourceMappingMatchesRevision } from '../src/pdfSentenceGeometry.js'

test('source rectangles use crop origin and preserve separated columns', () => {
  const mapping = { status: 'exact', coordinate_space: 'unrotated-top-left', segments: [
    { rects: [[10, 20, 30, 40], [300, 20, 320, 40]] },
  ] }
  const viewport = { rawDims: { pageX: 50, pageY: 70, pageHeight: 800 },
    convertToViewportPoint: (x, y) => [2 * (x - 50), 2 * (870 - y)] }
  assert.deepEqual(projectSourceRects(mapping, viewport), [
    { left: 20, top: 40, width: 40, height: 40 },
    { left: 600, top: 40, width: 40, height: 40 },
  ])
  assert.deepEqual(projectSourceRects({ ...mapping, status: 'unresolved' }, viewport), [])
})

test('source mapping from a previous revision cannot highlight', () => {
  assert.equal(sourceMappingMatchesRevision({ source_revision: 'old' }, 'new'), false)
  assert.equal(sourceMappingMatchesRevision({ source_revision: 'new' }, 'new'), true)
  assert.equal(sourceMappingMatchesRevision(null, 'new'), false)
})

test('sentences without exact source geometry fall back to text-layer alignment', () => {
  // MinerU keeps inline math as LaTeX, so the backend cannot pin it to PDF glyphs.
  const fullText = 'Exact sentence here. The raw trials are of size ch × sp, where ch is channels.'
  const sentences = ['Exact sentence here.', 'The raw trials are of size $c h \\times s p ,$ where ch is channels.']
  const mapped = { start: 0, end: 20, charParts: [{ start: 0, end: 20 }], sourceMapping: { status: 'exact' } }
  const unresolved = { start: -1, end: -1, charParts: [], sourceMapping: { status: 'unresolved' } }
  const ranges = fillUnmappedRanges([mapped, unresolved], fullText, () => align(fullText, sentences))
  assert.equal(ranges[0], mapped)
  assert.equal(ranges[1].sourceMapping, undefined)
  assert.equal(fullText.slice(ranges[1].start, ranges[1].end), 'The raw trials are of size ch × sp, where ch is channels.')
  assert.equal(fillUnmappedRanges([mapped], fullText, () => assert.fail('aligned without need'))[0], mapped)
})

test('text-layer fallback never guesses between repeated phrases', () => {
  const fullText = 'Repeated sentence. Repeated sentence.'
  const unresolved = { start: -1, end: -1, charParts: [], sourceMapping: { status: 'unresolved' } }
  const ranges = fillUnmappedRanges([unresolved, unresolved], fullText,
    () => align(fullText, ['Repeated sentence.', 'Repeated sentence.']))
  assert.deepEqual(ranges, [unresolved, unresolved])
})

const piece = (text, left, right, top, extra) => ({ text, left, top, width: right - left, height: 10, ...extra })
const boxOf = (left, top, right, bottom) => ({ left, top, width: right - left, height: bottom - top })
const edges = r => [r.left, r.top, r.left + r.width, r.top + r.height].map(v => Math.round(v * 10) / 10)

test('an equation region leaves out the number and the prose lines its box ran into', () => {
  const pieces = [
    piece('We minimise the sum of all errors', 50, 300, 80),
    piece('over', 305, 500, 80),
    piece('every layer:', 50, 110, 92),
    piece('F = a + b', 200, 300, 110),
    piece('(2)', 488, 500, 110, { number: 'own' }),
    piece('where the errors are', 50, 200, 128),
    piece('x', 203, 208, 128),
    piece('and the weights stay fixed', 211, 500, 128),
  ]
  assert.deepEqual(edges(equationFormulaRect(boxOf(46, 84, 504, 136), pieces)), [196, 105, 304, 125])
  // Without prose around it only the number goes, and the box is never exceeded.
  assert.deepEqual(edges(equationFormulaRect(boxOf(199, 109, 504, 121), pieces)), [199, 109, 304, 121])
})

test('an equation region keeps every row of its own formula and none of its neighbour', () => {
  const rows = [
    piece('number of correct predictions', 200, 330, 100),
    piece('acc =', 160, 195, 106),
    piece('number of all predictions', 205, 325, 113),
    piece('(3)', 488, 500, 106, { number: 'own' }),
    piece('G = c', 160, 220, 130),
    piece('(4)', 488, 500, 130, { number: 'other' }),
  ]
  assert.deepEqual(edges(equationFormulaRect(boxOf(156, 96, 504, 138), rows)), [156, 96, 334, 126.5])
})

test('an equation region copes with boxes and numbers that do not line up', () => {
  // The number was pushed below a formula that fills the line.
  const wide = [piece('F = MHA(K, Q) + b', 50, 498, 100), piece('(8)', 488, 500, 112, { number: 'own' }), piece('where this is the output', 50, 500, 126)]
  assert.deepEqual(edges(equationFormulaRect(boxOf(46, 96, 504, 126), wide)), [46, 96, 502, 113.5])
  // The box starts inside the formula, and the page has line numbers in its margin.
  const cut = [piece('It is given by the following', 50, 500, 80), piece('182', 20, 32, 100), piece('R(X) =', 150, 196, 100), piece('D + E', 200, 260, 100), piece('(1)', 488, 500, 100, { number: 'own' })]
  assert.deepEqual(edges(equationFormulaRect(boxOf(198, 96, 504, 114), cut)), [150, 96, 264, 114])
  // Neither the column beside it nor a short line of prose left of the box is part of it.
  const columns = [piece('It is given by the following', 50, 300, 80), piece('as shown here:', 50, 120, 92), piece('F = a', 130, 180, 104), piece('(2)', 288, 300, 104, { number: 'own' }),
    piece('another column runs next to it', 312, 560, 92), piece('x + y', 312, 340, 104), piece('and it has text as well', 312, 560, 116)]
  assert.deepEqual(edges(equationFormulaRect(boxOf(128, 90, 304, 124), columns)), [128, 102, 184, 119])
  // Nothing to orient by: the caller keeps the box.
  assert.equal(equationFormulaRect(boxOf(46, 96, 504, 120), [piece('F = a', 50, 90, 100)]), null)
  assert.equal(equationFormulaRect(boxOf(480, 96, 504, 120), [piece('(1)', 488, 500, 100, { number: 'own' })]), null)
})

test('rows between two numbered equations part at the widest gap', () => {
  // (8) is centred on four rows, so its first row is nearer to (7).
  const rows = [piece('B = I', 200, 240, 100), piece('(7)', 488, 500, 100, { number: 'own' }),
    ...[122, 137, 152, 167].map(top => piece('= C + D', 180, 260, top)), piece('(8)', 488, 500, 144.5, { number: 'other' })]
  assert.deepEqual(edges(equationFormulaRect(boxOf(176, 96, 504, 134), rows)), [196, 96, 244, 115])
  const lower = rows.map(p => p.number ? { ...p, number: p.number === 'own' ? 'other' : 'own' } : p)
  assert.deepEqual(edges(equationFormulaRect(boxOf(176, 116, 504, 181), lower)), [176, 117, 264, 181])
  // A root sign reaches up into the widest gap without closing it.
  const root = [...lower.slice(0, 2), piece('√', 230, 238, 109), ...lower.slice(2)]
  assert.deepEqual(edges(equationFormulaRect(boxOf(176, 116, 504, 181), root)), [176, 117, 264, 181])
})

test('lines that only share symbols with formulas are not equations', () => {
  for (const text of ['E = m * c^2 + lambda', 'x ∼ N (0, 1)', 'l ∈ R T×N×D, l = 1...L', 'MultiHead(Q, K, V ) = Concat(head1, ...headh)W O (3)', 'α ≤ β', 'qθ(z) (log pθ(z) − log qθ(z)) dz']) {
    assert.equal(isFormulaText(text), true, text)
  }
  for (const text of ['6https://openreview.net/forum?id=abc', '//openreview.net/forum?id=abc', 'Placement @ #=7', '28×', 'FLOPs (G) 1.9×', '1.98 µJ↓4×',
    '= 7 / 12', '\\text {Attention}(Q, K) =', 'rate of 2 × 10−3.', 'heads. The model is set to K = 4', '· number of attention heads, W = 3', 'B Solution of −DKL(qφ(z)), Gaussian case']) {
    assert.equal(isFormulaText(text), false, text)
  }
})

test('PDF text content gives the same formula box, also with the number in the same run', () => {
  const item = (str, x, y, width) => ({ str, width, height: 10, fontName: 'f', transform: [10, 0, 0, 10, x, y] })
  const viewport = { transform: [1, 0, 0, -1, 0, 800], scale: 1 }
  const target = { label: 'Equation 2', left: 16, top: 24, width: 68, height: 3 }
  for (const items of [[item('F = a + b', 100, 600, 90), item(' ', 190, 600, 290), item('(2)', 480, 600, 20)], [item('F = a + b          (2)', 100, 600, 220)]]) {
    const pieces = textContentPieces({ items, styles: { f: { ascent: 0.8 } } }, viewport)
    const box = equationDisplayRect(target, ['Equation 2'], pieces, 600, 800)
    assert.deepEqual([box.left * 6, box.top * 8, (box.left + box.width) * 6].map(Math.round), [96, 192, 194])
  }
  assert.equal(equationDisplayRect(target, ['Equation 2'], [], 600, 800), target)
})
