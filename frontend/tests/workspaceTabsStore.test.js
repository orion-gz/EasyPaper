import test from 'node:test'
import assert from 'node:assert/strict'
import { createTabsStore, sanitizeReading, sanitizeSplitRatio, workspaceStorageKey } from '../src/workspaceTabsStore.js'
function setup(saved, options = {}) {
  const data = new Map(saved ? [['test', JSON.stringify(saved)]] : [])
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) }
  return { store: createTabsStore({ storage, key: 'test', ...options }), data }
}
test('opens unique tabs at the right edge and selects the adjacent tab on close', () => {
  const { store } = setup()
  store.restoreWorkspace()
  store.openTab('document', 'a', 'A.pdf')
  store.openTab('document', 'b', 'B.pdf')
  store.activateTab('document:a')
  store.openTab('page', 'library', 'Library')
  assert.deepEqual(store.tabs.map(tab => tab.id), ['page:dashboard', 'document:a', 'document:b', 'page:library'])
  store.openTab('document', 'a', 'Renamed.pdf')
  assert.equal(store.tabs.length, 4)
  assert.equal(store.active.title, 'Renamed.pdf')
  store.closeTab('document:a')
  assert.equal(store.activeTabId, 'document:b')
  store.reorderTabs('document:b', 'page:dashboard')
  assert.equal(store.tabs[0].id, 'document:b')
  for (const tab of [...store.tabs]) store.closeTab(tab.id)
  assert.equal(store.activeTabId, 'page:dashboard')
})
test('restores reading preferences and excludes streams, drafts and caches from storage', () => {
  const { store, data } = setup()
  store.restoreWorkspace()
  store.openTab('document', 'a', 'A')
  store.update('document:a', { reading: { page: 12, zoom: 1.7, panel: 'notes', offset: 0.4 }, draft: 'private', status: 'busy', cache: 'pdf' })
  const saved = JSON.parse(data.get('test'))
  assert.equal(saved.tabs[1].draft, undefined)
  assert.equal(saved.tabs[1].status, undefined)
  const restored = setup(saved).store
  restored.restoreWorkspace()
  assert.equal(restored.active.target, 'a')
  assert.equal(restored.active.reading.page, 12)
  assert.equal(restored.active.reading.panel, 'notes')
})
test('filters invalid, duplicate and mode-incompatible tabs on restore', () => {
  const { store } = setup({ version: 1, activeTabId: 'page:graph', tabs: [null, { kind: 'page', target: 'graph' }, { kind: 'page', target: 'other' }, { kind: 'document', target: 'a' }, { kind: 'document', target: 'a' }] }, { mode: 'general' })
  store.restoreWorkspace()
  assert.equal(store.tabs.length, 1)
  assert.equal(store.activeTabId, 'document:a')
  assert.throws(() => store.openTab('page', 'graph'))
  assert.equal(sanitizeReading({ page: -4, zoom: 99 }).page, 1)
})
test('storage failure leaves an operable in-memory workspace', () => {
  let errors = 0
  const store = createTabsStore({ storage: { getItem: () => '{broken', setItem: () => { throw new Error('quota') } }, key: 'x', onStorageError: () => errors++ })
  store.restoreWorkspace()
  store.openTab('document', 'a')
  assert.equal(store.active.target, 'a')
  assert.ok(errors > 0)
  assert.notEqual(workspaceStorageKey('server', 'alice', 'research'), workspaceStorageKey('server', 'bob', 'research'))
})

test('fit width preference is opt-in for old snapshots and persists for new readers', () => {
  assert.equal(sanitizeReading({ zoom: 2 }).fitWidth, false)
  const { store, data } = setup()
  store.restoreWorkspace()
  store.openTab('document', 'fit', 'Fit.pdf')
  store.update('document:fit', { reading: { fitWidth: true, zoom: 0.9 } })
  const restored = setup(JSON.parse(data.get('test'))).store
  restored.restoreWorkspace()
  assert.equal(restored.active.reading.fitWidth, true)
  assert.equal(restored.active.reading.zoom, 0.9)
})

