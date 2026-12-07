import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_PHYSICS_CONFIG,
  enrichGraphElements,
  categorizePaperRelations,
  buildPaperColorGroups,
  computeCitationLineage,
  computeLocalSubgraph,
  placeLabelsWithoutOverlap,
  getLensPreset,
} from '../src/researchGraphModel.js'
import {
  clientPointToCanvasLocal,
  stepPhysicsSimulation,
  findShortestPathInGraph,
} from '../src/forceGraphEngine.js'

test('stepPhysicsSimulation propagates elastic spring motion to connected neighbors when dragging a node', () => {
  const nodeA = { id: 'paper:a', data: { id: 'paper:a', type: 'paper' }, x: 0, y: 0, vx: 0, vy: 0, fx: 320, fy: 0, baseRadius: 12 }
  const nodeB = { id: 'paper:b', data: { id: 'paper:b', type: 'paper' }, x: 80, y: 0, vx: 0, vy: 0, fx: null, fy: null, baseRadius: 12 }
  const edge = { key: 'a|b|user_link', data: { source: 'paper:a', target: 'paper:b', type: 'user_link' }, sourceNode: nodeA, targetNode: nodeB }
  const deg = new Map([['paper:a', 1], ['paper:b', 1]])

  const startX = nodeB.x
  for (let i = 0; i < 20; i++) {
    stepPhysicsSimulation([nodeA, nodeB], [edge], DEFAULT_PHYSICS_CONFIG, { alpha: 0.45, degreeMap: deg })
  }

  assert.equal(nodeA.x, 320, 'Pinned/dragged node stays locked at pointer')
  assert.ok(nodeB.x > startX + 20, `Expected connected neighbor to follow elastically rightward, got ${nodeB.x} from ${startX}`)
})

test('stepPhysicsSimulation separates coincident nodes via collision avoidance and orders lineage tiers', () => {
  const n1 = { id: 'paper:base', data: { id: 'paper:base', type: 'paper' }, x: 0, y: 0, vx: 0, vy: 0, fx: null, fy: null, baseRadius: 12 }
  const n2 = { id: 'paper:follow', data: { id: 'paper:follow', type: 'paper' }, x: 0, y: 0, vx: 0, vy: 0, fx: null, fy: null, baseRadius: 12 }
  const edge = { key: 'follow|base|citation', data: { source: 'paper:follow', target: 'paper:base', type: 'citation' }, sourceNode: n2, targetNode: n1 }
  const lineageLevels = new Map([['paper:base', 0], ['paper:follow', 1]])

  for (let i = 0; i < 60; i++) {
    stepPhysicsSimulation([n1, n2], [edge], DEFAULT_PHYSICS_CONFIG, {
      alpha: 0.6,
      lens: 'lineage',
      lineageLevels,
      meanLineageLevel: 0.5,
      degreeMap: new Map([['paper:base', 1], ['paper:follow', 1]]),
    })
  }

  const dist = Math.hypot(n2.x - n1.x, n2.y - n1.y)
  assert.ok(dist > 45, `Expected collision + repulsion to separate nodes, got dist=${dist}`)
  assert.ok(n1.y < n2.y, `Expected foundational cited paper above follow-up paper, got base=${n1.y}, follow=${n2.y}`)
})

test('placeLabelsWithoutOverlap guarantees zero intersecting bounding boxes across dense nodes while keeping hovered/selected priority', () => {
  const candidates = []
  for (let i = 0; i < 80; i++) {
    candidates.push({
      id: `n${i}`,
      x: (i % 8) * 18,
      y: Math.floor(i / 8) * 10,
      width: 96,
      height: 14,
      priority: i === 50 ? 1100 : 300 + (i % 10),
    })
  }
  const padX = 10
  const padY = 6
  const placed = placeLabelsWithoutOverlap(candidates, { padX, padY })
  assert.ok(placed.length > 0 && placed.length < candidates.length)
  assert.equal(placed[0].id, 'n50', 'Highest-priority hovered node must always win placement')

  // Verify pairwise non-intersection
  for (let i = 0; i < placed.length; i++) {
    const a = placed[i]
    const ax1 = a.x - a.width / 2 - padX
    const ax2 = a.x + a.width / 2 + padX
    const ay1 = a.y - a.height / 2 - padY
    const ay2 = a.y + a.height / 2 + padY
    for (let j = i + 1; j < placed.length; j++) {
      const b = placed[j]
      const bx1 = b.x - b.width / 2 - padX
      const bx2 = b.x + b.width / 2 + padX
      const by1 = b.y - b.height / 2 - padY
      const by2 = b.y + b.height / 2 + padY
      const overlaps = ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1
      assert.equal(overlaps, false, `Labels ${a.id} and ${b.id} must not overlap`)
    }
  }
})

