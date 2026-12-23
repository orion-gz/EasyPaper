import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_PAGE_WIDTH,
  DEFAULT_STACK_WIDTH,
  MAX_PAGE_GAP,
  MIN_PAGE_GAP,
  PAGE_GAP,
  addPaperToState,
  serializeBoardForAi,
  alignItemsInState,
  deleteGroupInState,
  buildBoardOutline,
  buildConnectorGeometry,
  clampPageGap,
  computeContentBounds,
  computeFitViewport,
  computeSnapGuides,
  createBoardTemplateInState,
  createEmptyBoardState,
  createHistoryManager,
  createImageItem,
  createMatrixItem,
  createSnippetItem,
  deleteFrameInState,
  deleteFramesInState,
  deleteItemsInState,
  duplicateItemsInState,
  expandStackToPages,
  filterGroupPagesInState,
  findAnchorItemAtWorldPoint,
  moveFrameWithContents,
  moveGroupInState,
  moveItemInState,
  nudgeItemsInState,
  parsePageRangeSpec,
  pasteItemsIntoState,
  popPageFromStack,
  relayoutGroupInState,
  reorderItemsInState,
  screenToWorld,
  searchBoard,
  serializeItemsForClipboard,
  strokeHitsPoint,
  tidyUpItemsInState,
  toggleDetachItem,
  toggleGroupCoverCollapseInState,
  toggleLockItemsInState,
  worldToItemNormalized,
  worldToScreen,
  wrapSelectionInFrame,
  zoomAtScreenPoint,
} from '../src/whiteboard/whiteboardModel.js'
import { buildBoardMarkdown } from '../src/whiteboard/whiteboardExport.js'

test('infinite world coordinate round-trip supports negative and huge coordinates', () => {
  const rect = { left: 100, top: 50, width: 1200, height: 800 }
  const vp = { x: -45000, y: 32000, zoom: 0.5 }
  const screen = worldToScreen(-12345, 9876, rect, vp)
  const back = screenToWorld(screen.x, screen.y, rect, vp)
  assert.ok(Math.abs(back.x - (-12345)) < 1e-6)
  assert.ok(Math.abs(back.y - 9876) < 1e-6)

  const zoomed = zoomAtScreenPoint(vp, 500, 400, rect, 1.25)
  const beforeWorld = screenToWorld(500, 400, rect, vp)
  const afterWorld = screenToWorld(500, 400, rect, zoomed)
  assert.ok(Math.abs(beforeWorld.x - afterWorld.x) < 1e-6)
  assert.ok(Math.abs(beforeWorld.y - afterWorld.y) < 1e-6)
})

test('screenToWorld, worldToScreen, and zoomAtScreenPoint stay exact under non-1.0 UI scale zoom', () => {
  for (const uiScale of [0.8, 0.9, 1.1, 1.25]) {
    const rect = { left: 280 * uiScale, top: 48 * uiScale, width: 1000 * uiScale, height: 700 * uiScale }
    const vp = { x: 180, y: -95, zoom: 0.75 }
    const screen = worldToScreen(420, -210, rect, vp, uiScale, uiScale)
    const back = screenToWorld(screen.x, screen.y, rect, vp, uiScale, uiScale)
    assert.ok(Math.abs(back.x - 420) < 1e-6, `x mismatch at uiScale=${uiScale}`)
    assert.ok(Math.abs(back.y - (-210)) < 1e-6, `y mismatch at uiScale=${uiScale}`)

    const clientX = rect.left + 370 * uiScale
    const clientY = rect.top + 260 * uiScale
    const zoomed = zoomAtScreenPoint(vp, clientX, clientY, rect, 1.4, uiScale, uiScale)
    const wBefore = screenToWorld(clientX, clientY, rect, vp, uiScale, uiScale)
    const wAfter = screenToWorld(clientX, clientY, rect, zoomed, uiScale, uiScale)
    assert.ok(Math.abs(wBefore.x - wAfter.x) < 1e-6, `zoom x drift at uiScale=${uiScale}`)
    assert.ok(Math.abs(wBefore.y - wAfter.y) < 1e-6, `zoom y drift at uiScale=${uiScale}`)
  }
})

