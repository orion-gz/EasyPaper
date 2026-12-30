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

test('global textfield defaults stay zero-specificity so embedded and compact inputs are never clipped or double-pilled', () => {
  const componentsCss = readSrc('styles/components.css')
  assert.match(componentsCss, /:where\(\s*:is\(\s*input:not\(\[type\]\),[\s\S]*?\):not\([\s\S]*?#reader-command-dialog input[\s\S]*?\)\s*\)\s*\{\s*background-color:\s*var\(--field-bg\);/)
  assert.match(componentsCss, /:where\(\s*:is\(\s*input:not\(\[type\]\),[\s\S]*?\):not\([\s\S]*?#reader-command-dialog input[\s\S]*?\)\s*\)\s*\{\s*min-height:\s*var\(--field-h\);\s*padding:\s*0\s+var\(--field-pad-x,\s*14px\);/)
  assert.match(componentsCss, /:where\(\s*:is\([\s\S]*?\):not\([\s\S]*?\):not\(:disabled\):hover\s*\)\s*\{\s*background-color:\s*var\(--field-bg-hover\);/)
  assert.match(componentsCss, /:where\(\s*:is\([\s\S]*?\):not\([\s\S]*?\):not\(:disabled\):focus\s*\)\s*\{\s*background-color:\s*var\(--field-bg-focus\);/)

  const layoutsCss = readSrc('styles/workspace-layouts.css')
  for (const layout of ['dock', 'arc', 'classic']) {
    assert.match(layoutsCss, new RegExp(`:where\\(body\\[data-ui-layout="${layout}"\\]:not\\(\\.minimal-ui\\) :is\\(input\\[type="`))
  }

  const whiteboardCss = readSrc('styles/whiteboard.css')
  for (const cls of ['.wb-stepper-input', '.wb-drawer-search-input', '.wb-board-search-input', '.wb-group-n-input']) {
    const escaped = cls.replace('.', '\\.')
    assert.match(whiteboardCss, new RegExp(`${escaped}\\s*\\{[\\s\\S]*?min-height:\\s*0;[\\s\\S]*?border-radius:\\s*0;[\\s\\S]*?background:\\s*transparent;`))
  }

  const p2cCss = readSrc('styles/paper2code.css')
  assert.match(p2cCss, /\.p2c-paper-search-input\s*\{[\s\S]*?min-height:\s*0;[\s\S]*?padding:\s*0;[\s\S]*?border-radius:\s*0;[\s\S]*?background:\s*transparent;/)

  const rgCss = readSrc('styles/research-graph.css')
  assert.match(rgCss, /\.rg-hud-search \.rg-search-input\s*\{[\s\S]*?min-height:\s*0;[\s\S]*?border-radius:\s*0;[\s\S]*?background:\s*transparent;/)
})