test('obsolete viewer modes and automatic outline state are discarded', () => {
  const reading = sanitizeReading({ readingMode: 'translation', outlineOpen: true, page: 3 })
  assert.equal('readingMode' in reading, false)
  assert.equal('outlineOpen' in reading, false)
  assert.equal(reading.page, 3)
})

test('minimal policy preserves hidden tabs and reading state across restoration', () => {
  const { store, data } = setup()
  store.restoreWorkspace()
  store.openTab('page', 'notes')
  store.openTab('document', 'a')
  store.update('document:a', { reading: { page: 7, panel: 'notes' } })
  store.setMinimal(true)
  assert.equal(store.activeTabId, 'document:a')
  assert.deepEqual(store.visibleTabs.map(tab => tab.id), ['page:library', 'document:a'])
  assert.equal(store.activateTab('page:notes'), null)
  assert.throws(() => store.openTab('page', 'chats'))
  store.closeTab('page:library')
  assert.ok(store.visibleTabs.some(tab => tab.id === 'page:library'))
  const restored = setup(JSON.parse(data.get('test')), { minimal: true }).store
  restored.restoreWorkspace()
  assert.equal(restored.active.reading.page, 7)
  restored.closeTab('document:a')
  assert.equal(restored.activeTabId, 'page:library')
  restored.setMinimal(false)
  assert.ok(restored.visibleTabs.some(tab => tab.id === 'page:notes'))
})

test('minimal starts at library and replaces a blocked active tab without deleting it', () => {
  const { store } = setup(undefined, { minimal: true })
  store.restoreWorkspace()
  assert.equal(store.activeTabId, 'page:library')
  store.setMinimal(false)
  store.openTab('page', 'graph')
  store.setMinimal(true)
  assert.equal(store.activeTabId, 'page:library')
  assert.ok(store.tabs.some(tab => tab.id === 'page:graph'))
})

test('minimal close selects visible neighbors across hidden feature tabs', () => {
  const { store } = setup()
  store.restoreWorkspace()
  store.openTab('page', 'library')
  store.openTab('document', 'a')
  store.openTab('page', 'notes')
  store.openTab('document', 'b')
  store.openTab('page', 'graph')
  store.openTab('document', 'c')
  store.setMinimal(true)
  store.activateTab('document:a')
  store.closeTab('document:a')
  assert.equal(store.activeTabId, 'document:b')
  store.activateTab('document:c')
  store.closeTab('document:c')
  assert.equal(store.activeTabId, 'document:b')
  store.closeTab('document:b')
  assert.equal(store.activeTabId, 'page:library')
  store.setMinimal(false)
  assert.ok(store.tabs.some(tab => tab.id === 'page:notes'))
  assert.ok(store.tabs.some(tab => tab.id === 'page:graph'))
})

test('closed documents retain their reading state independently of tabs', () => {
  const { store, data } = setup()
  store.restoreWorkspace()
  store.openTab('document', 'a')
  store.update('document:a', { reading: { page: 9, offset: .4, translationCollapsed: true } })
  store.closeTab('document:a')
  const restored = setup(JSON.parse(data.get('test'))).store
  restored.restoreWorkspace()
  assert.equal(restored.openTab('document', 'a').reading.page, 9)
  assert.equal(restored.active.reading.translationCollapsed, true)
})
test('disabled restoration does not apply stored state on reopening', () => {
  const { store, data } = setup({ version: 1, readings: { a: { page: 9 } }, tabs: [] })
  data.set('easypaper_reader_restoreReading', 'false')
  store.restoreWorkspace()
  assert.equal(store.openTab('document', 'a').reading, undefined)
})