test('paper pages and stacks use enlarged readable default sizing relative to notes', () => {
  assert.ok(DEFAULT_PAGE_WIDTH >= 420)
  assert.ok(DEFAULT_STACK_WIDTH >= 440)
  const s = createEmptyBoardState()
  const { items } = addPaperToState(s, { id: 'doc_sz', total_pages: 2 }, { originX: 0, originY: 0, layoutMode: 'horizontal' })
  assert.equal(items[0].w, DEFAULT_PAGE_WIDTH)
  assert.ok(items[0].h >= 600)
})

test('paper layouts place horizontal, vertical, N-column grid, and N-page stacks accurately', () => {
  const doc = { id: 'doc_1', filename: 'paper.pdf', total_pages: 12, metadata: { title: 'Attention Paper' } }

  // 1. Horizontal
  const sH = createEmptyBoardState()
  const { items: hItems } = addPaperToState(sH, doc, { originX: 0, originY: 0, layoutMode: 'horizontal' })
  assert.equal(hItems.length, 12)
  assert.ok(hItems.every(i => i.type === 'page' && i.y === hItems[0].y))
  for (let i = 1; i < hItems.length; i++) assert.ok(hItems[i].x > hItems[i - 1].x)

  // 2. Vertical
  const sV = createEmptyBoardState()
  const { items: vItems } = addPaperToState(sV, doc, { originX: 0, originY: 0, layoutMode: 'vertical' })
  assert.equal(vItems.length, 12)
  assert.ok(vItems.every(i => i.x === vItems[0].x))
  for (let i = 1; i < vItems.length; i++) assert.ok(vItems[i].y > vItems[i - 1].y)

  // 3. 5-per-row Grid
  const sG = createEmptyBoardState()
  const { items: gItems } = addPaperToState(sG, doc, { originX: 100, originY: 100, layoutMode: 'grid', countN: 5 })
  assert.equal(gItems.length, 12)
  // Row 1: pages 1..5 share same Y; Row 2: pages 6..10 share deeper Y; Row 3: pages 11..12
  assert.equal(gItems[0].y, gItems[4].y)
  assert.ok(gItems[5].y > gItems[4].y)
  assert.equal(gItems[5].x, gItems[0].x)
  assert.ok(gItems[10].y > gItems[9].y)

  // 4. 5-page Stacks -> [1..5], [6..10], [11..12]
  const sS = createEmptyBoardState()
  const { items: sItems } = addPaperToState(sS, doc, { originX: 0, originY: 0, layoutMode: 'stack', countN: 5 })
  assert.equal(sItems.length, 3)
  assert.deepEqual(sItems[0].pages, [1, 2, 3, 4, 5])
  assert.deepEqual(sItems[1].pages, [6, 7, 8, 9, 10])
  assert.deepEqual(sItems[2].pages, [11, 12])
})

