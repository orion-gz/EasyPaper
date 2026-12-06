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
  sortHeatmapMatrix,
  normalizeCytoscapeColor,
} from '../src/researchGraphModel.js'
import cytoscape from 'cytoscape'
import {
  buildGraphStylesheet,
  applyNodeLayerVisibility,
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