test('reopens tabs in reverse close order with their reading location and route', () => {
  const { store } = setup()
  store.restoreWorkspace()
  store.openTab('document', 'a', 'A')
  store.update('document:a', { reading: { page: 3, zoom: 2 }, route: '#viewer?id=a&page=3' })
  store.openTab('document', 'b', 'B')
  store.closeTab('document:a')
  store.closeTab('document:b')
  assert.equal(store.reopenTab().target, 'b')
  const restored = store.reopenTab()
  assert.equal(restored.target, 'a')
  assert.equal(restored.reading.page, 3)
  assert.equal(restored.route, '#viewer?id=a&page=3')
  assert.equal(store.canReopen, false)
  assert.equal(store.reopenTab(), null)
})
test('closed tabs stay scoped to a store and respect minimal mode and unavailable documents', () => {
  const { store } = setup()
  store.restoreWorkspace()
  store.openTab('page', 'notes')
  store.closeTab('page:notes')
  store.setMinimal(true)
  assert.equal(store.canReopen, false)
  store.openTab('document', 'gone')
  store.closeTab('document:gone', { remember: false })
  assert.equal(store.reopenTab(), null)
  store.setMinimal(false)
  assert.equal(store.reopenTab().target, 'notes')
  assert.equal(setup().store.canReopen, false)
})

test('manually opening a closed document removes its stale reopen entry', () => {
  const { store } = setup()
  store.restoreWorkspace()
  store.openTab('document', 'a')
  store.update('document:a', { reading: { page: 2 } })
  store.closeTab('document:a')
  store.openTab('document', 'a')
  store.update('document:a', { reading: { page: 5 } })
  assert.equal(store.canReopen, false)
  assert.equal(store.reopenTab(), null)
  assert.equal(store.active.reading.page, 5)
})

test('splitTab partitions tabs into left/right groups, moves or swaps across groups, and ignores single tab', () => {
  const { store } = setup()
  store.restoreWorkspace()
  // Single tab cannot be split.
  assert.equal(store.splitTab('page:dashboard', 'right'), null)
  assert.equal(store.split, null)

  store.openTab('document', 'a', 'A.pdf')
  store.openTab('document', 'b', 'B.pdf')
  store.activateTab('document:a')

  // Dragging inactive tab B to right splits [dashboard, A | B] with A active left, B active right.
  const split1 = store.splitTab('document:b', 'right')
  assert.deepEqual(split1, {
    leftIds: ['page:dashboard', 'document:a'],
    rightIds: ['document:b'],
    leftActiveId: 'document:a',
    rightActiveId: 'document:b',
    leftId: 'document:a',
    rightId: 'document:b',
    focused: 'right',
    ratio: 0.5,
  })
  assert.equal(store.activeTabId, 'document:b')
  assert.equal(store.getGroupOf('page:dashboard'), 'left')
  assert.equal(store.getGroupOf('document:a'), 'left')
  assert.equal(store.getGroupOf('document:b'), 'right')
  assert.equal(store.getPaneOf('document:a'), 'left')
  assert.equal(store.getPaneOf('document:b'), 'right')
  assert.equal(store.getPaneOf('page:dashboard'), null)

  // Dragging sole right tab B to left swaps groups [B | dashboard, A] with B focused on left.
  const swapped = store.splitTab('document:b', 'left')
  assert.deepEqual(swapped.leftIds, ['document:b'])
  assert.deepEqual(swapped.rightIds, ['page:dashboard', 'document:a'])
  assert.equal(swapped.leftActiveId, 'document:b')
  assert.equal(swapped.rightActiveId, 'document:a')
  assert.equal(swapped.focused, 'left')
  assert.equal(store.activeTabId, 'document:b')

  // Dragging a tab from a multi-tab right group to left moves it into the left group.
  const moved = store.splitTab('page:dashboard', 'left')
  assert.deepEqual(moved.leftIds, ['document:b', 'page:dashboard'])
  assert.deepEqual(moved.rightIds, ['document:a'])
  assert.equal(moved.leftActiveId, 'page:dashboard')
  assert.equal(moved.rightActiveId, 'document:a')
  assert.equal(moved.focused, 'left')
  assert.equal(store.activeTabId, 'page:dashboard')

  // Dragging currently active tab in single mode splits with previously active tab.
  store.closeSplit('left')
  assert.equal(store.split, null)
  assert.equal(store.activeTabId, 'page:dashboard')
  store.activateTab('document:a')
  store.activateTab('document:b')
  const fromActive = store.splitTab('document:b', 'left')
  assert.deepEqual(fromActive.leftIds, ['document:b'])
  assert.deepEqual(fromActive.rightIds, ['page:dashboard', 'document:a'])
  assert.equal(fromActive.leftActiveId, 'document:b')
  assert.equal(fromActive.rightActiveId, 'document:a')
  assert.equal(fromActive.focused, 'left')
})