test('pages can be freely moved, detached, relayouted, popped, and expanded while preserving connectors and ink', () => {
  const state = createEmptyBoardState()
  const doc = { id: 'doc_2', filename: 'p2.pdf', total_pages: 7, metadata: { title: 'Free Move Paper' } }
  const { group, items } = addPaperToState(state, doc, { originX: 0, originY: 0, layoutMode: 'grid', countN: 5 })

  // Free move individual page 2 anywhere
  const page2 = items[1]
  const origX = page2.x
  moveItemInState(state, page2.id, 900, -450)
  assert.equal(page2.x, origX + 900)
  assert.equal(page2.manuallyPositioned, true)

  // Detach page 3 so group moves leave it behind
  const page3 = items[2]
  assert.equal(toggleDetachItem(state, page3.id), true)
  const p3BeforeX = page3.x
  const p1BeforeX = items[0].x
  moveGroupInState(state, group.id, 200, 100)
  assert.equal(items[0].x, p1BeforeX + 200)
  assert.equal(page3.x, p3BeforeX)

  // Attach connector and page-anchored stroke to page 1, then relayout grid -> stack -> vertical
  state.connectors.c1 = {
    id: 'c1',
    from: { targetType: 'item', targetId: items[0].id, anchor: 'auto' },
    to: { targetType: 'item', targetId: page3.id, anchor: 'auto' },
    style: 'curved',
  }
  state.strokes.push({
    id: 'str1',
    tool: 'highlighter',
    color: '#facc15',
    width: 16,
    anchorItemId: items[0].id,
    points: [[0.2, 0.3], [0.8, 0.3]],
  })

  const asStacks = relayoutGroupInState(state, group.id, 'stack', 3)
  assert.equal(asStacks.items.length, 2) // 6 attached pages (excluding detached p3) -> 2 stacks of 3
  const firstStack = asStacks.items[0]
  assert.equal(state.connectors.c1.from.targetId, firstStack.id)
  assert.equal(state.strokes[0].anchorItemId, firstStack.id)

  // Pop one page out of first stack into a free card
  const popped = popPageFromStack(state, firstStack.id, 0)
  assert.equal(popped.type, 'page')
  assert.equal(popped.detached, true)
  assert.equal(firstStack.pages.length, 2)

  // Expand remaining stack pages
  const expanded = expandStackToPages(state, firstStack.id, 'horizontal')
  assert.equal(expanded.length, 2)
  assert.equal(state.items[firstStack.id], undefined)
})

test('item-anchored ink tracks moved pages and eraser detects hits accurately', () => {
  const state = createEmptyBoardState()
  const { items } = addPaperToState(state, { id: 'd1', total_pages: 1 }, { originX: 100, originY: 100, layoutMode: 'horizontal' })
  const page = items[0]

  const found = findAnchorItemAtWorldPoint(state, page.x + 50, page.y + 80)
  assert.equal(found.id, page.id)

  const n1 = worldToItemNormalized(page, page.x + 50, page.y + 80)
  const n2 = worldToItemNormalized(page, page.x + 150, page.y + 80)
  const stroke = { id: 's1', tool: 'pen', width: 4, anchorItemId: page.id, points: [n1, n2] }
  state.strokes.push(stroke)

  // Move page far away to negative coordinates
  moveItemInState(state, page.id, -2000, -1500)
  assert.equal(strokeHitsPoint(state, stroke, page.x + 100, page.y + 80, 10), true)
  assert.equal(strokeHitsPoint(state, stroke, 150, 180, 10), false)
})

test('stack per-page anchored ink isolates across stack pages and transfers on pop/expand', () => {
  const state = createEmptyBoardState()
  const { items } = addPaperToState(state, { id: 'd_stk', total_pages: 5 }, { originX: 0, originY: 0, layoutMode: 'stack', countN: 5 })
  const stack = items[0]
  const sPage1 = { id: 's_p1', tool: 'highlighter', width: 12, anchorItemId: stack.id, anchorPageNum: 1, points: [[0.2, 0.2], [0.8, 0.2]] }
  const sPage2 = { id: 's_p2', tool: 'pen', width: 4, anchorItemId: stack.id, anchorPageNum: 2, points: [[0.2, 0.5], [0.8, 0.5]] }
  state.strokes.push(sPage1, sPage2)

  // Stack currently shows page 1 -> only sPage1 hits eraser
  assert.equal(strokeHitsPoint(state, sPage1, stack.x + stack.w * 0.5, stack.y + stack.h * 0.2, 10), true)
  assert.equal(strokeHitsPoint(state, sPage2, stack.x + stack.w * 0.5, stack.y + stack.h * 0.5, 10), false)

  // Turn stack to page 2 -> only sPage2 hits eraser
  stack.activeIndex = 1
  assert.equal(strokeHitsPoint(state, sPage1, stack.x + stack.w * 0.5, stack.y + stack.h * 0.2, 10), false)
  assert.equal(strokeHitsPoint(state, sPage2, stack.x + stack.w * 0.5, stack.y + stack.h * 0.5, 10), true)

  // Pop page 2 out -> sPage2 transfers to the popped page card
  const popped = popPageFromStack(state, stack.id, 1)
  assert.equal(sPage2.anchorItemId, popped.id)
  assert.equal(sPage2.anchorPageNum, undefined)
  assert.equal(sPage1.anchorItemId, stack.id)

  // Expand remaining stack -> sPage1 transfers to expanded page 1 card
  const expanded = expandStackToPages(state, stack.id, 'horizontal')
  const expandedP1 = expanded.find(p => p.pageNum === 1)
  assert.equal(sPage1.anchorItemId, expandedP1.id)
  assert.equal(sPage1.anchorPageNum, undefined)
})

