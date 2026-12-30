import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { NOTES_SUBTAB_KEYS, notesSubtabDirection } from '../src/documentNotes.js'

const documentNotesPath = resolve(import.meta.dirname, '../src/documentNotes.js')
const notesPagePath = resolve(import.meta.dirname, '../src/pages/notesPage.js')
const runtimePath = resolve(import.meta.dirname, '../src/documentWorkspaceRuntime.js')

test('NOTES_SUBTAB_KEYS matches SUBTABS order in notesPage.js and notesSubtabDirection computes directional deltas', () => {
  const documentNotesSource = readFileSync(documentNotesPath, 'utf8')
  const notesPageSource = readFileSync(notesPagePath, 'utf8')

  assert.doesNotMatch(documentNotesSource, /import\s+['"].*\.css['"]/)

  const subtabsMatch = notesPageSource.match(/const SUBTABS = \[([\s\S]*?)\]/)
  assert.ok(subtabsMatch, 'expected SUBTABS array in notesPage.js')
  const pageKeys = [...subtabsMatch[1].matchAll(/key:\s*'([^']+)'/g)].map(m => m[1])
  assert.deepEqual(NOTES_SUBTAB_KEYS, pageKeys)
  assert.deepEqual(NOTES_SUBTAB_KEYS, ['summary', 'document-notes', 'artifacts', 'memo', 'highlight', 'underline', 'all'])

  // Moving right (+1)
  assert.equal(notesSubtabDirection('summary', 'document-notes'), 1)
  assert.equal(notesSubtabDirection('document-notes', 'artifacts'), 1)
  assert.equal(notesSubtabDirection('summary', 'all'), 1)
  assert.equal(notesSubtabDirection('memo', 'all'), 1)
  assert.equal(notesSubtabDirection('memo', 'highlight'), 1)
  assert.equal(notesSubtabDirection('highlight', 'underline'), 1)

  // Moving left (-1)
  assert.equal(notesSubtabDirection('all', 'memo'), -1)
  assert.equal(notesSubtabDirection('all', 'summary'), -1)
  assert.equal(notesSubtabDirection('memo', 'artifacts'), -1)
  assert.equal(notesSubtabDirection('underline', 'memo'), -1)
  assert.equal(notesSubtabDirection('document-notes', 'summary'), -1)

  // Identical or unknown (0)
  assert.equal(notesSubtabDirection('memo', 'memo'), 0)
  assert.equal(notesSubtabDirection('summary', 'summary'), 0)
  assert.equal(notesSubtabDirection('unknown', 'memo'), 0)
  assert.equal(notesSubtabDirection('memo', 'unknown'), 0)
  assert.equal(notesSubtabDirection(null, 'summary'), 0)
  assert.equal(notesSubtabDirection('summary', undefined), 0)
  assert.equal(notesSubtabDirection('', 'all'), 0)
})

test('notesPage.js preserves .notes-tabs across subtab switches, reveals .notes-tab-content directionally, and pulses freshly rendered favorite stars', () => {
  const source = readFileSync(notesPagePath, 'utf8')

  const interactiveImport = source.match(/import\s*\{([^}]+)\}\s*from\s*'\.\.\/interactiveUi\.js'/)
  assert.ok(interactiveImport, 'expected interactiveUi.js import in notesPage.js')
  assert.match(interactiveImport[1], /\banimateDirectionalReveal\b/)
  assert.match(interactiveImport[1], /\bpulseIconPop\b/)
  assert.match(interactiveImport[1], /\bbindSlidingIndicator\b/)
  assert.match(interactiveImport[1], /\benableAutoAnimate\b/)

  const docNotesImport = source.match(/import\s*\{([^}]+)\}\s*from\s*'\.\.\/documentNotes\.js'/)
  assert.ok(docNotesImport, 'expected documentNotes.js import in notesPage.js')
  assert.match(docNotesImport[1], /\bnotesSubtabDirection\b/)

  // renderDetail tracks renderedDocId and clears it when empty
  const renderDetailIdx = source.indexOf('function renderDetail(root)')
  const attachIdx = source.indexOf('function attachListeners(root)')
  assert.ok(renderDetailIdx !== -1 && attachIdx !== -1 && attachIdx > renderDetailIdx)
  const renderDetailBlock = source.slice(renderDetailIdx, attachIdx)
  assert.match(renderDetailBlock, /delete\s+detailEl\.dataset\.renderedDocId/)
  assert.match(renderDetailBlock, /detailEl\.dataset\.renderedDocId\s*=\s*entry\.doc\.id/)

  // updateDetailSubtab preserves .notes-tabs and animates .notes-tab-content
  const updateIdx = source.indexOf('function updateDetailSubtab(root, prevSubtab)')
  assert.ok(updateIdx !== -1, 'expected updateDetailSubtab(root, prevSubtab) helper')
  const updateBlock = source.slice(updateIdx, renderDetailIdx)
  assert.match(updateBlock, /detailEl\.dataset\.renderedDocId\s*!==\s*entry\.doc\.id/)
  assert.match(updateBlock, /renderDetail\(root\)/)
  assert.doesNotMatch(updateBlock, /detailEl\.innerHTML\s*=/)
  assert.match(updateBlock, /tabsEl\.querySelectorAll\('\.notes-tab-btn'\)/)
  assert.match(updateBlock, /classList\.toggle\('active'/)
  assert.match(updateBlock, /contentEl\.innerHTML\s*=\s*renderTabContent\(entry\)/)
  assert.match(updateBlock, /applyKatexToElement\(contentEl\)/)
  assert.match(updateBlock, /enableAutoAnimate\(contentEl\.querySelector\('\.notes-card-list'\)\)/)
  assert.match(
    updateBlock,
    /animateDirectionalReveal\(contentEl,\s*\{[\s\S]*direction:\s*notesSubtabDirection\(prevSubtab,\s*activeSubtab\)[\s\S]*axis:\s*'x'[\s\S]*distance:\s*12[\s\S]*duration:\s*210[\s\S]*\}\)/,
  )
  assert.match(updateBlock, /showBriefVisual\(root\)/)
  assert.match(updateBlock, /if\s*\(activeSubtab\s*===\s*'summary'\)\s*ensureSummaryLoaded\(root,\s*entry\.doc\.id\)/)
  assert.match(updateBlock, /emitAiContext\(\)/)

  // .notes-tab-btn click handler delegates to updateDetailSubtab instead of rebuilding detailEl
  const tabClickMatch = source.match(/const tabBtn = e\.target\.closest\('\.notes-tab-btn'\)[\s\S]*?\n\s{4}\}/)
  assert.ok(tabClickMatch, 'expected .notes-tab-btn click handler')
  assert.match(tabClickMatch[0], /const prev = activeSubtab/)
  assert.match(tabClickMatch[0], /activeSubtab = key/)
  assert.match(tabClickMatch[0], /updateDetailSubtab\(root,\s*prev\)/)
  assert.doesNotMatch(tabClickMatch[0], /renderDetail\(root\)/)

  // .notes-fav-btn click handler pulses freshly rendered .notes-fav-btn[data-fav-doc-id=...] svg only after re-render and only when nowFav
  const favClickMatch = source.match(/const favBtn = e\.target\.closest\('\.notes-fav-btn'\)[\s\S]*?\n\s{4}\}/)
  assert.ok(favClickMatch, 'expected .notes-fav-btn click handler')
  const favHandler = favClickMatch[0]
  const renderListPos = favHandler.indexOf('renderPaperList(root)')
  const renderDetailPos = favHandler.indexOf('renderDetail(root)')
  const pulsePos = favHandler.indexOf('pulseIconPop(')
  assert.ok(renderListPos !== -1 && renderDetailPos !== -1 && pulsePos !== -1)
  assert.ok(pulsePos > renderListPos && pulsePos > renderDetailPos, 'pulseIconPop must run after DOM re-renders')
  assert.match(favHandler, /if\s*\(nowFav\)/)
  assert.match(favHandler, /\.notes-fav-btn\[data-fav-doc-id=/)
  assert.match(favHandler, /svg/)
})

