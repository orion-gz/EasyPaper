import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import i18next from 'i18next'
import { buildTabContextMenuItems, closeWorkspaceTabMenu, openWorkspaceTabMenu } from '../src/workspaceTabMenu.js'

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

test('openWorkspaceTabMenu anchors keyboard-invoked (0, 0) menu to anchor rect and flips above near bottom', () => {
  class StubElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase()
      this.className = ''
      this.children = []
      this.dataset = {}
      this.style = { left: '0px', top: '0px' }
      this.attributes = {}
      this.listeners = new Map()
      this.disabled = false
      this.isConnected = false
    }
    setAttribute(k, v) { this.attributes[k] = String(v) }
    append(...nodes) {
      for (const n of nodes) {
        n.isConnected = true
        this.children.push(n)
      }
    }
    remove() { this.isConnected = false }
    contains(node) { return node === this || this.children.includes(node) }
    addEventListener(type, fn) { this.listeners.set(type, fn) }
    removeEventListener(type) { this.listeners.delete(type) }
    querySelectorAll() { return this.children.filter(c => c.tagName === 'BUTTON' && !c.disabled) }
    focus() {}
    getBoundingClientRect() {
      const left = parseFloat(this.style.left) || 0
      const top = parseFloat(this.style.top) || 0
      return { left, top, width: 180, height: 220, right: left + 180, bottom: top + 220 }
    }
  }

  const body = new StubElement('body')
  const origDoc = globalThis.document
  const origWin = globalThis.window
  const stubDoc = {
    body,
    activeElement: null,
    createElement: tag => new StubElement(tag),
    addEventListener() {},
    removeEventListener() {},
  }
  const stubWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
  }
  globalThis.document = stubDoc
  globalThis.window = stubWin
  try {
    const items = [{ type: 'item', action: 'unsplit', icon: 'x', label: 'Exit Split View' }]

    // Keyboard Shift+F10 (x=0, y=0) near top: opens below anchor rather than at (8px, 8px).
    const topAnchor = {
      isConnected: true,
      getBoundingClientRect: () => ({ left: 300, top: 24, bottom: 56, width: 140, height: 32 }),
    }
    openWorkspaceTabMenu({ x: 0, y: 0, items, anchor: topAnchor })
    let menu = body.children.at(-1)
    assert.equal(menu.style.left, '316px')
    assert.equal(menu.style.top, '60px')
    closeWorkspaceTabMenu()

    // Keyboard Shift+F10 near bottom: flips cleanly above anchor.
    const bottomAnchor = {
      isConnected: true,
      getBoundingClientRect: () => ({ left: 300, top: 740, bottom: 772, width: 140, height: 32 }),
    }
    openWorkspaceTabMenu({ x: 0, y: 0, items, anchor: bottomAnchor })
    menu = body.children.at(-1)
    assert.equal(menu.style.left, '316px')
    assert.equal(menu.style.top, '516px')
    closeWorkspaceTabMenu()

    // Mouse right-click with explicit coordinates ignores anchor fallback.
    openWorkspaceTabMenu({ x: 240, y: 90, items, anchor: topAnchor })
    menu = body.children.at(-1)
    assert.equal(menu.style.left, '240px')
    assert.equal(menu.style.top, '90px')
    closeWorkspaceTabMenu()
  } finally {
    globalThis.document = origDoc
    globalThis.window = origWin
  }
})