test('frame movement drags interior items, connectors update, and history undo/redo restores state', () => {
  const state = createEmptyBoardState()
  const history = createHistoryManager(20)
  state.frames.f1 = { id: 'f1', title: 'Methodology', x: 0, y: 0, w: 600, h: 400, color: 'blue', zIndex: 1 }
  state.items.n1 = { id: 'n1', type: 'markdown', title: 'KV Cache Note', content: 'Compares $O(N^2)$ attention', tags: ['llm'], x: 100, y: 100, w: 300, h: 200, zIndex: 10 }
  state.items.n2 = { id: 'n2', type: 'sticky', text: 'Outside note', x: 900, y: 100, w: 200, h: 150, zIndex: 11 }
  state.connectors.c1 = {
    id: 'c1',
    from: { targetType: 'item', targetId: 'n1', anchor: 'auto' },
    to: { targetType: 'item', targetId: 'n2', anchor: 'auto' },
    label: 'contrasts',
    relationType: 'contradicts',
    style: 'orthogonal',
  }
  history.reset(state)

  moveFrameWithContents(state, 'f1', 250, -100)
  history.push(state)
  assert.equal(state.frames.f1.x, 250)
  assert.equal(state.items.n1.x, 350)
  assert.equal(state.items.n2.x, 900)

  const geom = buildConnectorGeometry(state, state.connectors.c1)
  assert.ok(geom.path.startsWith('M '))
  assert.equal(alignItemsInState(state, ['n1', 'n2'], 'top'), true)
  assert.equal(state.items.n1.y, state.items.n2.y)

  const matches = searchBoard(state, 'KV Cache')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].id, 'n1')

  const md = buildBoardMarkdown('Survey Board', state)
  assert.ok(md.includes('# Survey Board'))
  assert.ok(md.includes('### KV Cache Note'))
  assert.ok(md.includes('contrasts'))

  const bounds = computeContentBounds(state)
  const fit = computeFitViewport(bounds, 1280, 720)
  assert.ok(fit.zoom > 0)

  const undone = history.undo()
  assert.equal(undone.frames.f1.x, 0)
  assert.equal(undone.items.n1.x, 100)
  const redone = history.redo()
  assert.equal(redone.frames.f1.x, 250)
})

