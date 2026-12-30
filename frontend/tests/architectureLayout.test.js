import test from 'node:test'
import assert from 'node:assert/strict'
import { computeArchitectureLayout, computeArchitectureSubgraph } from '../src/a2ui/architectureLayout.js'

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

test('computeArchitectureLayout supports BT direction, 2.5D stack metadata, auto-spanning, and parallel ghost edges', () => {
  const nodes = [
    { id: 'v', label: 'V', kind: 'input' },
    { id: 'k', label: 'K', kind: 'input' },
    { id: 'q', label: 'Q', kind: 'input' },
    { id: 'lv', label: 'Linear', kind: 'module', stack: true },
    { id: 'lk', label: 'Linear', kind: 'module', stack: true },
    { id: 'lq', label: 'Linear', kind: 'module', stack: true },
    { id: 'attn', label: 'Scaled Dot-Product Attention', kind: 'attention', stack: 'h' },
    { id: 'concat', label: 'Concat', kind: 'data' },
    { id: 'out', label: 'Linear', kind: 'output' },
  ]
  const edges = [
    { from: 'v', to: 'lv' },
    { from: 'k', to: 'lk' },
    { from: 'q', to: 'lq' },
    { from: 'lv', to: 'attn' },
    { from: 'lk', to: 'attn' },
    { from: 'lq', to: 'attn' },
    { from: 'attn', to: 'concat' },
    { from: 'concat', to: 'out' },
  ]

  const bt = computeArchitectureLayout(nodes, edges, 'BT')
  assert.equal(bt.direction, 'BT')
  const byId = Object.fromEntries(bt.nodes.map(n => [n.id, n]))

  // Bottom-to-Top ordering: inputs at largest y, output at smallest y
  assert.ok(byId.v.y > byId.lv.y)
  assert.ok(byId.lv.y > byId.attn.y)
  assert.ok(byId.attn.y > byId.concat.y)
  assert.ok(byId.concat.y > byId.out.y)

  // Stack metadata & non-clipping viewBox clearance for stacked cards and right-side brace
  assert.equal(byId.lv.isStacked, true)
  assert.equal(byId.lv.stackLabel, '')
  assert.equal(byId.lv.brace, null)
  assert.equal(byId.attn.isStacked, true)
  assert.equal(byId.attn.stackLabel, 'h')
  assert.ok(byId.attn.brace && byId.attn.brace.pathD.startsWith('M '))
  assert.equal(byId.attn.brace.labelAnchor, 'start')
  assert.ok(byId.attn.y - byId.attn.topExtra >= 0)
  assert.ok(byId.attn.x + byId.attn.width + byId.attn.rightExtra <= bt.width)

  // Sibling stacked Linear blocks do not visually collide with each other
  assert.ok(byId.lv.x + byId.lv.width + byId.lv.rightExtra < byId.lk.x)
  assert.ok(byId.lk.x + byId.lk.width + byId.lk.rightExtra < byId.lq.x)

  // Multi-input Attention automatically spans across all 3 Linear blocks
  assert.equal(byId.attn.x, byId.lv.x)
  assert.equal(byId.attn.x + byId.attn.width, byId.lq.x + byId.lq.width)
  assert.ok(byId.attn.width > byId.concat.width)

  // Edges involving stacked nodes emit 2 ghost parallel arrows; plain edges emit none
  const lvToAttn = bt.edges.find(e => e.from === 'lv' && e.to === 'attn')
  const attnToConcat = bt.edges.find(e => e.from === 'attn' && e.to === 'concat')
  const concatToOut = bt.edges.find(e => e.from === 'concat' && e.to === 'out')
  assert.equal(lvToAttn.ghostEdges.length, 2)
  assert.equal(attnToConcat.ghostEdges.length, 2)
  assert.equal(attnToConcat.ghostEdges.every(g => g.showArrow === true), true)
  assert.equal(concatToOut.ghostEdges.length, 0)

  // Straight vertical anchoring from lv into wide attn (M x y L x y2)
  assert.match(lvToAttn.pathD, /^M\s+([\d.]+)\s+[\d.]+\s+L\s+\1\s+[\d.]+$/)
  // Ghost arrows entering a stacked BT target terminate cleanly at its front bottom edge (no interior bleed)
  const attnFrontBottom = byId.attn.y + byId.attn.height
  for (const ge of lvToAttn.ghostEdges) {
    assert.ok(ge.pathD.endsWith(` ${attnFrontBottom}`), `expected ghost path "${ge.pathD}" to end at front bottom ${attnFrontBottom}`)
  }
})

