import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_PHYSICS_CONFIG,
  enrichGraphElements,
  categorizePaperRelations,
  buildPaperColorGroups,
  collectGraphChatContext,
  computeCitationLineage,
  computeLocalSubgraph,
  computeTagFilteredSubgraphIds,
  placeLabelsWithoutOverlap,
  getLensPreset,
  paperEdgeStrength,
} from '../src/researchGraphModel.js'
import {
  edgeWidthForStrength,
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

test('categorizePaperRelations separates bothAxes, sameDomain, sameMethod, and bibCoupling without duplication', () => {
  const neighbors = [
    { id: 'paper:bvae', type: 'paper', doc_id: 'bvae', label: 'Beta-VAE' },
    { id: 'paper:ddpm', type: 'paper', doc_id: 'ddpm', label: 'DDPM' },
    { id: 'paper:biovi', type: 'paper', doc_id: 'biovi', label: 'Clinical VI' },
    { id: 'paper:bib', type: 'paper', doc_id: 'bib', label: 'Shared Ref Peer' },
  ]
  const edges = [
    { source: 'paper:vae', target: 'paper:bvae', type: 'same_domain', axis: 'both', verified: true, shared_domain: 'Generative Modeling', reason: 'Verified both' },
    { source: 'paper:vae', target: 'paper:bvae', type: 'same_method', axis: 'both', verified: true, shared_method: 'Variational Inference', reason: 'Verified both' },
    { source: 'paper:vae', target: 'paper:ddpm', type: 'same_domain', axis: 'domain', verified: false, shared_domain: 'Generative Modeling' },
    { source: 'paper:vae', target: 'paper:biovi', type: 'same_method', axis: 'method', verified: false, shared_method: 'Variational Inference' },
    { source: 'paper:vae', target: 'paper:bib', type: 'bib_coupling', shared_ref_count: 3, score: 0.82 },
  ]

  const rel = categorizePaperRelations('paper:vae', neighbors, edges)
  assert.deepEqual(rel.bothAxes.map(r => r.node.doc_id), ['bvae'])
  assert.equal(rel.bothAxes[0].domain, 'Generative Modeling')
  assert.equal(rel.bothAxes[0].method, 'Variational Inference')
  assert.equal(rel.bothAxes[0].verified, true)
  assert.deepEqual(rel.sameDomain.map(r => r.node.doc_id), ['ddpm'])
  assert.deepEqual(rel.sameMethod.map(r => r.node.doc_id), ['biovi'])
  assert.deepEqual(rel.bibCoupling.map(r => r.node.doc_id), ['bib'])
  assert.equal(rel.bibCoupling[0].sharedRefCount, 3)
})

test('buildPaperColorGroups supports domain and method modes, and collectGraphChatContext prioritizes domain+method & bib_coupling', () => {
  const nodes = [
    {
      id: 'paper:vae', type: 'paper', doc_id: 'vae', label: 'VAE',
      paper_tags: { version: 3, domains: [{ name: 'Probabilistic & Generative Modeling' }], methods: [{ name: 'Variational Inference' }] },
    },
    {
      id: 'paper:bvae', type: 'paper', doc_id: 'bvae', label: 'Beta-VAE',
      paper_tags: { version: 3, domains: [{ name: 'Probabilistic & Generative Modeling' }], methods: [{ name: 'Variational Inference' }] },
    },
    {
      id: 'paper:ddpm', type: 'paper', doc_id: 'ddpm', label: 'DDPM',
      paper_tags: { version: 3, domains: [{ name: 'Probabilistic & Generative Modeling' }], methods: [{ name: 'Diffusion & Flow Matching' }] },
    },
    {
      id: 'paper:bib', type: 'paper', doc_id: 'bib', label: 'Lineage Paper',
      paper_tags: { version: 3, domains: [{ name: 'Other' }], methods: [{ name: 'Other' }] },
    },
  ]
  const edges = [
    { source: 'paper:vae', target: 'paper:bvae', type: 'same_domain', axis: 'both', verified: true, shared_domain: 'Generative Modeling' },
    { source: 'paper:vae', target: 'paper:bvae', type: 'same_method', axis: 'both', verified: true, shared_method: 'Variational Inference' },
    { source: 'paper:vae', target: 'paper:ddpm', type: 'same_domain', axis: 'domain', verified: false, shared_domain: 'Generative Modeling' },
    { source: 'paper:vae', target: 'paper:bib', type: 'bib_coupling', shared_ref_count: 4 },
  ]

  const domGroups = buildPaperColorGroups(nodes, { colorBy: 'domain' })
  assert.ok(domGroups.groups.some(g => g.filterType === 'domain' && g.label === 'Probabilistic & Generative Modeling' && g.count === 3))

  const methGroups = buildPaperColorGroups(nodes, { colorBy: 'method' })
  assert.ok(methGroups.groups.some(g => g.filterType === 'method' && g.label === 'Variational Inference' && g.count === 2))
  assert.ok(methGroups.groups.some(g => g.filterType === 'method' && g.label === 'Diffusion & Flow Matching' && g.count === 1))

  const ctx = collectGraphChatContext({ nodes, edges }, 'paper:vae')
  assert.deepEqual(ctx.relatedPapers.map(p => p.docId), ['bvae', 'bib', 'ddpm'])
  assert.equal(ctx.relatedPapers[0].relationType, 'domain_and_method')
  assert.equal(ctx.relatedPapers[1].relationType, 'bib_coupling')
  assert.equal(ctx.relatedPapers[2].relationType, 'same_domain')
})

test('enrichGraphElements exposes paperDomain/paperMethod and computeTagFilteredSubgraphIds matches subdomains and specific_methods', () => {
  const graphData = {
    nodes: [
      {
        id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'Bio Prime Editing',
        paper_tags: {
          version: 3,
          domains: [{ name: 'Other' }],
          subdomains: [{ name: 'Prime Editing Hemoglobin' }],
          methods: [{ name: 'Other' }],
          specific_methods: [{ name: 'pegRNA Optimization' }],
        },
      },
      {
        id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'Unrelated Judge Paper',
        paper_tags: {
          version: 3,
          domains: [{ name: 'LLM Evaluation & Alignment' }],
          subdomains: [{ name: 'LLM-as-a-Judge' }],
          methods: [{ name: 'LLM-as-a-Judge' }],
          specific_methods: [{ name: 'Pairwise Calibration' }],
        },
      },
    ],
    edges: [],
  }
  const enriched = enrichGraphElements(graphData)
  const p1 = enriched.nodes.find(n => n.id === 'paper:p1')
  assert.equal(p1.paperDomain, 'Prime Editing Hemoglobin')
  assert.equal(p1.paperMethod, 'pegRNA Optimization')

  const domIds = computeTagFilteredSubgraphIds(enriched, 'domain::Prime Editing Hemoglobin')
  assert.equal(domIds.has('paper:p1'), true)
  assert.equal(domIds.has('paper:p2'), false)

  const methIds = computeTagFilteredSubgraphIds(enriched, 'method::pegRNA Optimization')
  assert.equal(methIds.has('paper:p1'), true)
  assert.equal(methIds.has('paper:p2'), false)
})

test('links between papers are rated 0-100 whatever the source of the rating', () => {
  assert.equal(paperEdgeStrength({ type: 'citation', relevance: 87 }), 87)
  assert.equal(paperEdgeStrength({ type: 'citation', relevance: 0 }), 0)
  assert.equal(paperEdgeStrength({ type: 'same_domain', score: 0.926 }), 93)
  assert.equal(paperEdgeStrength({ type: 'citation', ref_num: 3 }), null)
  assert.equal(paperEdgeStrength({ type: 'user_link', score: null }), null)
})

test('links grow with their strength, and visibly so in the 80-93 range most scores fall in', () => {
  assert.equal(edgeWidthForStrength(null, 1.35), 1.35)
  assert.equal(edgeWidthForStrength(0, 1.35), 1)
  assert.equal(edgeWidthForStrength(100, 1.35), 5)
  assert.ok(edgeWidthForStrength(93, 1) - edgeWidthForStrength(80, 1) > 1)
})
