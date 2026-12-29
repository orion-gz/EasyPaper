import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Exercise the viewer's parser without initializing its DOM and PDF runtime.
const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8')
const context = vm.createContext({})
vm.runInContext(source.slice(source.indexOf('const ROMAN_NUMERAL_SRC'), source.indexOf('function renderFigureRefOverlayLayer')), context)
function references(text) {
  context.text = text
  return JSON.parse(vm.runInContext(`JSON.stringify(Array.from(halfWidth(text).matchAll(FIGURE_TABLE_REF_RE), match => ({
    text: text.slice(match.index, match.index + match[0].length), labels: parseFigureTableNumberList(match[2], match[1]).map(n => normalizeFigureTableKind(match[1]) + ' ' + n)
  })))`, context))
}

test('chapter-qualified references select the exact image and full text', () => {
  assert.deepEqual(references('See Figure 4.18 and Figure 4.1.'), [
    { text: 'Figure 4.18', labels: ['Figure 4.18'] },
    { text: 'Figure 4.1', labels: ['Figure 4.1'] },
  ])
  assert.deepEqual(references('Fig. 4.18(a,b), Table 12.3.10'), [
    { text: 'Fig. 4.18(a,b)', labels: ['Figure 4.18'] },
    { text: 'Table 12.3.10', labels: ['Table 12.3.10'] },
  ])
  assert.deepEqual(references('Figure 4.18th'), [])
})

test('chapter ranges preserve the prefix and do not expand across chapters', () => {
  assert.deepEqual(references('Figures 4.18–4.20')[0].labels, ['Figure 4.18', 'Figure 4.19', 'Figure 4.20'])
  assert.deepEqual(references('Figures 4.18–5.2')[0].labels, ['Figure 4.18', 'Figure 5.2'])
})

test('integer, roman and subfigure references retain existing behavior', () => {
  assert.deepEqual(references('Figs. 3-5')[0].labels, ['Figure 3', 'Figure 4', 'Figure 5'])
  assert.deepEqual(references('Tables I and V')[0].labels, ['Table I', 'Table V'])
  assert.deepEqual(references('Fig. 6a,c')[0].labels, ['Figure 6'])
})

for (const [text, labels] of [
  ['Fig 1-2', ['Figure 1-2']],
  ['Figure 1‑2(a)', ['Figure 1-2']],
  ['Fig. 1–2', ['Figure 1-2']],
  ['Fig. A−2', ['Figure A-2']],
  ['그림 1．2', ['Figure 1.2']],
  ['그림 1_2', ['Figure 1_2']],
  ['Fig 1:2', ['Figure 1:2']],
  ['Fig. 1-2, 1-3', ['Figure 1-2', 'Figure 1-3']],
  ['Figs. 1:2 and 1:3', ['Figure 1:2', 'Figure 1:3']],
  ['Figs. 1–3', ['Figure 1', 'Figure 2', 'Figure 3']],
  ['FIGURE 4.18', ['Figure 4.18']],
  ['fig.\u00a04.18', ['Figure 4.18']],
  ['Figs. 2 and 3', ['Figure 2', 'Figure 3']],
  ['Figures 2, 3 & 4', ['Figure 2', 'Figure 3', 'Figure 4']],
  ['Fig. S1', ['Figure S1']],
  ['Fig. s1a', ['Figure S1']],
  ['Figures A.1,A.2', ['Figure A.1', 'Figure A.2']],
  ['Figs. S1–S3', ['Figure S1', 'Figure S2', 'Figure S3']],
  ['Figs. A.1—A.3', ['Figure A.1', 'Figure A.2', 'Figure A.3']],
  ['Figs. A1-B3', ['Figure A1', 'Figure B3']],
  ['Fig. 2(a—c)', ['Figure 2']],
  ['Fig. 2 (a)', ['Figure 2']],
  ['fig. iv', ['Figure IV']],
  ['Tab. A.2', ['Table A.2']],
  ['표 1', ['Table 1']],
  ['표 2-1', ['Table 2-1']],
  ['Table 2-1', ['Table 2-1']],
  ['표 1과 2', ['Table 1', 'Table 2']],
  ['표 1, 2 및 4', ['Table 1', 'Table 2', 'Table 4']],
  ['그림 3~5', ['Figure 3', 'Figure 4', 'Figure 5']],
  ['<표 Ⅳ-1>', ['Table IV-1']],
  ['표 IV-1', ['Table IV-1']],
  ['그림 ⅱ-3', ['Figure II-3']],
  ['Tables Ⅳ-1 and Ⅳ-2', ['Table IV-1', 'Table IV-2']],
  ['표 Ⅳ', ['Table IV']],
  ['Eq. (3a)', ['Equation 3a']],
  ['Eq. 3a', ['Equation 3a']],
  ['Eq. (1.4b)', ['Equation 1.4b']],
  ['Eqs. (3a) and (3b)', ['Equation 3a', 'Equation 3b']],
  ['Eqs. (3a)–(3c)', ['Equation 3a', 'Equation 3c']],
  ['Fig. (3a)', ['Figure 3']],
  ['식 (3)', ['Equation 3']],
  ['식(3)', ['Equation 3']],
  ['수식 (3)과 (4)', ['Equation 3', 'Equation 4']],
  ['식 (2)~(4)', ['Equation 2', 'Equation 3', 'Equation 4']],
]) {
  test(`figure spelling: ${text}`, () => {
    assert.deepEqual(references(text), [{ text: text.replace(/[<>]/g, ''), labels }])
  })
}

