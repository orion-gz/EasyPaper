import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(__dirname, '../src')

const readSrc = rel => fs.readFileSync(path.join(srcDir, rel), 'utf8')

test('workspace tabs and theme preview have no top or bottom accent hairlines', () => {
  const tabsCss = readSrc('styles/workspace-tabs.css')
  const layoutsCss = readSrc('styles/workspace-layouts.css')
  const themesCss = readSrc('themes/themes.css')

  assert.doesNotMatch(tabsCss, /\.ui-sliding-tab\b/)
  assert.doesNotMatch(tabsCss, /\.workspace-tab-indicator-track\b/)
  assert.doesNotMatch(tabsCss, /inset\s+0\s+-2px\s+0\s+var\(--control-accent/)
  assert.doesNotMatch(layoutsCss, /\.workspace-tab-indicator-track\b/)
  assert.doesNotMatch(themesCss, /\.theme-sample-tab\s*\{[^}]*border-top:\s*2px/)
})

test('cards, memos, editor callouts, and blockquotes have no one-sided accent stripes', () => {
  const rgCss = readSrc('styles/research-graph.css')
  const p2cEditorJs = readSrc('paper2code/paper2codeEditor.js')
  const styleCss = readSrc('style.css')
  const viewerMinimalCss = readSrc('styles/viewer-minimal.css')

  assert.doesNotMatch(rgCss, /border-left:\s*[2-9](?:\.\d+)?px/)
  assert.doesNotMatch(p2cEditorJs, /borderLeft:\s*'3px solid/)
  assert.doesNotMatch(styleCss, /\.chat-message\s+\.message-bubble\s+blockquote\s*\{[^}]*border-inline-start:\s*3px/)
  assert.doesNotMatch(styleCss, /\.rg-heatmap-cell\.is-sorted-col\s*\{[^}]*border-left:/)
  assert.doesNotMatch(viewerMinimalCss, /blockquote:not\(:has\(\.memo-callout-marker\)\)\s*\{[^}]*border-left-color:/)
})
