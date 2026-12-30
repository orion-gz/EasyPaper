import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildVisualTabEntries,
  classifyHorizontalTabDrop,
  classifyVerticalTabDrop,
} from '../src/workspaceSplitDrop.js'

test('buildVisualTabEntries orders standalone docs and bound pairs by earliest member index and keeps page+page pairs visible', () => {
  const tabs = [
    { id: 'page:dashboard', kind: 'page', target: 'dashboard', title: 'Dashboard' },
    { id: 'document:a', kind: 'document', target: 'a', title: 'EEGNet' },
    { id: 'page:library', kind: 'page', target: 'library', title: 'Library' },
    { id: 'document:b', kind: 'document', target: 'b', title: 'BERT' },
    { id: 'page:notes', kind: 'page', target: 'notes', title: 'Notes' },
  ]
  const splitPairs = [
    { id: 'pair:1', leftId: 'document:a', rightId: 'page:library', focused: 'left', ratio: 0.5 },
  ]

  const dockOrArcEntries = buildVisualTabEntries(tabs, splitPairs, { includeStandalonePages: false })
  assert.deepEqual(
    dockOrArcEntries.map(entry => entry.type === 'pair' ? `pair:${entry.leftTab.id}|${entry.rightTab.id}` : `tab:${entry.tab.id}`),
    ['pair:document:a|page:library', 'tab:document:b'],
  )

  // Page+Page pair with zero open documents stays visible in Dock capsule / Arc open-docs.
  const pageOnlyTabs = [
    { id: 'page:dashboard', kind: 'page', target: 'dashboard', title: 'Dashboard' },
    { id: 'page:library', kind: 'page', target: 'library', title: 'Library' },
  ]
  const pagePairs = [
    { id: 'pair:2', leftId: 'page:dashboard', rightId: 'page:library', focused: 'right', ratio: 0.5 },
  ]
  const pageOnlyEntries = buildVisualTabEntries(pageOnlyTabs, pagePairs, { includeStandalonePages: false })
  assert.equal(pageOnlyEntries.length, 1)
  assert.equal(pageOnlyEntries[0].type, 'pair')
  assert.equal(pageOnlyEntries[0].leftTab.id, 'page:dashboard')
  assert.equal(pageOnlyEntries[0].rightTab.id, 'page:library')
})

test('classifyHorizontalTabDrop separates outer 25% reorder edges from inner 50% split zones', () => {
  const rect = { left: 100, width: 200, top: 0, height: 30 }
  assert.deepEqual(classifyHorizontalTabDrop({ clientX: 110, rect, allowReorder: true }), { mode: 'reorder-before' })
  assert.deepEqual(classifyHorizontalTabDrop({ clientX: 170, rect, allowReorder: true }), { mode: 'split-left' })
  assert.deepEqual(classifyHorizontalTabDrop({ clientX: 230, rect, allowReorder: true }), { mode: 'split-right' })
  assert.deepEqual(classifyHorizontalTabDrop({ clientX: 290, rect, allowReorder: true }), { mode: 'reorder-after' })

  // When reorder is disabled (dragging a Dock nav button onto a capsule tab), entire tab splits left/right.
  assert.deepEqual(classifyHorizontalTabDrop({ clientX: 110, rect, allowReorder: false }), { mode: 'split-left' })
  assert.deepEqual(classifyHorizontalTabDrop({ clientX: 290, rect, allowReorder: false }), { mode: 'split-right' })
})

test('classifyVerticalTabDrop supports expanded 216x30 rows and collapsed 38x34 icon tiles', () => {
  const expanded = { left: 10, width: 216, top: 100, height: 30 }
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 60, clientY: 103, rect: expanded, allowReorder: true }), { mode: 'reorder-before' })
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 60, clientY: 115, rect: expanded, allowReorder: true }), { mode: 'split-left' })
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 180, clientY: 115, rect: expanded, allowReorder: true }), { mode: 'split-right' })
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 180, clientY: 127, rect: expanded, allowReorder: true }), { mode: 'reorder-after' })

  // Collapsed 38x34 icon tile: top/bottom 6px edges reorder, middle 22px splits left/right.
  const collapsed = { left: 10, width: 38, top: 100, height: 34 }
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 20, clientY: 103, rect: collapsed, allowReorder: true }), { mode: 'reorder-before' })
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 18, clientY: 117, rect: collapsed, allowReorder: true }), { mode: 'split-left' })
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 38, clientY: 117, rect: collapsed, allowReorder: true }), { mode: 'split-right' })
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 38, clientY: 131, rect: collapsed, allowReorder: true }), { mode: 'reorder-after' })

  // Collapsed nav item (allowReorder: false): entire 38x34 tile splits left/right without reorder zones.
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 18, clientY: 102, rect: collapsed, allowReorder: false }), { mode: 'split-left' })
  assert.deepEqual(classifyVerticalTabDrop({ clientX: 38, clientY: 132, rect: collapsed, allowReorder: false }), { mode: 'split-right' })
})