test('computeArchitectureLayout clears skip edges past stacked cards and brace labels in TB and LR', () => {
  const nodes = [
    { id: 'inp', label: 'Input', kind: 'input' },
    { id: 'blk', label: 'Transformer Block', kind: 'attention', stack: '×6' },
    { id: 'out', label: 'Output', kind: 'output' },
  ]
  const edges = [
    { from: 'inp', to: 'blk' },
    { from: 'blk', to: 'out' },
    { from: 'inp', to: 'out', label: '+ Residual', style: 'dashed' },
  ]

  const tb = computeArchitectureLayout(nodes, edges, 'TB')
  const tbBlk = tb.nodes.find(n => n.id === 'blk')
  const tbSkip = tb.edges.find(e => e.from === 'inp' && e.to === 'out')
  assert.equal(tbSkip.isSkip, true)
  assert.ok(tbSkip.labelX > tbBlk.x + tbBlk.width + tbBlk.rightExtra)
  assert.ok(tbBlk.y - tbBlk.topExtra >= 0)

  const lr = computeArchitectureLayout(nodes, edges, 'LR')
  const lrBlk = lr.nodes.find(n => n.id === 'blk')
  const lrIn = lr.edges.find(e => e.from === 'inp' && e.to === 'blk')
  assert.equal(lrBlk.isStacked, true)
  assert.equal(lrBlk.stackLabel, '×6')
  assert.ok(lrBlk.brace && lrBlk.brace.pathD.startsWith('M '))
  assert.equal(lrBlk.brace.labelAnchor, 'middle')
  assert.equal(lrIn.ghostEdges.length, 2)
  assert.ok(lrBlk.x + lrBlk.width + lrBlk.rightExtra <= lr.width)
  assert.ok(lrBlk.y - lrBlk.topExtra >= 0)
})

test('visualTextUnits weights CJK glyphs wider than ASCII', async () => {
  const mod = await import('../src/a2ui/architectureLayout.js')
  assert.equal(typeof mod.visualTextUnits, 'function', 'architectureLayout.js must export visualTextUnits')
  const { visualTextUnits, normalizeNodeStack } = mod

  assert.ok(
    visualTextUnits('アテンション') > visualTextUnits('hello') * 1.5,
    `expected visualTextUnits('アテンション') (${visualTextUnits('アテンション')}) > visualTextUnits('hello') * 1.5 (${visualTextUnits('hello') * 1.5})`,
  )
  assert.ok(visualTextUnits('注意力') > visualTextUnits('abc') * 1.5)
  assert.ok(visualTextUnits('어텐션') > visualTextUnits('abc') * 1.5)
  assert.equal(visualTextUnits(''), 0)

  const cjkStack = normalizeNodeStack({ stack: '×6層' })
  const asciiStack = normalizeNodeStack({ stack: '×6L' })
  assert.equal(typeof cjkStack.braceLabelWidth, 'number')
  assert.ok(
    cjkStack.braceLabelWidth > asciiStack.braceLabelWidth,
    `expected braceLabelWidth for '×6層' (${cjkStack.braceLabelWidth}) > '×6L' (${asciiStack.braceLabelWidth})`,
  )
  assert.ok(cjkStack.rightExtra > asciiStack.rightExtra)

  const cjkLayout = computeArchitectureLayout(
    [
      { id: 'in', label: '入力埋め込み', kind: 'input' },
      { id: 'attn', label: 'マルチヘッド自己アテンション機構', kind: 'attention', stack: '×6層' },
      { id: 'out', label: '出力層', kind: 'output' },
    ],
    [
      { from: 'in', to: 'attn' },
      { from: 'attn', to: 'out' },
    ],
    'TB',
  )
  const asciiLayout = computeArchitectureLayout(
    [
      { id: 'in', label: 'Input Embed!', kind: 'input' },
      { id: 'attn', label: 'Multi-Head Attn!', kind: 'attention', stack: '×6L' },
      { id: 'out', label: 'Output', kind: 'output' },
    ],
    [
      { from: 'in', to: 'attn' },
      { from: 'attn', to: 'out' },
    ],
    'TB',
  )
  const cjkAttn = cjkLayout.nodes.find(n => n.id === 'attn')
  const asciiAttn = asciiLayout.nodes.find(n => n.id === 'attn')
  assert.equal('マルチヘッド自己アテンション機構'.length, 'Multi-Head Attn!'.length)
  assert.ok(cjkAttn.width > asciiAttn.width, `expected CJK node width (${cjkAttn.width}) > equal-length ASCII node width (${asciiAttn.width})`)
  assert.ok(cjkAttn.x + cjkAttn.width + cjkAttn.rightExtra <= cjkLayout.width)

  const cjkLr = computeArchitectureLayout(
    [{ id: 'attn', label: 'マルチヘッドアテンション', kind: 'attention', stack: '×6層' }],
    [],
    'LR',
  )
  const asciiLr = computeArchitectureLayout(
    [{ id: 'attn', label: 'MultiHeadAtt', kind: 'attention', stack: '×6L' }],
    [],
    'LR',
  )
  assert.equal('マルチヘッドアテンション'.length, 'MultiHeadAtt'.length)
  assert.ok(cjkLr.nodes[0].width > asciiLr.nodes[0].width)
})

