import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NODE_TYPE_ORDER,
  NODE_TYPE_SPECS,
  EDGE_TYPE_ORDER,
  EDGE_TYPE_SPECS,
  createDefaultNodeTypeVisibility,
  truncateNodeLabel,
  nodeShapeSvg,
  edgeSampleSvg,
  enrichGraphElements,
  computeGraphSummary,
  classifyHeatmapConceptAxis,
  sortHeatmapMatrix,
  normalizeCytoscapeColor,
  createDefaultEdgeTypeVisibility,
  extractStructuredTagGroups,
  computeTagFilteredSubgraphIds,
  categorizePaperRelations,
  buildRecommendationGhostElements,
  buildRelatedReferenceGhostElements,
  collectGapNodeIds,
  collectGraphChatContext,
  computeSearchSubgraph,
  pushNavHistory,
} from '../src/researchGraphModel.js'
import cytoscape from 'cytoscape'
import {
  buildGraphStylesheet,
  applyNodeLayerVisibility,
  applyEdgeLayerVisibility,
  applySubgraphFocus,
  clearSubgraphIsolate,
  findAndHighlightShortestPath,
  clearPathHighlight,
  applyKnowledgeGapsHighlight,
  clearKnowledgeGapsHighlight,
  setRecommendationGhostElements,
  toggleNodePin,
  runGraphLayout,
  zoomGraphCentered,
  highlightSearchMatches,
} from '../src/knowledgeGraph.js'

test('default node layer visibility collapses figure and note layers to reduce clutter', () => {
  const vis = createDefaultNodeTypeVisibility()
  assert.equal(vis.paper, true)
  assert.equal(vis.concept, true)
  assert.equal(vis.tag, true)
  assert.equal(vis.note, false)
  assert.equal(vis.figure, false)
  assert.deepEqual(Object.keys(vis), NODE_TYPE_ORDER)
})