test('clipboard copy/paste, duplicate, lock protection, z-order layering, nudge, snap guides, and tidyUp work cleanly', () => {
  const state = createEmptyBoardState()
  state.items.a = { id: 'a', type: 'sticky', x: 0, y: 0, w: 200, h: 150, zIndex: 10, text: 'Alpha' }
  state.items.b = { id: 'b', type: 'sticky', x: 300, y: 20, w: 200, h: 150, zIndex: 11, text: 'Beta' }
  state.connectors.c1 = {
    id: 'c1',
    from: { targetType: 'item', targetId: 'a', anchor: 'auto' },
    to: { targetType: 'item', targetId: 'b', anchor: 'auto' },
    style: 'curved',
  }
  state.strokes.push({ id: 'st1', tool: 'pen', anchorItemId: 'a', points: [[0.1, 0.1], [0.9, 0.9]] })

  // Copy & Paste preserves internal connectors & anchored strokes
  const clip = serializeItemsForClipboard(state, ['a', 'b'])
  assert.equal(clip.items.length, 2)
  assert.equal(clip.connectors.length, 1)
  assert.equal(clip.strokes.length, 1)
  const pasted = pasteItemsIntoState(state, clip, { targetWorld: { x: 1000, y: 800 } })
  assert.equal(pasted.length, 2)
  assert.equal(Object.keys(state.connectors).length, 2)
  assert.equal(state.strokes.length, 2)

  // Duplicate
  const dup = duplicateItemsInState(state, ['a'], { offsetX: 40, offsetY: 40 })
  assert.equal(dup.length, 1)
  assert.equal(state.items[dup[0]].x, 40)

  // Lock protects against nudge and delete
  assert.equal(toggleLockItemsInState(state, ['a']), true)
  assert.equal(nudgeItemsInState(state, ['a'], 20, 20), 0)
  assert.equal(state.items.a.x, 0)
  assert.deepEqual(deleteItemsInState(state, ['a']), [])
  assert.ok(state.items.a)
  assert.equal(toggleLockItemsInState(state, ['a']), false)
  assert.equal(nudgeItemsInState(state, ['a'], 10, -10), 1)
  assert.equal(state.items.a.x, 10)

  // Layer ordering
  assert.equal(reorderItemsInState(state, ['a'], 'front'), true)
  const maxZ = Math.max(...Object.values(state.items).map(i => i.zIndex))
  assert.equal(state.items.a.zIndex, maxZ)
  assert.equal(reorderItemsInState(state, ['a'], 'back'), true)
  const minZ = Math.min(...Object.values(state.items).map(i => i.zIndex))
  assert.equal(state.items.a.zIndex, minZ)

  // Snap guides detect edge alignment within threshold
  const snap = computeSnapGuides(state, ['b'], { x: 14, y: 200, w: 200, h: 150 }, 8)
  assert.equal(snap.dx, -4) // snaps left=14 to item a left=10
  assert.ok(snap.guides.some(g => g.axis === 'x' && g.pos === 10))

  // Tidy up + wrap in zone
  assert.equal(tidyUpItemsInState(state, ['a', 'b', dup[0]], { gap: 24 }), true)
  const frame = wrapSelectionInFrame(state, ['a', 'b'], { title: 'Cluster' })
  assert.ok(frame && state.frames[frame.id])
})

