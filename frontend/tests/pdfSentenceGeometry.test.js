import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { normalizePdfText, mergePdfHighlightRects, mergePdfSentenceLineRects, mappedSentenceRange, fillUnmappedRanges, equationBlocks, equationFormulaRect, equationPieces, equationDisplayRect, textContentPieces, isFormulaText } from '../src/pdfSentenceGeometry.js'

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

test('a displayed formula is one box beside the lines of its sentence', () => {
  const above = { left: 10, top: 10, width: 300, height: 12 }, below = { left: 10, top: 80, width: 300, height: 12 }
  // A fraction, a condition after a wide gap and the number at the right margin.
  const formula = [{ left: 60, top: 40, width: 20, height: 12 }, { left: 90, top: 32, width: 40, height: 12 },
    { left: 95, top: 48, width: 30, height: 12 }, { left: 200, top: 40, width: 30, height: 12 }, { left: 290, top: 40, width: 20, height: 12 }]
  const area = { left: 55, top: 28, width: 260, height: 36 }
  assert.deepEqual(mergePdfSentenceLineRects([above, ...formula, below], [area]), [above, { left: 60, top: 32, width: 250, height: 28 }, below])
  // Selecting a part of it paints no more than that part.
  assert.deepEqual(mergePdfSentenceLineRects(formula.slice(0, 3), [area]), [{ left: 60, top: 32, width: 70, height: 28 }])
  // A tall bracket that starts in the row of the formula above stays with its own and leaves that row alone.
  const next = [{ left: 60, top: 70, width: 40, height: 12 }, { left: 100, top: 56, width: 4, height: 14 }, { left: 104, top: 76, width: 20, height: 8 }]
  assert.deepEqual(mergePdfSentenceLineRects(next, [area, { ...area, top: 64 }]), [{ left: 60, top: 64, width: 64, height: 20 }])
})

