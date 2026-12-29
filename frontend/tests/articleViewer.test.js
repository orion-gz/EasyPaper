import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTextAnchor, resolveTextAnchor } from '../src/articleViewer.js'

test('article anchor restores at original offsets', () => {
  const text = 'prefix exact selection suffix'
  const anchor = buildTextAnchor(text, 7, 22, { unit_id: 'section-1', block_id: 'block-1' })
  assert.deepEqual(resolveTextAnchor(text, anchor), { start: 7, end: 22 })
  assert.equal(anchor.exact, 'exact selection')
})

test('article anchor relocates using exact prefix and suffix', () => {
  const original = 'alpha repeated omega and beta repeated gamma'
  const anchor = buildTextAnchor(original, 30, 38)
  const changed = 'inserted words alpha repeated omega and beta repeated gamma'
  assert.deepEqual(resolveTextAnchor(changed, anchor), { start: 45, end: 53 })
})

test('article anchor safely fails when exact text disappeared', () => {
  const anchor = buildTextAnchor('stable quote', 0, 6)
  assert.equal(resolveTextAnchor('different content', anchor), null)
})

test('switching away from an HTML article destroys and clears articleViewer and guards layout updates', async () => {
  const { readFileSync } = await import('node:fs')
  const mainSource = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8')
  const viewerSource = readFileSync(new URL('../src/articleViewer.js', import.meta.url), 'utf8')

  const applyStart = mainSource.indexOf('function applyReadingModeLayout()')
  const applyEnd = mainSource.indexOf('function activateBilingualTranslation(', applyStart)
  const applyBody = mainSource.slice(applyStart, applyEnd)
  assert.match(applyBody, /if\s*\(\s*state\.currentContentKind\s*===\s*'html_article'\s*\)\s*\{\s*state\.articleViewer\?\.setSourceOnly\?\./)

  const resetStart = mainSource.indexOf('function resetState()')
  const resetEnd = mainSource.indexOf('if (libraryScreen)', resetStart)
  const resetBody = mainSource.slice(resetStart, resetEnd)
  assert.match(resetBody, /state\.articleViewer\?\.destroy\?\.\(\)\s*\n\s*state\.articleViewer\s*=\s*null/)
  assert.match(resetBody, /currentContentKind:\s*'pdf'/)

  const openStart = mainSource.indexOf('async function openFromLibrary(')
  const openEnd = mainSource.indexOf('state.sessionId  = doc.id', openStart)
  const openBody = mainSource.slice(openStart, openEnd)
  assert.match(openBody, /state\.articleViewer\?\.destroy\?\.\(\)\s*\n\s*state\.articleViewer\s*=\s*null\s*\n\s*state\.currentContentKind\s*=\s*'pdf'/)

  const handleStart = mainSource.indexOf('if (!isLibraryActive && uploadItems.length === 1 && successes.length === 1)')
  const handleEnd = mainSource.indexOf('state.sessionId = result.session_id', handleStart)
  const handleBody = mainSource.slice(handleStart, handleEnd)
  assert.match(handleBody, /state\.articleViewer\?\.destroy\?\.\(\)\s*\n\s*state\.articleViewer\s*=\s*null\s*\n\s*state\.currentContentKind\s*=\s*'pdf'/)

  const setSourceOnlyStart = viewerSource.indexOf('setSourceOnly(enabled')
  const setSourceOnlyEnd = viewerSource.indexOf('invalidateTranslations()', setSourceOnlyStart)
  assert.match(viewerSource.slice(setSourceOnlyStart, setSourceOnlyEnd), /if\s*\(\s*lifetime\.signal\.aborted\s*\)\s*return/)
})