test('page range filter, cover collapse/expand, snippets, images, matrices, templates, and outline work end-to-end', () => {
  assert.deepEqual(parsePageRangeSpec('1, 3-5, 8', 10), [1, 3, 4, 5, 8])
  assert.deepEqual(parsePageRangeSpec('all', 4), [1, 2, 3, 4])
  assert.deepEqual(parsePageRangeSpec('6-4, 99', 7), [4, 5, 6])

  const state = createEmptyBoardState()
  const doc = { id: 'doc_pf', filename: 'long.pdf', total_pages: 8, metadata: { title: 'Long Paper' } }
  const { group, items } = addPaperToState(state, doc, { originX: 0, originY: 0, layoutMode: 'horizontal' })
  assert.equal(items.length, 8)
  state.strokes.push({ id: 'str_p3', tool: 'pen', anchorItemId: items[2].id, points: [[0.2, 0.2], [0.7, 0.7]] })

  // Collapse to cover-only stack & expand back preserving layout and stroke
  const collapsed = toggleGroupCoverCollapseInState(state, group.id)
  assert.equal(collapsed.group.collapsed, true)
  assert.equal(collapsed.items.length, 1)
  assert.equal(collapsed.items[0].type, 'stack')
  assert.equal(collapsed.items[0].pages.length, 8)
  assert.equal(state.strokes[0].anchorPageNum, 3)

  const expanded = toggleGroupCoverCollapseInState(state, group.id)
  assert.equal(expanded.group.collapsed, false)
  assert.equal(expanded.group.layoutMode, 'horizontal')
  assert.equal(expanded.items.length, 8)

  // Filter visible pages to [1, 3, 6]
  const filtered = filterGroupPagesInState(state, group.id, [1, 3, 6])
  assert.equal(filtered.items.length, 3)
  assert.deepEqual(filtered.group.visiblePages, [1, 3, 6])

  // Snippet, Image, Matrix, Templates & Outline
  const snp = createSnippetItem(state, { docId: 'doc_pf', pageNum: 3, cropRect: { nx: 0.1, ny: 0.2, nw: 0.6, nh: 0.3 }, originX: 500, originY: 100 })
  assert.equal(snp.type, 'snippet')
  const img = createImageItem(state, { imageDataUrl: 'data:image/png;base64,AA==', width: 800, height: 600, originX: 200, originY: 400, title: 'Chart' })
  assert.equal(img.type, 'image')
  const mtx = createMatrixItem(state, {
    title: 'Benchmark Matrix',
    columns: ['Paper', 'Metric'],
    rows: [['Attention', '28.4 BLEU']],
    originX: 0,
    originY: 900,
  })
  assert.equal(mtx.type, 'matrix')

  const md = buildBoardMarkdown('Research Board', state)
  assert.ok(md.includes('## Comparison Matrices'))
  assert.ok(md.includes('| Paper | Metric |'))
  assert.ok(md.includes('| Attention | 28.4 BLEU |'))

  for (const key of ['lit-review', 'method-compare', 'experiment-ablation', 'paper-rebuttal']) {
    const tState = createEmptyBoardState()
    const stamped = createBoardTemplateInState(tState, key, 0, 0)
    assert.ok(stamped.frameIds.length >= 2)
    assert.ok(stamped.itemIds.length >= 1)
  }

  const outline = buildBoardOutline(state)
  assert.equal(outline.groups.length, 1)
  assert.equal(outline.matrices.length, 1)
  assert.equal(outline.snippets.length, 1)
  assert.ok(searchBoard(state, 'BLEU').some(m => m.id === mtx.id))
})

test('configurable paper spacing (pageGap) applies across all layout modes, relayout, and stack expansion', () => {
  assert.equal(clampPageGap(undefined), PAGE_GAP)
  assert.equal(clampPageGap(''), PAGE_GAP)
  assert.equal(clampPageGap(0), MIN_PAGE_GAP)
  assert.equal(clampPageGap(-20), MIN_PAGE_GAP)
  assert.equal(clampPageGap(999), MAX_PAGE_GAP)
  assert.equal(clampPageGap(64), 64)

  const doc = { id: 'doc_gap', filename: 'gap.pdf', total_pages: 6, metadata: { title: 'Spacing Paper' } }

  // Horizontal custom gap
  const sH = createEmptyBoardState()
  const { group: gH, items: hItems } = addPaperToState(sH, doc, { originX: 0, originY: 0, layoutMode: 'horizontal', pageGap: 64 })
  assert.equal(gH.pageGap, 64)
  assert.equal(hItems[1].x - (hItems[0].x + hItems[0].w), 64)

  // Vertical custom gap = 0 (zero spacing allowed)
  const sV = createEmptyBoardState()
  const { items: vItems } = addPaperToState(sV, doc, { originX: 0, originY: 0, layoutMode: 'vertical', pageGap: 0 })
  assert.equal(vItems[1].y - (vItems[0].y + vItems[0].h), 0)

  // Grid custom gap (both X and Y)
  const sG = createEmptyBoardState()
  const { group: gG, items: gItems } = addPaperToState(sG, doc, { originX: 0, originY: 0, layoutMode: 'grid', countN: 3, pageGap: 80 })
  assert.equal(gItems[1].x - (gItems[0].x + gItems[0].w), 80)
  assert.equal(gItems[3].y - (gItems[0].y + gItems[0].h), 80)

  // Relayout overrides gap cleanly
  const relaid = relayoutGroupInState(sG, gG.id, 'horizontal', 3, null, { pageGap: 16 })
  assert.equal(relaid.group.pageGap, 16)
  assert.equal(relaid.items[1].x - (relaid.items[0].x + relaid.items[0].w), 16)

  // Stack mode respects custom gap + deck clearance, and expandStackToPages inherits group gap
  const sS = createEmptyBoardState()
  const { group: gS, items: stacks } = addPaperToState(sS, doc, { originX: 0, originY: 0, layoutMode: 'stack', countN: 3, pageGap: 50 })
  assert.equal(gS.pageGap, 50)
  assert.equal(stacks[1].x - (stacks[0].x + stacks[0].w), 50 + 14)

  const expanded = expandStackToPages(sS, stacks[0].id, 'horizontal')
  assert.equal(expanded[1].x - (expanded[0].x + expanded[0].w), 50)
})

