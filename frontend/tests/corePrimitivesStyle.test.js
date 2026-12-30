import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { syncRangeInputProgress } from '../src/interactiveUi.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(__dirname, '../src')

const readSrc = rel => fs.readFileSync(path.join(srcDir, rel), 'utf8')

test('components.css removes borders, outlines, and focus shadows from all text fields and defines custom sliders and checkboxes', () => {
  const css = readSrc('styles/components.css')
  assert.match(css, /input\[type="text"\][\s\S]*border:\s*0\s*!important;/)
  assert.match(css, /input\[type="search"\][\s\S]*outline:\s*none\s*!important;/)
  assert.match(css, /textarea[\s\S]*box-shadow:\s*none\s*!important;/)
  assert.match(css, /input\[type="range"\]::-webkit-slider-runnable-track/)
  assert.match(css, /input\[type="range"\]::-webkit-slider-thumb/)
  assert.match(css, /input\[type="range"\]::-moz-range-thumb/)
  assert.match(css, /input\[type="checkbox"\]:not\(\.toggle-switch input\)/)
  assert.match(css, /input\[type="radio"\]/)
})

test('style.css excludes text fields from global focus-visible outlines and defines animated reasoning effort popover slider styles', () => {
  const css = readSrc('style.css')
  assert.doesNotMatch(css, /:where\(button,\s*a\[href\],\s*input,\s*select,\s*textarea/)
  assert.match(css, /@keyframes effortBodyReveal/)
  assert.match(css, /@keyframes effortBodyRevealUp/)
  assert.match(css, /@keyframes effortThumbPulse/)
  assert.match(css, /\.picker-effort-body[\s\S]*position:\s*fixed;/)
  assert.match(css, /\.picker-effort-fill/)
  assert.match(css, /\.picker-effort-thumb/)
  assert.match(css, /\.picker-effort-ticks/)
})

test('reader-comfort.css removes the focus bottom underline bar on command palette input', () => {
  const css = readSrc('styles/reader-comfort.css')
  assert.doesNotMatch(css, /\.reader-command-bar:has\(input:focus-visible\)/)
  assert.match(css, /\.reader-command-bar kbd[\s\S]*border-radius:\s*var\(--kbd-radius/)
})

test('workspace-layouts.css defines tailored core primitives across all 3 UI designs (dock, arc, classic)', () => {
  const css = readSrc('styles/workspace-layouts.css')
  for (const layout of ['dock', 'arc', 'classic']) {
    assert.match(css, new RegExp(`body\\[data-ui-layout="${layout}"\\]:not\\(\\.minimal-ui\\)[\\s\\S]*--slider-thumb-radius:`))
    assert.match(css, new RegExp(`body\\.document-workspace-runtime\\[data-ui-layout="${layout}"\\]:not\\(\\.minimal-ui\\) \\.document-search`))
    assert.match(css, new RegExp(`body\\[data-ui-layout="${layout}"\\]:not\\(\\.minimal-ui\\) #reader-command-dialog`))
    assert.match(css, new RegExp(`body\\[data-ui-layout="${layout}"\\]:not\\(\\.minimal-ui\\) \\.picker-effort`))
  }
})

test('documentReaderTools.js renders Lucide SVG icons in find bar instead of raw Unicode arrows', () => {
  const js = readSrc('documentReaderTools.js')
  assert.match(js, /icon\('chevronUp',\s*15\)/)
  assert.match(js, /icon\('chevronDown',\s*15\)/)
  assert.match(js, /icon\('x',\s*15\)/)
  assert.match(js, /document-search-field/)
})

test('syncRangeInputProgress computes and clamps --range-pct accurately', () => {
  const makeInput = (min, max, value) => {
    const props = new Map()
    return {
      type: 'range',
      min: String(min),
      max: String(max),
      value: String(value),
      style: { setProperty: (k, v) => props.set(k, v) },
      props,
    }
  }
  const mid = makeInput(0, 2, 1)
  syncRangeInputProgress(mid)
  assert.equal(mid.props.get('--range-pct'), '50%')

  const clampedHigh = makeInput(100, 150, 200)
  syncRangeInputProgress(clampedHigh)
  assert.equal(clampedHigh.props.get('--range-pct'), '100%')

  const zeroSpan = makeInput(0, 0, 0)
  syncRangeInputProgress(zeroSpan)
  assert.equal(zeroSpan.props.get('--range-pct'), '0%')
})