test('computeLocalSubgraph expands cleanly by 1, 2, and 3 hops around focal node', () => {
  const nodes = [
    { id: 'p1', type: 'paper' },
    { id: 'p2', type: 'paper' },
    { id: 'p3', type: 'paper' },
    { id: 'p4', type: 'paper' },
    { id: 'isolated', type: 'paper' },
  ]
  const edges = [
    { source: 'p1', target: 'p2', type: 'citation' },
    { source: 'p2', target: 'p3', type: 'user_link' },
    { source: 'p3', target: 'p4', type: 'citation' },
  ]

  const hop1 = computeLocalSubgraph(nodes, edges, 'p1', 1)
  assert.deepEqual([...hop1.nodeIds].sort(), ['p1', 'p2'])
  assert.equal(hop1.edgeIndices.size, 1)

  const hop2 = computeLocalSubgraph(nodes, edges, 'p1', 2)
  assert.deepEqual([...hop2.nodeIds].sort(), ['p1', 'p2', 'p3'])
  assert.equal(hop2.edgeIndices.size, 2)

  const hop3 = computeLocalSubgraph(nodes, edges, 'p1', 3)
  assert.deepEqual([...hop3.nodeIds].sort(), ['p1', 'p2', 'p3', 'p4'])
  assert.equal(hop3.nodeIds.has('isolated'), false)
})

test('buildPaperColorGroups, computeCitationLineage, categorizePaperRelations, and enrichGraphElements support folders, unread prerequisites, and user links', () => {
  const raw = {
    folders: [{ id: 'f1', name: 'Agents', color: '#22c55e' }],
    nodes: [
      {
        id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'Foundational Paper',
        read: false, folder_id: 'f1', folder_name: 'Agents', folder_color: '#22c55e',
        reading_seconds: 0, memo_count: 0, highlight_count: 0, question_count: 0,
        paper_tags: { version: 2, primary_topics: [{ name: 'Agent Systems' }], domains: [], methods: [] },
      },
      {
        id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'Follow-up Paper',
        read: true, folder_id: 'f1', folder_name: 'Agents', folder_color: '#22c55e',
        reading_seconds: 900, memo_count: 3, highlight_count: 4, question_count: 2,
        paper_tags: { version: 2, primary_topics: [{ name: 'Agent Systems' }], domains: [], methods: [] },
      },
      { id: 'concept:1', type: 'concept', label: 'Shared Bridge' },
      { id: 'concept:2', type: 'concept', label: 'Single Leaf' },
    ],
    edges: [
      { source: 'paper:p2', target: 'paper:p1', type: 'citation', ref_num: 4 },
      { source: 'paper:p2', target: 'paper:p1', type: 'user_link', relation: 'extends', note: 'Adds multi-agent verification' },
      { source: 'paper:p1', target: 'concept:1', type: 'has_concept' },
      { source: 'paper:p2', target: 'concept:1', type: 'has_concept' },
      { source: 'paper:p2', target: 'concept:2', type: 'has_concept' },
    ],
  }

  const enriched = enrichGraphElements(raw, { favoriteIds: new Set(['p2']) })
  const p1 = enriched.nodes.find(n => n.id === 'paper:p1')
  const p2 = enriched.nodes.find(n => n.id === 'paper:p2')
  const bridge = enriched.nodes.find(n => n.id === 'concept:1')
  const leaf = enriched.nodes.find(n => n.id === 'concept:2')

  assert.equal(p1.isUnreadPrerequisite, true)
  assert.equal(p2.isUnreadPrerequisite, false)
  assert.ok(p2.activityScore > p1.activityScore)
  assert.equal(bridge.isBridge, true)
  assert.equal(leaf.isBridge, false)

  const lineage = computeCitationLineage(enriched.nodes, enriched.edges)
  assert.equal(lineage.levels.get('paper:p1'), 0)
  assert.equal(lineage.levels.get('paper:p2'), 1)
  assert.equal(lineage.unreadPrerequisiteIds.has('paper:p1'), true)

  const folderGroups = buildPaperColorGroups(enriched.nodes, { colorBy: 'folder' })
  assert.equal(folderGroups.colorByNodeId.get('paper:p1'), '#22c55e')
  assert.equal(folderGroups.groups[0].label, 'Agents')
  assert.equal(folderGroups.groups[0].count, 2)

  const statusGroups = buildPaperColorGroups(enriched.nodes, { colorBy: 'status' })
  assert.equal(statusGroups.groupKeyByNodeId.get('paper:p2'), 'status:favorite')
  assert.equal(statusGroups.groupKeyByNodeId.get('paper:p1'), 'status:unread')

  const rels = categorizePaperRelations('paper:p2', enriched.nodes, enriched.edges)
  assert.equal(rels.userLinks.length, 1)
  assert.equal(rels.userLinks[0].relation, 'extends')
  assert.equal(rels.userLinks[0].note, 'Adds multi-agent verification')
  assert.equal(rels.userLinks[0].direction, 'outgoing')

  assert.equal(getLensPreset('landscape').hideLeafNodes, true)
  assert.equal(getLensPreset('full').hideLeafNodes, false)
})

