import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_PAGE_WIDTH,
  DEFAULT_STACK_WIDTH,
  addPaperToState,
  alignItemsInState,
  buildConnectorGeometry,
  computeContentBounds,
  computeFitViewport,
  createEmptyBoardState,
  createHistoryManager,
  expandStackToPages,
  findAnchorItemAtWorldPoint,
  moveFrameWithContents,
  moveGroupInState,
  moveItemInState,
  popPageFromStack,
  relayoutGroupInState,
  screenToWorld,
  searchBoard,
  strokeHitsPoint,
  toggleDetachItem,
  worldToItemNormalized,
  worldToScreen,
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