test('research zones (manual and template-created) can be deleted singly or in batch with connector cleanup', () => {
  const state = createEmptyBoardState()
  const stamped = createBoardTemplateInState(state, 'lit-review', 0, 0)
  assert.equal(stamped.frameIds.length, 3)

  // Add a connector referencing the first template zone
  state.connectors.c_frame = {
    id: 'c_frame',
    from: { targetType: 'frame', targetId: stamped.frameIds[0], anchor: 'auto' },
    to: { targetType: 'frame', targetId: stamped.frameIds[1], anchor: 'auto' },
  }

  // Delete a single template zone
  assert.equal(deleteFrameInState(state, stamped.frameIds[0]), true)
  assert.equal(state.frames[stamped.frameIds[0]], undefined)
  assert.equal(state.connectors.c_frame, undefined)
  assert.equal(Object.keys(state.frames).length, 2)

  // Batch delete remaining template zones
  const removed = deleteFramesInState(state, stamped.frameIds.slice(1))
  assert.equal(removed.length, 2)
  assert.equal(Object.keys(state.frames).length, 0)
})

test('real-paper worked example template populates zones, papers, connectors, matrix, and all zones remain deletable', () => {
  const state = createEmptyBoardState()
  const created = createBoardTemplateInState(state, 'example-guide', 100, 100)
  assert.equal(created.frameIds.length, 3)
  assert.equal(created.connectorIds.length, 4)
  assert.ok(created.itemIds.length >= 8)

  const matrix = Object.values(state.items).find(i => i.type === 'matrix')
  assert.ok(matrix)
  assert.equal(matrix.rows.length, 3)
  assert.ok(matrix.rows[0][0].includes('Attention Is All You Need'))
  assert.ok(matrix.rows[1][0].includes('FlashAttention'))
  assert.ok(matrix.rows[2][0].includes('Mamba'))

  // Ensure all example zones can be deleted cleanly
  const removedFrames = deleteFramesInState(state, created.frameIds)
  assert.equal(removedFrames.length, 3)
  assert.equal(Object.keys(state.frames).length, 0)
})

test('serializeBoardForAi lists selected items and their papers', () => {
  const s = createEmptyBoardState()
  addPaperToState(s, { id: 'p1', metadata: { title: 'Paper One' }, total_pages: 1 })
  s.items.n1 = { id: 'n1', type: 'sticky', text: 'key idea', x: 0, y: 0, w: 10, h: 10, z: 99 }
  s.items.m1 = { id: 'm1', type: 'matrix', title: 'Compare', columns: ['A', 'B'], rows: [['1', '2']], x: 0, y: 0, w: 10, h: 10, z: 100 }
  s.frames.f1 = { id: 'f1', title: 'Ideas', x: -50, y: -50, w: 200, h: 200 }
  s.connectors.c1 = { id: 'c1', label: 'explains', from: { targetType: 'item', targetId: 'n1' }, to: { targetType: 'item', targetId: 'm1' } }
  const pageItem = Object.values(s.items).find(i => i.type === 'page')
  assert.deepEqual(serializeBoardForAi(s, new Set(['n1'])), { text: 'Frame: Ideas\nSticky: key idea', docIds: [] })
  const all = serializeBoardForAi(s)
  assert.equal(all.text, [
    'Frame: Ideas', 'Paper: Paper One', 'Sticky: key idea', 'Table: Compare | A | B', '1 | 2', 'Link: key idea → Compare: explains',
  ].join('\n'))
  assert.deepEqual(all.docIds, ['p1'])
  assert.deepEqual(serializeBoardForAi(s, new Set([pageItem.id])).docIds, ['p1'])
})

