import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeLineScatterLayout,
  computeHeatmapScale,
  formatCompactTick,
} from '../src/a2ui/chartLayout.js'

test('computeLineScatterLayout supports linear and log xScale, single-point bounds, and path generation', () => {
  const linear = computeLineScatterLayout([
    { label: 'Ours', points: [{ x: 1, y: 2.5 }, { x: 2, y: 1.8 }, { x: 4, y: 1.2, highlight: true }] },
    { label: 'Base', points: [{ x: 1, y: 2.7 }, { x: 4, y: 1.6 }] },
  ], { xScale: 'linear', width: 380, height: 200 })

  assert.equal(linear.series.length, 2)
  assert.match(linear.series[0].pathD, /^M\s/)
  assert.equal(linear.series[0].points.length, 3)
  // Higher x -> larger cx, lower y -> larger cy (SVG y grows downward)
  assert.ok(linear.series[0].points[0].cx < linear.series[0].points[2].cx)
  assert.ok(linear.series[0].points[0].cy < linear.series[0].points[2].cy)

  // Log scale skips non-positive x and spaces powers of 10 evenly
  const logPlot = computeLineScatterLayout([
    { label: 'Scale', points: [{ x: -1, y: 5 }, { x: 10, y: 3.0 }, { x: 100, y: 2.2 }, { x: 1000, y: 1.6 }] },
  ], { xScale: 'log', width: 380, height: 200 })
  assert.equal(logPlot.series[0].points.length, 3)
  const d1 = logPlot.series[0].points[1].cx - logPlot.series[0].points[0].cx
  const d2 = logPlot.series[0].points[2].cx - logPlot.series[0].points[1].cx
  assert.ok(Math.abs(d1 - d2) < 1e-6)

  // Single-point edge case produces finite coordinates
  const single = computeLineScatterLayout([{ label: 'One', points: [{ x: 5, y: 5 }] }])
  assert.ok(Number.isFinite(single.series[0].points[0].cx))
  assert.ok(Number.isFinite(single.series[0].points[0].cy))
})

test('computeLineScatterLayout guards non-numeric coercion, narrow precision, and extreme ranges', () => {
  // Rejects null, blank string, boolean, and NaN instead of coercing to 0/1
  const coerced = computeLineScatterLayout([{
    label: 'Strict',
    points: [
      { x: null, y: 1 },
      { x: '', y: 2 },
      { x: true, y: 3 },
      { x: 10, y: false },
      { x: 2, y: 4 },
    ],
  }])
  assert.equal(coerced.series.length, 1)
  assert.equal(coerced.series[0].points.length, 1)
  assert.equal(coerced.series[0].points[0].x, 2)

  // Empty / all-invalid returns empty series cleanly
  const empty = computeLineScatterLayout([{ label: 'Neg', points: [{ x: -5, y: 1 }] }], { xScale: 'log' })
  assert.equal(empty.series.length, 0)

  // Extreme finite values [-1e308, 1e308] do not produce NaN coordinates
  const extreme = computeLineScatterLayout([{
    label: 'Huge',
    points: [{ x: -1e308, y: -1e308 }, { x: 1e308, y: 1e308 }],
  }])
  for (const pt of extreme.series[0].points) {
    assert.ok(Number.isFinite(pt.cx))
    assert.ok(Number.isFinite(pt.cy))
  }
  assert.doesNotMatch(extreme.series[0].pathD, /NaN|Infinity/)

  // Large scaling-law FLOPs use scientific notation instead of garbled "1000000000B"
  assert.equal(formatCompactTick(1e18), '1.0e+18')

  // Narrow accuracy range (0.991..0.994) produces distinct Y tick labels
  const narrow = computeLineScatterLayout([{
    label: 'Acc',
    points: [{ x: 1, y: 0.991 }, { x: 2, y: 0.994 }],
  }])
  assert.notEqual(narrow.yTicks[0].label, narrow.yTicks.at(-1).label)
})

test('computeHeatmapScale normalizes values and handles constant, empty, and non-numeric inputs safely', () => {
  const s = computeHeatmapScale([[0.2, 0.8], [0.5, 1.0]])
  assert.equal(s.min, 0.2)
  assert.equal(s.max, 1.0)
  assert.equal(s.normalize(0.2), 0)
  assert.equal(s.normalize(1.0), 1)
  assert.ok(Math.abs(s.normalize(0.6) - 0.5) < 1e-9)

  // Constant matrix does not divide by zero
  const flat = computeHeatmapScale([[3, 3], [3, 3]])
  assert.equal(flat.normalize(3), 0.5)

  // Explicit bounds clamp out-of-range values
  const explicit = computeHeatmapScale([[0.2, 0.8]], 0, 1)
  assert.equal(explicit.min, 0)
  assert.equal(explicit.max, 1)
  assert.equal(explicit.normalize(-1), 0)
  assert.equal(explicit.normalize(2), 1)

  // Null/blank/bool entries do not skew dataMin to 0
  const clean = computeHeatmapScale([[null, '', false, 5, 10]])
  assert.equal(clean.min, 5)
  assert.equal(clean.max, 10)
  assert.equal(clean.normalize(null), 0)

  // Empty matrix falls back cleanly to [0, 1]
  const empty = computeHeatmapScale([])
  assert.equal(empty.min, 0)
  assert.equal(empty.max, 1)
})