for (const text of ['Figure IVX', 'Figure Introduction', 'Figure 2nd', 'Figure 4.18th', 'Tablet A.1', 'Fig. S1st', 'Fig 1-2nd']) {
  test(`does not link a partial identifier: ${text}`, () => assert.deepEqual(references(text), []))
}

test('korean references stop at the number, before the particle', () => {
  assert.deepEqual(references('표 1은 정확도를, 그림 2에서 구조를 보인다.'), [
    { text: '표 1', labels: ['Table 1'] },
    { text: '그림 2', labels: ['Figure 2'] },
  ])
  assert.deepEqual(references('표 1과 2020년 자료')[0], { text: '표 1', labels: ['Table 1'] })
})

for (const text of ['발표 1', '공식 1', '표 3개', '그림 2장', '표본 1']) {
  test(`does not link an ordinary Korean word: ${text}`, () => assert.deepEqual(references(text), []))
}

test('a dash is read as a range only when the caller asks for one', () => {
  const list = (payload, keyword, asRange) => JSON.parse(vm.runInContext(
    `JSON.stringify(parseFigureTableNumberList(${JSON.stringify(payload)}, ${JSON.stringify(keyword)}, ${asRange}))`, context))
  assert.deepEqual(list('1-3', '표', false), ['1-3'])
  assert.deepEqual(list('1-3', '표', true), ['1', '2', '3'])
})

for (const [text, found] of [
  ['其发展历史如图 １所示．图 １中的空心圆圈', [['图 １', 'Figure 1'], ['图 １', 'Figure 1']]],
  ['前向传播公式如式（１）、式（２）所示：', [['式（１）', 'Equation 1'], ['式（２）', 'Equation 2']]],
  ['前向传播公式如式（４）～（６）所示：', [['式（４）～（６）', 'Equation 4', 'Equation 5', 'Equation 6']]],
  ['由公式(3)和方程(4)可知', [['公式(3)', 'Equation 3'], ['方程(4)', 'Equation 4']]],
  ['如图1和2、表1、2与4所示', [['图1和2', 'Figure 1', 'Figure 2'], ['表1、2与4', 'Table 1', 'Table 2', 'Table 4']]],
  ['图1至3给出了结果，表2.1列出了参数', [['图1至3', 'Figure 1', 'Figure 2', 'Figure 3'], ['表2.1', 'Table 2.1']]],
  ['如圖1及2所示', [['圖1及2', 'Figure 1', 'Figure 2']]],
  ['図2及び3に示す', [['図2及び3', 'Figure 2', 'Figure 3']]],
  ['とした条件（図 5（ａ）），比較的に', [['図 5（ａ）', 'Figure 5']]],
  ['精度を表 3 に示す．図 2 より，同', [['表 3', 'Table 3'], ['図 2', 'Figure 2']]],
  ['表 5 から表 9 に，図1と図2を', [['表 5', 'Table 5'], ['表 9', 'Table 9'], ['図1', 'Figure 1'], ['図2', 'Figure 2']]],
  ['図1および2，数式(3)と(4)，方程式（5）', [['図1および2', 'Figure 1', 'Figure 2'], ['数式(3)と(4)', 'Equation 3', 'Equation 4'], ['方程式（5）', 'Equation 5']]],
  ['図１．２のように，表A.1を', [['図１．２', 'Figure 1.2'], ['表A.1', 'Table A.1']]],
]) {
  test(`Chinese and Japanese references: ${text}`, () => {
    assert.deepEqual(references(text), found.map(([text, ...labels]) => ({ text, labels })))
  })
}

for (const text of [
  '图3个', '图像 2', '図 2枚', '表3种', '表 10年間', '図書 1', '2020年図表 1', // counts and longer words
  '代表 1 人', '発表 1', '发表1篇', '附表1', '地図 2', '意图2', '方式1', '形式 (1)', '模式(2)', '株式 3', '程式1',
]) {
  test(`does not link an ordinary Chinese or Japanese word: ${text}`, () => assert.deepEqual(references(text), []))
}