test('a sentence that holds a part of a formula marks all of it', () => {
  // The text layer and PyMuPDF can end a sentence at a large operator or a limit.
  const area = { left: 55, top: 28, width: 260, height: 36, formulaWidth: 190 }
  const formula = { left: 55, top: 28, width: 190, height: 36 }
  assert.deepEqual(mergePdfSentenceLineRects([{ left: 95, top: 48, width: 30, height: 12 }], [area], true), [formula])
  const number = { left: 290, top: 40, width: 20, height: 12 }
  assert.deepEqual(mergePdfSentenceLineRects([number], [area], true), [{ ...formula, width: 255 }])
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

test('an equation region leaves out the end of a list item and brackets that rise out of a sentence', () => {
  const item = [piece('2. Update the norm. We can directly normalise the update so that it', 50, 500, 80), piece('becomes 0.2;', 62, 120, 92),
    piece('W = a − b', 200, 300, 106), piece('(6)', 488, 500, 106, { number: 'own' })]
  assert.deepEqual(edges(equationFormulaRect(boxOf(58, 88, 504, 120), item)), [196, 102, 304, 120])
  const sentence = [piece('as given by the bound below', 50, 500, 80), piece('K = a − b', 200, 300, 110), piece('(20)', 480, 500, 110, { number: 'own' }),
    piece('With this expectation the estimator satisfies E', 50, 330, 133), piece('[', 332, 336, 122), piece('K ] = c', 338, 400, 131)]
  assert.deepEqual(edges(equationFormulaRect(boxOf(196, 106, 504, 146), sentence)), [196, 106, 304, 122])
  // An indented row is part of the formula when the text line above it ended early.
  const rows = [piece('The input goes through all layers before it is projected into the final', 50, 500, 80), piece('feature representation:', 50, 170, 92),
    piece('F = Conv2D(E)', 62, 200, 106), piece('G = Conv2D(F)', 62, 200, 120), piece('(5)', 488, 500, 120, { number: 'own' })]
  assert.deepEqual(edges(equationFormulaRect(boxOf(58, 102, 504, 134), rows)), [58, 102, 204, 134])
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
  // A tall bracket reaches into the row above, but the region does not.
  const bracket = [...lower, piece('(', 172, 176, 108, { height: 40 })]
  assert.deepEqual(edges(equationFormulaRect(boxOf(176, 116, 504, 181), bracket)), [172, 116, 264, 181])
  // A row of small letters is found by its number.
  const small = [piece('a/b', 200, 230, 101, { height: 7 }), piece('(1)', 488, 500, 100, { number: 'other' }),
    piece('c = d', 200, 240, 124), piece('= e', 200, 240, 156), piece('(2)', 488, 500, 140, { number: 'own' })]
  assert.deepEqual(edges(equationFormulaRect(boxOf(190, 118, 504, 170), small)), [196, 119, 244, 170])
})

test('text lines of one displayed formula become one block', () => {
  // Real geometry: the product sign, its limits and the second row are text lines of their own.
  const pieces = [
    piece('with parameters and an identity covariance', 67, 508, 566), piece('I:', 67, 75, 577),
    piece('p(x0,t ... xL,t) = p(xL,t)', 199, 296, 596), piece('∏', 298, 310, 587),
    piece('L−1', 310, 324, 590, { height: 7 }), piece('l=0', 310, 322, 604, { height: 7 }), piece('p(xl,t|xl+1,t)', 326, 377, 596),
    piece('p(xl,t|xl+1,t) = N(xl,t; f(xl+1,t), I).', 205, 368, 613),
    piece('This network can then be queried by conditioning on a data item', 67, 508, 629),
  ]
  const lines = [[2], [3, 4], [5, 6], [7]].map(line => line.map(i => pieces[i]))
  assert.deepEqual(equationBlocks(lines, pieces).map(edges), [[199, 587, 377, 623]])
})

test('formula rows with a number each become a block each', () => {
  const pieces = [
    piece('so that both of them follow from the text', 50, 500, 80),
    piece('a = b + c', 200, 260, 110), piece('(5.1)', 478, 500, 110, { id: '5.1' }),
    // The number in the superscript belongs to the formula.
    piece('x', 200, 206, 126), piece('(1)', 207, 217, 124, { id: '1', height: 7 }), piece('= d', 220, 240, 126), piece('(5.2)', 478, 500, 126, { id: '5.2' }),
    piece('and this is the text that comes after them', 50, 500, 150),
  ]
  const found = [[pieces[1], pieces[2]], pieces.slice(3, 7)]
  const blocks = equationBlocks(found, pieces)
  assert.deepEqual(blocks.map(edges), [[200, 110, 500, 120], [200, 124, 500, 136]])
  assert.deepEqual(blocks.map(block => block.number), ['5.1', '5.2'])
  // Text lines that end early do not hide the numbers at the end of the column.
  const short = pieces.map(p => p.width > 300 ? { ...p, width: 170 } : p)
  assert.deepEqual(equationBlocks(found, short).map(block => block.number), ['5.1', '5.2'])
  // Neither a number inside the formula nor one of the column beside it is taken for its number.
  const inside = [short[0], piece('y = f', 200, 240, 110), piece('(1)', 241, 255, 110, { id: '1' }), piece('+ c', 258, 280, 110)]
  assert.deepEqual(equationBlocks([inside.slice(1)], inside).map(b => [...edges(b), b.number]), [[200, 110, 280, 120, undefined]])
  const columns = [piece('The left column has text of its own', 50, 250, 80), piece('and so does the column on the right', 270, 470, 80),
    piece('F = a', 100, 150, 110), piece('G = b', 330, 380, 110), piece('(7)', 455, 470, 110, { id: '7' })]
  assert.deepEqual(equationBlocks([[columns[2]], [columns[3]]], columns).map(b => [...edges(b), b.number]),
    [[100, 110, 150, 120, undefined], [330, 110, 470, 120, '7']])
})

test('a formula block takes in neither prose nor the page number nor other table rows', () => {
  const text = piece('The text of this page fills the whole column', 50, 500, 60)
  const blocksOf = (...pieces) => equationBlocks(pieces.filter(p => p.text.includes('=')).map(p => [p]), [text, ...pieces]).map(edges)
  // Text between two formulas, at the left end of a row, or in a row above that starts with math.
  assert.deepEqual(blocksOf(piece('F = a', 200, 240, 100), piece('Therefore:', 50, 100, 110), piece('G = b', 200, 240, 120)), [[200, 100, 240, 110], [200, 120, 240, 130]])
  assert.deepEqual(blocksOf(piece('by', 50, 60, 100), piece('F = a', 100, 140, 100)), [[100, 100, 140, 110]])
  assert.deepEqual(blocksOf(piece('into the following estimator:', 120, 260, 88), piece('F = a', 200, 240, 100)), [[200, 100, 240, 110]])
  // The box around both formulas would cover the text beside the first.
  assert.deepEqual(blocksOf(piece('so that we get', 50, 150, 100), piece('F = a', 170, 210, 100), piece('G = b', 110, 160, 112)), [[170, 100, 210, 110], [110, 112, 160, 122]])
  assert.deepEqual(blocksOf(piece('F = a', 260, 300, 750), piece('12', 275, 285, 768)), [[260, 750, 300, 760]])
})

test('math in running text, lists and tables gets no formula block', () => {
  const text = piece('The text of this page fills the whole column', 50, 500, 60)
  const blocksOf = (...pieces) => equationBlocks(pieces.filter(p => /[=←]/.test(p.text)).map(p => [p]), [text, ...pieces]).map(edges)
  assert.deepEqual(blocksOf(piece('where the width is', 50, 150, 100), piece('w = d / h', 155, 200, 100)), [])
  // The last line of a paragraph and the lines of an algorithm start where the line above does.
  for (const line of ['v(z) = y.', 'so width = d / h.']) assert.deepEqual(blocksOf(piece(line, 50, 130, 72)), [], line)
  assert.deepEqual(blocksOf(piece('g ← g + 1', 80, 140, 100), piece('repeat until it converges', 80, 190, 112)), [])
  assert.deepEqual(blocksOf(...[100, 112, 124, 136].flatMap(top => ['small', 'depth = d + 4', 'width', 'heads'].map((cell, i) => piece(cell, 100 + i * 60, 145 + i * 60, top)))), [])
  // An indented listing stands alone like a formula, but not in the font of one.
  const listing = isCode => blocksOf(piece('for (i = 0; i < a; i++)', 80, 200, 100, { isCode }), piece('D[4*i] = i + j;', 100, 180, 112, { isCode }))
  assert.deepEqual([listing(true), listing(false)], [[], [[80, 100, 200, 122]]])
  assert.deepEqual(blocksOf(piece('width = d / h', 50, 130, 100, { isCode: true })), [])
  // A name in that font does not make code of the formula around it.
  assert.deepEqual(blocksOf(piece('H =', 200, 220, 100), piece('argmax', 222, 260, 100, { isCode: true }), piece('r + c', 262, 290, 100)), [[200, 100, 290, 110]])
  // The second line of a slide's bullet point starts below the text of the first, not below the bullet.
  assert.deepEqual(blocksOf(piece('▪', 80, 86, 100), piece('one-hop transmission delay', 95, 210, 100), piece('= 0.1 msec', 95, 150, 112)), [])
  // Space around it or a number makes the same line a formula, also with words at the text margin.
  assert.deepEqual(blocksOf(piece('v(z) = y.', 50, 100, 80)), [[50, 80, 100, 90]])
  assert.deepEqual(blocksOf(piece('v(z) = y.', 50, 100, 72), piece('(3)', 488, 500, 72, { id: '3' })), [[50, 72, 500, 82]])
  assert.deepEqual(blocksOf(piece('Precision = TP / (TP + FP)', 50, 180, 80)), [[50, 80, 180, 90]])
  for (const clause of ['where k′(0) = 1.', 'Let v(z) = y.']) assert.deepEqual(blocksOf(piece(clause, 50, 130, 80)), [], clause)
})

test('values given in charts and captions get no formula block', () => {
  const text = piece('The text of this page fills the whole column', 50, 500, 60)
  const blocksOf = (...pieces) => equationBlocks(pieces.filter(p => /[=<≥∼]/.test(p.text)).map(p => [p]), [text, ...pieces]).map(edges)
  for (const label of ['K = 1 K = 5', 'Time t = 0 t = 2 t = 4', 'Cycle Time = 250ps, CPI = 2.0', '(e) WD=5e-4', 'Flips at q ≥ 0 . 9', 'p < 0.05', '15 ∼ 2000 2 Yes, ∼ 5.6:1']) {
    assert.deepEqual(blocksOf(piece(label, 200, 300, 100), piece('b', 330, 336, 100), piece('0', 190, 196, 112)), [], label)
  }
  assert.deepEqual(blocksOf(piece('Table 2: RSA encryption, e = 5, n = 35', 50, 240, 100)), [])
  for (const formula of ['y = 2x', 'dθ/dt = 0', 'E[X] = 3', 'F = 1 + a', 'f(x) = 0', 'x = 1 M', 'x ∼ N(0, 1)', 'k ∼ 2n']) {
    assert.deepEqual(blocksOf(piece(formula, 200, 260, 100)), [[200, 100, 260, 110]], formula)
  }
  // The formula below such a label does not take it in.
  assert.deepEqual(blocksOf(piece('K = 1', 200, 230, 100), piece('F = a if the value is positive', 210, 340, 113)), [[210, 113, 340, 123]])
  // One over N in front of a sum looks like a value; the sum sign itself can come out as a letter.
  assert.deepEqual(blocksOf(piece('L = 1', 200, 232, 94), piece('N', 225, 232, 106), piece('N', 240, 247, 88), piece('X', 238, 250, 100), piece('i=1', 238, 250, 112), piece('ℓ i', 254, 264, 100)),
    [[200, 88, 264, 122]])
})

test('letters in parentheses are not the number of an unnumbered formula', () => {
  const target = { label: 'Equation', left: 20, top: 20, width: 40, height: 4 }
  const pieces = [piece('RMS', 100, 130, 100), piece('(X)', 130, 150, 100, { id: 'X' }), piece('= 1', 155, 180, 100)]
  assert.equal(equationDisplayRect(target, ['Equation'], pieces, 500, 500), target)
  // Its number is known from the text around it.
  const tagged = [...pieces, piece('(A.1)', 280, 300, 100, { id: 'A.1' })]
  const box = equationDisplayRect({ ...target, equationNumber: 'A.1' }, ['Equation'], tagged, 500, 500)
  assert.deepEqual(edges({ left: box.left * 5, top: box.top * 5, width: box.width * 5, height: box.height * 5 }), [100, 100, 184, 115])
  // Nor do they count as one more number of a numbered formula when they end a text line.
  const page = [piece('F = a', 200, 250, 100), piece('(7)', 488, 500, 100, { id: '7' }), piece('The nodes are the union of all sets, written as R', 50, 478, 130),
    piece('(X)', 480, 494, 130, { id: 'X' }), piece('and more text of this paragraph follows here', 50, 500, 142)]
  const own = equationDisplayRect({ label: 'Equation 7', left: 9, top: 19, width: 92, height: 13 }, ['Equation 7'], page, 500, 500)
  assert.deepEqual(edges({ left: own.left * 5, top: own.top * 5, width: own.width * 5, height: own.height * 5 }), [196, 95, 254, 115])
})

test('a printed number takes the form of its label', () => {
  for (const [printed, id] of [['(1.4)', '1.4'], ['(3a)', '3a'], ['(1–9)', '1-9'], ['(A‑1)', 'A-1'], ['(II.3)', 'II.3'], ['（３）', '3'], ['（３．２）', '3.2']]) {
    const [number] = equationPieces(printed, [{ start: 0, end: printed.length, rect: {} }], () => [{}])
    assert.equal(number.id, id, printed)
  }
})

test('a box that ends before its number reaches to it', () => {
  // MinerU boxes hold the drawn formula only. The text layer puts a tall bracket a little higher.
  const pieces = [piece('F = a', 200, 250, 100), piece('|', 250, 254, 93), piece('(7)', 480, 500, 100, { id: '7' }), piece('as in', 700, 730, 100), piece('(7)', 735, 755, 100, { id: '7' })]
  const target = { label: 'Equation 7', left: 19.9, top: 10, width: 6, height: 1.1 }
  const box = equationDisplayRect(target, ['Equation 7'], pieces, 1000, 1000)
  assert.deepEqual([...edges({ left: box.left * 10, top: box.top * 10, width: box.width * 10, height: box.height * 10 }), Math.round(box.right * 10)], [199, 93, 258, 111, 500])
})

test('a formula found as one block keeps rows that stand apart', () => {
  const pieces = [piece('a = b / c', 200, 300, 100), piece('= d + e', 230, 300, 121), piece('(3.18)', 478, 500, 121, { id: '3.18' })]
  const [block] = equationBlocks([[pieces[0]], [pieces[1]]], pieces)
  assert.deepEqual([...edges(block), block.number], [200, 100, 500, 131, '3.18'])
  const target = { label: 'Equation', equationNumber: block.number, left: block.left / 5 - 1, top: block.top / 5 - 1, width: block.width / 5 + 2, height: block.height / 5 + 2 }
  const shown = label => {
    const box = equationDisplayRect({ ...target, label }, [label], pieces, 500, 500)
    return edges({ left: box.left * 5, top: box.top * 5, width: box.width * 5, height: box.height * 5 })
  }
  assert.deepEqual(shown('Equation'), [196, 95, 304, 136])
  // The box of an equation the server found can hold another formula above it.
  assert.deepEqual(shown('Equation 3.18'), [226, 116, 304, 136])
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
