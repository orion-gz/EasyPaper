import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import i18next from 'i18next'
import { buildTabContextMenuItems } from '../src/workspaceTabMenu.js'

const enNav = JSON.parse(readFileSync(resolve(import.meta.dirname, '../src/locales/en/navigation.json'), 'utf8'))

before(async () => {
  await i18next.init({
    lng: 'en',
    fallbackLng: 'en',
    defaultNS: 'navigation',
    resources: { en: { navigation: enNav } },
    interpolation: { escapeValue: false },
  })
})

const actionsOf = items => items.filter(entry => entry.type === 'item').map(entry => entry.action)
const itemByAction = (items, action) => items.find(entry => entry.type === 'item' && entry.action === action)

test('non-split open document tab includes split, utility, and management actions with reopen gated by canReopen', () => {
  const base = {
    layout: 'dock',
    kind: 'document',
    tabId: 'document:a',
    isOpen: true,
    isNavShortcut: false,
    inSplit: false,
    splitSide: null,
    splitRatio: 0.5,
    canSplit: true,
    canMoveOtherPane: false,
    canRefresh: true,
    refreshBusy: false,
    canFind: true,
    canReopen: false,
    canClose: true,
    canCloseOthers: true,
  }
  const items = buildTabContextMenuItems(base)
  assert.deepEqual(actionsOf(items), [
    'split-left',
    'split-right',
    'refresh',
    'find',
    'ask-ai',
    'copy-title',
    'close',
    'close-others',
  ])
  assert.equal(itemByAction(items, 'ask-ai').icon, 'assistant')
  assert.notEqual(items[0].type, 'separator')
  assert.notEqual(items.at(-1).type, 'separator')

  const withReopen = buildTabContextMenuItems({ ...base, canReopen: true })
  assert.ok(actionsOf(withReopen).includes('reopen'))
})

test('split tab shows unsplit, swap, conditional reset-ratio, and Classic-only move-other-pane', () => {
  const dockSplitBalanced = buildTabContextMenuItems({
    layout: 'dock',
    kind: 'document',
    tabId: 'document:a',
    isOpen: true,
    isNavShortcut: false,
    inSplit: true,
    splitSide: 'left',
    splitRatio: 0.5,
    canSplit: true,
    canMoveOtherPane: false,
    canRefresh: true,
    refreshBusy: false,
    canFind: true,
    canReopen: false,
    canClose: true,
    canCloseOthers: false,
  })
  assert.ok(actionsOf(dockSplitBalanced).includes('unsplit'))
  assert.ok(actionsOf(dockSplitBalanced).includes('swap'))
  assert.equal(actionsOf(dockSplitBalanced).includes('reset-ratio'), false)
  assert.equal(actionsOf(dockSplitBalanced).includes('split-left'), false)

  const classicSplitResized = buildTabContextMenuItems({
    layout: 'classic',
    kind: 'document',
    tabId: 'document:a',
    isOpen: true,
    isNavShortcut: false,
    inSplit: true,
    splitSide: 'left',
    splitRatio: 0.65,
    canSplit: true,
    canMoveOtherPane: true,
    canRefresh: true,
    refreshBusy: false,
    canFind: true,
    canReopen: false,
    canClose: true,
    canCloseOthers: true,
  })
  assert.ok(actionsOf(classicSplitResized).includes('unsplit'))
  assert.ok(actionsOf(classicSplitResized).includes('swap'))
  assert.ok(actionsOf(classicSplitResized).includes('reset-ratio'))
  assert.ok(actionsOf(classicSplitResized).includes('move-other-pane'))
})

test('standalone Dock/Arc nav shortcut omits close, find, and copy-title while keeping split, refresh, and ask-ai', () => {
  const items = buildTabContextMenuItems({
    layout: 'arc',
    kind: 'page',
    tabId: 'page:library',
    isOpen: true,
    isNavShortcut: true,
    inSplit: false,
    splitSide: null,
    splitRatio: 0.5,
    canSplit: true,
    canMoveOtherPane: false,
    canRefresh: true,
    refreshBusy: false,
    canFind: false,
    canReopen: false,
    canClose: false,
    canCloseOthers: true,
  })
  assert.deepEqual(actionsOf(items), [
    'split-left',
    'split-right',
    'refresh',
    'ask-ai',
    'close-others',
  ])
})

test('busy document disables refresh with busy hint and single-tab workspace disables split options', () => {
  const items = buildTabContextMenuItems({
    layout: 'arc',
    kind: 'document',
    tabId: 'document:a',
    isOpen: true,
    isNavShortcut: false,
    inSplit: false,
    splitSide: null,
    splitRatio: 0.5,
    canSplit: false,
    canMoveOtherPane: false,
    canRefresh: false,
    refreshBusy: true,
    canFind: false,
    canReopen: false,
    canClose: true,
    canCloseOthers: false,
  })
  assert.equal(itemByAction(items, 'split-left').disabled, true)
  assert.equal(itemByAction(items, 'split-right').disabled, true)
  assert.equal(itemByAction(items, 'refresh').disabled, true)
  assert.ok(itemByAction(items, 'refresh').title)
  assert.equal(itemByAction(items, 'find').disabled, true)
})
