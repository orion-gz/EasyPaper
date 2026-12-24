import test from 'node:test'
import assert from 'node:assert/strict'
import { pageCoordinates } from '../src/pdfCoordinates.js'
import { alignTextLayer, collectTextContent, groupTextLines } from '../src/pdfTextLayer.js'

globalThis.getComputedStyle = () => ({})
test.after(() => { delete globalThis.getComputedStyle })

test('viewport rects map into a bordered, scrolled page under fractional zoom', t => {
  t.mock.method(globalThis, 'getComputedStyle', () => ({
    width: '602.5px', height: '802.25px', boxSizing: 'border-box',
    borderLeftWidth: '1px', borderRightWidth: '1px', borderTopWidth: '1px', borderBottomWidth: '1px',
  }))
  const coordinates = pageCoordinates({
    getBoundingClientRect: () => ({ left: 30, top: -40, width: 602.5 * 0.8, height: 802.25 * 0.8 }),
    scrollLeft: 0, scrollTop: 10,
  })
  assert.equal(coordinates.width, 600.5)
  const result = coordinates.rectToLocal({ left: 110.8, top: 112.8, width: 240, height: 16 })
  for (const [key, expected] of Object.entries({ left: 100, top: 200, width: 300, height: 20 })) {
    assert.ok(Math.abs(result[key] - expected) < 1e-9)
  }
})

test('DOM advances replace stale canvas width and preserve text/rotation', t => {
  t.mock.method(globalThis, 'getComputedStyle', () => ({
    width: '400px', getPropertyValue: () => '1.25',
  }))
  const changes = []
  const span = { isConnected: true, style: { setProperty: (...args) => changes.push(args) } }
  alignTextLayer({ textDivs: [span] }, {
    items: [{ type: 'beginMarkedContent' }, { str: 'variable width', width: 300, fontName: 'f' }],
    styles: { f: {} },
  }, { scale: 1.5, userUnit: 2, rotation: 90 }, { style: { getPropertyValue: () => '1.25' } })
  assert.deepEqual(changes, [['--scale-x', 2.8125]])
})

test('stream fallback preserves marked content, font styles and language', async () => {
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue({ items: [{ type: 'beginMarkedContent' }], styles: { f: { vertical: true } }, lang: 'ja' })
    controller.enqueue({ items: [{ str: 'text', fontName: 'f' }], styles: {} })
    controller.close()
  } })
  const result = await collectTextContent(stream)
  assert.equal(result.items.length, 2)
  assert.equal(result.styles.f.vertical, true)
  assert.equal(result.lang, 'ja')
  assert.equal(stream.locked, false)
})


test('zero minimum font size is repaired before DOM measurement', t => {
  let minimum = '0'
  const container = { style: {
    getPropertyValue: () => minimum,
    setProperty: (name, value) => { assert.equal(name, '--min-font-size'); minimum = value },
  } }
  t.mock.method(globalThis, 'getComputedStyle', () => {
    assert.equal(minimum, '1')
    return { width: '400px', getPropertyValue: () => minimum }
  })
  const changes = []
  const span = { isConnected: true, style: { setProperty: (...args) => changes.push(args) } }
  alignTextLayer({ textDivs: [span] }, {
    items: [{ str: 'text', width: 300, fontName: 'f' }], styles: { f: {} },
  }, { scale: 1.5, userUnit: 1 }, container)
  assert.deepEqual(changes, [['--scale-x', 1.125]])
})

// Each span is [left, top, width, font size, text], as measured on printed pages.
function printedLines(spans, zoom = 1) {
  const measured = spans.map(([left, top, width, fontSize, text]) => (
    { left: left * zoom, top: top * zoom, width: width * zoom, fontSize: fontSize * zoom, text }))
  return groupTextLines(measured).map(line => line.map(span => span.text).join(' '))
}

test('an index below its line does not pull in the next line at any zoom', () => {
  const spans = [
    [133, 649.5, 5.4, 9.4, 'x'], [138.4, 653.1, 5.1, 6.6, 'L'], [144, 649.5, 3.6, 9.4, ')'],
    [147.7, 649.5, 361.7, 9.4, '. variational inference (Beal, 2003; Jordan, Ghahramani,'],
    [67.6, 659.7, 440.6, 9.4, 'Jaakkola, & Saul, 1998)'],
    [67.7, 670, 309.9, 9.4, 'inference through an optimization problem'],
  ]
  for (const zoom of [0.4, 1, 3]) {
    assert.deepEqual(printedLines(spans, zoom), [
      'x L ) . variational inference (Beal, 2003; Jordan, Ghahramani,', 'Jaakkola, & Saul, 1998)', 'inference through an optimization problem'])
  }
})

test('root signs, stacked scripts and drop caps stay on their line', () => {
  assert.deepEqual(printedLines([
    [97.5, 512.6, 69, 9.4, 'does not because'], [166.5, 504.6, 9.3, 9.4, '√'], [175.8, 512.6, 17, 9.4, 'max'],
    [193, 511, 12, 6.6, '−1'], [193, 516.4, 5, 6.6, 't'], [207, 512.6, 260, 9.4, 'is an upper bound'],
    [67.7, 524, 440, 9.4, 'on the norm.'],
  ]), ['does not because √ max −1 t is an upper bound', 'on the norm.'])
  assert.deepEqual(printedLines([
    [48, 100, 20, 26, 'D'], [70, 102, 180, 9.4, 'EEP learning has changed'], [70, 113, 180, 9.4, 'the way we read'],
    [48, 124, 202, 9.4, 'papers.'],
  ]), ['D EEP learning has changed', 'the way we read', 'papers.'])
})

test('a new column, or a row beside a cell that spans two rows, is a new line', () => {
  assert.deepEqual(printedLines([
    [48, 700, 200, 9.4, 'end of the left column'], [300, 60, 200, 9.4, 'start of the right column'],
  ]), ['end of the left column', 'start of the right column'])
  assert.deepEqual(printedLines([
    [100, 152.6, 30, 8.4, '7B'], [156.5, 148, 60, 8.4, 'Early'], [456.5, 148, 20, 8.4, '25.72'],
    [156.5, 157.3, 60, 8.4, 'Late-half'], [456.5, 157.3, 20, 8.4, '26.64'],
  ]), ['7B Early 25.72', 'Late-half 26.64'])
})