test('documentWorkspaceRuntime.js pauses auto-animate on panel swap and guards directional reveal with !restoring', () => {
  const source = readFileSync(runtimePath, 'utf8')

  const interactiveImport = source.match(/import\s*\{([^}]+)\}\s*from\s*'\.\/interactiveUi\.js'/)
  assert.ok(interactiveImport, 'expected interactiveUi.js import in documentWorkspaceRuntime.js')
  assert.match(interactiveImport[1], /\banimateDirectionalReveal\b/)
  assert.match(interactiveImport[1], /\benableAutoAnimate\b/)
  assert.match(interactiveImport[1], /\bwithoutAutoAnimate\b/)
  assert.match(interactiveImport[1], /\bbindSlidingIndicator\b/)

  const setPanelMatch = source.match(/function setPanel\(next\)\s*\{[\s\S]*?\n\s{2}\}/)
  assert.ok(setPanelMatch, 'expected setPanel(next) function')
  const setPanelBlock = setPanelMatch[0]
  const changedDeclPos = setPanelBlock.search(/const changed\s*=\s*(?:panel\s*!==\s*next|next\s*!==\s*panel)/)
  const assignPos = setPanelBlock.indexOf('panel = next')
  const withoutPos = setPanelBlock.indexOf('withoutAutoAnimate(list, showResources)')
  const revealPos = setPanelBlock.indexOf('animateDirectionalReveal(list')

  assert.ok(changedDeclPos !== -1, 'expected changed check before mutating panel')
  assert.ok(changedDeclPos < assignPos, 'changed check must happen before panel = next')
  assert.ok(withoutPos !== -1, 'expected withoutAutoAnimate(list, showResources) on panel change')
  assert.match(setPanelBlock, /if\s*\(changed\)\s*withoutAutoAnimate\(list,\s*showResources\)\s*\r?\n\s*else\s*showResources\(\)/)
  assert.ok(withoutPos < revealPos, 'animateDirectionalReveal must run after withoutAutoAnimate(list, showResources)')
  assert.match(
    setPanelBlock,
    /if\s*\(changed\s*&&\s*!restoring\)\s*\{?[\s\S]*animateDirectionalReveal\(list,\s*\{[\s\S]*direction:\s*next\s*===\s*'annotations'\s*\?\s*1\s*:\s*-1[\s\S]*axis:\s*'x'[\s\S]*distance:\s*10[\s\S]*duration:\s*200[\s\S]*\}\)/,
  )
})