test('computeArchitectureLayout exposes topological layers, port anchors, and edge label pill widths', () => {
  const nodes = [
    { id: 'v', label: 'V', kind: 'input' },
    { id: 'k', label: 'K', kind: 'input' },
    { id: 'attn', label: 'Attention', kind: 'attention' },
    { id: 'out', label: 'Out', kind: 'output' },
  ]
  const edges = [
    { from: 'v', to: 'attn', label: 'Value' },
    { from: 'k', to: 'attn', label: 'Key' },
    { from: 'attn', to: 'out' },
  ]
  const layout = computeArchitectureLayout(nodes, edges, 'BT')
  assert.deepEqual(layout.layers, [['v', 'k'], ['attn'], ['out']])
  for (const edge of layout.edges) {
    assert.ok(Number.isFinite(edge.startPoint?.x) && Number.isFinite(edge.startPoint?.y))
    assert.ok(Number.isFinite(edge.endPoint?.x) && Number.isFinite(edge.endPoint?.y))
  }
  assert.ok(layout.edges[0].labelWidth > 20)
  assert.equal(layout.edges[2].labelWidth, 0)
})

test('computeArchitectureSubgraph traces upstream and downstream paths through focus node without following unrelated bypass edges', () => {
  const edges = [
    { from: 'inp', to: 'attn' },
    { from: 'attn', to: 'ffn' },
    { from: 'inp', to: 'ffn', style: 'dashed' },
    { from: 'ffn', to: 'out' },
  ]
  const sub = computeArchitectureSubgraph(edges, 'attn')
  assert.deepEqual([...sub.upstreamIds], ['inp'])
  assert.deepEqual([...sub.downstreamIds].sort(), ['ffn', 'out'])
  assert.equal(sub.nodeIds.has('attn'), true)
  // Includes inp->attn (0), attn->ffn (1), ffn->out (3), but excludes bypass inp->ffn (2)
  assert.deepEqual([...sub.edgeIndices].sort((a, b) => a - b), [0, 1, 3])

  // Handles cycles safely without hanging
  const cyclic = computeArchitectureSubgraph([
    { from: 'a', to: 'b' },
    { from: 'b', to: 'a' },
  ], 'a')
  assert.deepEqual([...cyclic.nodeIds].sort(), ['a', 'b'])
  assert.deepEqual([...cyclic.edgeIndices].sort((a, b) => a - b), [0, 1])
})