test('serializeBoardForAi caps text length', () => {
  const s = createEmptyBoardState()
  s.items.n1 = { id: 'n1', type: 'sticky', text: 'x'.repeat(20000), x: 0, y: 0, w: 10, h: 10, z: 1 }
  const { text } = serializeBoardForAi(s)
  assert.ok(text.length <= 12000)
  assert.ok(text.endsWith('…'))
})

test('serializeBoardForAi takes the papers behind figures and snippets', () => {
  const s = createEmptyBoardState()
  s.items.f1 = { id: 'f1', type: 'figure', docId: 'p9', caption: 'Fig 1', x: 0, y: 0, w: 10, h: 10 }
  s.items.s1 = { id: 's1', type: 'snippet', sourceDocId: 'p8', text: 'quote', x: 0, y: 0, w: 10, h: 10 }
  assert.deepEqual(serializeBoardForAi(s, new Set(['f1', 's1'])).docIds, ['p9', 'p8'])
})

test('serializeBoardForAi leaves out a removed paper with every item taken from it', () => {
  const s = createEmptyBoardState()
  addPaperToState(s, { id: 'p1', metadata: { title: 'Paper One' }, total_pages: 1 })
  addPaperToState(s, { id: 'p2', metadata: { title: 'Paper Two' }, total_pages: 1 })
  const box = { x: 0, y: 0, w: 10, h: 10 }
  s.items.n1 = { id: 'n1', type: 'sticky', text: 'key idea', ...box }
  s.items.f2 = { id: 'f2', type: 'figure', docId: 'p2', caption: 'Secret figure', ...box }
  s.items.m2 = { id: 'm2', type: 'markdown', sourceDocId: 'p2', title: 'Secret note', content: 'secret', ...box }
  s.connectors.c1 = { id: 'c1', label: 'secret link', from: { targetType: 'item', targetId: 'n1' }, to: { targetType: 'item', targetId: 'f2' } }
  const excluded = new Set(['p2'])
  assert.deepEqual(serializeBoardForAi(s, null, { excluded }), { text: 'Paper: Paper One\nSticky: key idea', docIds: ['p1'] })
  assert.deepEqual(serializeBoardForAi(s, new Set(['n1', 'm2']), { excluded }), { text: 'Sticky: key idea', docIds: [] })
  assert.deepEqual(serializeBoardForAi(s).docIds, ['p1', 'p2'])
})

test('locked items stay put when aligning and survive deleting their paper group', () => {
  const state = createEmptyBoardState()
  const page = (id, x, extra) => { state.items[id] = { id, type: 'page', groupId: 'g1', x, y: 0, w: 100, h: 100, ...extra } }
  state.groups.g1 = { id: 'g1' }
  page('a', 0); page('b', 200); page('kept', 400, { locked: true })

  alignItemsInState(state, ['a', 'b', 'kept'], 'left')
  assert.deepEqual(['a', 'b', 'kept'].map(id => state.items[id].x), [0, 0, 400])

  deleteGroupInState(state, 'g1')
  assert.deepEqual(Object.keys(state.items), ['kept'])
  assert.equal(state.items.kept.groupId, null)
  assert.equal(state.groups.g1, undefined)
})