test('notesPage.js integrates per-paper artifacts subtab with cleanup, stale-load guards, sandbox/PNG gating, and live sync', () => {
  const source = readFileSync(notesPagePath, 'utf8')

  // SUBTABS declares artifacts with sparkles icon directly after document-notes
  assert.match(source, /key:\s*'artifacts'[\s\S]*?icon:\s*'sparkles'/)

  // totalCount(entry) stays annotations-only so the 전체 tab badge is unchanged
  const totalCountMatch = source.match(/function totalCount\(entry\)\s*\{[\s\S]*?\}/)
  assert.ok(totalCountMatch, 'expected totalCount(entry)')
  assert.match(totalCountMatch[0], /entry\.counts\.memo\s*\+\s*entry\.counts\.highlight\s*\+\s*entry\.counts\.underline/)
  assert.doesNotMatch(totalCountMatch[0], /artifacts/)

  // cleanupA2uiSurfaces runs BEFORE innerHTML mutation in updateDetailSubtab, renderDetail, and resetNotesPage
  const updateIdx = source.indexOf('function updateDetailSubtab(root, prevSubtab)')
  const renderDetailIdx = source.indexOf('function renderDetail(root)')
  const attachIdx = source.indexOf('function attachListeners(root)')
  const updateBlock = source.slice(updateIdx, renderDetailIdx)
  const renderDetailBlock = source.slice(renderDetailIdx, attachIdx)

  const updateCleanupPos = updateBlock.indexOf('cleanupA2uiSurfaces(contentEl)')
  const updateInnerPos = updateBlock.indexOf('contentEl.innerHTML = renderTabContent(entry)')
  assert.ok(updateCleanupPos !== -1 && updateInnerPos !== -1 && updateCleanupPos < updateInnerPos)

  const detailCleanupPos = renderDetailBlock.indexOf('cleanupA2uiSurfaces(detailEl)')
  const detailEmptyInnerPos = renderDetailBlock.indexOf('detailEl.innerHTML =')
  assert.ok(detailCleanupPos !== -1 && detailEmptyInnerPos !== -1 && detailCleanupPos < detailEmptyInnerPos)

  assert.match(source, /export function resetNotesPage\(\)/)
  const resetIdx = source.indexOf('export function resetNotesPage()')
  const resetBlock = source.slice(resetIdx)
  assert.match(resetBlock, /cleanupA2uiSurfaces\(/)
  assert.match(resetBlock, /artifactsCache\.clear\(\)/)

  // Per-paper load fetches with include_payload: 1 and guards stale responses
  assert.match(source, /listArtifactsAPI\(\{\s*doc_id:\s*docId,\s*include_payload:\s*1\s*\}\)/)
  assert.match(source, /listArtifactsAPI\(\{\s*document_mode:\s*modeSnapshot\s*\}\)/)
  assert.match(source, /loadGen !== artifactsLoadGeneration/)
  assert.match(source, /selectedDocId === docId && activeSubtab === 'artifacts'/)

  // Sandbox & PNG export gating + agent dispatch + cross-page event sync
  assert.match(source, /disableSandboxChatVisuals/)
  assert.match(source, /!artifact\.local_only/)
  assert.match(source, /canExportArtifactPng\(/)
  assert.match(source, /window\.__easypaperAiPanel/)
  assert.match(source, /promptOverride:\s*built\.promptText/)
  assert.match(source, /disableAgentActions:\s*!canAskAgent/)
  assert.match(source, /new CustomEvent\('easypaper:artifacts-updated'/)
  assert.match(source, /document\.addEventListener\('easypaper:artifacts-updated'/)
  assert.match(source, /#chats\?artifact=/)
})