test('findShortestPathInGraph finds shortest path across visible real nodes and ignores ghost nodes', () => {
  const nodes = [
    { id: 'paper:a', data: { id: 'paper:a', type: 'paper' } },
    { id: 'concept:x', data: { id: 'concept:x', type: 'concept' } },
    { id: 'paper:b', data: { id: 'paper:b', type: 'paper' } },
    { id: 'rec:0', data: { id: 'rec:0', type: 'recommendation', isGhost: true } },
  ]
  const edges = [
    { sourceNode: nodes[0], targetNode: nodes[1], data: { source: 'paper:a', target: 'concept:x', type: 'has_concept' } },
    { sourceNode: nodes[1], targetNode: nodes[2], data: { source: 'concept:x', target: 'paper:b', type: 'has_concept' } },
    { sourceNode: nodes[0], targetNode: nodes[3], data: { source: 'paper:a', target: 'rec:0', type: 'recommended_for', isGhost: true } },
    { sourceNode: nodes[3], targetNode: nodes[2], data: { source: 'rec:0', target: 'paper:b', type: 'recommended_for', isGhost: true } },
  ]
  const res = findShortestPathInGraph(nodes, edges, 'paper:a', 'paper:b')
  assert.equal(res.found, true)
  assert.deepEqual(res.nodes.map(n => n.id), ['paper:a', 'concept:x', 'paper:b'])
})

test('clientPointToCanvasLocal maps viewport pointer coordinates accurately under non-1.0 UI scale zoom', () => {
  const logicalW = 1200
  const logicalH = 800
  for (const uiScale of [0.8, 0.9, 1, 1.1, 1.25]) {
    const rect = {
      left: 260 * uiScale,
      top: 110 * uiScale,
      width: logicalW * uiScale,
      height: logicalH * uiScale,
    }
    // Center of visual canvas must always map to exact logical center
    const center = clientPointToCanvasLocal(
      rect.left + rect.width * 0.5,
      rect.top + rect.height * 0.5,
      rect,
      logicalW,
      logicalH,
    )
    assert.ok(Math.abs(center.x - logicalW * 0.5) < 1e-6, `center.x mismatch at uiScale=${uiScale}: ${center.x}`)
    assert.ok(Math.abs(center.y - logicalH * 0.5) < 1e-6, `center.y mismatch at uiScale=${uiScale}: ${center.y}`)

    // Arbitrary off-center point (75%, 25%) maps to (900, 200)
    const pt = clientPointToCanvasLocal(
      rect.left + rect.width * 0.75,
      rect.top + rect.height * 0.25,
      rect,
      logicalW,
      logicalH,
    )
    assert.ok(Math.abs(pt.x - 900) < 1e-6, `pt.x mismatch at uiScale=${uiScale}: ${pt.x}`)
    assert.ok(Math.abs(pt.y - 200) < 1e-6, `pt.y mismatch at uiScale=${uiScale}: ${pt.y}`)
  }
})