test('node and edge specs generate matching inline SVGs', () => {
  for (const type of NODE_TYPE_ORDER) {
    const spec = NODE_TYPE_SPECS[type]
    const svg = nodeShapeSvg(spec.shape, '#123456', 12)
    assert.match(svg, /^<svg\b/)
    assert.match(svg, /#123456/)
  }
  for (const type of EDGE_TYPE_ORDER) {
    const spec = EDGE_TYPE_SPECS[type]
    const svg = edgeSampleSvg(spec, '#654321')
    assert.match(svg, /^<svg\b/)
    assert.match(svg, /#654321/)
  }
  assert.match(edgeSampleSvg(EDGE_TYPE_SPECS.citation, '#000'), /<polygon\b/)
  assert.match(edgeSampleSvg(EDGE_TYPE_SPECS.similar_to, '#000'), /<path\b/)
})

test('enrichGraphElements scores semantic importance without letting figures inflate paper hubs', () => {
  const raw = {
    nodes: [
      { id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'Core Cited Paper With A Very Long Academic Title', read: true },
      { id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'Figure Heavy Paper', read: false },
      { id: 'concept:c1', type: 'concept', label: 'Attention', question_count: 4 },
      { id: 'figure:p2:0', type: 'figure', doc_id: 'p2', label: 'Figure 1' },
      { id: 'figure:p2:1', type: 'figure', doc_id: 'p2', label: 'Figure 2' },
      { id: 'figure:p2:2', type: 'figure', doc_id: 'p2', label: 'Figure 3' },
    ],
    edges: [
      { source: 'paper:p1', target: 'paper:p2', type: 'citation' },
      { source: 'paper:p1', target: 'concept:c1', type: 'has_concept' },
      { source: 'figure:p2:0', target: 'paper:p2', type: 'shows_figure' },
      { source: 'figure:p2:1', target: 'paper:p2', type: 'shows_figure' },
      { source: 'figure:p2:2', target: 'paper:p2', type: 'shows_figure' },
    ],
  }
  const enriched = enrichGraphElements(raw, {
    favoriteIds: new Set(['p1']),
    memoCountByDoc: { p1: 2 },
  })
  const p1 = enriched.nodes.find(n => n.id === 'paper:p1')
  const p2 = enriched.nodes.find(n => n.id === 'paper:p2')
  const c1 = enriched.nodes.find(n => n.id === 'concept:c1')

  assert.ok(p1.importance > p2.importance, 'semantic links and citations should outweigh figure-only stars')
  assert.equal(p1.isRead, true)
  assert.equal(p1.isFavorite, true)
  assert.equal(p1.hasNotes, true)
  assert.equal(p2.isRead, false)
  assert.equal(p2.isFavorite, false)
  assert.equal(p1.isHub, true)
  assert.equal(c1.isHub, true)
  assert.ok(p1.shortLabel.length <= 24)
  assert.equal(truncateNodeLabel('Short', 24), 'Short')
})

test('computeGraphSummary reports hub concepts, hub papers, isolated papers, and edge counts', () => {
  const graph = {
    nodes: [
      { id: 'paper:a', type: 'paper', doc_id: 'a', label: 'Paper A', read: true },
      { id: 'paper:b', type: 'paper', doc_id: 'b', label: 'Paper B', read: false },
      { id: 'paper:iso', type: 'paper', doc_id: 'iso', label: 'Isolated Paper' },
      { id: 'concept:1', type: 'concept', label: 'Transformers', question_count: 3 },
      { id: 'figure:iso:0', type: 'figure', doc_id: 'iso', label: 'Figure 1' },
    ],
    edges: [
      { source: 'paper:a', target: 'paper:b', type: 'category', category: 'Language Modeling' },
      { source: 'paper:a', target: 'concept:1', type: 'has_concept' },
      { source: 'paper:b', target: 'concept:1', type: 'has_concept' },
      { source: 'figure:iso:0', target: 'paper:iso', type: 'shows_figure' },
    ],
  }
  const summary = computeGraphSummary(graph)
  assert.equal(summary.nodeCounts.paper, 3)
  assert.equal(summary.nodeCounts.concept, 1)
  assert.equal(summary.nodeCounts.figure, 1)
  assert.equal(summary.edgeCounts.category, 1)
  assert.equal(summary.edgeCounts.has_concept, 2)
  assert.equal(summary.clusterCount, 1)
  assert.equal(summary.hubConcepts[0].id, 'concept:1')
  assert.equal(summary.hubConcepts[0].paperCount, 2)
  assert.deepEqual(summary.isolatedPapers.map(p => p.id), ['paper:iso'])
})

test('sortHeatmapMatrix supports concept, category, and similarity cluster ordering', () => {
  const data = {
    concepts: [
      { concept_id: 1, name: 'EEG' },
      { concept_id: 2, name: 'VAE' },
      { concept_id: 3, name: 'CNN' },
    ],
    papers: [
      { doc_id: 'p1', title: 'EEGNet', category: 'Neuro' },
      { doc_id: 'p2', title: 'Auto-Encoding VB', category: 'Generative' },
      { doc_id: 'p3', title: 'EEG Conformer', category: 'Neuro' },
    ],
    cells: [
      { doc_id: 'p1', concept_id: 1, score: 0.9 },
      { doc_id: 'p1', concept_id: 2, score: 0.0 },
      { doc_id: 'p1', concept_id: 3, score: 0.85 },
      { doc_id: 'p2', concept_id: 1, score: 0.0 },
      { doc_id: 'p2', concept_id: 2, score: 1.0 },
      { doc_id: 'p2', concept_id: 3, score: 0.0 },
      { doc_id: 'p3', concept_id: 1, score: 1.0 },
      { doc_id: 'p3', concept_id: 2, score: 0.0 },
      { doc_id: 'p3', concept_id: 3, score: 0.9 },
    ],
  }

  const byConcept = sortHeatmapMatrix(data, { sortMode: 'concept', sortConceptId: 2 })
  assert.equal(byConcept.papers[0].doc_id, 'p2')

  const byCategory = sortHeatmapMatrix(data, { sortMode: 'category' })
  assert.equal(byCategory.papers[0].category, 'Generative')

  const byCluster = sortHeatmapMatrix(data, { sortMode: 'cluster' })
  // Similar EEG papers p3 and p1 must be placed adjacent to each other.
  const ids = byCluster.papers.map(p => p.doc_id)
  const idxP1 = ids.indexOf('p1')
  const idxP3 = ids.indexOf('p3')
  assert.equal(Math.abs(idxP1 - idxP3), 1)
})

test('classifyHeatmapConceptAxis and sortHeatmapMatrix support domain/method sorting and axis filtering', () => {
  assert.equal(classifyHeatmapConceptAxis({ kind: 'task' }), 'domain')
  assert.equal(classifyHeatmapConceptAxis({ kind: 'dataset' }), 'domain')
  assert.equal(classifyHeatmapConceptAxis({ kind: 'method' }), 'method')
  assert.equal(classifyHeatmapConceptAxis({ kind: 'theory' }), 'method')
  assert.equal(classifyHeatmapConceptAxis({ kind: 'metric' }), 'other')
  assert.equal(classifyHeatmapConceptAxis({ kind: 'metric', axis: 'domain' }), 'domain')

  const data = {
    concepts: [
      { concept_id: 1, name: 'ELBO', kind: 'method', axis: 'method' },
      { concept_id: 2, name: 'MT-Bench', kind: 'dataset', axis: 'domain' },
      { concept_id: 3, name: 'KL Divergence', kind: 'theory', axis: 'method' },
      { concept_id: 4, name: 'Pairwise Judging', kind: 'task', axis: 'domain' },
      { concept_id: 5, name: 'Agreement', kind: 'metric', axis: 'other' },
    ],
    papers: [
      {
        doc_id: 'p-none',
        title: 'Untagged Paper',
        domain: null,
        method: null,
      },
      {
        doc_id: 'p-jev',
        title: 'Jev-as-a-Judge',
        domain: 'LLM Evaluation',
        method: 'Prompting',
      },
      {
        doc_id: 'p-vae',
        title: 'Auto-Encoding VB',
        domain: 'Generative Modeling',
        method: 'Variational Inference',
      },
    ],
    cells: [
      { doc_id: 'p-none', concept_id: 1, score: 0.2 },
      { doc_id: 'p-jev', concept_id: 2, score: 0.9 },
      { doc_id: 'p-jev', concept_id: 4, score: 0.95 },
      { doc_id: 'p-vae', concept_id: 1, score: 0.95 },
      { doc_id: 'p-vae', concept_id: 3, score: 0.85 },
    ],
  }

  const byDomain = sortHeatmapMatrix(data, { sortMode: 'domain' })
  assert.deepEqual(byDomain.papers.map(p => p.doc_id), ['p-vae', 'p-jev', 'p-none'])
  // Domain-axis concepts are placed first when sorting by domain in 'all' view.
  assert.deepEqual(
    byDomain.concepts.map(c => c.axis),
    ['domain', 'domain', 'method', 'method', 'other'],
  )

  const byMethod = sortHeatmapMatrix(data, { sortMode: 'method' })
  assert.deepEqual(byMethod.papers.map(p => p.doc_id), ['p-jev', 'p-vae', 'p-none'])
  // Method-axis concepts are placed first when sorting by method in 'all' view.
  assert.deepEqual(
    byMethod.concepts.map(c => c.axis),
    ['method', 'method', 'domain', 'domain', 'other'],
  )

  const domainOnly = sortHeatmapMatrix(data, { sortMode: 'default', axisFilter: 'domain' })
  assert.deepEqual(domainOnly.concepts.map(c => c.concept_id), [2, 4])
  assert.ok(domainOnly.cells.every(cell => cell.concept_id === 2 || cell.concept_id === 4))

  const methodOnly = sortHeatmapMatrix(data, { sortMode: 'default', axisFilter: 'method' })
  assert.deepEqual(methodOnly.concepts.map(c => c.concept_id), [1, 3])
  assert.ok(methodOnly.cells.every(cell => cell.concept_id === 1 || cell.concept_id === 3))
})

test('normalizeCytoscapeColor converts 8-digit hex and rgba into opaque 6-digit hex', () => {
  assert.equal(normalizeCytoscapeColor('#fffffffa', '#000000', '#ffffff'), '#ffffff')
  assert.equal(normalizeCytoscapeColor('#f1f5f9d9', '#ffffff', '#ffffff'), '#f3f6fa')
  assert.equal(normalizeCytoscapeColor('#00000014', '#cbd5e1', '#ffffff'), '#ebebeb')
  assert.equal(normalizeCytoscapeColor('#ffffff1a', '#334155', '#0f1219'), '#272a30')
  assert.equal(normalizeCytoscapeColor('rgba(37, 99, 235, 0.5)', '#000000', '#ffffff'), '#92b1f5')
  assert.equal(normalizeCytoscapeColor('not-a-color', '#123456', '#ffffff'), '#123456')
})

test('computeGraphSummary excludes isolated papers from hubPapers and handles missing labels', () => {
  const graph = {
    nodes: [
      { id: 'paper:iso1', type: 'paper', doc_id: 'iso1', label: null },
      { id: 'paper:iso2', type: 'paper', doc_id: 'iso2', label: 'Lonely' },
    ],
    edges: [],
  }
  const summary = computeGraphSummary(graph)
  assert.equal(summary.hubPapers.length, 0)
  assert.equal(summary.isolatedPapers.length, 2)
})

test('headless Cytoscape styleCache flushes synchronously on progressive disclosure, layer toggle, and search clear', () => {
  const palette = {
    bgBase: '#ffffff',
    bgCanvas: '#f3f6fa',
    bgPanel: '#ffffff',
    borderStrong: '#cbd5e1',
    textPrimary: '#0f172a',
    textSecondary: '#475569',
    accent: '#2563eb',
    success: '#15803d',
    warning: '#d97706',
    paper: '#2563eb',
    concept: '#d97706',
    note: '#5b7aa6',
    figure: '#15803d',
    tag: '#b86b52',
    edgeCitation: '#64748b',
    edgeCategory: '#64748b',
    edgeDefault: '#94a3b8',
  }

  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  let cy = null
  try {
    cy = cytoscape({
      headless: true,
      styleEnabled: true,
      elements: [
        { data: { id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'Paper 1', shortLabel: 'Paper 1', importance: 8, isHub: true } },
        { data: { id: 'figure:p1:0', type: 'figure', doc_id: 'p1', label: 'Figure 1', shortLabel: 'Figure 1', importance: 0 } },
        { data: { id: 'note:p1:n1', type: 'note', doc_id: 'p1', label: 'Note 1', shortLabel: 'Note 1', importance: 0 } },
        { data: { source: 'figure:p1:0', target: 'paper:p1', type: 'shows_figure' } },
        { data: { source: 'note:p1:n1', target: 'paper:p1', type: 'notes_on' } },
      ],
      style: buildGraphStylesheet(palette),
      layout: { name: 'preset' },
    })

    // 1. Default layer visibility hides figures and notes synchronously.
    applyNodeLayerVisibility(cy, createDefaultNodeTypeVisibility(), { relayout: false })
    assert.equal(cy.getElementById('paper:p1').visible(), true)
    assert.equal(cy.getElementById('figure:p1:0').visible(), false)
    assert.equal(cy.getElementById('note:p1:n1').visible(), false)

    // 2. Focusing paper synchronously reveals satellites (no stale styleCache).
    applyNodeLayerVisibility(cy, createDefaultNodeTypeVisibility(), {
      focusedPaperNode: cy.getElementById('paper:p1'),
      relayout: false,
    })
    assert.equal(cy.getElementById('figure:p1:0').visible(), true)
    assert.equal(cy.getElementById('note:p1:n1').visible(), true)

    // 3. Toggling figure layer ON makes figures visible synchronously for :visible layout selection.
    applyNodeLayerVisibility(cy, { ...createDefaultNodeTypeVisibility(), figure: true }, { relayout: false })
    assert.equal(cy.elements(':visible').getElementById('figure:p1:0').length, 1)

    // 4. Search reveals hidden note, and clearing search hides it back cleanly.
    applyNodeLayerVisibility(cy, createDefaultNodeTypeVisibility(), { relayout: false })
    highlightSearchMatches(cy, ['note:p1:n1'])
    assert.equal(cy.getElementById('note:p1:n1').visible(), true)
    highlightSearchMatches(cy, [])
    assert.equal(cy.getElementById('note:p1:n1').visible(), false)

    // 5. Hiding selected paper clears stale dimming and triggers onSelectedHidden.
    let cleared = false
    cy.getElementById('paper:p1').addClass('kg-selected')
    cy.getElementById('note:p1:n1').addClass('kg-dimmed')
    applyNodeLayerVisibility(
      cy,
      { ...createDefaultNodeTypeVisibility(), paper: false },
      { focusedPaperNode: cy.getElementById('paper:p1'), onSelectedHidden: () => { cleared = true } },
    )
    assert.equal(cleared, true)
    assert.equal(cy.elements('.kg-dimmed').length, 0)
    assert.equal(cy.elements('.kg-focus-revealed').length, 0)
  } finally {
    console.warn = origWarn
    if (cy) cy.destroy()
  }

  assert.deepEqual(warnings, [], `Expected zero Cytoscape style warnings, got: ${warnings.join('; ')}`)
})

test('extractStructuredTagGroups and computeTagFilteredSubgraphIds isolate matching papers and direct neighbors', () => {
  const graph = {
    nodes: [
      {
        id: 'paper:p1',
        type: 'paper',
        doc_id: 'p1',
        label: 'Muon Paper',
        categories: ['Training Optimizer'],
        paper_tags: {
          primary_topics: [{ name: 'Training Optimizer' }],
          domains: [{ name: 'LLM Training' }],
          methods: [{ name: 'Matrix Orthogonalization' }],
        },
      },
      {
        id: 'paper:p2',
        type: 'paper',
        doc_id: 'p2',
        label: 'Legacy Diffusion Paper',
        categories: ['Diffusion Models'],
      },
      { id: 'concept:c1', type: 'concept', label: 'Orthogonalization' },
      { id: 'concept:c2', type: 'concept', label: 'Denoising' },
      { id: 'tag:t1', type: 'tag', label: 'Training Optimizer', role: 'primary_topic' },
    ],
    edges: [
      { source: 'paper:p1', target: 'concept:c1', type: 'has_concept' },
      { source: 'paper:p1', target: 'tag:t1', type: 'tagged_with', role: 'primary_topic' },
      { source: 'paper:p2', target: 'concept:c2', type: 'has_concept' },
    ],
  }

  const groups = extractStructuredTagGroups(graph.nodes)
  assert.deepEqual(groups.primary_topic, ['Training Optimizer'])
  assert.deepEqual(groups.domain, ['LLM Training'])
  assert.deepEqual(groups.method, ['Matrix Orthogonalization'])
  assert.deepEqual(groups.legacy, ['Diffusion Models'])

  const sub = computeTagFilteredSubgraphIds(graph, 'primary_topic::Training Optimizer')
  assert.ok(sub.has('paper:p1'))
  assert.ok(sub.has('concept:c1'))
  assert.ok(sub.has('tag:t1'))
  assert.equal(sub.has('paper:p2'), false)
  assert.equal(sub.has('concept:c2'), false)
  assert.equal(computeTagFilteredSubgraphIds(graph, 'all'), null)
})

test('categorizePaperRelations distinguishes cites, citedBy, sharedTopic, concepts, and tags', () => {
  const neighbors = [
    { id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'Referenced Paper' },
    { id: 'paper:p3', type: 'paper', doc_id: 'p3', label: 'Follow-up Paper' },
    { id: 'paper:p4', type: 'paper', doc_id: 'p4', label: 'Topic Peer' },
    { id: 'concept:c1', type: 'concept', label: 'Attention' },
    { id: 'tag:t1', type: 'tag', label: 'Language Modeling', role: 'primary_topic' },
  ]
  const edges = [
    { source: 'paper:p1', target: 'paper:p2', type: 'citation', ref_num: 12 },
    { source: 'paper:p3', target: 'paper:p1', type: 'citation', detail: { ref_num: 4 } },
    { source: 'paper:p1', target: 'paper:p4', type: 'category', category: 'Language Modeling' },
    { source: 'paper:p1', target: 'concept:c1', type: 'has_concept' },
    { source: 'paper:p1', target: 'tag:t1', type: 'tagged_with', role: 'primary_topic' },
  ]
  const rel = categorizePaperRelations('paper:p1', neighbors, edges)
  assert.equal(rel.cites.length, 1)
  assert.equal(rel.cites[0].refNum, 12)
  assert.equal(rel.citedBy.length, 1)
  assert.equal(rel.citedBy[0].refNum, 4)
  assert.equal(rel.sharedTopic.length, 1)
  assert.equal(rel.sharedTopic[0].topic, 'Language Modeling')
  assert.equal(rel.concepts.length, 1)
  assert.equal(rel.tags.length, 1)
})

test('related work outside the library becomes temporary nodes linked to the citing paper', () => {
  const item = (rank, score, text, extra) => ({ rank, score, text, relation: 'uses', reason: `Reason ${rank}`, concepts: ['attention'], ...extra })
  const { nodes, edges } = buildRelatedReferenceGhostElements('paper:p1', {
    top: ['3', '1'],
    items: {
      1: item(2, 80, '[1] J. Ba, "Layer Normalization," 2016.', { library_doc_id: 'p9' }),
      2: { rank: null, score: 10, text: undefined },
      3: item(1, 92, '[3] A. Vaswani and N. Shazeer, "Attention Is All You Need," NeurIPS, 2017.'),
    },
  })
  assert.deepEqual(nodes.map(node => node.id), ['ref:p1:3'])
  assert.deepEqual(
    (({ type, isGhost, label, rank, relevance, relation, reason, concepts, refKey, sourceDocId, url, year }) =>
      ({ type, isGhost, label, rank, relevance, relation, reason, concepts, refKey, sourceDocId, url, year }))(nodes[0]),
    {
      type: 'recommendation', isGhost: true, label: 'Attention Is All You Need', rank: 1, relevance: 92, relation: 'uses',
      reason: 'Reason 1', concepts: ['attention'], refKey: '3', sourceDocId: 'p1', url: '', year: '2017',
    },
  )
  assert.equal(edges.length, 1)
  assert.deepEqual(
    (({ source, target, type, isGhost, ref_num, relevance }) => ({ source, target, type, isGhost, ref_num, relevance }))(edges[0]),
    { source: 'paper:p1', target: 'ref:p1:3', type: 'citation', isGhost: true, ref_num: '3', relevance: 92 },
  )
  assert.deepEqual(buildRelatedReferenceGhostElements('paper:p1', { status: 'not_analyzed' }), { nodes: [], edges: [] })
})

test('buildRecommendationGhostElements, collectGapNodeIds, and pushNavHistory work cleanly', () => {
  const graph = {
    nodes: [
      { id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'EEG Conformer Transformer', categories: ['EEG'], importance: 9 },
      { id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'Muon Optimizer for LLMs', categories: ['Optimizer'], importance: 4 },
    ],
    edges: [],
  }
  const ghost = buildRecommendationGhostElements(
    [{ title: 'EEGNet Compact CNN', reason: 'Strong baseline for EEG decoding', url: 'https://example.org/eegnet' }],
    graph,
  )
  assert.equal(ghost.nodes.length, 1)
  assert.equal(ghost.nodes[0].type, 'recommendation')
  assert.equal(ghost.edges[0].target, 'paper:p1')

  const { nodeIds, items } = collectGapNodeIds([
    { type: 'low_question_concept', concept_id: 7, message: 'No Qs' },
    { type: 'no_notes_paper', doc_id: 'p2', message: 'No notes' },
  ])
  assert.ok(nodeIds.has('concept:7'))
  assert.ok(nodeIds.has('paper:p2'))
  assert.equal(items.length, 2)

  let nav = pushNavHistory([], -1, 'paper:p1')
  nav = pushNavHistory(nav.history, nav.index, 'concept:7')
  nav = pushNavHistory(nav.history, nav.index, 'concept:7')
  assert.deepEqual(nav.history, ['paper:p1', 'concept:7'])
  assert.equal(nav.index, 1)
  // Branching from earlier index discards forward tail.
  nav = pushNavHistory(nav.history, 0, 'paper:p2')
  assert.deepEqual(nav.history, ['paper:p1', 'paper:p2'])
  assert.equal(nav.index, 1)
})

test('headless Cytoscape supports Stage 2 edge filters, 2-hop/isolate, shortest path, gaps, ghost recs, pinning, and layouts', () => {
  const palette = {
    bgBase: '#ffffff',
    bgCanvas: '#f3f6fa',
    bgPanel: '#ffffff',
    borderStrong: '#cbd5e1',
    textPrimary: '#0f172a',
    textSecondary: '#475569',
    accent: '#2563eb',
    success: '#15803d',
    warning: '#d97706',
    error: '#dc2626',
    paper: '#2563eb',
    concept: '#d97706',
    note: '#5b7aa6',
    figure: '#15803d',
    tag: '#b86b52',
    edgeCitation: '#64748b',
    edgeCategory: '#64748b',
    edgeDefault: '#94a3b8',
  }

  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  let cy = null
  try {
    cy = cytoscape({
      headless: true,
      styleEnabled: true,
      elements: [
        { data: { id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'Paper 1', shortLabel: 'Paper 1', importance: 9, isHub: true } },
        { data: { id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'Paper 2', shortLabel: 'Paper 2', importance: 5 } },
        { data: { id: 'paper:p3', type: 'paper', doc_id: 'p3', label: 'Isolated', shortLabel: 'Isolated', importance: 1 } },
        { data: { id: 'concept:c1', type: 'concept', label: 'Bridge Concept', shortLabel: 'Bridge Concept', importance: 7, isHub: true } },
        { data: { id: 'e1', source: 'paper:p1', target: 'concept:c1', type: 'has_concept' } },
        { data: { id: 'e2', source: 'paper:p2', target: 'concept:c1', type: 'has_concept' } },
      ],
      style: buildGraphStylesheet(palette),
      layout: { name: 'preset' },
    })

    // 1. 2-hop focus reaches Paper 2 from Paper 1 via Bridge Concept; isolate hides Paper 3.
    applySubgraphFocus(cy, cy.getElementById('paper:p1'), { hops: 2, isolate: true })
    assert.equal(cy.getElementById('paper:p2').visible(), true)
    assert.equal(cy.getElementById('paper:p3').visible(), false)
    clearSubgraphIsolate(cy)
    assert.equal(cy.getElementById('paper:p3').visible(), true)

    // 2. Shortest path finds Paper 1 -> Bridge Concept -> Paper 2, and reports not-found for Paper 3.
    const foundPath = findAndHighlightShortestPath(cy, 'paper:p1', 'paper:p2')
    assert.equal(foundPath.found, true)
    assert.deepEqual(foundPath.nodes.map(n => n.id), ['paper:p1', 'concept:c1', 'paper:p2'])
    assert.equal(foundPath.edges.length, 2)
    const missingPath = findAndHighlightShortestPath(cy, 'paper:p1', 'paper:p3')
    assert.equal(missingPath.found, false)
    clearPathHighlight(cy)

    // 3. Edge layer toggle hides has_concept edges cleanly.
    applyEdgeLayerVisibility(cy, { ...createDefaultEdgeTypeVisibility(), has_concept: false })
    assert.equal(cy.getElementById('e1').visible(), false)
    applyEdgeLayerVisibility(cy, createDefaultEdgeTypeVisibility())
    assert.equal(cy.getElementById('e1').visible(), true)

    // 4. Knowledge gaps highlight & cleanup.
    applyKnowledgeGapsHighlight(cy, new Set(['concept:c1']))
    assert.equal(cy.getElementById('concept:c1').hasClass('kg-gap-highlight'), true)
    clearKnowledgeGapsHighlight(cy)
    assert.equal(cy.getElementById('concept:c1').hasClass('kg-gap-highlight'), false)

    // 5. Ghost recommendation overlay adds and removes cleanly without touching real nodes.
    setRecommendationGhostElements(cy, {
      nodes: [{ id: 'rec:0', type: 'recommendation', label: 'Rec Paper', shortLabel: 'Rec Paper', isGhost: true }],
      edges: [{ id: 'rec-edge:0:0', source: 'rec:0', target: 'paper:p1', type: 'recommended_for', isGhost: true }],
    })
    assert.equal(cy.getElementById('rec:0').length, 1)
    setRecommendationGhostElements(cy, { nodes: [], edges: [] })
    assert.equal(cy.getElementById('rec:0').length, 0)
    assert.equal(cy.getElementById('paper:p1').length, 1)

    // 6. Pinning locks and unlocks node position.
    assert.equal(toggleNodePin(cy, 'paper:p1'), true)
    assert.equal(cy.getElementById('paper:p1').locked(), true)
    assert.equal(toggleNodePin(cy, 'paper:p1'), false)
    assert.equal(cy.getElementById('paper:p1').locked(), false)

    // 7. Lineage and concentric layouts execute without warnings.
    runGraphLayout(cy, { name: 'lineage', animate: false })
    runGraphLayout(cy, { name: 'concentric', animate: false, focusNodeId: 'paper:p1' })
  } finally {
    console.warn = origWarn
    if (cy) cy.destroy()
  }

  assert.deepEqual(warnings, [], `Expected zero Cytoscape style warnings in Stage 2, got: ${warnings.join('; ')}`)
})

test('Citation Lineage places foundational cited papers above newer citing papers, and ghost removal clears dimming', () => {
  const palette = {
    bgBase: '#ffffff', bgCanvas: '#f3f6fa', bgPanel: '#ffffff', borderStrong: '#cbd5e1',
    textPrimary: '#0f172a', textSecondary: '#475569', accent: '#2563eb', success: '#15803d',
    warning: '#d97706', error: '#dc2626', paper: '#2563eb', concept: '#d97706', note: '#5b7aa6',
    figure: '#15803d', tag: '#b86b52', edgeCitation: '#64748b', edgeCategory: '#64748b', edgeDefault: '#94a3b8',
  }
  assert.match(nodeShapeSvg('hexagon', '#2563eb', 12), /<polygon\b/)

  const cy = cytoscape({
    headless: true,
    styleEnabled: true,
    minZoom: 0.25,
    maxZoom: 3.5,
    elements: [
      { data: { id: 'paper:p2017', type: 'paper', doc_id: 'p2017', label: 'Transformer 2017', shortLabel: 'Transformer 2017', importance: 10 } },
      { data: { id: 'paper:p2020', type: 'paper', doc_id: 'p2020', label: 'ViT 2020', shortLabel: 'ViT 2020', importance: 7 } },
      { data: { id: 'paper:p2024', type: 'paper', doc_id: 'p2024', label: 'FollowUp 2024', shortLabel: 'FollowUp 2024', importance: 4 } },
      // p2024 cites p2020, p2020 cites p2017
      { data: { id: 'c1', source: 'paper:p2020', target: 'paper:p2017', type: 'citation' } },
      { data: { id: 'c2', source: 'paper:p2024', target: 'paper:p2020', type: 'citation' } },
    ],
    style: buildGraphStylesheet(palette),
    layout: { name: 'preset' },
  })
  try {
    runGraphLayout(cy, { name: 'lineage', animate: false })
    const y2017 = cy.getElementById('paper:p2017').position('y')
    const y2020 = cy.getElementById('paper:p2020').position('y')
    const y2024 = cy.getElementById('paper:p2024').position('y')
    assert.ok(y2017 < y2020 && y2020 < y2024, `Expected foundational->follow-up y order, got ${y2017}, ${y2020}, ${y2024}`)

    // Ghost removal when selected clears dimming & triggers callback.
    setRecommendationGhostElements(cy, {
      nodes: [{ id: 'rec:0', type: 'recommendation', label: 'Rec', shortLabel: 'Rec', isGhost: true }],
      edges: [{ id: 'rec-edge:0:0', source: 'rec:0', target: 'paper:p2017', type: 'recommended_for', isGhost: true }],
    })
    cy.getElementById('rec:0').addClass('kg-selected')
    cy.getElementById('paper:p2024').addClass('kg-dimmed')
    let removedSelectedCb = false
    setRecommendationGhostElements(cy, { nodes: [], edges: [] }, { onSelectedRemoved: () => { removedSelectedCb = true } })
    assert.equal(removedSelectedCb, true)
    assert.equal(cy.elements('.kg-dimmed').length, 0)

    // Clearing search preserves active node selection dimming.
    cy.getElementById('paper:p2017').addClass('kg-selected')
    cy.getElementById('paper:p2024').addClass('kg-dimmed')
    highlightSearchMatches(cy, [])
    assert.equal(cy.getElementById('paper:p2024').hasClass('kg-dimmed'), true)

    // Centered zoom clamps to [minZoom, maxZoom] and keeps viewport center fixed.
    cy.pan({ x: 120, y: 80 })
    cy.zoom(1)
    const beforeW = cy.width() / 2
    const beforeH = cy.height() / 2
    const modelCenterBefore = {
      x: (beforeW - cy.pan().x) / cy.zoom(),
      y: (beforeH - cy.pan().y) / cy.zoom(),
    }
    zoomGraphCentered(cy, 1.25)
    assert.ok(Math.abs(cy.zoom() - 1.25) < 1e-6)
    const modelCenterAfter = {
      x: (beforeW - cy.pan().x) / cy.zoom(),
      y: (beforeH - cy.pan().y) / cy.zoom(),
    }
    assert.ok(Math.abs(modelCenterAfter.x - modelCenterBefore.x) < 1e-4)
    assert.ok(Math.abs(modelCenterAfter.y - modelCenterBefore.y) < 1e-4)
    zoomGraphCentered(cy, 100)
    assert.equal(cy.zoom(), cy.maxZoom())
    zoomGraphCentered(cy, 0.001)
    assert.equal(cy.zoom(), cy.minZoom())
  } finally {
    cy.destroy()
  }
})

test('collectGraphChatContext ranks related papers and gathers paper, concept, note, and overview data', () => {
  const graph = {
    nodes: [
      { id: 'paper:p1', type: 'paper', doc_id: 'p1', label: 'Primary Paper', importance: 8 },
      { id: 'paper:p2', type: 'paper', doc_id: 'p2', label: 'User Linked Paper', importance: 5 },
      { id: 'paper:p3', type: 'paper', doc_id: 'p3', label: 'Cited Foundation', importance: 9 },
      { id: 'paper:p4', type: 'paper', doc_id: 'p4', label: 'Shared Concept Paper', importance: 4 },
      { id: 'paper:p5', type: 'paper', doc_id: 'p5', label: 'Similar Concept Paper', importance: 3 },
      { id: 'concept:1', type: 'concept', label: 'Attention', kind: 'method' },
      { id: 'concept:2', type: 'concept', label: 'Self-Attention', kind: 'method' },
      { id: 'tag:t1', type: 'tag', label: 'Language Modeling', role: 'primary_topic' },
      { id: 'note:p1:n1', type: 'note', doc_id: 'p1', label: 'Key takeaway', content: 'Key takeaway on scaling', page: 3 },
      { id: 'figure:p1:0', type: 'figure', doc_id: 'p1', label: 'Figure 1', caption: 'Model architecture', page: 2 },
    ],
    edges: [
      { source: 'paper:p1', target: 'paper:p2', type: 'user_link', relation: 'extends', note: 'Improves efficiency' },
      { source: 'paper:p1', target: 'paper:p3', type: 'citation', ref_num: 12 },
      { source: 'paper:p1', target: 'concept:1', type: 'has_concept' },
      { source: 'paper:p4', target: 'concept:1', type: 'has_concept' },
      { source: 'concept:1', target: 'concept:2', type: 'similar_to' },
      { source: 'paper:p5', target: 'concept:2', type: 'has_concept' },
      { source: 'paper:p1', target: 'tag:t1', type: 'tagged_with', role: 'primary_topic' },
      { source: 'note:p1:n1', target: 'paper:p1', type: 'notes_on' },
      { source: 'figure:p1:0', target: 'paper:p1', type: 'shows_figure' },
    ],
  }

  // Paper node context ranks user_link > citation > shared_concept > similar_concept
  const paperCtx = collectGraphChatContext(graph, 'paper:p1')
  assert.equal(paperCtx.scope, 'paper')
  assert.equal(paperCtx.primaryDocId, 'p1')
  assert.deepEqual(
    paperCtx.relatedPapers.map(p => p.docId),
    ['p2', 'p3', 'p4', 'p5'],
  )
  const withoutCited = collectGraphChatContext(graph, 'paper:p1', { excluded: new Set(['p3']) })
  assert.deepEqual(withoutCited.relatedPapers.map(p => p.docId), ['p2', 'p4', 'p5'])
  assert.doesNotMatch(withoutCited.graphContextText, /Cited Foundation/)
  assert.equal(paperCtx.relatedPapers[0].relationType, 'user_link')
  assert.equal(paperCtx.relatedPapers[1].relationType, 'cites')
  assert.equal(paperCtx.concepts.length, 1)
  assert.equal(paperCtx.notes.length, 1)
  assert.equal(paperCtx.figures.length, 1)

  // Concept node collects both direct and similar_to concept papers
  const conceptCtx = collectGraphChatContext(graph, 'concept:1')
  assert.equal(conceptCtx.scope, 'concept')
  assert.equal(conceptCtx.primaryDocId, null)
  assert.ok(conceptCtx.relatedPapers.some(p => p.docId === 'p1'))
  assert.ok(conceptCtx.relatedPapers.some(p => p.docId === 'p4'))
  assert.ok(conceptCtx.relatedPapers.some(p => p.docId === 'p5'))

  // Note node inherits parent paper as primaryDocId and parent's related papers
  const noteCtx = collectGraphChatContext(graph, 'note:p1:n1')
  assert.equal(noteCtx.scope, 'note')
  assert.equal(noteCtx.primaryDocId, 'p1')
  assert.ok(noteCtx.relatedPapers.some(p => p.docId === 'p2'))
  assert.match(noteCtx.graphContextText, /Key takeaway on scaling/)

  // Overview mode returns hub papers when no node is selected
  const overviewCtx = collectGraphChatContext(graph, null, { maxRelatedPapers: 3 })
  assert.equal(overviewCtx.scope, 'overview')
  assert.equal(overviewCtx.primaryDocId, null)
  assert.equal(overviewCtx.relatedPapers.length, 3)
  assert.equal(overviewCtx.relatedPapers[0].docId, 'p3')

  // computeSearchSubgraph pulls matched concept + connected papers + bridge tags
  const sub = computeSearchSubgraph(graph.nodes, graph.edges, ['concept:1'])
  assert.ok(sub.has('concept:1'))
  assert.ok(sub.has('paper:p1'))
  assert.ok(sub.has('paper:p4'))
  assert.ok(!sub.has('paper:p2'))

  // categorizePaperRelations buckets suggested_link and preserves citation relation/context
  const rels = categorizePaperRelations(
    'paper:p1',
    graph.nodes,
    [
      { source: 'paper:p1', target: 'paper:p3', type: 'citation', ref_num: 12, relation: 'extends', context: 'We extend [12].' },
      { source: 'paper:p1', target: 'paper:p4', type: 'suggested_link', score: 0.72, reason: 'Attention' },
    ],
  )
  assert.equal(rels.cites[0].relation, 'extends')
  assert.equal(rels.cites[0].context, 'We extend [12].')
  assert.equal(rels.suggestedLinks.length, 1)
  assert.equal(rels.suggestedLinks[0].score, 0.72)

  // enrichGraphElements preserves sync_status for Overview / Settings UI
  const enrichedWithSync = enrichGraphElements({
    nodes: graph.nodes,
    edges: graph.edges,
    sync_status: { total_papers: 5, synced_papers: 4, pending_papers: 1, suggested_edges: 2 },
  })
  assert.deepEqual(enrichedWithSync.sync_status, {
    total_papers: 5,
    synced_papers: 4,
    pending_papers: 1,
    suggested_edges: 2,
  })
})