test('split tab groups support focus, swap, ratio clamping, moveTabToGroup, activateTab, and closeTab invariants', () => {
  const { store } = setup()
  const changes = []
  store.subscribe(change => changes.push(change))
  store.restoreWorkspace()
  store.openTab('document', 'a', 'A.pdf')
  store.openTab('document', 'b', 'B.pdf')
  store.openTab('document', 'c', 'C.pdf')
  store.activateTab('document:a')
  store.splitTab('document:b', 'right')
  // Left group: [dashboard, a, c] (active a), Right group: [b] (active b).

  // Focus left without changing groups.
  store.focusPane('left')
  assert.equal(store.activeTabId, 'document:a')
  assert.equal(store.split.focused, 'left')

  // Swap exchanges both groups and active tabs, keeping the same tab focused on the opposite side.
  store.swapSplit()
  assert.deepEqual(store.split.leftIds, ['document:b'])
  assert.deepEqual(store.split.rightIds, ['page:dashboard', 'document:a', 'document:c'])
  assert.equal(store.split.leftActiveId, 'document:b')
  assert.equal(store.split.rightActiveId, 'document:a')
  assert.equal(store.split.focused, 'right')
  assert.equal(store.activeTabId, 'document:a')

  // Ratio clamps to [0.25, 0.75] and emits split-ratio change tag.
  changes.length = 0
  store.setSplitRatio(0.95)
  assert.equal(store.split.ratio, 0.75)
  assert.deepEqual(changes, ['split-ratio'])
  store.setSplitRatio(0.1)
  assert.equal(store.split.ratio, 0.25)
  assert.equal(sanitizeSplitRatio('bad'), 0.5)

  // Activating a tab inside the right group updates rightActiveId without disturbing left.
  store.activateTab('document:c')
  assert.equal(store.split.leftActiveId, 'document:b')
  assert.equal(store.split.rightActiveId, 'document:c')
  assert.equal(store.split.focused, 'right')

  // Reordering within the same group preserves split and updates visual tab order.
  store.moveTabToGroup('document:c', 'right', 'page:dashboard')
  assert.deepEqual(store.split.rightIds, ['document:c', 'page:dashboard', 'document:a'])
  assert.deepEqual(store.tabs.map(tab => tab.id), ['document:b', 'document:c', 'page:dashboard', 'document:a'])

  // Moving a tab across groups moves it into the destination group and switches active tabs cleanly.
  store.moveTabToGroup('document:c', 'left', 'document:b')
  assert.deepEqual(store.split.leftIds, ['document:c', 'document:b'])
  assert.deepEqual(store.split.rightIds, ['page:dashboard', 'document:a'])
  assert.equal(store.split.leftActiveId, 'document:c')
  assert.equal(store.split.rightActiveId, 'page:dashboard')
  assert.equal(store.split.focused, 'left')

  // Closing the active tab in a multi-tab group keeps split alive on the adjacent tab.
  store.closeTab('document:c')
  assert.deepEqual(store.split.leftIds, ['document:b'])
  assert.equal(store.split.leftActiveId, 'document:b')
  assert.equal(store.split.rightActiveId, 'page:dashboard')
  assert.equal(store.activeTabId, 'document:b')

  // Moving the last tab out of the left group collapses split cleanly into single mode.
  store.moveTabToGroup('document:b', 'right', 'document:a')
  assert.equal(store.split, null)
  assert.equal(store.activeTabId, 'document:b')
  assert.deepEqual(store.tabs.map(tab => tab.id), ['page:dashboard', 'document:b', 'document:a'])

  // Closing the sole tab in a split group collapses split view and activates the surviving pane.
  store.splitTab('document:a', 'right')
  assert.deepEqual(store.split.rightIds, ['document:a'])
  store.closeTab('document:a')
  assert.equal(store.split, null)
  assert.equal(store.activeTabId, 'document:b')
})

