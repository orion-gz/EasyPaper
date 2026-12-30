import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clipRectToBounds,
  createSelectionRect,
  measureFixedCoordinateFrame,
  resolveDragSelection,
  resolveLibraryDragSelection,
  selectionRectsIntersect,
  toMarqueeStyleRect,
} from '../src/library-selection.js'

test('어느 방향으로 드래그해도 정규화된 선택 영역을 만든다', () => {
  assert.deepEqual(createSelectionRect(80, 70, 20, 10), {
    left: 20,
    top: 10,
    right: 80,
    bottom: 70,
    width: 60,
    height: 60,
  })
})

test('선택 사각형과 겹치는 논문만 선택한다', () => {
  const selection = createSelectionRect(0, 0, 100, 100)
  const items = [
    { id: 'inside', rect: { left: 10, top: 10, right: 40, bottom: 40 } },
    { id: 'edge', rect: { left: 100, top: 20, right: 130, bottom: 50 } },
    { id: 'outside', rect: { left: 110, top: 110, right: 140, bottom: 140 } },
  ]

  assert.equal(selectionRectsIntersect(selection, items[0].rect), true)
  assert.deepEqual([...resolveDragSelection([], items, selection)], ['inside', 'edge'])
})

test('Cmd/Ctrl 드래그는 기존 선택을 기준으로 겹친 항목을 토글한다', () => {
  const selection = createSelectionRect(0, 0, 100, 100)
  const items = [
    { id: 'selected', rect: { left: 10, top: 10, right: 40, bottom: 40 } },
    { id: 'added', rect: { left: 50, top: 50, right: 80, bottom: 80 } },
    { id: 'untouched', rect: { left: 150, top: 150, right: 180, bottom: 180 } },
  ]

  const result = resolveDragSelection(
    ['selected', 'untouched'],
    items,
    selection,
    true,
  )

  assert.deepEqual([...result].sort(), ['added', 'untouched'])
})

test('measureFixedCoordinateFrame measures root zoom scale and origin independently of border size', () => {
  for (const zoom of [0.8, 0.9, 1, 1.1, 1.25]) {
    const originOffset = { x: 12, y: 8 }
    const borderPx = 2
    const element = {
      style: { left: '5px', top: '6px', width: '7px', height: '8px' },
      getBoundingClientRect() {
        const left = Number.parseFloat(this.style.left) || 0
        const top = Number.parseFloat(this.style.top) || 0
        const width = Number.parseFloat(this.style.width) || 0
        const height = Number.parseFloat(this.style.height) || 0
        return {
          left: originOffset.x + left * zoom,
          top: originOffset.y + top * zoom,
          width: (width + borderPx) * zoom,
          height: (height + borderPx) * zoom,
        }
      },
    }

    const frame = measureFixedCoordinateFrame(element)
    assert.ok(Math.abs(frame.originX - originOffset.x) < 1e-6)
    assert.ok(Math.abs(frame.originY - originOffset.y) < 1e-6)
    assert.ok(Math.abs(frame.scaleX - zoom) < 1e-6)
    assert.ok(Math.abs(frame.scaleY - zoom) < 1e-6)
    assert.ok(Math.abs(frame.sizeScaleX - zoom) < 1e-6)
    assert.ok(Math.abs(frame.sizeScaleY - zoom) < 1e-6)
    assert.deepEqual(element.style, { left: '5px', top: '6px', width: '7px', height: '8px' })
  }
})

test('toMarqueeStyleRect maps viewport coordinates back into zoomed fixed CSS pixels', () => {
  const selection = createSelectionRect(200, 260, 440, 380)
  for (const zoom of [0.8, 0.9, 1, 1.1, 1.25]) {
    const frame = {
      originX: 0,
      originY: 0,
      scaleX: zoom,
      scaleY: zoom,
      sizeScaleX: zoom,
      sizeScaleY: zoom,
    }
    const cssRect = toMarqueeStyleRect(selection, frame)
    assert.ok(Math.abs(cssRect.left * zoom - selection.left) < 1e-6)
    assert.ok(Math.abs(cssRect.top * zoom - selection.top) < 1e-6)
    assert.ok(Math.abs(cssRect.width * zoom - selection.width) < 1e-6)
    assert.ok(Math.abs(cssRect.height * zoom - selection.height) < 1e-6)
  }

  const shifted = toMarqueeStyleRect(selection, {
    originX: 20,
    originY: 10,
    scaleX: 1.25,
    scaleY: 1.25,
    sizeScaleX: 1.25,
    sizeScaleY: 1.25,
  })
  assert.deepEqual(shifted, { left: 144, top: 200, width: 192, height: 96 })
})

test('clipRectToBounds clips partially scrolled items and excludes items outside visible bounds', () => {
  const bounds = { left: 200, top: 300, right: 1000, bottom: 700 }
  assert.equal(clipRectToBounds({ left: 220, top: 100, right: 500, bottom: 280 }, bounds), null)
  assert.deepEqual(
    clipRectToBounds({ left: 220, top: 250, right: 500, bottom: 420 }, bounds),
    { left: 220, top: 300, right: 500, bottom: 420, width: 280, height: 120 },
  )
  assert.deepEqual(
    clipRectToBounds({ left: 220, top: 320, right: 500, bottom: 480 }, bounds),
    { left: 220, top: 320, right: 500, bottom: 480, width: 280, height: 160 },
  )
})

test('resolveLibraryDragSelection selects folders alone and mixed with documents', () => {
  const folderOnlySelection = createSelectionRect(0, 0, 120, 60)
  const items = {
    folders: [
      { id: 'folder-1', rect: { left: 10, top: 10, right: 100, bottom: 50 } },
      { id: 'folder-2', rect: { left: 140, top: 10, right: 230, bottom: 50 } },
    ],
    docs: [
      { id: 'doc-1', rect: { left: 10, top: 90, right: 100, bottom: 180 } },
    ],
  }

  const folderResult = resolveLibraryDragSelection(
    { docIds: ['doc-1'], folderIds: [] },
    items,
    folderOnlySelection,
    false,
  )
  assert.deepEqual([...folderResult.folderIds], ['folder-1'])
  assert.deepEqual([...folderResult.docIds], [])

  const mixedSelection = createSelectionRect(0, 0, 120, 120)
  const mixedResult = resolveLibraryDragSelection(
    { docIds: [], folderIds: [] },
    items,
    mixedSelection,
    false,
  )
  assert.deepEqual([...mixedResult.folderIds], ['folder-1'])
  assert.deepEqual([...mixedResult.docIds], ['doc-1'])

  const toggledResult = resolveLibraryDragSelection(
    { docIds: ['doc-1'], folderIds: ['folder-1'] },
    items,
    createSelectionRect(0, 0, 200, 60),
    true,
  )
  assert.deepEqual([...toggledResult.folderIds], ['folder-2'])
  assert.deepEqual([...toggledResult.docIds], ['doc-1'])
})
