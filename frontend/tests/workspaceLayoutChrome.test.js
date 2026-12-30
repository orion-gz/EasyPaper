import test from 'node:test'
import assert from 'node:assert/strict'
import { computeDockStudioMenuPosition } from '../src/workspaceLayoutChrome.js'

test('computeDockStudioMenuPosition centers under trigger and measures vertical gap from the outer dock pill bottom', () => {
  const pos = computeDockStudioMenuPosition({
    triggerRect: { left: 800, width: 96, bottom: 46 },
    clusterRect: { left: 540, width: 360, bottom: 51 },
    menuWidth: 600,
    viewportWidth: 1440,
    origin: { left: 0, top: 0 },
    ratio: 1,
    gapPx: 16,
    marginPx: 12,
  })

  // Studio button center is 848; menu half-width is 300 -> left = 548 (NOT cluster center 720 -> 420)
  assert.equal(pos.leftPx, 548)
  // Top sits 16px below clusterRect.bottom (51), not inner triggerRect.bottom (46)
  assert.equal(pos.topPx, 67)
})

test('computeDockStudioMenuPosition converts coordinates cleanly across non-100% UI scale ratios', () => {
  for (const ratio of [0.8, 0.9, 1.1, 1.25]) {
    const triggerCenter = 820 * ratio
    const triggerWidth = 96 * ratio
    const clusterBottom = 51 * ratio
    const menuWidth = 580 * ratio
    const pos = computeDockStudioMenuPosition({
      triggerRect: { left: triggerCenter - triggerWidth / 2, width: triggerWidth, bottom: 46 * ratio },
      clusterRect: { left: 520 * ratio, width: 360 * ratio, bottom: clusterBottom },
      menuWidth,
      viewportWidth: 1440,
      origin: { left: 0, top: 0 },
      ratio,
      gapPx: 16,
      marginPx: 12,
    })

    const renderedLeft = pos.leftPx * ratio
    const renderedCenter = renderedLeft + menuWidth / 2
    const renderedTop = pos.topPx * ratio
    assert.ok(Math.abs(renderedCenter - triggerCenter) < 0.01, `ratio=${ratio} center mismatch`)
    assert.ok(Math.abs((renderedTop - clusterBottom) - 16 * ratio) < 0.01, `ratio=${ratio} gap mismatch`)
  }
})

test('computeDockStudioMenuPosition clamps cleanly to left and right viewport margins', () => {
  const leftClamped = computeDockStudioMenuPosition({
    triggerRect: { left: 224, width: 34, bottom: 47 },
    clusterRect: { left: 60, width: 198, bottom: 47 },
    menuWidth: 560,
    viewportWidth: 1440,
    origin: { left: 0, top: 0 },
    ratio: 1,
    gapPx: 16,
    marginPx: 12,
  })
  assert.equal(leftClamped.leftPx, 12)
  assert.equal(leftClamped.topPx, 63)

  const rightClamped = computeDockStudioMenuPosition({
    triggerRect: { left: 680, width: 90, bottom: 46 },
    clusterRect: { left: 420, width: 360, bottom: 51 },
    menuWidth: 600,
    viewportWidth: 820,
    origin: { left: 0, top: 0 },
    ratio: 1,
    gapPx: 16,
    marginPx: 12,
  })
  assert.equal(rightClamped.leftPx, 820 - 600 - 12)
})