test('split view persists tab groups, migrates legacy snapshots, and sanitizes invalid/mode/minimal panes', () => {
  const { store, data } = setup()
  store.restoreWorkspace()
  store.openTab('page', 'graph', 'Graph')
  store.openTab('document', 'a', 'A.pdf')
  store.openTab('document', 'b', 'B.pdf')
  store.activateTab('document:a')
  store.splitTab('document:b', 'right')
  store.setSplitRatio(0.62)

  // Persists and restores tab groups cleanly.
  const restored = setup(JSON.parse(data.get('test'))).store
  restored.restoreWorkspace()
  assert.deepEqual(restored.split, {
    leftIds: ['page:dashboard', 'page:graph', 'document:a'],
    rightIds: ['document:b'],
    leftActiveId: 'document:a',
    rightActiveId: 'document:b',
    leftId: 'document:a',
    rightId: 'document:b',
    focused: 'right',
    ratio: 0.62,
  })
  assert.equal(restored.activeTabId, 'document:b')

  // Minimal mode preserves split when both groups still have visible tabs.
  restored.setMinimal(true)
  assert.equal(restored.split.leftActiveId, 'document:a')
  assert.equal(restored.split.rightActiveId, 'document:b')
  assert.equal(restored.split.ratio, 0.62)

  // Minimal mode collapses split when a group has 0 visible tabs left (only page:graph).
  restored.setMinimal(false)
  restored.closeSplit('left')
  restored.splitTab('page:graph', 'right')
  assert.deepEqual(restored.split.rightIds, ['page:graph'])
  restored.setMinimal(true)
  assert.equal(restored.split, null)
  assert.equal(restored.activeTabId, 'document:a')

  // Legacy { leftId, rightId } snapshot migrates transparently into tab groups.
  const legacySaved = {
    version: 1,
    activeTabId: 'document:b',
    split: { leftId: 'document:a', rightId: 'document:b', focused: 'right', ratio: 0.58 },
    tabs: [
      { kind: 'page', target: 'dashboard', title: 'Dashboard' },
      { kind: 'document', target: 'a', title: 'A.pdf' },
      { kind: 'document', target: 'b', title: 'B.pdf' },
    ],
  }
  const migrated = setup(legacySaved).store
  migrated.restoreWorkspace()
  assert.deepEqual(migrated.split.leftIds, ['page:dashboard', 'document:a'])
  assert.deepEqual(migrated.split.rightIds, ['document:b'])
  assert.equal(migrated.split.leftActiveId, 'document:a')
  assert.equal(migrated.split.rightActiveId, 'document:b')
  assert.equal(migrated.split.ratio, 0.58)

  // General mode discards legacy split referencing mode-blocked page:graph on restore.
  const savedWithGraph = JSON.parse(data.get('test'))
  savedWithGraph.split = { leftId: 'page:graph', rightId: 'document:b', focused: 'left', ratio: 0.9 }
  const generalStore = setup(savedWithGraph, { mode: 'general' }).store
  generalStore.restoreWorkspace()
  assert.equal(generalStore.split, null)
  assert.equal(generalStore.activeTabId, 'document:b')

  // Invalid duplicate split IDs are discarded on restore.
  const dupStore = setup({
    version: 1,
    activeTabId: 'document:a',
    split: { leftId: 'document:a', rightId: 'document:a', focused: 'left', ratio: 0.5 },
    tabs: [{ kind: 'document', target: 'a' }],
  }).store
  dupStore.restoreWorkspace()
  assert.equal(dupStore.split, null)
})

test('whiteboard tab is allowed in research mode and rejected in general document mode', () => {
  const { store: researchStore } = setup(null, { mode: 'research' })
  researchStore.restoreWorkspace()
  const wbTab = researchStore.openTab('page', 'whiteboard', 'Whiteboard')
  assert.equal(wbTab.id, 'page:whiteboard')
  assert.equal(researchStore.activeTabId, 'page:whiteboard')

  const { store: generalStore } = setup(null, { mode: 'general' })
  generalStore.restoreWorkspace()
  assert.throws(() => generalStore.openTab('page', 'whiteboard', 'Whiteboard'), /Unsupported workspace tab/)
})
