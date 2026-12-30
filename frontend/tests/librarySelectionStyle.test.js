import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(__dirname, '../src')

const readSrc = rel => fs.readFileSync(path.join(srcDir, rel), 'utf8')

test('library-page.css removes rectangular focus outlines from library cards, folders, list rows, and minimal cards', () => {
  const css = readSrc('styles/library-page.css')
  assert.doesNotMatch(css, /\.doc-card:focus[^{]*\{[^}]*outline:\s*2px solid/)
  assert.doesNotMatch(css, /\.doc-list-row:focus-within\s*\{[^}]*outline:\s*2px solid/)
  assert.match(css, /\.library-folder-card:is\(:focus,\s*:focus-visible\),[\s\S]*\.doc-card:is\(:focus,\s*:focus-visible\),[\s\S]*outline:\s*none\s*!important;/)
})

test('main.js syncs .doc-card-active when opening and closing the library detail panel', () => {
  const js = readSrc('main.js')
  assert.match(js, /function syncActiveLibraryDetailCard\(\)/)
  assert.match(js, /function openLibraryDetailPanel\(doc\)[\s\S]*?syncActiveLibraryDetailCard\(\)/)
  assert.match(js, /function closeLibraryDetailPanel\(\)[\s\S]*?syncActiveLibraryDetailCard\(\)/)
  assert.match(js, /if \(libraryDetailDoc\?\.id === doc\.id\) \{\s*container\.classList\.add\('doc-card-active'\)/)
})

test('workspace-layouts.css defines tailored click, focus, and active-inspect interactions across dock, arc, and classic', () => {
  const css = readSrc('styles/workspace-layouts.css')
  assert.match(css, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-card:active \.lib-card-thumb/)
  assert.match(css, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-card:is\(:focus-visible, \.doc-card-active\) \.lib-card-thumb/)
  assert.match(css, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-card:active/)
  assert.match(css, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-card:is\(:focus-visible, \.doc-card-active\):not\(\.doc-card-selected\)/)
  assert.match(css, /body\[data-ui-layout="classic"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-card:active/)
  assert.match(css, /body\[data-ui-layout="classic"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-card:is\(:focus-visible, \.doc-card-active\):not\(\.doc-card-selected\)/)
})

test('minimal-ui.css suppresses outline on minimal card open container while keeping inner controls focus-visible', () => {
  const css = readSrc('styles/minimal-ui.css')
  assert.match(css, /\.doc-card\.minimal-doc-card :focus-visible:not\(\.minimal-card-open\)/)
  assert.match(css, /\.doc-card\.minimal-doc-card:is\(:focus,\s*:active,\s*:has\(\.minimal-card-open:focus\)\)/)
})

test('library cards open viewer on click and expose an Info button for the detail panel across all 3 designs', () => {
  const js = readSrc('main.js')
  const libCss = readSrc('styles/library-page.css')
  const layoutsCss = readSrc('styles/workspace-layouts.css')
  assert.match(js, /class="doc-info-btn"/)
  assert.match(js, /container\.querySelector\('\.doc-info-btn'\)/)
  assert.doesNotMatch(js, /class="doc-open-btn"/)
  assert.match(libCss, /\.lib-card-thumb img\s*\{[^}]*object-fit:\s*contain;/)
  assert.match(layoutsCss, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.lib-card-thumb img\s*\{[^}]*object-fit:\s*contain;/)
  assert.match(layoutsCss, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.lib-card-thumb img\s*\{[^}]*object-fit:\s*contain;/)
  assert.match(layoutsCss, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-info-btn/)
  assert.match(layoutsCss, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-info-btn/)
  assert.match(layoutsCss, /body\[data-ui-layout="classic"\]:not\(\.minimal-ui\) \.library-grid:not\(\.list-view\):not\(\.compact-view\) \.doc-info-btn/)
})
