import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseMathExpression,
  evaluateMathExpression,
  sampleCurvePoints,
} from '../src/a2ui/formulaMath.js'

test('parseMathExpression & evaluateMathExpression compute standard formulas without eval', () => {
  assert.ok(Math.abs(evaluateMathExpression('1 / (1 + exp(-x / tau))', { x: 0, tau: 1 }) - 0.5) < 1e-9)
  assert.ok(Math.abs(evaluateMathExpression('1 / (1 + exp(-x / tau))', { x: 2, tau: 0.5 }) - (1 / (1 + Math.exp(-4)))) < 1e-9)
  // Unary minus binds looser than exponentiation (-x^2 === -(x^2))
  assert.equal(evaluateMathExpression('-x^2 + 3*x - 1', { x: 2 }), -4 + 6 - 1)
  // Right-associative power (2^3^2 === 2^9 === 512)
  assert.equal(evaluateMathExpression('2^3^2', {}), 512)
  // Built-in functions & constants
  assert.ok(Math.abs(evaluateMathExpression('sin(pi / 2) + ln(e)', {}) - 2) < 1e-9)
  assert.equal(evaluateMathExpression('relu(-3) + max(2, 5) + min(4, 1)', {}), 6)
  assert.ok(Math.abs(evaluateMathExpression('sigmoid(0) + tanh(0)', {}) - 0.5) < 1e-9)
})

test('parseMathExpression rejects unknown functions, prototype keys, and malformed expressions', () => {
  assert.equal(parseMathExpression('window.alert(1)'), null)
  assert.equal(parseMathExpression('constructor("return 1")()'), null)
  assert.equal(parseMathExpression('__proto__'), null)
  assert.equal(parseMathExpression('1 + '), null)
  assert.equal(parseMathExpression('('.repeat(40) + '1' + ')'.repeat(40)), null)
  assert.equal(Number.isNaN(evaluateMathExpression('sqrt(-1)', {})), true)
  assert.equal(Number.isNaN(evaluateMathExpression('1 / 0', {})), true)
})

test('sampleCurvePoints splits across discontinuities and computes finite y bounds', () => {
  const res = sampleCurvePoints('1 / x', [-2, 2], {}, 40)
  assert.ok(res.segments.length >= 2)
  assert.ok(Number.isFinite(res.yMin) && Number.isFinite(res.yMax))
  assert.ok(res.yMax > res.yMin)

  const smooth = sampleCurvePoints('sigmoid(x / tau)', [-4, 4], { tau: 1 }, 32)
  assert.equal(smooth.segments.length, 1)
  assert.equal(smooth.segments[0].length, 33)
})

test('parseMathExpression handles deep nested ML formulas and scientific notation', () => {
  // Deeply nested logistic NLL formula (previously exceeded MAX_DEPTH when precedence tiers bumped depth)
  const expr = '-log(1 / (1 + exp(-((x - mu) / sigma))))'
  const val = evaluateMathExpression(expr, { x: 2, mu: 1, sigma: 0.5 })
  const expected = -Math.log(1 / (1 + Math.exp(-((2 - 1) / 0.5))))
  assert.ok(Math.abs(val - expected) < 1e-9)

  // Scientific notation support (1e-5, 2.5E+2)
  const epsVal = evaluateMathExpression('1 / (x + 1e-5) + 2.5E-2', { x: 0 })
  assert.ok(Math.abs(epsVal - (1e5 + 0.025)) < 1e-6)
})
