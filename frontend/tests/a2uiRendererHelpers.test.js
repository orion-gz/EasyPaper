import test from 'node:test'
import assert from 'node:assert/strict'
import { compareTableCellValues } from '../src/a2ui/tableSort.js'
import { icon } from '../src/icons.js'

test('compareTableCellValues sorts true numeric/unit values numerically and model names naturally', () => {
  const models = ['ResNet-50', 'ResNet-18', 'GPT-4', 'GPT-3.5']
  const sortedModels = [...models].sort((a, b) => compareTableCellValues(a, b, 1))
  // Must NOT strip non-digits to -50 / -18 / -4 (which would mis-order ResNet-50 before ResNet-18)
  assert.deepEqual(sortedModels, ['GPT-3.5', 'GPT-4', 'ResNet-18', 'ResNet-50'])

  const metrics = ['94.2%', '88.5%', '100.0%', '9.8%']
  const sortedMetrics = [...metrics].sort((a, b) => compareTableCellValues(a, b, 1))
  assert.deepEqual(sortedMetrics, ['9.8%', '88.5%', '94.2%', '100.0%'])

  const latencies = ['120 ms', '14.5 ms', '2.1 ms']
  assert.deepEqual(
    [...latencies].sort((a, b) => compareTableCellValues(a, b, 1)),
    ['2.1 ms', '14.5 ms', '120 ms'],
  )
})

test('icon() blocks prototype keys such as constructor and toString', () => {
  assert.equal(icon('constructor'), '')
  assert.equal(icon('toString'), '')
  assert.equal(icon('__proto__'), '')
  assert.match(icon('bookOpen'), /^<svg /)
})
