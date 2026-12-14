import test from 'node:test'
import assert from 'node:assert/strict'
import { computeArchitectureLayout } from '../src/a2ui/architectureLayout.js'

test('computeArchitectureLayout arranges DAG nodes into layers and routes skip connections', () => {
  const nodes = [
    { id: 'inp', label: 'Input Embedding', shape: '[B, L, d]', kind: 'input' },
    { id: 'attn', label: 'Multi-Head Attention', shape: '[B, L, d]', kind: 'attention' },
    { id: 'ffn', label: 'Feed-Forward', shape: '[B, L, 4d]', kind: 'module' },
    { id: 'out', label: 'Output', shape: '[B, L, d]', kind: 'output' },
  ]
  const edges = [
    { from: 'inp', to: 'attn', label: 'Q, K, V', style: 'solid' },
    { from: 'attn', to: 'ffn', label: 'Norm', style: 'solid' },
    { from: 'inp', to: 'ffn', label: '+ Residual', style: 'dashed' },
    { from: 'ffn', to: 'out', style: 'solid' },
  ]

  const tb = computeArchitectureLayout(nodes, edges, 'TB')
  assert.equal(tb.nodes.length, 4)
  assert.equal(tb.edges.length, 4)
  const byId = Object.fromEntries(tb.nodes.map(n => [n.id, n]))
  assert.ok(byId.inp.y < byId.attn.y)
  assert.ok(byId.attn.y < byId.ffn.y)
  assert.ok(byId.ffn.y < byId.out.y)

  const skipEdge = tb.edges.find(e => e.from === 'inp' && e.to === 'ffn')
  assert.equal(skipEdge.isSkip, true)
  assert.match(skipEdge.pathD, /^M\s/)

  const lr = computeArchitectureLayout(nodes, edges, 'LR')
  const lrById = Object.fromEntries(lr.nodes.map(n => [n.id, n]))
  assert.ok(lrById.inp.x < lrById.attn.x)
  assert.ok(lrById.attn.x < lrById.ffn.x)
})

test('computeArchitectureLayout tolerates cyclic edges without hanging', () => {
  const nodes = [
    { id: 'a', label: 'State h_t', kind: 'module' },
    { id: 'b', label: 'Update', kind: 'module' },
  ]
  const edges = [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'a', label: 'recurrent', style: 'dashed' },
  ]
  const layout = computeArchitectureLayout(nodes, edges, 'TB')
  assert.equal(layout.nodes.length, 2)
  assert.equal(layout.edges.length, 2)
  assert.ok(layout.width > 0 && layout.height > 0)
})
